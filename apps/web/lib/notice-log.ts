import type { Role } from '@openmeet/protocol';
import { sanitizeText } from './sync-report';
import type { JournalFileNote } from './take-journal';

/**
 * Lines one take keeps. A room holds five other connections at most; the rest
 * is for people who reconnect, each time under a new id.
 */
export const MAX_NOTICE_PEOPLE = 64;

/**
 * How long a guest's old connection may stay listed after their new one came.
 * The Room closes the old one first, but tells of it only after a database write.
 */
const HANDOVER_MS = 5_000;

/**
 * One connection, as the page holds it. Every field is read as untrusted: the
 * name is a participant's own text and the rest arrived in Room messages.
 */
export interface NoticePeer {
  peerId: unknown;
  name?: unknown;
  role?: unknown;
  companion?: unknown;
  notRecorded?: unknown;
  /** Its page said that its browser cannot record MP4. */
  cannotRecord?: unknown;
}

/** One connection's line in the sync file. Times are offsets from the host's recording start. */
export interface NoticePerson {
  /** Null for a guest set as not recorded, and for a connection that gave no usable name. */
  name: string | null;
  role: Role | null;
  presentOnly?: true;
  setAsNotRecorded?: true;
  listedAtMs: number;
  confirmedAtMs: number | null;
}

/** A guest the crash copy shows was recording before a take was interrupted. */
export interface CrashCopyPerson {
  name: string | null;
  file: string;
}

/** The sync file's `recordingNotice` section. */
export interface NoticeRecord {
  note: string;
  /** Absent for a take rebuilt from its crash copy: no page announced it again. */
  announcedAtMs?: number;
  people: NoticePerson[];
  capped?: true;
  /** The take was resumed from its crash copy, and `people` starts at the resume. */
  resumed?: true;
  fromCrashCopy?: CrashCopyPerson[];
}

const NOTE =
  "What the host's browser knew about who was told that this take was being recorded. One line per connection, so a person who reconnected has more than one, and the host has none. Times are milliseconds after the host's recording start (timeline.hostStartUnixMs), on the host's clock. announcedAtMs: the host's browser issued the take's announcement to the room; this does not show that it arrived anywhere. listedAtMs: the host's browser had this connection in its list of the room. Equal to announcedAtMs, the connection was in that list as the announcement went out; later, it joined while the take was running, and this record cannot show whether the room told it. confirmedAtMs: a recording channel from this connection reached the host. openMeet's page opens one only after it was told that a take is running, and being told is what puts the recording notice on its screen, so this shows the page was told. null means none arrived: a producer, a present-only device that is not presenting, a guest set as not recorded and a browser that cannot record never open one, so for them this record shows only that they were listed. A guest set as not recorded is listed without a name. capped means the take had more connections than this record keeps. Nothing here shows that a person read the notice, that their tab was in front, or that their browser ran an unmodified page.";

const RESUMED_NOTE =
  "This take was interrupted and then resumed from the host's crash copy. The lines under people start at the resume and hold nothing from before it: announcedAtMs is the moment the take was announced again, and a connection whose waiting recording channel the resume took up is confirmed at that moment. A guest whose waiting channel the resume could not match to a file reads null there although it had been told. fromCrashCopy lists the guests the crash copy shows had a camera recording channel reach the host before the interruption, by the file it went to; when each was told is not known, a guest whose recording began in the last seconds before the interruption can be missing, and anyone who was listed then without sending a camera recording is not in it.";

const CRASH_COPY_NOTE =
  "This take was interrupted, and its files and this file were rebuilt from the host's crash copy, which keeps no record of who was told. fromCrashCopy lists the guests the crash copy shows had a camera recording channel reach the host before the interruption, by the file it went to. openMeet's page opens that channel only after it was told that a take is running, and being told is what puts the recording notice on its screen, so each of them was told; when is not known. A guest whose recording began in the last seconds before the interruption can be missing, and anyone who was in the room without sending a camera recording (a producer, a present-only device, a guest set as not recorded, a browser that cannot record) is not listed. Nothing here shows that a person read the notice, that their tab was in front, or that their browser ran an unmodified page.";

interface Line {
  name: string | null;
  role: Role | null;
  presentOnly: boolean;
  notRecorded: boolean;
  cannotRecord: boolean;
  listedAt: number;
  /** Null while the room lists this connection. */
  leftAt: number | null;
  confirmedAt: number | null;
}

const isRole = (value: unknown): value is Role =>
  value === 'host' || value === 'guest' || value === 'producer';

/**
 * The host's record of who was told that one take was being recorded.
 *
 * It holds only what the host's page can know: who the room had listed when
 * the take was announced or while it ran, and whose recording channel then
 * arrived. Every time is the host's own clock; nothing a participant sends
 * carries one.
 */
export class NoticeLog {
  private readonly lines = new Map<string, Line>();
  private capped = false;

  /** `peers` is everyone the page lists as the take's announcement goes out, at `announcedAt`. */
  constructor(
    peers: readonly NoticePeer[],
    private readonly announcedAt: number,
    /** For a take resumed from its crash copy: the guests that copy names. */
    private readonly before?: readonly CrashCopyPerson[]
  ) {
    for (const peer of peers) this.listed(peer, announcedAt);
  }

  /** The room holds this connection while the take runs. Its line is written once. */
  listed(peer: NoticePeer, now: number): void {
    this.line(peer, now);
  }

  /** Everyone the room lists now. A connection that is not among them has left. */
  room(peers: readonly NoticePeer[], now: number): void {
    for (const peer of peers) this.listed(peer, now);
    const here = new Set(peers.map((peer) => peer.peerId));
    for (const [id, line] of this.lines) line.leftAt = here.has(id) ? null : (line.leftAt ?? now);
  }

  /** A recording channel of this take arrived from this connection. The first arrival stands. */
  confirmed(peer: NoticePeer, now: number): void {
    const line = this.line(peer, now);
    if (line && line.confirmedAt === null) line.confirmedAt = now;
  }

  /** The guests who were to be recorded, one for each connection: no producer, no present-only device and nobody set as not recorded. */
  toBeRecorded(): { peerId: string; name: string | null; cannotRecord: boolean }[] {
    return [...this.lines]
      .filter(([, line]) => line.role === 'guest' && !line.presentOnly && !line.notRecorded)
      .map(([peerId, { name, cannotRecord }]) => ({ peerId, name, cannotRecord }));
  }

  /**
   * Every connection with the first connection of the same person. One that
   * comes when another of its name has left, or is just leaving, is that person
   * again; two that were in the room together are two people.
   */
  persons(): Map<string, string> {
    const persons = new Map<string, string>();
    const continued = new Set<string>();
    for (const [id, line] of this.lines) {
      let before: string | undefined;
      let lastLeft = -Infinity;
      for (const [other, l] of this.lines) {
        if (other === id) break;
        const alike = l.name === line.name && l.role === line.role && l.presentOnly === line.presentOnly;
        if (!alike || continued.has(other) || l.leftAt === null || l.leftAt <= lastLeft) continue;
        // Two that were first listed together are never one changing over to the other.
        const handover = l.listedAt < line.listedAt && l.leftAt - line.listedAt <= HANDOVER_MS;
        if (l.leftAt > line.listedAt && !handover) continue;
        before = other;
        lastLeft = l.leftAt;
      }
      if (before !== undefined) continued.add(before);
      persons.set(id, before === undefined ? id : (persons.get(before) ?? before));
    }
    return persons;
  }

  /** The section for the sync file, every time as an offset from `hostStartMs` like the rest of that file. */
  record(hostStartMs: number): NoticeRecord {
    const at = (ms: number) => Math.max(0, Math.round(ms - hostStartMs));
    return {
      note: this.before ? `${NOTE} ${RESUMED_NOTE}` : NOTE,
      announcedAtMs: at(this.announcedAt),
      people: [...this.lines.values()].map((line) => ({
        // Nothing of a guest set as not recorded is saved with a take: not
        // their chat, not their markers, and not their name here.
        name: line.notRecorded ? null : line.name,
        role: line.role,
        ...(line.presentOnly ? { presentOnly: true as const } : {}),
        ...(line.notRecorded ? { setAsNotRecorded: true as const } : {}),
        listedAtMs: at(line.listedAt),
        confirmedAtMs: line.confirmedAt === null ? null : at(line.confirmedAt),
      })),
      ...(this.capped ? { capped: true as const } : {}),
      ...(this.before ? { resumed: true as const, fromCrashCopy: [...this.before] } : {}),
    };
  }

  private line(peer: NoticePeer, now: number): Line | undefined {
    const id = peer.peerId;
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) return undefined;
    let line = this.lines.get(id);
    if (!line) {
      if (this.lines.size >= MAX_NOTICE_PEOPLE) {
        this.capped = true;
        return undefined;
      }
      line = { name: null, role: null, presentOnly: false, notRecorded: false, cannotRecord: false, listedAt: now, leftAt: null, confirmedAt: null };
      this.lines.set(id, line);
    }
    // The page can list a connection before the room has said everything
    // about it, so a later look fills in what an earlier one lacked. What a
    // line already says is never changed back.
    if (peer.notRecorded === true) line.notRecorded = true;
    if (peer.companion === true) line.presentOnly = true;
    if (peer.cannotRecord === true) line.cannotRecord = true;
    if (line.role === null && isRole(peer.role)) line.role = peer.role;
    if (line.name === null && typeof peer.name === 'string') {
      // Cut before it is cleaned, so a long name costs nothing to clean.
      line.name = sanitizeText(peer.name.slice(0, 200)).trim() || null;
    }
    return line;
  }
}

/**
 * The guests a crash copy shows were recording: one for each camera file
 * whose note carries a channel key, which a note gets only when a guest's
 * recording channel was bound to that file.
 */
export function peopleFromNotes(files: readonly JournalFileNote[]): CrashCopyPerson[] {
  return files
    .filter((f) => f.kind === 'camera' && f.key !== undefined)
    .slice(0, MAX_NOTICE_PEOPLE)
    .map((f) => ({ name: sanitizeText((f.who ?? '').slice(0, 200)).trim() || null, file: f.file }));
}

/** The section for a take rebuilt from its crash copy, which keeps no record of who was told. */
export function crashCopyNotice(files: readonly JournalFileNote[]): NoticeRecord {
  return { note: CRASH_COPY_NOTE, people: [], fromCrashCopy: peopleFromNotes(files) };
}

import type { BackupTransfer } from '@/hooks/backup-return';
import { parseBackupName } from './backup-recorder';
import { firstName, shortNames } from './problem';
import { whoOf, type SummaryFile, type SyncReportData } from './sync-report';

export type TakeVerdict = 'checked' | 'saved' | 'attention' | 'failed';
/** What a take came to. `trouble`: the incomplete files, then one with `kind: null` for each thing that is missing and has no file. */
export interface TakeCheck { files: number; verdict: TakeVerdict; trouble: { who: string | null; own: boolean; kind: SummaryFile['kind'] | null; endedEarly: boolean }[] }
export interface TakeEntry extends TakeCheck {
  take: number;
  startedAt: number;
  durationMs: number;
  discarded: boolean;
  folder?: string;
  /** Of a failed save: what of the guests is missing also once the crash copy is saved. */
  stillMissing?: TakeCheck['trouble'];
}

/** Whose file it is. A guest without a name, or with one that shows nothing, has no `who` and is not `own`. */
export function ownerOf(data: SyncReportData, f: SummaryFile): { who: string | null; own: boolean; endedEarly: boolean } {
  const guest = data.guests?.find((g) => g.file === f.name || g.wavFile === f.name);
  // A shared screen is told by its file, which starts with the role: the host's has their name as its participant too.
  const hostScreen = f.kind === 'screen' && f.name.startsWith('host');
  const who = hostScreen ? null : whoOf(f.participant, '') || null;
  return {
    who,
    own: hostScreen || (!guest && !who && f.kind !== 'call' && f.kind !== 'screen'),
    endedEarly: guest?.endedEarly ?? false,
  };
}

export function takeCheck(data: SyncReportData, diskFull: boolean): TakeCheck {
  const { fileList, lost } = data;
  const trouble: TakeCheck['trouble'] = [
    ...fileList.filter((f) => f.verdict?.status === 'incomplete').map((f) => ({ ...ownerOf(data, f), kind: f.kind })),
    ...lost.map(() => ({ who: null, own: false, kind: null, endedEarly: false })),
  ];
  const checked = fileList.every((f) => f.verdict?.status === 'complete');
  return { files: fileList.length, verdict: trouble.length > 0 || diskFull ? 'attention' : checked ? 'checked' : 'saved', trouble };
}

/** "Sam", "Sam and Ana", "Sam, Ana and Bo". */
export const andList = (names: readonly string[]): string => new Intl.ListFormat('en-GB').format(names);

/** The clock of the person who made a backup may be this far off. */
const CLOCK_SPARE_MS = 5000;

/**
 * The take a returned backup belongs to, by the start time in its name. That time is by the clock of whoever made it, so
 * null when no take fits, or more than one.
 */
export function takeOf<T extends { startedAt: number; durationMs: number }>(backupId: string, takes: readonly T[]): T | null {
  const backup = parseBackupName(backupId);
  if (!backup || backup.solo) return null;
  const at = backup.startedMs;
  const fits = takes.filter((t) => at >= t.startedAt - CLOCK_SPARE_MS && at <= t.startedAt + t.durationMs + CLOCK_SPARE_MS);
  return fits.length === 1 ? fits[0]! : null;
}

const COPY_KIND: Partial<Record<SummaryFile['kind'], BackupTransfer['kind']>> = {
  video: 'camera',
  'audio-only': 'camera',
  audio: 'audio',
  screen: 'screen',
};

/**
 * Whose saved copies stand in for every file that is wrong with this take; none when one of them has no copy. Of two
 * screens of one person nothing here says which copy is the cut one's, so all copies of that kind have to be saved. The
 * sharer's own browser knows: it marks the one that arrived whole `delivered`, and their lobby does not offer it.
 * shortcut: a whole screen whose mark never came, as when the tab closed at once, can be sent and count for the cut one;
 * keep the file's name in `trouble` and in the copy when that is seen.
 * shortcut: two people with the same full name count as one, match by person when `trouble` and the copies hold an id.
 */
export function copyAdded(t: TakeEntry, transfers: readonly BackupTransfer[], takes: readonly TakeEntry[]): string[] {
  // The later of two sends of one copy counts.
  const latest = [...new Map(transfers.map((c) => [c.id, c])).values()];
  const copies = latest.filter((c) => takeOf(c.id, takes)?.take === t.take);
  for (const f of t.trouble) {
    const theirs = copies.filter((c) => f.who !== null && f.kind !== null && c.from === f.who && c.kind === COPY_KIND[f.kind]);
    if (!theirs[0] || theirs.some((c) => c.status !== 'saved')) return [];
    // A copy stands in for one file.
    copies.splice(copies.indexOf(theirs[0]), 1);
  }
  return [...new Set(t.trouble.flatMap((f) => f.who ?? []))];
}

export const KIND: Record<SummaryFile['kind'], string> = {
  video: 'video',
  'audio-only': 'audio',
  audio: 'studio audio',
  screen: 'screen',
  call: 'call audio copy',
};

/** The status line, the title of the Take panel and the row in its list of takes. `added`: whose copies came later. */
export function takeWords(t: TakeCheck & { take: number }, added: readonly string[]): { line: string; title: string; row: string } {
  if (added.length > 0) {
    // The file that a copy stands in for stays cut, so the panel goes on saying it.
    const { title, row } = takeWords(t, []);
    const names = shortNames(added).map((name) => `${name}’s`);
    const copy = `${andList(names)} ${names.length > 1 ? 'copies' : 'copy'} added`;
    return { line: `Take ${t.take} saved · ${copy}`, title: `${title} · ${copy}`, row: `${row} · ${copy}` };
  }
  const saved = `Take ${t.take} saved`;
  const line = `Take ${t.take} needs attention`;
  if (t.verdict === 'checked') return { line: saved, title: `${saved} · every file checked`, row: 'checked' };
  if (t.verdict === 'saved') return { line: saved, title: saved, row: 'saved' };
  if (t.verdict === 'failed') return { line, title: `Take ${t.take} didn’t finish saving`, row: 'didn’t finish saving' };

  const files = t.trouble.filter((f) => f.kind);
  const [one] = files;
  if (!one) return { line, title: `${saved} · something is missing`, row: 'something is missing' };
  // Two files of guests without a name can be two people's.
  const together = files.length === 1 || ((one.own || one.who) && files.every((f) => f.own === one.own && f.who === one.who));
  const whose = one.own ? 'your own' : one.who ? `${one.who}’s` : 'a guest’s';
  // The copy of the live call is not that guest's recording.
  const what = files.every((f) => f.kind === 'call') ? KIND.call : 'recording';
  const early = files.every((f) => f.endedEarly);
  const owner = one.own ? 'Your' : one.who ? `${firstName(one.who)}’s` : 'A guest’s';
  return {
    line,
    title: `${saved} · ${together ? `${whose} ${what} ${early ? 'stopped early' : 'is incomplete'}` : `${files.length} files are incomplete`}`,
    row: files.length > 1 ? `${files.length} files need attention` : `${owner} ${KIND[one.kind!]} ${one.endedEarly ? 'cut short' : 'incomplete'}`,
  };
}

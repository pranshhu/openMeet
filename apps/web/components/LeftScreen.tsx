'use client';

import type { ReactNode } from 'react';
import { FileLinks, tabFiles } from './RoomView';
import { StatusScreen } from './StatusScreen';
import { Named, TakeIcon } from './TakePanel';
import { Button } from './ui/Button';
import { latestBackupStatuses, type BackupTransfer } from '@/hooks/backup-return';
import { isBackupSaved, reachedHost, type RoomState } from '@/hooks/useRoom';
import { formatBytes, formatTimecode } from '@/lib/sync-report';
import { firstName } from '@/lib/problem';
import { copyAdded, KIND, takeWords, type TakeEntry } from '@/lib/take-words';

export type LeftView = 'host-saved' | 'host-risk' | 'host-tab-only' | 'guest-reached' | 'guest-unsent' | 'plain';

/** A take that failed, or that lacks something which no guest has sent since. */
const inTrouble = (t: TakeEntry, transfers: readonly BackupTransfer[], takes: readonly TakeEntry[]) =>
  t.verdict === 'failed' || (t.verdict === 'attention' && copyAdded(t, transfers, takes).length === 0);

/** Which screen somebody who left the call gets: the first that fits. */
export function leftView(
  s: Pick<RoomState, 'role' | 'companion' | 'heldInTab' | 'backupUnsent' | 'backupTransfers' | 'takes' | 'recordedHere'>
): LeftView {
  if (s.role === 'host') {
    if (s.takes.some((t) => !t.discarded && inTrouble(t, s.backupTransfers, s.takes))) return 'host-risk';
    if (s.heldInTab) return 'host-tab-only';
    return s.takes.some((t) => t.verdict !== 'failed') ? 'host-saved' : 'plain';
  }
  if (!reachedHost(s)) return 'guest-unsent';
  return s.recordedHere ? 'guest-reached' : 'plain';
}

/** The files of an earlier take that no lobby lists: a reload drops them. */
const onlyInTab = (t: TakeEntry, s: RoomState) =>
  s.earlierTakeBackups.filter((f) => f.tabOnly && f.startedAtMs === t.startedAt);

/**
 * Where the browser's copy of the host's own part is, when that part or the whole take did not finish saving: `here`,
 * among the links to the last take, `tab` for an earlier one that is nowhere but in this tab, or in the `lobby`. A full
 * disk without a named file counts too: a report made without checking the files names none.
 */
function ownCopy(t: TakeEntry, s: RoomState): 'here' | 'tab' | 'lobby' | null {
  const own = t.trouble.filter((f) => f.own);
  const whole = t.verdict === 'failed' || (!t.trouble.some((f) => f.kind) && s.diskFullTakes.includes(t.take));
  if (!whole && own.length === 0) return null;
  const camera = Boolean(s.backupBlobUrl || s.wavBackupBlobUrl);
  const screens = s.lastTakeBackups.some((f) => f.kind === 'screen');
  const held = whole ? camera || screens : own.some((f) => (f.kind === 'screen' ? screens : camera));
  if (held && t === s.takes.at(-1)) return 'here';
  return onlyInTab(t, s).length > 0 ? 'tab' : 'lobby';
}

const ONLY_IN_TAB = 'Your recording is only in this tab. Download it before you close it.';

const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? '' : 's'}`;
const sized = (label: string, bytes: number | null) => (bytes === null ? label : `${label} (${formatBytes(bytes)})`);
const folderOf = (t: TakeEntry) => t.folder ?? 'the folder you chose';
const foldersOf = (takes: readonly TakeEntry[]) => [...new Set(takes.map(folderOf))];

function Folder({ name }: { name: string }): ReactNode {
  return <bdi className="font-mono text-fg">{name}</bdi>;
}

/** "Podcast", "Podcast and Show". */
function Folders({ of }: { of: readonly TakeEntry[] }): ReactNode {
  return new Intl.ListFormat('en-GB')
    .formatToParts(foldersOf(of))
    .map((part, i) => (part.type === 'element' ? <Folder key={i} name={part.value} /> : part.value));
}

/** What is wrong with one take, and what the host can do about it. */
function Trouble({ t, state }: { t: TakeEntry; state: RoomState }): ReactNode {
  const full = state.diskFullTakes.includes(t.take);
  const end = full ? ': your disk ran out of space. ' : '. ';
  const all = t.trouble.filter((f) => f.kind);
  const files = all.filter((f, i) => all.findIndex((g) => g.who === f.who && g.own === f.own && g.kind === f.kind) === i);
  // The copy of the live call was made on this computer: its guest has no more of it.
  const sent = t.trouble.filter((f) => !f.own && f.kind && f.kind !== 'call');
  // Nor is one asked whose copies have all come.
  const owing = sent.filter(
    (f) => copyAdded({ ...t, trouble: sent.filter((g) => g.who === f.who) }, state.backupTransfers, state.takes).length === 0
  );
  const guests = [...new Set(owing.map((f) => f.who && firstName(f.who)))];
  const copy = ownCopy(t, state);
  return (
    <>
      <p>
        {t.verdict === 'failed'
          ? `Take ${t.take} didn’t finish saving${end}`
          : files.map((f) => (
              <span key={`${f.own} ${f.who} ${f.kind}`}>
                {f.own ? (
                  'Your own'
                ) : f.who ? (
                  <>
                    <bdi>{firstName(f.who)}</bdi>’s
                  </>
                ) : (
                  'A guest’s'
                )}{' '}
                {KIND[f.kind!]} for Take {t.take}{' '}
                {f.own ? 'didn’t finish saving' : f.endedEarly ? 'was cut short' : 'is incomplete'}
                {end}
              </span>
            ))}
        {t.verdict !== 'failed' && (all.length === 0 || all.length < t.trouble.length) &&
          `Something is missing from Take ${t.take}${end}`}
      </p>
      {guests.length > 0 && (
        <p>
          {guests.map((who) => (
            <span key={who}>{who ? <bdi>{who}</bdi> : 'The guest'}’s browser may have the rest. </span>
          ))}
          Rejoin to receive it.
        </p>
      )}
      {copy && (
        <p>
          {copy === 'lobby'
            ? 'Rejoin: the lobby lists this browser’s safety copies.'
            : copy === 'tab'
              ? ONLY_IN_TAB
              : full
                ? 'Free up some space, then download this browser’s safety copy.'
                : 'Download this browser’s safety copy.'}
        </p>
      )}
    </>
  );
}

function Takes({ state: { takes, backupTransfers } }: { state: RoomState }): ReactNode {
  return (
    <section className="mb-3 w-full rounded-xl border border-hairline bg-surface p-4 text-left text-sm/5 text-fg-2">
      <h2 className="text-xs/4 font-medium">Takes this session</h2>
      <ul className="mt-2 flex flex-col gap-2">
        {takes.map((t) => (
          <li key={`${t.take} ${t.startedAt}`} className="flex items-center gap-2">
            <TakeIcon bad={inTrouble(t, backupTransfers, takes)} size={20} />
            <span className="min-w-0 wrap-anywhere">
              <span className={t.discarded ? 'line-through' : ''}>
                <span className="font-semibold text-fg">Take {t.take}</span>{' '}
                <span className="font-mono">{formatTimecode(t.durationMs)}</span>{' '}
                {t.verdict === 'checked' ? (
                  'every file checked'
                ) : (
                  <Named
                    text={takeWords(t, copyAdded(t, backupTransfers, takes)).row}
                    who={t.trouble[0]?.who && firstName(t.trouble[0].who)}
                  />
                )}
              </span>
              {t.discarded && ' discarded'}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The page after Leave: what became of the recording, what is still missing, and the files only this tab holds. */
export function LeftScreen({
  slug,
  state,
  hostName,
  onDownload,
}: {
  slug: string;
  state: RoomState;
  hostName: string | null;
  onDownload: (url: string) => void;
}): ReactNode {
  const { takes, backupBlobUrl, wavBackupBlobUrl, sidecarFiles, recordingReason } = state;
  const view = leftView(state);
  const kept = takes.filter((t) => t.verdict !== 'failed');
  const troubled = takes.filter((t) => !t.discarded && inTrouble(t, state.backupTransfers, takes));

  const held = tabFiles(slug, state, 'left');
  const files = held.files.map((f) =>
    f.url === backupBlobUrl
      ? { ...f, label: sized('Download recording', state.backupBytes) }
      : f.url === wavBackupBlobUrl
        ? { ...f, label: sized('Download studio audio', state.wavBackupBytes) }
        : f
  );
  const tabOnly = state.heldInTab || held.anyTabOnly;
  const sidecars = files.filter((f) => f.url === state.syncReportUrl || f.url === state.chaptersUrl);
  const ofLast = files.filter((f) => f.url === backupBlobUrl || f.url === wavBackupBlobUrl);

  // A guest: the files here of what the host lacks. A copy of what did arrive is the wrong one to point to.
  const latest = latestBackupStatuses(state.backupTransfers);
  const own = [...state.lastTakeBackups, ...state.earlierTakeBackups];
  const withHost = own.filter((f) => !f.notArrived || isBackupSaved(f, latest));
  const missing = files.filter((f) => !sidecars.includes(f) && !withHost.some((w) => w.url === f.url));
  const missingInTab = state.heldInTab || own.some((f) => f.tabOnly && missing.some((m) => m.url === f.url));
  // An older copy that was to be sent from this browser, and is none of the files here.
  const oldUnsent = [...latest].some(([id, status]) => status !== 'saved' && !own.some((f) => f.transferId === id));

  // A host: the files of the earlier takes that a reload would drop, before those of the last take.
  const alone = troubled.filter((t) => ownCopy(t, state) === 'tab').flatMap((t) => onlyInTab(t, state));
  const lastIsNeeded = view === 'host-tab-only' || troubled.some((t) => ownCopy(t, state) === 'here');
  const buttons =
    view === 'guest-unsent'
      ? missing
      : [...files.filter((f) => alone.some((a) => a.url === f.url)), ...(lastIsNeeded ? ofLast : [])];
  const asButtons = lastIsNeeded || buttons.length > 0;
  const links = files.filter((f) => !buttons.includes(f));
  // The other screens say it of all their files, or have these in the folder too.
  const onlyHere = view === 'host-risk' && !sidecarFiles ? sidecars : [];
  const others = links.filter((f) => !onlyHere.includes(f));
  const linkRows = links.length > 0 && (
    <div>
      {onlyHere.length > 0 && (
        <>
          <p className="text-sm/5 text-fg-2">They exist only here.</p>
          <FileLinks files={onlyHere} onDownload={onDownload} />
        </>
      )}
      {others.length > 0 && <FileLinks files={others} onDownload={onDownload} />}
    </div>
  );

  const theHost = hostName ? <bdi>{hostName}</bdi> : 'the host';
  // The name ends the heading, so text that runs the other way has nothing behind it to turn.
  const nameLast = hostName ?? 'the host';
  // The room refuses this tab until the call has ended.
  const removed = recordingReason === 'removed';

  let title: string;
  let words: ReactNode;
  let note: ReactNode = null;
  switch (view) {
    case 'host-saved':
      title = kept.length === 1 ? 'Your recording is saved' : 'Your recordings are saved';
      words = (
        <>
          <p>
            {foldersOf(kept).map((folder) => {
              const here = kept.filter((t) => folderOf(t) === folder);
              return (
                <span key={folder}>
                  {here.length === 1 ? 'It’s' : 'They’re'} in <Folder name={folder} />: {count(here.length, 'take')},{' '}
                  {count(here.reduce((sum, t) => sum + t.files, 0), 'file')}.{' '}
                </span>
              );
            })}
          </p>
          <p>No recording was uploaded.</p>
        </>
      );
      note = `Give ${foldersOf(kept).length > 1 ? 'these folders' : 'this folder'} to your editor. You can close this tab.`;
      break;
    case 'host-risk': {
      const [first] = troubled;
      const oneFile = troubled.length === 1 && first?.trouble.length === 1 && first.trouble[0]?.kind;
      title = oneFile
        ? 'One file needs your attention'
        : troubled.length === 1
          ? `Take ${first?.take} needs your attention`
          : `${troubled.length} takes need your attention`;
      const good = kept.filter((t) => !troubled.includes(t));
      words = (
        <div className="flex flex-col gap-3">
          {troubled.map((t) => (
            <Trouble key={`${t.take} ${t.startedAt}`} t={t} state={state} />
          ))}
          {troubled.some((t) => t.verdict === 'failed')
            ? good.length > 0 && (
                <p>
                  Your other takes are in <Folders of={good} />.
                </p>
              )
            : onlyHere.length === 0 &&
              troubled.some((t) => t.trouble.some((f) => f.kind)) && (
                <p>
                  Everything else is in <Folders of={kept} />.
                </p>
              )}
        </div>
      );
      break;
    }
    case 'host-tab-only':
      title = 'Download your files before you close this tab';
      words = sidecarFiles ? 'Some of these files may exist only in this tab.' : 'They exist only here.';
      break;
    case 'guest-reached':
      title = `Your recording reached ${nameLast}`;
      words = (
        <>
          <p>Everything you recorded reached {theHost}’s computer.</p>
          <p>You can close this tab.</p>
        </>
      );
      note = files.length > 0 && (
        <>
          {tabOnly ? 'A safety copy is in this tab until you close it.' : 'A safety copy stays in this browser.'} You need
          it only if {theHost} asks.
        </>
      );
      break;
    case 'guest-unsent':
      title = `Part of your recording may not have reached ${nameLast}`;
      if (missing.length > 0) {
        words = missingInTab
          ? ONLY_IN_TAB
          : `Your recording is in this browser. Download it now${removed ? '.' : ', or send it next time you open the room.'}`;
      } else if (oldUnsent) {
        words = `Your recording is in this browser. ${removed ? 'This tab can’t rejoin until the call has ended.' : 'Send it next time you open the room.'}`;
      } else {
        // What is missing left nothing in this browser, and the files here are not it.
        words = files.length === 0 && 'You can close this tab.';
      }
      break;
    default:
      title = 'You left the call';
      words =
        state.role === 'producer'
          ? 'Your camera and voice weren’t recorded.'
          : state.companion
            ? 'You can close this tab.'
            : 'Your camera and microphone are off. You can close this tab.';
  }

  // Nothing that leaves the page leads while a download does, or while a file is only here.
  const lead = buttons.length > 0 || state.heldInTab ? 'ghost' : 'primary';
  const isHost = state.role === 'host';
  const rejoin = (
    <Button key="rejoin" kind={isHost ? lead : 'ghost'} size="lg" onClick={() => window.location.reload()}>
      Rejoin
    </Button>
  );
  const home = (
    <Button key="home" kind={isHost ? 'ghost' : lead} size="lg" href="/">
      Back to home
    </Button>
  );
  return (
    <StatusScreen
      title={title}
      tone={
        view === 'plain'
          ? undefined
          : view === 'host-risk'
            ? 'rec'
            : view === 'host-saved' || view === 'guest-reached'
              ? 'ok'
              : 'warn'
      }
      note={
        (note || (!asButtons && linkRows)) && (
          <>
            {note && <p>{note}</p>}
            {!asButtons && linkRows}
          </>
        )
      }
      actions={
        <>
          {(view === 'host-saved' || view === 'host-risk') && <Takes state={state} />}
          {buttons.map((f, i) => (
            <Button
              key={f.url}
              kind={i === 0 ? 'primary' : 'secondary'}
              size="lg"
              icon="download"
              block
              href={f.url}
              download={f.name}
              onClick={() => onDownload(f.url)}
            >
              {/* The size makes the words longer than a phone with large text is wide. */}
              <span className="whitespace-normal">{f.label}</span>
            </Button>
          ))}
          {asButtons && linkRows}
          <div className="flex flex-wrap justify-center gap-2">{isHost ? [rejoin, home] : [home, !removed && rejoin]}</div>
        </>
      }
    >
      <div className="wrap-anywhere">{words}</div>
    </StatusScreen>
  );
}

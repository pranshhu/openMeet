'use client';

import { useRef, type ReactNode } from 'react';
import { Icon } from './Icon';
import type { DownloadLink } from './guest-backup-links';
import { Button } from './ui/Button';
import { Callout } from './ui/Callout';
import { Chip } from './ui/Chip';
import { Disclosure } from './ui/Disclosure';
import type { BackupTransfer } from '@/hooks/backup-return';
import { useCopy } from '@/hooks/use-copy';
import type { RoomState } from '@/hooks/useRoom';
import { hostMessage } from '@/lib/host-message';
import { formatBytes, formatTimecode, type SummaryFile, type SyncReportData } from '@/lib/sync-report';
import { firstName } from '@/lib/problem';
import { copyAdded, ownerOf, takeCheck, takeWords, type TakeEntry } from '@/lib/take-words';

const KIND: Record<SummaryFile['kind'], string> = {
  video: 'Video',
  'audio-only': 'Audio only, no camera',
  audio: 'Studio audio',
  screen: 'Screen',
  call: 'Call audio copy, lower quality',
};
const VERDICT_TONE = { complete: 'text-ok', unverified: 'text-warn', incomplete: 'text-rec' } as const;
const COPY_FAILED = 'Couldn’t copy. Select the command and copy it yourself.';
/** 33 ms: one frame at 30 fps, which nobody sees or hears. */
const ONE_FRAME_MS = 33;

/** `takeWords`' text with the name in it kept apart, as a name can hold text that runs the other way. */
export function Named({ text, who }: { text: string; who: string | null | undefined }): ReactNode {
  const at = who ? text.indexOf(`${who}’s`) : -1;
  if (!who || at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <bdi>{who}</bdi>
      {text.slice(at + who.length)}
    </>
  );
}

export function TakeIcon({ bad, size }: { bad: boolean; size: 20 | 24 }): ReactNode {
  return <Icon name={bad ? 'error' : 'check_circle'} size={size} className={`shrink-0 ${bad ? 'text-rec' : 'text-ok'}`} />;
}

/** One ffmpeg command and its copy button: a component, because each row keeps its own copy state and a hook cannot run in `.map`. */
function CommandRow({ label, cmd }: { label: string; cmd: string }) {
  const { state, copy } = useCopy({ say: { copied: 'Copied', failed: COPY_FAILED } });
  const code = useRef<HTMLElement>(null);
  // The command is on screen already: when the browser would not copy it, select it for Ctrl+C.
  const press = async () => {
    if (!(await copy(cmd)) && code.current) getSelection()?.selectAllChildren(code.current);
  };
  return (
    <li>
      <div className="mb-1 break-words text-xs/4 text-fg-2">{label}</div>
      <div className="flex items-start gap-2 rounded-lg bg-control p-2">
        <code ref={code} className="min-w-0 flex-1 overflow-x-auto whitespace-pre text-xs/4 text-fg">
          {cmd}
        </code>
        <button
          onClick={press}
          className="shrink-0 rounded-lg p-3.5 text-fg-2 hover:bg-hover hover:text-fg sm:p-1"
          aria-label={`Copy: ${label}`}
        >
          <Icon name={state === 'copied' ? 'check' : 'copy'} size={16} />
        </button>
      </div>
      {state === 'failed' && <p className="mt-1 text-xs/4 text-fg-2">{COPY_FAILED}</p>}
    </li>
  );
}

function FileRow({ data, file, localName, chip }: { data: SyncReportData; file: SummaryFile; localName: string; chip?: boolean }) {
  const { who, own, endedEarly } = ownerOf(data, file);
  return (
    <li className="flex flex-col gap-1 border-b border-hairline py-2 text-xs/4 text-fg-2 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 wrap-anywhere">
          <bdi>{who ?? (own ? localName || 'You' : 'Guest')}</bdi> · {KIND[file.kind]}
        </span>
        {chip ? (
          <Chip kind="cut">{endedEarly ? 'Cut short' : 'Incomplete'}</Chip>
        ) : (
          file.bytes !== undefined && <span className="shrink-0 font-mono">{formatBytes(file.bytes)}</span>
        )}
      </div>
      <code className="wrap-anywhere text-fg">{file.name}</code>
      {chip && file.bytes !== undefined && <span className="font-mono">{formatBytes(file.bytes)}</span>}
      {file.detail && <span className="wrap-anywhere">{file.detail}</span>}
      {file.verdict && <span className={`wrap-anywhere ${VERDICT_TONE[file.verdict.status]}`}>{file.verdict.text}</span>}
    </li>
  );
}

/** What the host can ask of a guest (`null`: one without a name) whose recording did not all arrive. */
function RestBox({ who, folder, roomLink }: { who: string | null; folder: string; roomLink: string }) {
  const { state, copy } = useCopy();
  const name = who && firstName(who);
  const whose = name ? <bdi>{name}</bdi> : 'the guest';
  return (
    <Callout
      kind="warn"
      title={<span className="wrap-anywhere">{name ? whose : 'The guest'}’s browser may have the rest.</span>}
      actions={
        <Button onClick={() => void copy(hostMessage('cut', name ?? '', roomLink))}>
          {state === 'copied' ? (
            'Copied'
          ) : state === 'failed' ? (
            'Couldn’t copy'
          ) : (
            <span className="whitespace-normal wrap-anywhere">Copy a message for {whose}</span>
          )}
        </Button>
      }
    >
      <span className="wrap-anywhere">
        If {whose} sends it, it’s checked and saved in <bdi>{folder}</bdi>.
      </span>
    </Callout>
  );
}

/**
 * What the last take came to, whose file is not whole and what to do about it, then what an editor needs. The host's
 * tab in the drawer once a take is saved.
 */
export function TakePanel({
  summary,
  takes,
  localName,
  roomLink,
  transfers,
  sidecarFiles,
  downloads,
  onNewTake,
  blockedBy,
  onDiscardTake,
  onDone,
}: {
  summary: SyncReportData;
  takes: readonly TakeEntry[];
  localName: string;
  roomLink: string;
  transfers: readonly BackupTransfer[];
  sidecarFiles: RoomState['sidecarFiles'];
  downloads: { sync: DownloadLink | null; chapters: DownloadLink | null; copies: readonly DownloadLink[] };
  onNewTake: () => void;
  /** The id of the text that says why no take can start now. */
  blockedBy?: string | undefined;
  onDiscardTake: (take: number) => void;
  onDone: () => void;
}): ReactNode {
  const { fileList, lost, integrity, markers, commands } = summary;
  const last = takes.at(-1);
  const entry = last ?? { take: 1, ...takeCheck(summary, false) };
  const attention = entry.verdict === 'attention';
  const folder = last?.folder ?? 'the folder you chose';

  const troubled = fileList.filter((f) => f.verdict?.status === 'incomplete');
  const others = fileList.filter((f) => f.verdict?.status !== 'incomplete');
  // The copy of the live call was made on this computer: its guest has no more of it.
  const sent = troubled.filter((f) => f.kind !== 'call');
  const guests = [...new Set(sent.map((f) => ownerOf(summary, f)).filter((o) => !o.own).map((o) => o.who))];
  const added = last ? copyAdded(last, transfers, takes) : [];
  const sending = (who: string | null) =>
    transfers.some(
      (t) => t.kind !== 'file' && (t.status === 'offered' || t.status === 'active') && t.from === (who ?? 'Guest')
    );

  const said = new Set(troubled.map((f) => f.verdict?.text));
  const missing = lost.filter((line) => !said.has(line));
  // The report's own line sums the files up and repeats what is missing: of it, only what nothing above says.
  const rollUp = troubled.length > 0 ? '' : lost.reduce((text, line) => text.replace(line, ''), integrity.text).trim();
  const warnings = summary.warnings
    .map((w) => (w === integrity.text ? rollUp : w))
    .filter((w) => w && !said.has(w) && !lost.includes(w));

  const together =
    fileList.every((f) => f.kind !== 'screen' && f.kind !== 'call' && !f.detail?.startsWith('continues from')) &&
    (summary.guests ?? []).every((g) => g.offsetMs !== null && Math.abs(g.offsetMs) <= ONE_FRAME_MS);
  const markerCount = `${markers.length} ${markers.length === 1 ? 'marker' : 'markers'}`;
  const label = 'text-xs/4 font-medium text-fg-2';
  const fileRows = (files: readonly SummaryFile[], chip?: boolean) => (
    <ul>
      {files.map((f) => (
        <FileRow key={f.name} data={summary} file={f} localName={localName} chip={chip ?? false} />
      ))}
    </ul>
  );

  return (
    <div className="flex flex-col gap-4 text-left text-sm/5 text-fg max-sm:[&_a]:min-h-11 max-sm:[&_button]:min-h-11">
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <TakeIcon bad={attention} size={24} />
          <h2 className="min-w-0 text-base/6 font-semibold wrap-anywhere">
            <Named text={takeWords(entry, added).title} who={entry.trouble[0]?.who} />
          </h2>
        </div>
        <p className="rounded-lg border border-hairline bg-control px-3 py-2 font-mono text-xs/5 wrap-anywhere">{folder}</p>
      </div>

      {troubled.length > 0 && fileRows(troubled, true)}
      {missing.map((line) => (
        <p key={line} className="wrap-anywhere">
          {line}
        </p>
      ))}
      {guests
        .filter((who) => !sending(who) && !(who && added.includes(who)))
        .map((who) => (
          <RestBox key={who ?? ''} who={who} folder={folder} roomLink={roomLink} />
        ))}

      <div className="flex flex-wrap gap-2">
        <Button
          kind={attention ? 'secondary' : 'primary'}
          onClick={onNewTake}
          disabled={blockedBy !== undefined}
          aria-describedby={blockedBy}
        >
          Record another take
        </Button>
        <Button kind={attention ? 'ghost' : 'secondary'} onClick={onDone}>
          Done
        </Button>
      </div>

      {!sidecarFiles && (
        <div className="flex flex-col gap-2">
          <Callout
            kind="warn"
            title={`${downloads.chapters ? 'sync.json and the chapters exist' : 'sync.json exists'} only in this tab — download ${
              downloads.chapters ? 'them' : 'it'
            } before you close the tab or record again.`}
          />
          {/* Under the box, not in it: beside its icon a file's name has no space on a phone with large text. */}
          <div className="flex flex-wrap gap-2">
            {[downloads.sync, downloads.chapters].map(
              (d) =>
                d && (
                  <Button key={d.name} kind="secondary" href={d.url} download={d.name}>
                    {d.label}
                  </Button>
                )
            )}
          </div>
        </div>
      )}

      {downloads.copies.length > 0 && (
        <section>
          <h3 className={label}>Safety copies</h3>
          <ul className="mt-1">
            {downloads.copies.map((d) => (
              <li key={d.url}>
                <Button kind="link" href={d.url} download={d.name}>
                  <span className="whitespace-normal">{d.label}</span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {warnings.length > 0 && (
        <ul className="flex flex-col gap-1 text-warn">
          {warnings.map((w) => (
            <li key={w} className="wrap-anywhere">
              {w}
            </li>
          ))}
        </ul>
      )}

      <div>
        {others.length > 0 && (
          <Disclosure
            flat
            title={
              troubled.length === 0
                ? `Files (${others.length})`
                : `${others.length} other ${others.length === 1 ? 'file' : 'files'}${
                    others.every((f) => f.verdict?.status === 'complete') ? ' checked' : ''
                  }`
            }
          >
            {fileRows(others)}
          </Disclosure>
        )}
        <Disclosure flat title="For your editor">
          <div>
            <h3 className={label}>Alignment</h3>
            {/* One line per guest, then the note on aligned copies when there are any. */}
            <p className="whitespace-pre-line wrap-anywhere">
              {together ? 'All tracks start within one frame.' : summary.alignment}
            </p>
          </div>
          {markers.length > 0 && (
            <div>
              <h3 className={label}>Chapters</h3>
              <p className="wrap-anywhere">
                {sidecarFiles?.chapters ? (
                  <>
                    {markerCount} in <code className="text-xs/4">{sidecarFiles.chapters}</code>
                  </>
                ) : (
                  markerCount
                )}
              </p>
              <ul className="mt-1 text-fg-2">
                {markers.map((m, i) => (
                  <li key={`${m.at}-${i}`} className="wrap-anywhere">
                    <span className="font-mono">{m.at}</span> {m.label || 'Marker'} — <bdi>{m.name || m.from}</bdi>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h3 className={label}>Sync file</h3>
            <p className="wrap-anywhere">
              {sidecarFiles ? (
                <>
                  <code className="text-xs/4">{sidecarFiles.sync}</code> saved
                </>
              ) : (
                'sync.json not saved'
              )}
            </p>
          </div>
          {commands.length > 0 && (
            <Disclosure flat title="Commands for ffmpeg">
              <ul className="flex flex-col gap-3">
                {commands.map((c) => (
                  <CommandRow key={c.label} label={c.label} cmd={c.cmd} />
                ))}
              </ul>
            </Disclosure>
          )}
        </Disclosure>
      </div>

      {takes.length > 0 && (
        <section>
          <h3 className={label}>Takes this session</h3>
          <ul className="mt-1">
            {takes.map((t) => (
              // Only the words dim: fading the row took Keep, the one way to undo a discard, below readable contrast.
              <li key={t.take} className="flex flex-wrap items-center gap-x-2">
                <TakeIcon bad={t.verdict === 'attention' || t.verdict === 'failed'} size={20} />
                {/* The basis sends the button to the next line where both do not fit, and leaves the icon its 20 px and the gap. */}
                <span className={`min-w-0 grow basis-[min(10rem,100%-20px-0.5rem)] wrap-anywhere ${t.discarded ? 'text-fg-2 line-through' : ''}`}>
                  <span className="font-semibold">Take {t.take}</span>{' '}
                  <span className="font-mono text-fg-2">{formatTimecode(t.durationMs)}</span>{' '}
                  <Named text={takeWords(t, copyAdded(t, transfers, takes)).row} who={t.trouble[0]?.who && firstName(t.trouble[0].who)} />
                </span>
                <Button kind="ghost" size="sm" onClick={() => onDiscardTake(t.take)}>
                  {t.discarded ? 'Keep' : 'Mark discarded'}
                </Button>
              </li>
            ))}
          </ul>
          {/* Marking only: deleting someone's recording for them is not this app's call to make. */}
          <p className="mt-1 text-xs/4 text-fg-2">Marking is a note to yourself; the files are never deleted.</p>
        </section>
      )}
    </div>
  );
}

'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Role } from '@openmeet/protocol';
import type { BackupTransfer } from '@/hooks/backup-return';
import { parseBackupName } from '@/lib/backup-recorder';
import { shortNames } from '@/lib/problem';
import { formatBytes } from '@/lib/sync-report';
import { andList, takeOf, type TakeEntry } from '@/lib/take-words';
import { isolate } from './isolate';
import { Notice, type NoticeAction } from './ui/Notice';

/** Whose files came to nothing, for the host: `owner` starts a sentence about one person, `list` ends one about several, `them` is whom to ask again. */
export function sendersOf(row: BackupTransfer[]) {
  const names = shortNames([...new Set(row.map((t) => (t.from ?? '').trim()))]);
  const several = names.length > 1;
  return {
    several,
    names,
    owner: names[0] || 'A guest',
    list: new Intl.ListFormat('en-GB').format(names.map((name) => name || 'a guest')),
    them: (!several && names[0]) || 'them',
  };
}

const FOLDER_LETTERS = 20;

/** The button that saves an offer. A long folder name is cut on screen and said whole. */
export function saveTo(folderName: string | null, onClick: () => void): NoticeAction {
  const letters = Array.from(folderName ?? 'folder');
  const cut = letters.length > FOLDER_LETTERS && `Save to ${letters.slice(0, FOLDER_LETTERS).join('').trimEnd()}…`;
  const label = `Save to ${folderName ?? 'folder'}`;
  return { label: cut || label, name: cut ? label : undefined, onClick };
}

/** The button of a notice for a copy that this tab holds. */
export const downloadCopy = (
  copy: { url: string; name: string },
  onDownload: ((url: string) => void) | undefined
): NoticeAction => ({
  label: 'Download my copy',
  href: copy.url,
  download: copy.name,
  onClick: () => onDownload?.(copy.url),
});

/** The size-weighted whole percent of the bytes in a row that are moving. */
export function pctOf(row: BackupTransfer[]): number {
  const total = row.reduce((sum, t) => sum + t.size, 0);
  if (total <= 0) return 0;
  return Math.floor(row.reduce((sum, t) => sum + t.size * t.percent, 0) / total);
}

/** The percent of a row as it is drawn: a screen reader is not told every tick. */
export function pct(row: BackupTransfer[]): ReactNode {
  return (
    <span className="tabular-nums" aria-hidden="true">
      {pctOf(row)}%
    </span>
  );
}

/** Whose copies a row holds, and the number of the one take that they are all of. */
function copiesOf(row: BackupTransfer[], takes: readonly TakeEntry[]) {
  const people = [...new Set(row.map((t) => t.from))];
  const numbers = new Set(row.map((t) => takeOf(t.id, takes)?.take));
  const [take] = numbers;
  return {
    people,
    names: shortNames(people.map((name) => name ?? '')).map((name) => name || 'A guest'),
    take: people.length === 1 && numbers.size === 1 ? take : undefined,
  };
}

/**
 * What a returned backup is doing, inside the call. Its own component so the
 * rows stay out of the stage's body.
 */
export function BackupNotice(props: {
  role: Role | null;
  /** The host's first name, on everybody else's page. */
  hostName: string | null;
  transfers: BackupTransfer[];
  /** A take is recording or saving. */
  takeActive: boolean;
  /** A take of this visit did not all arrive, and its backup, or a shared screen's, was not offered to the host. */
  unsent: boolean;
  /** Guest: the backups that are not whole in browser storage, by id. */
  tabOnlyIds?: readonly string[] | undefined;
  /** The status bar shows no download links now: a take runs or is being saved. */
  downloadsHidden: boolean;
  /** Host: where a copy goes; null while no folder is chosen. */
  folderName: string | null;
  takes: readonly TakeEntry[];
  /** Guest: shows the download links of this tab's copies. */
  onDownload?: (() => void) | undefined;
  /** Guest: the file with this id, when this tab holds it, under the name its link in the bar has. */
  copyOf: (id: string) => { url: string; name: string } | null;
  onBackupDownloaded?: ((url: string) => void) | undefined;
  onAccept?: (() => void) | undefined;
  onDecline?: (() => void) | undefined;
  /** Guest: a line that said a copy is not with the host was sent away. */
  onAnswerDismissed?: (() => void) | undefined;
  /** The host gave up on a dead transfer: drop it so its name can come back. */
  onDismiss?: ((id: string) => void) | undefined;
  /** The host ends a running transfer, keeping the part that arrived. */
  onStop?: ((id: string) => void) | undefined;
  /** Drawn while there is nothing to say about a backup. */
  children?: ReactNode;
}): ReactNode {
  // The settled items the user sent away, kept as the objects themselves: a
  // backup that is sent again is a new object and shows again.
  const [dismissed, setDismissed] = useState<BackupTransfer[]>([]);
  // A file a participant picked to send has rows of its own (FileNotice):
  // every sentence here is about a backup.
  const backups = props.transfers.filter((t) => t.kind !== 'file');
  const items = backups.filter((t) => !dismissed.includes(t));
  const byStatus = (...statuses: BackupTransfer['status'][]) =>
    items.filter((t) => statuses.includes(t.status));
  const failed = byStatus('failed').filter((t) => !t.declined);
  const declined = byStatus('failed').filter((t) => t.declined);
  const offered = byStatus('offered');
  const moving = byStatus('active', 'stalled');
  const active = moving.filter((t) => t.status === 'active');
  const stalled = moving.filter((t) => t.status === 'stalled');
  const saved = byStatus('saved');

  // A verdict belongs to the moment it was given: a take that starts, or an
  // offer that arrives after it, begins a fresh page of notices. Transfers are
  // the engine's own objects, so an offer is told from the last by identity.
  const seenOffers = useRef<WeakSet<BackupTransfer> | null>(null);
  seenOffers.current ??= new WeakSet(offered);
  useEffect(() => {
    const fresh = offered.filter((t) => !seenOffers.current?.has(t));
    for (const t of fresh) seenOffers.current?.add(t);
    if (saved.length > 0 && (props.takeActive || fresh.length > 0)) setDismissed((d) => [...d, ...saved]);
  });

  // A row of dead transfers is the host giving up on them: the engine has to
  // hear it, so the sender's name is free again. Everything else is this screen.
  const dismiss = (row: BackupTransfer[], tellEngine: boolean) => {
    if (tellEngine) for (const t of row) props.onDismiss?.(t.id);
    setDismissed((d) => [...d, ...row]);
  };

  const dismissAnswer = (row: BackupTransfer[]) => {
    dismiss(row, false);
    props.onAnswerDismissed?.();
  };

  // A rejoin reloads the page, and the lobby then lists no whole copy of such a file.
  const onlyInTab = (row: BackupTransfer[]) => row.some((t) => props.tabOnlyIds?.includes(t.id));

  const rows: ReactNode[] = [];

  if (failed.length > 0 && props.role === 'host') {
    const { several, names, owner, list, them } = sendersOf(failed);
    const diskFull = failed.some((t) => t.diskFull);
    const lost = diskFull ? (several ? 'weren’t saved' : 'wasn’t saved') : 'didn’t arrive intact';
    rows.push(
      <Notice
        key="failed"
        kind="alert"
        title={isolate(several ? `Safety copies from ${list} ${lost}` : `${owner}’s safety copy ${lost}`, names)}
        text={isolate(
          `${diskFull ? 'Your disk is full. Free up space, then ask' : 'Ask'} ${them} to send it again.`,
          names
        )}
        actions={[{ label: 'Dismiss', onClick: () => dismiss(failed, true) }]}
      />
    );
  } else if (failed.length > 0) {
    // A rejoin reloads the page, and the lobby then lists no whole copy of such a file.
    const inTab = failed.find((t) => props.tabOnlyIds?.includes(t.id));
    const shown = inTab ?? failed.find((t) => props.copyOf(t.id));
    const copy = shown && !props.downloadsHidden ? props.copyOf(shown.id) : null;
    const dismissIt = { label: 'Dismiss', onClick: () => dismissAnswer(failed) };
    rows.push(
      <Notice
        key="failed"
        kind="alert"
        title={isolate(`Your safety copy wasn’t saved on ${props.hostName ?? 'the host'}’s computer`, [props.hostName])}
        text={
          !inTab
            ? 'It’s still on this device.'
            : props.downloadsHidden
              ? 'It exists only in this tab. Keep the tab open; you can download it after the take.'
              : 'It exists only in this tab. Download it before you close the tab.'
        }
        actions={copy ? [downloadCopy(copy, props.onBackupDownloaded), dismissIt] : [dismissIt]}
      />
    );
  }

  if (props.role === 'host') {
    if (offered.length > 0 && !props.takeActive) {
      // A mix keeps the usual sentence: it is the one that is true of a call's backups.
      const alone = offered.every((t) => parseBackupName(t.id)?.solo === true);
      const { people, names, take } = copiesOf(offered, props.takes);
      const several = people.length > 1;
      const what = alone
        ? several
          ? 'recordings made alone'
          : 'a recording made alone'
        : several
          ? 'safety copies'
          : `a safety copy${take ? ` of Take ${take}` : ''}`;
      rows.push(
        <Notice
          key="offered"
          kind="offer"
          avatar={several ? undefined : people[0]}
          title={`${andList(names)} ${several ? 'offer' : 'offers'} ${what} (${formatBytes(offered.reduce((sum, t) => sum + t.size, 0))})`}
          text={`It’s checked and saved in ${props.folderName ?? 'the folder you choose'}.`}
          actions={[
            saveTo(props.folderName, () => props.onAccept?.()),
            { label: 'Not now', onClick: () => props.onDecline?.() },
          ]}
        />
      );
    }

    if (active.length > 0) {
      const { several, names, list } = sendersOf(active);
      rows.push(
        <Notice
          key="moving"
          kind="toast"
          title={
            <>
              {isolate(`Receiving ${several ? `safety copies from ${list}` : `${list}’s safety copy`}: `, names)}
              {pct(active)}.{!several && ' Keep this tab open.'}
            </>
          }
          actions={[{ label: 'Stop', onClick: () => active.forEach((t) => props.onStop?.(t.id)) }]}
        />
      );
    }

    if (stalled.length > 0) {
      const { several, names, owner, list } = sendersOf(stalled);
      const back = names.length === 1 && names[0] ? `${names[0]} is back` : 'they are back';
      rows.push(
        <Notice
          key="stalled"
          kind="warn"
          title={
            <>
              {isolate(`${several ? `Safety copies from ${list}` : `${owner}’s safety copy`} stopped at `, names)}
              {pct(stalled)}
            </>
          }
          text={isolate(`${several ? 'They go' : 'It goes'} on when ${back}.`, names)}
          onDismiss={() => dismiss(stalled, true)}
        />
      );
    }

    if (saved.length > 0) {
      for (const folder of new Set(saved.map((t) => t.folderName))) {
        const group = saved.filter((t) => t.folderName === folder);
        const { names, take } = copiesOf(group, props.takes);
        const whose = andList(names.map((name) => `${name}’s`));
        rows.push(
          <Notice
            key={`saved-${folder ?? ''}`}
            kind="toast"
            tone="ok"
            title={isolate(`${whose} ${names.length > 1 ? 'safety copies' : take ? `copy of Take ${take}` : 'safety copy'} saved and checked.`, names)}
            text={`It’s in ${folder ?? 'your recording folder'}.`}
            onDismiss={() => dismiss(group, false)}
          />
        );
      }
    }
  } else {
    const host = props.hostName ?? 'the host';
    if (declined.length > 0) {
      const here = onlyInTab(declined);
      rows.push(
        <Notice
          key="declined"
          kind="toast"
          title={isolate(`${props.hostName ?? 'The host'} will take it later`, [props.hostName])}
          text={
            here
              ? 'It’s only in this tab. Download it before you close it.'
              : 'Your safety copy stays in this browser. To offer it again, open the room link and press Send to host.'
          }
          actions={
            here && props.onDownload && !props.downloadsHidden
              ? [{ label: 'Download my copy', onClick: props.onDownload }]
              : undefined
          }
          onDismiss={() => dismissAnswer(declined)}
        />
      );
    }

    if (active.length > 0 && props.takeActive) {
      rows.push(
        <Notice key="paused" kind="toast" title="Sending is paused while this take records." />
      );
    } else if (active.length > 0) {
      rows.push(
        <Notice
          key="sending"
          kind="toast"
          title={
            <>
              {isolate(`Sending your safety copy to ${host}: `, [props.hostName])}
              {pct(active)}. Keep this tab open.
            </>
          }
        />
      );
    } else if (stalled.length > 0) {
      rows.push(
        <Notice
          key="lost"
          kind="warn"
          title={
            <>
              {isolate(`Lost the connection to ${host} at `, [props.hostName])}
              {pct(stalled)}
            </>
          }
          text="Sending goes on when it’s back."
          onDismiss={() => dismiss(stalled, false)}
        />
      );
    }

    if (offered.length > 0 && moving.length === 0) {
      rows.push(
        <Notice
          key="waiting"
          kind="toast"
          title={isolate(`Waiting for ${host} to accept your safety copy. Keep this tab open.`, [props.hostName])}
        />
      );
    }

    // The later of two sends of one backup counts, and a dismissed row still does.
    const latest = new Map(backups.map((t) => [t.id, t.status]));
    if (saved.length > 0 && !props.unsent && [...latest.values()].every((status) => status === 'saved')) {
      rows.push(
        <Notice
          key="saved"
          kind="toast"
          tone="ok"
          title={isolate(
            `${props.hostName ?? 'The host'} saved your safety copy and checked it. You can delete it from this device in the lobby.`,
            [props.hostName]
          )}
          onDismiss={() => dismiss(saved, false)}
        />
      );
    }
  }

  return rows.length > 0 ? <>{rows}</> : props.children;
}

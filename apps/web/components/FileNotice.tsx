'use client';

import { Fragment, useState, type ReactNode } from 'react';
import type { Role } from '@openmeet/protocol';
import type { BackupTransfer } from '@/hooks/backup-return';
import { formatBytes } from '@/lib/sync-report';
import { andList } from '@/lib/take-words';
import { pct, saveTo, sendersOf } from './BackupNotice';
import { Icon } from './Icon';
import { isolate } from './isolate';
import { Notice } from './ui/Notice';

/** "Sam’s file", "2 files from Sam and Ana", at the start of a sentence or inside one. */
function filesOf(row: BackupTransfer[], inside = false): ReactNode {
  const { names, owner, list } = sendersOf(row);
  return isolate(row.length === 1 ? `${inside ? list : owner}’s file` : `${row.length} files from ${list}`, names);
}

/** "notes.pdf · 2 MB", the line under the words of an offer. */
const whatOf = (row: BackupTransfer[]): ReactNode => (
  <span className="flex items-start gap-1.5 font-mono text-xs/5">
    <Icon name="description" size={16} className="mt-0.5 shrink-0" />
    <span className="min-w-0">
      {row.map((t, i) => (
        <Fragment key={t.id}>
          {i > 0 && ', '}
          <bdi>{t.name ?? 'a file'}</bdi>
        </Fragment>
      ))}
      {` · ${formatBytes(row.reduce((sum, t) => sum + t.size, 0))}`}
    </span>
  </span>
);

/**
 * What a file a participant picked to send the host is doing, inside the
 * call: the host's question, and how it ended on both sides. Beside
 * BackupNotice, whose rows are worded for backups; of the list both are
 * given, this one shows the picked files only.
 */
export function FileNotice(props: {
  role: Role | null;
  /** The host's first name, on everybody else's page. */
  hostName: string | null;
  transfers: BackupTransfer[];
  /** Host: where a file goes; null while no folder is chosen. */
  folderName: string | null;
  /** A take is recording or saving in this tab. */
  takeActive: boolean;
  /** The host saves the offered files this row shows. */
  onAccept?: ((shown: BackupTransfer[]) => void) | undefined;
  /** The host turns the offered files this row shows down. */
  onDecline?: ((shown: BackupTransfer[]) => void) | undefined;
  /** The host gave up on a transfer that stopped or failed, so its record is dropped. */
  onDismiss?: ((id: string) => void) | undefined;
  /** The host ends a running transfer; nothing of the file is kept. */
  onStop?: ((id: string) => void) | undefined;
}): ReactNode {
  // The rows the user sent away, kept as the objects themselves: a file that
  // is sent again is a new object and shows again.
  const [dismissed, setDismissed] = useState<BackupTransfer[]>([]);
  const items = props.transfers.filter((t) => t.kind === 'file' && !dismissed.includes(t));
  const by = (status: BackupTransfer['status']) => items.filter((t) => t.status === status);
  const host = props.role === 'host';
  const hostName = props.hostName ?? 'the host';
  const failed = by('failed');
  const offered = by('offered');
  const active = by('active');
  const stalled = by('stalled');
  const saved = by('saved');

  // The host giving up on a transfer has to reach the engine, which holds its
  // record and its file. Everything else is this screen's own.
  const dismiss = (row: BackupTransfer[], tellEngine: boolean) => {
    if (tellEngine) for (const t of row) props.onDismiss?.(t.id);
    setDismissed((d) => [...d, ...row]);
  };

  const rows: ReactNode[] = [];

  if (failed.length > 0 && !host) {
    rows.push(
      <Notice
        key="failed"
        kind="warn"
        title={isolate(`${props.hostName ?? 'The host'} didn’t save your file${failed.length === 1 ? '' : 's'}`, [props.hostName])}
        text={`You can send ${failed.length === 1 ? 'it' : 'them'} again.`}
        onDismiss={() => dismiss(failed, false)}
      />
    );
  } else if (failed.length > 0) {
    const { several, names, owner, list, them } = sendersOf(failed);
    const one = failed.length === 1;
    const lost = one ? 'file wasn’t saved' : 'files weren’t saved';
    const it = one ? 'it' : 'them';
    rows.push(
      <Notice
        key="failed"
        kind="alert"
        title={isolate(several ? `Files from ${list} weren’t saved` : `${owner}’s ${lost}`, names)}
        text={isolate(
          failed.some((t) => t.diskFull)
            ? `Your disk is full. Free up space, then ask ${them} to send ${it} again.`
            : `Nothing of ${it} was kept, so ask ${them} to send ${it} again.`,
          names
        )}
        actions={[{ label: 'Dismiss', onClick: () => dismiss(failed, true) }]}
      />
    );
  }

  // The host is not asked while its take records or saves: the offers wait.
  if (offered.length > 0 && !(host && props.takeActive)) {
    const senders = [...new Set(offered.map((t) => t.from))];
    const several = senders.length > 1;
    rows.push(
      host ? (
        <Notice
          key="offered"
          kind="offer"
          avatar={several ? undefined : senders[0]}
          title={isolate(
            `${andList(senders.map((name, i) => name || (i > 0 ? 'a guest' : 'A guest')))} ${several ? 'want' : 'wants'} to send you ${offered.length === 1 ? 'a file' : `${offered.length} files`}`,
            senders
          )}
          text={whatOf(offered)}
          actions={[
            saveTo(props.folderName, () => props.onAccept?.(offered)),
            { label: 'Not now', onClick: () => props.onDecline?.(offered) },
          ]}
        />
      ) : (
        <Notice
          key="offered"
          kind="toast"
          waiting
          title={isolate(`Waiting for ${hostName} to accept`, [props.hostName])}
          text={
            <>
              {whatOf(offered)}{' '}
              <span className="block">
                {isolate(`If a take is running, ${hostName} sees this when it ends. Keep this tab open.`, [props.hostName])}
              </span>
            </>
          }
        />
      )
    );
  }

  if (active.length > 0) {
    rows.push(
      <Notice
        key="active"
        kind="toast"
        title={
          !host && props.takeActive ? (
            'Sending is paused while this take records.'
          ) : (
            <>
              {host ? (
                <>Receiving {filesOf(active, true)}: </>
              ) : (
                isolate(`Sending your file${active.length === 1 ? '' : 's'} to ${hostName}: `, [props.hostName])
              )}
              {pct(active)}. Keep this tab open.
            </>
          )
        }
        actions={
          host ? [{ label: 'Stop', onClick: () => active.forEach((t) => props.onStop?.(t.id)) }] : undefined
        }
      />
    );
  }

  if (stalled.length > 0) {
    const { several, names } = sendersOf(stalled);
    const goes = stalled.length === 1 ? 'It goes on' : 'They go on';
    const theirs = several ? 'their connections come back' : `${names[0] ? `${names[0]}’s` : 'their'} connection comes back`;
    rows.push(
      <Notice
        key="stalled"
        kind="warn"
        title={
          <>
            {host ? filesOf(stalled) : `Sending your file${stalled.length === 1 ? '' : 's'}`} stopped at {pct(stalled)}
          </>
        }
        text={
          host
            ? isolate(`${goes} if ${theirs}.`, names)
            : isolate(`It goes on when the connection to ${hostName} is back.`, [props.hostName])
        }
        onDismiss={() => dismiss(stalled, host)}
      />
    );
  }

  if (saved.length > 0) {
    for (const folder of new Set(saved.map((t) => t.folderName))) {
      const group = saved.filter((t) => t.folderName === folder);
      rows.push(
        <Notice
          key={`saved-${folder ?? ''}`}
          kind="toast"
          tone="ok"
          title={
            host ? (
              <>{filesOf(group)} saved and checked.</>
            ) : (
              isolate(`${props.hostName ?? 'The host'} saved your file${group.length === 1 ? '' : 's'}.`, [props.hostName])
            )
          }
          text={host && `${group.length === 1 ? 'It’s' : 'They’re'} in ${folder ?? 'your recording folder'}.`}
          onDismiss={() => dismiss(group, false)}
        />
      );
    }
  }

  return rows.length > 0 ? <>{rows}</> : null;
}

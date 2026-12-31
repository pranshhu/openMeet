'use client';

import { useState, type ReactNode } from 'react';
import type { Role } from '@openmeet/protocol';
import type { BackupTransfer } from '@/hooks/backup-return';
import { formatBytes } from '@/lib/sync-report';
import { pct, sendersOf, whoOf } from './BackupNotice';
import { isolate } from './isolate';
import { Notice } from './ui/Notice';

const count = (row: BackupTransfer[]) => (row.length === 1 ? 'a file' : `${row.length} files`);
const namesOf = (row: BackupTransfer[]) => row.map((t) => t.name ?? 'a file').join(', ');
const bytesOf = (row: BackupTransfer[]) => formatBytes(row.reduce((sum, t) => sum + t.size, 0));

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

  if (failed.length > 0) {
    const { several, names, owner, list, them } = sendersOf(failed);
    const one = failed.length === 1;
    const lost = one ? 'file wasn’t saved' : 'files weren’t saved';
    const it = one ? 'it' : 'them';
    rows.push(
      <Notice
        key="failed"
        kind="alert"
        title={
          host
            ? isolate(several ? `Files from ${list} weren’t saved` : `${owner}’s ${lost}`, names)
            : isolate(`${props.hostName ?? 'The host'} didn’t save ${namesOf(failed)}. You can send it again.`, [props.hostName])
        }
        text={
          host &&
          isolate(
            failed.some((t) => t.diskFull)
              ? `Your disk is full. Free up space, then ask ${them} to send ${it} again.`
              : `Nothing of ${it} was kept, so ask ${them} to send ${it} again.`,
            names
          )
        }
        actions={[{ label: 'Dismiss', onClick: () => dismiss(failed, host) }]}
      />
    );
  }

  // The host is not asked while its take records or saves: the offers wait.
  if (offered.length > 0 && !(host && props.takeActive)) {
    rows.push(
      host ? (
        <Notice
          key="offered"
          kind="offer"
          title={`${whoOf(offered)} ${new Set(offered.map((t) => t.from)).size > 1 ? 'want' : 'wants'} to send you ${count(offered)} (${bytesOf(offered)}): ${namesOf(offered)}.`}
          actions={[
            { label: 'Save to folder', onClick: () => props.onAccept?.(offered) },
            { label: 'Not now', onClick: () => props.onDecline?.(offered) },
          ]}
        />
      ) : (
        <Notice
          key="offered"
          kind="toast"
          title={`Waiting for the host to accept ${namesOf(offered)} (${bytesOf(offered)}). The host is asked between takes. Keep this tab open.`}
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
            `Sending ${namesOf(active)} is paused while this take records.`
          ) : (
            <>
              {host
                ? `Receiving ${count(active)} from ${whoOf(active)} — `
                : `Sending ${namesOf(active)} to the host — `}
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
    rows.push(
      <Notice
        key="stalled"
        kind="warn"
        title={
          <>
            {host
              ? `Receiving ${count(stalled)} from ${whoOf(stalled)} stopped at `
              : `Sending ${namesOf(stalled)} stopped at `}
            {pct(stalled)}
            {host
              ? '. It goes on if their connection comes back.'
              : '. It goes on when the connection to the host is back.'}
          </>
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
            host
              ? `Saved to ${folder ?? 'your recording folder'} and verified: ${namesOf(group)}.`
              : `The host saved ${namesOf(group)}.`
          }
          onDismiss={() => dismiss(group, false)}
        />
      );
    }
  }

  return rows.length > 0 ? <>{rows}</> : null;
}

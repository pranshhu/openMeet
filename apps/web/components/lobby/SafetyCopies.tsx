import { useEffect, useRef, useState, type ReactNode } from 'react';
import { backupRoom, isScreenBackup, parseBackupName, type BackupName } from '@/lib/backup-recorder';
import { MAX_BACKUP_OFFERS_PER_PEER } from '@/hooks/backup-return';
import { formatBytes } from '@/lib/sync-report';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Chip } from '@/components/ui/Chip';
import { Dialog } from '@/components/ui/Dialog';
import type { BackupItem, LobbyBackups } from './types';

const KIND: Record<BackupName['kind'], string> = { camera: 'video', audio: 'studio audio', screen: 'screen' };
const KIND_ORDER = Object.keys(KIND);

/** What the name of a copy says when a host may lack it. Null for one a host has, and for one made well as the host. */
export const sendable = ({ file, delivered, finalized }: BackupItem): BackupName | null =>
  delivered || finalized ? null : parseBackupName(file.name);

/**
 * The copies of the newest take of this room that the host has not confirmed, camera first. Nothing when only
 * shared screens are left: a take never confirms those, so they alone say nothing about it.
 */
export function lastUndelivered(backups: readonly BackupItem[], slug: string): BackupItem[] {
  const eligible = backups.flatMap((item) => {
    const parsed = sendable(item);
    return parsed && parsed.room === slug && !parsed.solo ? [{ item, parsed }] : [];
  });
  const base = eligible.filter((e) => e.parsed.kind !== 'screen');
  // Math.max of nothing is -Infinity, which would let every screen through.
  if (base.length === 0) return [];
  const latest = Math.max(...base.map((e) => e.parsed.startedMs));
  // A later take that the host has leaves its shared screens here: they began after these copies were last written.
  const end = Math.max(...base.map((e) => e.item.file.lastModified));
  return eligible
    .filter((e) => e.parsed.startedMs >= latest - 10_000 && (e.parsed.kind !== 'screen' || e.parsed.startedMs <= end))
    .sort((a, b) => KIND_ORDER.indexOf(a.parsed.kind) - KIND_ORDER.indexOf(b.parsed.kind))
    .slice(0, MAX_BACKUP_OFFERS_PER_PEER)
    .map((e) => e.item);
}

const formatWhen = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** One file in words, for its row and the names of its buttons: "video from Dec 3, 11:39 PM", and the room when it is another one. */
function inWords({ file }: BackupItem, slug: string): string {
  const parsed = parseBackupName(file.name);
  const kind = parsed?.kind ?? (isScreenBackup(file.name) ? 'screen' : file.name.endsWith('.wav') ? 'audio' : 'camera');
  const room = backupRoom(file.name);
  return [
    parsed?.solo ? 'recorded alone, ' : '',
    `${KIND[kind]} from ${formatWhen(parsed?.startedMs ?? file.lastModified)}`,
    room && room !== slug ? ` in room ${room}` : '',
  ].join('');
}

/**
 * A guest's safety copies: a callout about the last take the host may not have, above Join because it can be the
 * only copy of their part, and a dialog that lists every copy in this browser.
 */
export function SafetyCopies({ slug, kept }: { slug: string; kept: LobbyBackups }): ReactNode {
  const { backups, toSend, chosen, deleteFailed, toggleSend, removeBackup, removeDelivered } = kept;
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const prevCountRef = useRef(backups.length);
  // The pressed Delete went with its row, and took the focus with it.
  useEffect(() => {
    if (open && !deleteFailed && backups.length < prevCountRef.current) listRef.current?.focus();
    prevCountRef.current = backups.length;
  }, [backups.length, open, deleteFailed]);

  // Open and empty stays: the last copy was deleted in it.
  if (backups.length === 0 && !open) return null;

  const full = chosen.length >= MAX_BACKUP_OFFERS_PER_PEER;
  const group = lastUndelivered(backups, slug);
  const missing = group.filter((b) => !toSend.includes(b.file.name));
  const allChosen = group.length > 0 && missing.length === 0;
  const toggleGroup = () => {
    const change = allChosen ? group : missing.slice(0, MAX_BACKUP_OFFERS_PER_PEER - chosen.length);
    for (const b of change) toggleSend(b.file.name);
  };
  const parsedGroup = group.map((b) => parseBackupName(b.file.name)!);
  const kinds = [...new Set(parsedGroup.map((p) => KIND[p.kind]))];
  const began = Math.min(...parsedGroup.filter((p) => p.kind !== 'screen').map((p) => p.startedMs));

  // A live region that comes out of `display: none` together with its text is not reliably spoken, so it is never hidden that way.
  const status = (
    <p role="status" className="text-sm/5 text-fg-2 empty:sr-only">
      {chosen.length > 0 &&
        `Sent to the host after you join, once they’re in the room and accept. Keep the tab open until it finishes.${
          full ? ` You can send ${MAX_BACKUP_OFFERS_PER_PEER} at a time.` : ''
        }`}
    </p>
  );

  function handleClose() {
    setOpen(false);
    // The link that opened the dialog goes with the last copy.
    if (backups.length === 0) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('#join input')?.focus());
    }
  }

  return (
    <>
      {group.length > 0 && (
        <Callout kind="warn" title="Part of your last recording may not have reached the host">
          <p>
            Take from {formatWhen(began)} · {[kinds.slice(0, -1).join(', '), kinds.at(-1)].filter(Boolean).join(' and ')} ·{' '}
            <span className="font-mono text-base/6 tabular-nums">
              {formatBytes(group.reduce((sum, b) => sum + b.file.size, 0))}
            </span>
          </p>
          <label className="mt-2 flex cursor-pointer items-center gap-3 text-base/6 text-fg">
            <input
              type="checkbox"
              className="ds-check"
              checked={allChosen}
              disabled={!allChosen && full}
              onChange={toggleGroup}
            />
            Send it to the host when I join
          </label>
          {!open && status}
        </Callout>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button kind="link" quiet onClick={() => setOpen(true)}>
          {`Safety copies in this browser (${backups.length})`}
        </Button>
        {!open && group.length === 0 && status}
      </div>
      {open && (
        <Dialog title="Safety copies in this browser" width={560} onClose={handleClose}>
          <p className="text-base/6 text-fg-2">
            {backups.some((b) => b.finalized)
              ? 'This browser keeps safety copies of your takes. openMeet or the browser can delete them, so download what you need soon.'
              : 'This browser keeps safety copies of your takes until you delete them. A browser can also clear them by itself when space runs low, so download a copy you need.'}{' '}
            Sending a copy puts it on the host’s computer, not on a server.
          </p>
          <p className="text-base/6 text-fg-2">Copies you send go to the host after you join and they accept them.</p>
          {deleteFailed && (
            <p role="alert" className="text-sm/5 font-semibold text-rec">
              Couldn’t delete this copy. Reload the page and try again.
            </p>
          )}
          {/* shrink-0: in a low window or with large text the dialog scrolls, instead of leaving this list no height. */}
          <div ref={listRef} tabIndex={-1} className="flex max-h-[50dvh] shrink-0 flex-col gap-3 overflow-y-auto outline-offset-2">
            {backups.length === 0 ? (
              <p className="text-base/6 text-fg-2">No safety copies in this browser.</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {backups.map((b) => {
                  const { name } = b.file;
                  const what = inWords(b, slug);
                  const isChosen = toSend.includes(name);
                  return (
                    <li
                      key={name}
                      className={`flex flex-col gap-3 rounded-lg border p-4 ${
                        b.delivered || b.finalized ? 'border-hairline bg-surface' : 'border-warn-line bg-warn-tint'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                        <p className="min-w-0 text-sm/5 break-words">
                          <span className="font-semibold">{what[0]!.toUpperCase() + what.slice(1)}</span> ·{' '}
                          <span className="font-mono font-medium whitespace-nowrap text-fg-2">{formatBytes(b.file.size)}</span>
                        </p>
                        {(b.delivered || !b.finalized) && (
                          <Chip kind={b.delivered ? 'delivered' : 'unconfirmed'}>
                            {b.delivered ? 'Delivered' : 'Not confirmed'}
                          </Chip>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {sendable(b)?.room === slug && (
                          <Button
                            kind="secondary"
                            size="sm"
                            aria-pressed={isChosen}
                            aria-label={`Send to host: ${what}`}
                            disabled={!isChosen && full}
                            onClick={() => toggleSend(name)}
                          >
                            {isChosen ? 'Will send to host' : 'Send to host'}
                          </Button>
                        )}
                        <Button href={b.url} download={name} kind="ghost" size="sm" aria-label={`Download ${what}`}>
                          Download
                        </Button>
                        <span className="ml-auto">
                          <Button kind="ghost" size="sm" aria-label={`Delete ${what}`} onClick={() => void removeBackup(name)}>
                            Delete
                          </Button>
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {status}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            {backups.some((b) => b.delivered) && (
              <Button kind="link" quiet onClick={() => void removeDelivered()}>
                Delete delivered copies
              </Button>
            )}
            <span className="ml-auto">
              <Button onClick={(e) => e.currentTarget.closest('dialog')?.close('done')}>Done</Button>
            </span>
          </div>
        </Dialog>
      )}
    </>
  );
}

import type { ReactNode } from 'react';
import { backupRoom, isScreenBackup, parseBackupName } from '@/lib/backup-recorder';
import { formatBytes } from '@/lib/sync-report';
import { focusRing } from './classes';
import { sendable } from './SafetyCopies';
import type { LobbyBackups } from './types';

/** The list can be longer than the window, and the row that was pressed far above its end. */
const reveal = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' });

/** The copies a host or a record-alone page holds. Nothing is sent from here; a guest has SafetyCopies. */
export function BackupsPanel({ solo, kept }: { solo: boolean; kept: LobbyBackups }): ReactNode {
  const { backups, deleteFailed, removeBackup } = kept;
  if (backups.length === 0) return null;
  return (
    <section
      aria-labelledby="backups-title"
      className="w-full rounded-3xl border border-[#e1e5ea] bg-[#f8fafd] px-5 py-4 text-left"
    >
      <h2 id="backups-title" className="text-sm font-medium text-[#202124]">
        Backups on this device
      </h2>
      <p className="mt-1 text-[13px] leading-relaxed text-[#5f6368]">
        {solo ? (
          <>
            Recordings kept in this browser.
            {backups.some(sendable) &&
              ' To send one to the host, go to the room while they’re there and press Send to host.'}
          </>
        ) : (
          <>
            Safety copies of recordings made in this browser. If a recording is missing a part, download
            the matching backup — guests, send it to the host.
          </>
        )}{' '}
        {backups.some((b) => b.finalized) ? 'openMeet or the browser' : 'The browser'} can delete them, so download what
        you need soon.
      </p>
      <ul className="mt-3 divide-y divide-[#e1e5ea]">
        {backups.map((b) => {
          const room = backupRoom(b.file.name);
          const isScreen = isScreenBackup(b.file.name);
          const typeLabel = b.file.name.endsWith('.wav') ? ' (WAV)' : ' (MP4)';
          // Rows from every room land in every lobby, so say which one —
          // and give each row's controls a name of their own.
          const details = `from ${new Date(b.file.lastModified).toLocaleString()}${room ? ` in room ${room}` : ''}`;
          const alone = parseBackupName(b.file.name)?.solo === true;
          const what = `${isScreen ? 'screen backup' : alone ? `recording made alone${typeLabel}` : `backup${typeLabel}`} ${details}`;
          const title = `${isScreen ? 'Screen backup' : alone ? `Recorded alone${typeLabel}` : `Recording backup${typeLabel}`} ${details}`;
          return (
            <li
              key={b.file.name}
              className="flex flex-col gap-1 py-2.5 text-[13px] text-[#202124]"
            >
              <p className="min-w-0">
                <span>{title}</span>
                <span className="whitespace-nowrap text-[#5f6368]"> · {formatBytes(b.file.size)}</span>
              </p>
              <div className="-ml-4 flex shrink-0 flex-wrap items-center gap-1">
                <a
                  href={b.url}
                  download={b.file.name}
                  aria-label={`Download ${what}`}
                  className={`inline-flex min-h-11 items-center rounded-full px-4 font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 sm:min-h-9 ${focusRing}`}
                >
                  Download
                </a>
                <button
                  type="button"
                  onClick={() => void removeBackup(b.file.name)}
                  aria-label={`Delete ${what}`}
                  className={`inline-flex min-h-11 items-center rounded-full px-4 font-medium text-[#b3261e] transition-colors hover:bg-[#b3261e]/10 sm:min-h-9 ${focusRing}`}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {deleteFailed && (
        // The light scope's red: this card is light on both of its pages.
        <div ref={reveal} className="theme-light mt-2">
          <p role="alert" className="text-sm/5 font-semibold text-rec">
            Couldn’t delete this copy. Reload the page and try again.
          </p>
        </div>
      )}
    </section>
  );
}

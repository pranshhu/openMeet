import type { ReactNode } from 'react';
import { backupRoom, isScreenBackup, parseBackupName } from '@/lib/backup-recorder';
import { MAX_BACKUP_OFFERS_PER_PEER } from '@/hooks/backup-return';
import { formatBytes } from '@/lib/sync-report';
import { focusRing } from './classes';
import type { LobbyBackups } from './types';

// Beside Join, not under the checklist: a guest back after a crash may hold the
// only copy of their part, and has to see it without scrolling.
export function BackupsPanel({
  slug,
  isHost,
  solo,
  kept,
}: {
  slug: string;
  isHost: boolean;
  solo: boolean;
  kept: LobbyBackups;
}): ReactNode {
  const { backups, toSend, chosen, toggleSend, removeBackup } = kept;
  // A host's own screen backup has the same name shape as a guest's, so only a
  // visitor gets the button, and only for a backup recorded in this room. The
  // record-alone page is not in the room: the host cannot receive there.
  const canSendRow = (name: string) => !solo && !isHost && parseBackupName(name)?.room === slug;
  const hasSendableRow = backups.some((b) => canSendRow(b.file.name));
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
            Recordings kept in this browser. To send one to the host, go to the room while they’re
            there and press Send to host.
          </>
        ) : hasSendableRow ? (
          <>
            Safety copies of recordings made in this browser. If the host’s recording is missing your
            part, press Send to host on the matching backup and join — it goes straight to their
            computer. They stay here until you delete them.
          </>
        ) : (
          <>
            Safety copies of recordings made in this browser. If a recording is missing a part, download
            the matching backup — guests, send it to the host. They stay here until you delete them.
          </>
        )}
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
          const sendable = canSendRow(b.file.name);
          const isChosen = toSend.includes(b.file.name);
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
                {sendable && (
                  <button
                    type="button"
                    aria-pressed={isChosen}
                    aria-label={`Send to host: ${what}`}
                    disabled={!isChosen && chosen.length >= MAX_BACKUP_OFFERS_PER_PEER}
                    onClick={() => toggleSend(b.file.name)}
                    className={`inline-flex min-h-11 items-center rounded-full px-4 font-medium transition-colors hover:bg-[#0b57d0]/10 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9 ${isChosen ? 'bg-[#0b57d0]/10 ' : ''}text-[#0b57d0] ${focusRing}`}
                  >
                    {isChosen ? 'Will send to host' : 'Send to host'}
                  </button>
                )}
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
      {chosen.length > 0 && (
        <p role="status" className="mt-2 text-[13px] leading-relaxed text-[#5f6368]">
          {`Sent to the host after you join, once they’re in the room and accept. Keep the tab open until it finishes.${
            chosen.length >= MAX_BACKUP_OFFERS_PER_PEER
              ? ` You can send ${MAX_BACKUP_OFFERS_PER_PEER} at a time.`
              : ''
          }`}
        </p>
      )}
    </section>
  );
}

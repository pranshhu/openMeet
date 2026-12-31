import { latestBackupStatuses, type BackupTransfer } from '@/hooks/backup-return';
import { isBackupSaved, type GuestBackupFile } from '@/hooks/useRoom';
import {
  backupDownloadNameWithTime,
  downloadNamesFor,
  formatTakeTime,
  screenBackupLabel,
  screenDownloadNameFor,
} from '@/lib/file-names';

/** A file this tab holds, and the name it is saved under. */
export interface DownloadLink { url: string; name: string; label: string }

const EARLIER_LABELS = {
  call: { camera: 'Download your backup of the earlier take', wav: 'Download your WAV backup of the earlier take' },
  left: { camera: 'Backup video of the earlier take', wav: 'Backup audio (WAV) of the earlier take' },
} as const;

/**
 * The links beside the last take's camera and WAV: its shared screens, then
 * every backup of an earlier take that the host has not saved, the oldest take
 * first. A guest is never told a take's number, so two earlier takes are told
 * apart by the time they started. `take` is the number of a host's last take, so
 * the files of an earlier one go without it.
 */
export function guestBackupLinks(o: {
  place: 'call' | 'left';
  room: string;
  take?: number | undefined;
  localName: string;
  role: string | null;
  lastTakeBackups?: readonly GuestBackupFile[] | undefined;
  earlierTakeBackups?: readonly GuestBackupFile[] | undefined;
  backupTransfers?: readonly BackupTransfer[] | undefined;
}): (DownloadLink & { tabOnly: boolean })[] {
  const latest = latestBackupStatuses(o.backupTransfers ?? []);
  const allEarlier = [...(o.earlierTakeBackups ?? [])].sort((a, b) => a.startedAtMs - b.startedAtMs);
  const earlier = allEarlier.filter((f) => !isBackupSaved(f, latest));
  const showTime = new Set(earlier.map((f) => f.startedAtMs)).size > 1;
  const names = downloadNamesFor({ ...o, take: undefined });
  const lastScreens = (o.lastTakeBackups ?? []).filter((f) => f.kind === 'screen');
  return [
    ...lastScreens.map((f, index) => ({
      url: f.url,
      tabOnly: f.tabOnly,
      name: screenDownloadNameFor({ ...o, index }),
      label: screenBackupLabel(o.place, index),
    })),
    ...earlier.map((f) => {
      const { url, tabOnly, startedAtMs } = f;
      if (f.kind === 'screen') {
        // Saved ones count, so that a save changes no other file's number.
        const index = allEarlier.filter((e) => e.kind === 'screen' && e.startedAtMs === startedAtMs).indexOf(f);
        return {
          url,
          tabOnly,
          name: screenDownloadNameFor({ ...o, take: undefined, index, startedAtMs }),
          label: screenBackupLabel(o.place, index, { earlier: true, startedAtMs: showTime ? startedAtMs : undefined }),
        };
      }
      return {
        url,
        tabOnly,
        name: backupDownloadNameWithTime(f.kind === 'wav' ? names.wav : names.backup, startedAtMs),
        label: EARLIER_LABELS[o.place][f.kind] + (showTime ? `, ${formatTakeTime(startedAtMs)}` : ''),
      };
    }),
  ];
}

import { vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import type { GuestBackupFile } from '@/hooks/useRoom';
import type { TakeEntry } from '@/lib/take-words';

export const baseProps = {
  role: 'host' as const,
  phase: 'in-call' as const,
  localStream: null,
  remoteStream: null,
  remotePeers: [],
  remoteScreenStream: null,
  localScreenStream: null,
  localName: 'Alice',
  peerName: 'Bob',
  hostName: null,
  screenSharing: false,
  canRecord: true,
  roomRecording: false,
  recordBlocked: false,
  messages: [],
  peerPresence: null,
  screenShareSupported: true,
  backupUrl: null,
  wavBackupUrl: null,
  syncReportUrl: null,
  recordingError: null,
  recordingReason: null,
  recordingWho: null,
  recordUnavailableReason: null,
  onToggleMic: vi.fn(),
  onToggleCam: vi.fn(),
  onRecord: vi.fn(),
  onEnd: vi.fn(),
  onLeave: vi.fn(),
  onSendChat: vi.fn(),
  slug: 'abc-defg-hij',
  onMark: vi.fn(),
  markerCount: 0,
  chaptersUrl: null,
  summary: null,
  takes: [],
  onNewTake: vi.fn(),
  onDiscardTake: vi.fn(),
  onOpenMediaBoard: vi.fn(() => null),
  onToggleScreen: vi.fn(),
  capabilities: {},
};

/** The host's line after a take, which opens its panel. */
export const takeLine = () => screen.getByRole('button', { name: /^Take \d+ (saved|needs attention)$/ });

/** The key of the More menu, whatever it says is waiting. */
export const moreKey = () => screen.getByRole('button', { name: /^More(?! for )/ });

/** Opens the More menu if it is closed. */
export function openMore(): void {
  if (moreKey().getAttribute('aria-expanded') !== 'true') fireEvent.click(moreKey());
}

/** A row of the More menu. */
export function moreRow(name: string): HTMLElement {
  openMore();
  return screen.queryByRole('menuitemcheckbox', { name }) ?? screen.getByRole('menuitem', { name });
}

export const pressMore = (name: string) => fireEvent.click(moreRow(name));

export const remoteMsg = (text: string, fromName?: string) => ({
  from: 'guest' as const,
  text,
  ts: 1,
  ...(fromName ? { fromName } : {}),
});

export const takeSummary = {
  files: { host: 'host_1.mp4', guest: 'guest_1.mp4' },
  fileList: [
    { name: 'host_1.mp4', kind: 'video' as const },
    { name: 'guest_1.mp4', kind: 'video' as const },
  ],
  audioMasters: { host: null },
  screenFiles: [],
  alignment: '',
  backupNote: '',
  integrity: { ok: true, text: 'Integrity verified' },
  warnings: [],
  lost: [],
  markers: [],
  commands: [],
};
/** A take whose files were all checked. */
export const takeEntry = (over: Partial<TakeEntry> = {}): TakeEntry => ({
  take: 2,
  startedAt: 0,
  durationMs: 60_000,
  discarded: false,
  files: 2,
  verdict: 'checked',
  trouble: [],
  ...over,
});
const bob = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
export const doneProps = {
  ...baseProps,
  role: 'host' as const,
  phase: 'done' as const,
  summary: takeSummary,
  takes: [takeEntry()],
  sidecarFiles: { sync: 'sync_1_take2.json', chapters: null },
  syncReportUrl: 'blob:sync',
  backupUrl: 'blob:backup',
  remoteStream: bob,
  remotePeers: [{ peerId: 'p-bob', name: 'Bob', stream: bob }],
};

export const bobPeer = { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' as const };
export const patPeer = { peerId: 'p-pat', name: 'Pat', stream: null, role: 'producer' as const };
export const fromPat = {
  from: 'producer' as const,
  text: 'two minutes',
  ts: 1,
  fromName: 'Pat',
  fromPeerId: 'p-pat',
  private: true,
};

export const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
export const logoImgs = () => Array.from(screen.getByTestId('stage-main').querySelectorAll('img'));

/** One backup a guest's page keeps on offer after a take. */
export const guestFile = (over: Partial<GuestBackupFile> = {}): GuestBackupFile => ({
  url: 'blob:screen',
  kind: 'screen',
  transferId: null,
  tabOnly: true,
  notArrived: true,
  startedAtMs: AT_1405,
  ...over,
});
export const AT_1405 = new Date(2026, 0, 2, 14, 5).getTime();
export const AT_1420 = new Date(2026, 0, 2, 14, 20).getTime();

import type { Listening } from '@openmeet/protocol';
import type { DeviceList } from '@/lib/media';
import type { BitrateLevel, QualityPreset } from '@/lib/quality';
import type { FinishedTakeJournal, TakeJournal } from '@/lib/take-journal';

/** What the line on the preview's bottom edge says about the microphone. */
export type MicStatus = 'waiting' | 'ok' | 'loud' | 'silent' | 'off';

export interface PreviewError {
  title: string;
  body: string;
  refused?: true;
}

export interface BackupItem {
  file: File;
  url: string;
  /** The host is known to have all of it. False also when that is not known. */
  delivered: boolean;
  /** Its take was saved well by this browser as the host, so openMeet deletes it seven days after that take began. */
  finalized: boolean;
}

export interface SaveNote {
  text: string;
  problem: boolean;
}

export interface LobbyBackups {
  backups: BackupItem[];
  toSend: string[];
  chosen: BackupItem[];
  journals: TakeJournal[];
  finishedJournals: FinishedTakeJournal[];
  saving: boolean;
  saveNote: SaveNote | null;
  toggleSend(fileName: string): void;
  removeBackup(fileName: string): Promise<void>;
  /** Asks once, then deletes every copy the host is known to have. */
  removeDelivered(): Promise<void>;
  /** A copy could not be deleted, so its row is still there. */
  deleteFailed: boolean;
  saveUnsaved(j: TakeJournal): Promise<void>;
  removeUnsaved(j: TakeJournal): Promise<void>;
  removeFinished(j: FinishedTakeJournal): Promise<void>;
}

export interface LobbyCapture {
  stream: MediaStream | null;
  previewError: PreviewError | null;
  error: string | null;
  micOn: boolean;
  camOn: boolean;
  devices: DeviceList;
  speakers: MediaDeviceInfo[];
  micId: string;
  camId: string;
  pendingCam: string | null;
  reopening: boolean;
  live: boolean;
  qualityId: string;
  portrait: boolean;
  bitrateId: string;
  frameRate: number;
  stereo: boolean;
  listening: Listening | '';
  actual: string | null;
  presets: QualityPreset[];
  shownQuality: string;
  shownPreset: QualityPreset;
  levels: BitrateLevel[];
  shownBitrate: string;
  rates: readonly number[];
  shownFrameRate: number;
  micOnly: boolean;
  rearCamera: boolean;
  deliveredFps: number | null;
  otherFps: number | null;
  wideForPortrait: boolean;
  canStereo: boolean;
  channels: 1 | 2;
  echoOn: boolean;
  shownListening: Listening | '';
  toggleMic(): void;
  toggleCam(): void;
  chooseMicOnly(on: boolean): Promise<void>;
  retryPreview(): void;
  changeDevice(kind: 'mic' | 'cam', deviceId: string): Promise<void>;
  changeQuality(id: string): Promise<void>;
  changeFrameRate(rate: number): Promise<void>;
  changePortrait(on: boolean): Promise<void>;
  changeBitrate(id: string): void;
  changeStereo(on: boolean): void;
  changeListening(value: string): void;
  setError(message: string | null): void;
  /** Marks the capture live and writes the ref reacquire checks, so a record-alone take is never replaced. */
  markLive(on: boolean): void;
}

export interface LobbyFolder {
  name: string | null;
  refused: boolean;
  choose(): Promise<void>;
}

export interface LobbyBodyProps {
  slug: string;
  isHost: boolean;
  capture: LobbyCapture;
  kept: LobbyBackups;
  folder?: LobbyFolder | undefined;
  onSubmitJoin(name: string, title: string): Promise<void>;
  onPresentOnly(name: string): Promise<void>;
}

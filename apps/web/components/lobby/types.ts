import type { Listening } from '@openmeet/protocol';
import type { DeviceList } from '@/lib/media';
import type { BitrateLevel, QualityPreset } from '@/lib/quality';
import type { TakeJournal } from '@/lib/take-journal';

// Shared by the lobby's leaves, which cannot import Lobby.tsx (a cycle). The state, both
// fetch effects and the handlers stay in Lobby: it builds these each render and passes them down.

export interface PreviewError {
  title: string;
  body: string;
}

export interface BackupItem {
  file: File;
  url: string;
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
  saving: boolean;
  saveNote: SaveNote | null;
  toggleSend(fileName: string): void;
  removeBackup(fileName: string): Promise<void>;
  saveUnsaved(j: TakeJournal): Promise<void>;
  removeUnsaved(j: TakeJournal): Promise<void>;
}

/** Names as in Lobby.tsx; the derived values are computed each render, where Lobby computes them. */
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
  setLive(on: boolean): void;
}

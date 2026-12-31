import { useLayoutEffect, type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within, cleanup } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { Lobby } from '@/components/Lobby';
import { PreflightPanel } from '@/components/PreflightPanel';
import { DATA_MAP_URL } from '@/components/TelemetryNotice';
import { PreviewTile } from '@/components/lobby/PreviewTile';
import { RecordingDisclosure } from '@/components/lobby/RecordingDisclosure';
import { InviteLinks } from '@/components/lobby/InviteLinks';
import type { LobbyCapture, MicStatus } from '@/components/lobby/types';
import { diskCheck } from '@/lib/preflight';
import { MIC_CLIP_PEAK } from '@/lib/mic-watch';
import {
  DEFAULT_BITRATE_ID,
  atBitrate,
  cameraVideoBps,
  chooseBitrate,
  presetAt,
  presetById,
  sizePerHour,
} from '@/lib/quality';
import { formatBytes } from '@/lib/sync-report';
import { chooseTitle, titleField } from '@/lib/name-tag';
import type { FinishedTakeJournal, TakeJournal } from '@/lib/take-journal';
import type { FsDirectoryHandle } from '@/lib/fs-writer';
import { liveRegion, onScreen, spoken } from './helpers/announce';
import { axe } from './helpers/axe';

const JOURNAL_A = 'openmeet-take-1759824000000-xyz-abcd-pqr';
const JOURNAL_B = 'openmeet-take-1759800000000-klm-nopq-rst';
const JOURNAL_C = 'openmeet-take-1759752000000-klm-nopq-rst';

function fakeStream(): MediaStream {
  const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }, { kind: 'video', enabled: true, stop: vi.fn() }];
  return Object.assign(new EventTarget(), {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  }) as unknown as MediaStream;
}

/** A real-looking 720p webcam: settings AND capabilities, so presets get filtered. */
function cam720Stream(
  frameRate = 30,
  sampleRate = 48000,
  channelCount?: number,
  maxFrameRate?: number
): MediaStream {
  const audio = {
    kind: 'audio',
    enabled: true,
    stop: vi.fn(),
    getSettings: () => (channelCount === undefined ? { sampleRate } : { sampleRate, channelCount }),
  };
  const video = {
    kind: 'video',
    enabled: true,
    stop: vi.fn(),
    getSettings: () => ({ width: 1280, height: 720, frameRate }),
    getCapabilities: () => ({
      width: { max: 1280 },
      height: { max: 720 },
      ...(maxFrameRate === undefined ? {} : { frameRate: { max: maxFrameRate } }),
    }),
  };
  return Object.assign(new EventTarget(), {
    getTracks: () => [audio, video],
    getAudioTracks: () => [audio],
    getVideoTracks: () => [video],
  }) as unknown as MediaStream;
}

const DEVICES = [
  { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
  { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
];

/** What a browser that can record and save has: without it the host's page is the one that cannot save. */
function stubSavingBrowser() {
  vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
  vi.stubGlobal('showDirectoryPicker', vi.fn());
}

/** A running AudioContext whose frames advance Date.now by 250 ms each, so seconds of mic watching pass quickly. */
function stubFastAudio(level: () => number): () => void {
  class FakeAudioContext {
    state = 'running';
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return { fftSize: 1024, getFloatTimeDomainData: (b: Float32Array) => b.fill(level()) };
    }
    close() { return Promise.resolve(); }
  }
  vi.stubGlobal('AudioContext', FakeAudioContext);
  const realNow = Date.now;
  let skew = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    setTimeout(() => {
      skew += 250;
      cb(0);
    }, 1) as unknown as number
  );
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  const now = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
  return () => now.mockRestore();
}

describe('Lobby', () => {
  beforeEach(() => {
    class FakeMediaStream {
      tracks: unknown[];
      constructor(tracks: unknown[] = []) {
        this.tracks = tracks;
      }
      getTracks() { return this.tracks; }
      getAudioTracks() { return (this.tracks as { kind: string }[]).filter((t) => t.kind === 'audio'); }
      getVideoTracks() { return (this.tracks as { kind: string }[]).filter((t) => t.kind === 'video'); }
    }
    vi.stubGlobal('MediaStream', FakeMediaStream);
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
  });

  // A pick writes om_bitrate and Join sets the tab's level; neither may reach
  // the next test.
  afterEach(() => {
    localStorage.removeItem('om_bitrate');
    chooseBitrate(DEFAULT_BITRATE_ID);
    vi.unstubAllGlobals();
  });

  // The pickers render only when devices are listed.
  const stubDevices = (stream: MediaStream, extra: Record<string, unknown> = {}) =>
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
        enumerateDevices: vi.fn().mockResolvedValue(DEVICES),
      },
      ...extra,
    });
  /** The lobby's question, open: its alertdialog by title, with Cancel focused. */
  async function asked(title: string) {
    const dialog = await screen.findByRole('alertdialog', { name: title });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    return dialog;
  }
  const answer = (dialog: HTMLElement, button: string) =>
    fireEvent.click(within(dialog).getByRole('button', { name: button }));
  const DELETE_BACKUP = 'Delete this backup?';
  const DELETE_UNSAVED = 'Delete this unsaved recording?';
  const TAKEOVER = 'Another tab in this browser is recording this room.';
  // What a 1080p camera would be recorded at in this tab.
  const recorderBps = () =>
    cameraVideoBps({ getSettings: () => ({ height: 1080 }) } as unknown as MediaStreamTrack);

  const openRow = (title: string) => {
    const summary = screen.getByText(title).closest('summary')!;
    const details = summary.closest('details')!;
    if (!details.open) fireEvent.click(summary);
    return details;
  };
  const openTrouble = () => openRow('Trouble with camera or mic?');
  const openAdvanced = () => {
    openTrouble();
    return openRow('Advanced');
  };
  const radio = (group: string, name: string) =>
    within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name }) as HTMLInputElement;

  it('offers Standard, High and Maximum bitrate and remembers the pick', async () => {
    stubDevices(fakeStream());
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    openAdvanced();
    const select = (await screen.findByLabelText('Recording bitrate')) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'Standard · up to 5 Mbps',
      'High · up to 7.5 Mbps',
      'Maximum · up to 10 Mbps',
    ]);
    expect(select).toHaveValue('standard');
    fireEvent.change(select, { target: { value: 'high' } });
    expect(select).toHaveValue('high');
    expect(localStorage.getItem('om_bitrate')).toBe('high');
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('sizes the storage figure for the remembered bitrate on the host’s page', async () => {
    localStorage.setItem('om_bitrate', 'max');
    localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
    stubSavingBrowser();
    try {
      stubDevices(fakeStream(), {
        // Little enough for a warning at both levels: a figure that passes is not drawn.
        storage: { estimate: vi.fn().mockResolvedValue({ quota: 8e9, usage: 0 }) },
      });
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const atMax = atBitrate(presetById('1080p'), 'max');
      // The DOM query collapses the message's non-breaking space.
      const text = (m: string) => m.replace(/\s+/g, ' ');
      await waitFor(() =>
        expect(screen.getByText(text(diskCheck(8e9, 0, atMax).message))).toBeInTheDocument()
      );
      const qualityGroup = screen.getByRole('radiogroup', { name: 'Quality' });
      const settingsRow = qualityGroup.closest('details')!;
      expect(settingsRow.open).toBe(false);
      expect(settingsRow.querySelector('summary')).toHaveTextContent(
        `1080p · 30 fps · about ${sizePerHour(atMax, 1)} an hour`
      );
      expect(within(qualityGroup).getByRole('radio', { name: '1080p' })).toBeChecked();
      const select = screen.getByLabelText('Recording bitrate');
      expect(select.closest('details')!.open).toBe(false);
      expect(select).toHaveValue('max');
      fireEvent.change(select, { target: { value: 'standard' } });
      await waitFor(() =>
        expect(
          screen.getByText(text(diskCheck(8e9, 0, presetById('1080p')).message))
        ).toBeInTheDocument()
      );
    } finally {
      localStorage.removeItem('om_host_xyz-abcd-pqr');
    }
  });

  it('joins at the bitrate picked, even when storage refuses the write', async () => {
    stubDevices(fakeStream());
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    const onJoin = vi.fn();
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
      openAdvanced();
      const select = await screen.findByLabelText('Recording bitrate');
      fireEvent.change(select, { target: { value: 'high' } });
      expect(select).toHaveValue('high');
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
      fireEvent.click(screen.getByRole('button', { name: 'Join now' }));
      await waitFor(() => expect(onJoin).toHaveBeenCalled());
      expect(recorderBps()).toBe(7_500_000);
    } finally {
      setItem.mockRestore();
    }
  });

  it('shows Standard when the remembered level is not offered at 4K, and joins at Standard', async () => {
    const audio = { kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ sampleRate: 48000 }) };
    const video = {
      kind: 'video',
      enabled: true,
      stop: vi.fn(),
      getSettings: () => ({ width: 3840, height: 2160, frameRate: 30 }),
      getCapabilities: () => ({ width: { max: 3840 }, height: { max: 2160 } }),
    };
    const cam4k = Object.assign(new EventTarget(), {
      getTracks: () => [audio, video],
      getAudioTracks: () => [audio],
      getVideoTracks: () => [video],
    }) as unknown as MediaStream;
    localStorage.setItem('om_quality', '4k');
    localStorage.setItem('om_bitrate', 'max');
    try {
      stubDevices(cam4k);
      const onJoin = vi.fn();
      render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
      openAdvanced();
      await waitFor(() => expect(radio('Quality', '4K')).toBeChecked());
      const select = screen.getByLabelText('Recording bitrate') as HTMLSelectElement;
      expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['Standard · up to 25 Mbps']);
      // The foot prices the selected quality at the level shown (Standard at 4K).
      expect(screen.getByText(`About ${sizePerHour(presetById('4k'), 1)} an hour.`)).toBeInTheDocument();
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
      fireEvent.click(screen.getByRole('button', { name: 'Join now' }));
      await waitFor(() => expect(onJoin).toHaveBeenCalled());
      expect(recorderBps()).toBe(5_000_000);
    } finally {
      localStorage.removeItem('om_quality');
    }
  });

  // Like the disk estimate, the options are for the resolution this camera can
  // deliver: a remembered 4K must not price them at 4K.
  it('sizes the bitrate options for the resolution the camera can deliver', async () => {
    localStorage.setItem('om_quality', '4k');
    localStorage.setItem('om_bitrate', 'max');
    try {
      stubDevices(cam720Stream());
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openAdvanced();
      await waitFor(() => expect(radio('Quality', '720p')).toBeChecked());
      const select = screen.getByLabelText('Recording bitrate') as HTMLSelectElement;
      expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
        'Standard · up to 2.5 Mbps',
        'High · up to 3.75 Mbps',
        'Maximum · up to 5 Mbps',
      ]);
      expect(select).toHaveValue('max');
    } finally {
      localStorage.removeItem('om_quality');
    }
  });

  it('requires a name: Join shows an inline error and focuses Your name when blank', async () => {
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    const nameInput = screen.getByPlaceholderText(/your name/i);
    const join = screen.getByRole('button', { name: /join/i });
    await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
    fireEvent.change(nameInput, { target: { value: '   ' } });
    expect(join).not.toHaveAttribute('aria-disabled');
    fireEvent.click(join);
    expect(screen.getByRole('alert')).toHaveTextContent('Add your name to join.');
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput).toHaveFocus();
    expect(onJoin).not.toHaveBeenCalled();
    fireEvent.change(nameInput, { target: { value: 'Alice' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(join);
    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, false));
  });

  // On a phone the page is one column in DOM order.
  it('puts Join now before the device checks', async () => {
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await waitFor(() => expect(document.getElementById('preflight')).not.toBeNull());
    const checklist = document.getElementById('preflight')!;
    const join = screen.getByRole('button', { name: /join now/i });
    expect(join.compareDocumentPosition(checklist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // Under the checklist they started below the fold even on a laptop, and a
  // guest back after a crash may hold the only copy of their part.
  it('lists backups in the join panel, before the device checks', async () => {
    const fakeFile = new File(['content'], 'openmeet-backup.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([fakeFile]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const backups = await screen.findByRole('heading', { name: 'Backups on this device' });
      await waitFor(() => expect(document.getElementById('preflight')).not.toBeNull());
      const checklist = document.getElementById('preflight')!;
      const invite = screen.getByRole('button', { name: /copy invite link/i });
      expect(backups.compareDocumentPosition(invite) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(backups.compareDocumentPosition(checklist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      findBackupsSpy.mockRestore();
    }
  });

  it('shows a permission error when getUserMedia is denied', async () => {
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockRejectedValue(
      Object.assign(new Error('no'), { name: 'NotAllowedError' })
    );
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/permission/i)).toBeInTheDocument());
    expect(screen.queryByText(/Capturing/)).not.toBeInTheDocument();
  });

  it('renders recording backup, allows download and delete, and revokes URL on unmount', async () => {
    const fakeFile = new File(['content'], 'openmeet-backup.mp4', {
      lastModified: 1700000000000,
    });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups')
      .mockResolvedValue([fakeFile]);
    const deleteBackupSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'deleteBackup')
      .mockResolvedValue(undefined);

    const createObjectURL = vi.fn().mockReturnValue('blob:http://localhost/test-backup');
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    const { container, unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    // Row should be displayed
    const expectedTime = new Date(fakeFile.lastModified).toLocaleString();
    await waitFor(() => {
      expect(screen.getByText(new RegExp(`Recording backup \\(MP4\\) from ${expectedTime}`))).toBeInTheDocument();
    });

    // Download link should have correct href and download attribute
    const downloadLink = screen.getByRole('link', { name: /download/i });
    expect(downloadLink).toHaveAttribute('href', 'blob:http://localhost/test-backup');
    expect(downloadLink).toHaveAttribute('download', 'openmeet-backup.mp4');

    // Delete asks first, then removes the row and calls deleteBackup
    const deleteBtn = screen.getByRole('button', { name: /delete/i });
    fireEvent.click(deleteBtn);
    const question = await asked(DELETE_BACKUP);
    expect(question).toHaveTextContent('It can’t be recovered.');
    expect(await axe(container)).toHaveNoViolations();
    answer(question, 'Delete');

    await waitFor(() => {
      expect(deleteBackupSpy).toHaveBeenCalledWith('openmeet-backup.mp4');
      expect(screen.queryByText(new RegExp(`Recording backup \\(MP4\\) from ${expectedTime}`))).not.toBeInTheDocument();
    });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/test-backup');

    unmount();

    findBackupsSpy.mockRestore();
    deleteBackupSpy.mockRestore();
  });

  it('shows a backup’s size the way the in-call notices do', async () => {
    const bytes = 754_146;
    const fakeFile = new File([new Uint8Array(bytes)], 'openmeet-backup.mp4', {
      lastModified: 1700000000000,
    });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups')
      .mockResolvedValue([fakeFile]);

    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText(/Recording backup \(MP4\) from/)).toBeInTheDocument();
    });

    expect(screen.getByText(`· ${formatBytes(bytes)}`)).toBeInTheDocument();
    expect(screen.queryByText('· 1 MB')).not.toBeInTheDocument();

    findBackupsSpy.mockRestore();
  });

  it('lists screen backups as a screen backup with download and delete controls', async () => {
    const fakeFile = new File(['content'], 'openmeet-backup-screen-1700000000000-xyz-abcd-pqr.mp4', {
      lastModified: 1700000000000,
    });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups')
      .mockResolvedValue([fakeFile]);
    const deleteBackupSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'deleteBackup')
      .mockResolvedValue(undefined);

    const createObjectURL = vi.fn().mockReturnValue('blob:http://localhost/test-screen-backup');
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    const { container, unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    const expectedTime = new Date(fakeFile.lastModified).toLocaleString();
    await waitFor(() => {
      expect(screen.getByText(new RegExp(`Screen backup from ${expectedTime} in room xyz-abcd-pqr`))).toBeInTheDocument();
    });

    const downloadLink = screen.getByRole('link', { name: /download screen backup/i });
    expect(downloadLink).toHaveAttribute('href', 'blob:http://localhost/test-screen-backup');
    expect(downloadLink).toHaveAttribute('download', 'openmeet-backup-screen-1700000000000-xyz-abcd-pqr.mp4');

    const deleteBtn = screen.getByRole('button', { name: /delete screen backup/i });
    fireEvent.click(deleteBtn);
    const question = await asked(DELETE_BACKUP);
    expect(await axe(container)).toHaveNoViolations();
    answer(question, 'Delete');

    await waitFor(() => {
      expect(deleteBackupSpy).toHaveBeenCalledWith('openmeet-backup-screen-1700000000000-xyz-abcd-pqr.mp4');
      expect(screen.queryByText(new RegExp(`Screen backup from ${expectedTime}`))).not.toBeInTheDocument();
    });

    unmount();
    findBackupsSpy.mockRestore();
    deleteBackupSpy.mockRestore();
  });

  it('asks before deleting a backup, and keeps it when the user says no', async () => {
    const fakeFile = new File(['content'], 'openmeet-backup.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([fakeFile]);
    const deleteBackupSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'deleteBackup').mockResolvedValue(undefined);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    try {
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const when = new Date(fakeFile.lastModified).toLocaleString();
      const title = await screen.findByText(`Recording backup (MP4) from ${when}`);
      // Under a heading that says what these are.
      expect(screen.getByRole('heading', { name: 'Backups on this device' })).toBeInTheDocument();
      expect(title.parentElement?.textContent).toMatch(new RegExp(`· ${formatBytes(fakeFile.size)}$`));

      fireEvent.click(screen.getByRole('button', { name: /delete/i }));
      answer(await asked(DELETE_BACKUP), 'Cancel');
      await settle();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(deleteBackupSpy).not.toHaveBeenCalled();
      expect(screen.getByText(`Recording backup (MP4) from ${when}`)).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      findBackupsSpy.mockRestore();
      deleteBackupSpy.mockRestore();
    }
  });

  it('revokes backup object URLs on unmount when not deleted', async () => {
    const fakeFile = new File(['content'], 'openmeet-backup.mp4', {
      lastModified: 1700000000000,
    });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups')
      .mockResolvedValue([fakeFile]);
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = vi.fn().mockReturnValue('blob:http://localhost/test-backup-unmount');
    URL.revokeObjectURL = revokeObjectURL;

    const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('link', { name: /download/i })).toBeInTheDocument();
    });

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/test-backup-unmount');

    findBackupsSpy.mockRestore();
  });

  /** A journal as findTakeJournals hands it back: the lobby reads only these fields. */
  function fakeJournal(
    dirName: string,
    notes: { room: string; hostStartMs: number; take?: number; recordingId?: string },
    bytes: number,
    notesOk = true,
    ended = false
  ): TakeJournal {
    return { dirName, notes: { take: 1, recordingId: 'rec-1', ...notes }, notesOk, bytes, ended } as unknown as TakeJournal;
  }

  const UNSAVED = 'Your last recording wasn’t saved';
  const unsavedRow = (when: string, size = '2.5 GB') => `Take 1 · ${when} · ${size}`;

  /** A lobby holding one unsaved recording of this room, with the journal listing mocked. */
  async function renderUnsaved() {
    const hostStartMs = 1759824000000;
    const when = new Date(hostStartMs).toLocaleString();
    const journal = fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs }, 2_500_000_000);
    const findJournalsSpy = vi
      .spyOn(await import('@/lib/take-journal'), 'findTakeJournals')
      .mockResolvedValue([journal]);
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByText(unsavedRow(when));
    return { journal, when, findJournalsSpy, container };
  }

  const saveButton = (when: string) =>
    screen.getByRole('button', { name: `Save to folder: unsaved recording from ${when}` });
  /** The status lines about a save: the preview has one of its own, about the microphone. */
  const saveStatus = () =>
    screen.queryAllByRole('status').filter((line) => /Sav(ed|ing)/.test(line.textContent ?? ''));

  it('lists this room’s unfinished recording and hides another room’s', async () => {
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
      fakeJournal(JOURNAL_B, { room: 'klm-nopq-rst', hostStartMs: 1759800000000 }, 1_000_000),
      // Readable, but it names this room from another room's directory.
      fakeJournal(JOURNAL_C, { room: 'xyz-abcd-pqr', hostStartMs: 1759752000000 }, 1_000_000),
    ]);
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const when = new Date(1759824000000).toLocaleString();
      expect(await screen.findByText(unsavedRow(when))).toBeInTheDocument();
      expect(screen.getAllByText(UNSAVED)).toHaveLength(1);
      expect(screen.queryByText(new Date(1759800000000).toLocaleString(), { exact: false })).not.toBeInTheDocument();
      expect(screen.queryByText(new Date(1759752000000).toLocaleString(), { exact: false })).not.toBeInTheDocument();
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  it('puts the unsaved recording above the backups list and before the device checks', async () => {
    const fakeFile = new File(['content'], 'openmeet-backup.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([fakeFile]);
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
    ]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const backups = await screen.findByRole('heading', { name: 'Backups on this device' });
      const unsaved = await screen.findByText(UNSAVED);
      const nameInput = screen.getByLabelText('Your name');
      await waitFor(() => expect(document.getElementById('preflight')).not.toBeNull());
      const checklist = document.getElementById('preflight')!;
      const invite = screen.getByRole('button', { name: /copy invite link/i });
      expect(unsaved.compareDocumentPosition(invite) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(unsaved.compareDocumentPosition(backups) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(backups.compareDocumentPosition(nameInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(unsaved.compareDocumentPosition(checklist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      findBackupsSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  it('puts the unsaved recording first in the host’s column, before the note that this browser can’t save', async () => {
    localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
    const { findJournalsSpy, container } = await renderUnsaved();
    try {
      const order = [
        screen.getByText(UNSAVED),
        // jsdom has no folder picker, so this page has that note as well.
        screen.getByText('This browser can’t save recordings'),
        screen.getByText('You’re hosting'),
        screen.getByRole('heading', { level: 1 }),
      ];
      for (const [i, el] of order.slice(1).entries())
        expect(order[i]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      findJournalsSpy.mockRestore();
      localStorage.removeItem('om_host_xyz-abcd-pqr');
    }
  });

  it('says once that a recording was not saved, not again when one of two rows goes', async () => {
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
      fakeJournal('openmeet-take-1759812000000-xyz-abcd-pqr', { room: 'xyz-abcd-pqr', hostStartMs: 1759812000000 }, 1_000_000),
    ]);
    const deleteSpy = vi.spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal').mockResolvedValue(undefined);
    try {
      render(<Announcer />);
      const said = spoken();
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const buttons = await screen.findAllByRole('button', { name: /^Delete unsaved recording/ });
      // An effect says it, so on a busy computer it comes a moment after the rows.
      await waitFor(() => expect(said()).toEqual(['2 recordings weren’t saved']));
      fireEvent.click(buttons[0]!);
      answer(await asked(DELETE_UNSAVED), 'Delete');
      await waitFor(() => expect(screen.getByText(UNSAVED)).toBeInTheDocument());
      expect(said()).toEqual(['2 recordings weren’t saved']);
    } finally {
      findJournalsSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('shows no unsaved recording when this browser holds none', async () => {
    const { request } = takeHeldElsewhere();
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([]);
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await waitFor(() => expect(findJournalsSpy).toHaveBeenCalled());
      await settle();
      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
      // Nothing to hide, so the room's lock is never asked for.
      expect(request).not.toHaveBeenCalled();
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  it('lists every unfinished recording of this room', async () => {
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
      fakeJournal('openmeet-take-1759812000000-xyz-abcd-pqr', { room: 'xyz-abcd-pqr', hostStartMs: 1759812000000 }, 1_000_000),
    ]);
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const first = await screen.findByText(unsavedRow(new Date(1759824000000).toLocaleString()));
      const second = screen.getByText(unsavedRow(new Date(1759812000000).toLocaleString(), '1 MB'));
      expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByText('2 recordings weren’t saved')).toBeInTheDocument();
      expect(screen.queryByText(UNSAVED)).toBeNull();
      for (const row of [first, second]) {
        const buttons = within(row.closest('li')!).getAllByRole('button');
        expect(buttons.map((b) => b.textContent)).toEqual(['Save to folder', 'Delete']);
        // The name holds the words on the button (WCAG 2.5.3) and says which row it is for.
        for (const b of buttons) expect(b.getAttribute('aria-label')).toMatch(new RegExp(`^${b.textContent}\\b.* from `));
      }
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  it('does not open another room’s journal when the slug is only its tail', async () => {
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_B, { room: 'klm-nopq-rst', hostStartMs: 1759800000000 }, 1_000_000),
    ]);
    try {
      render(<Lobby slug="nopq-rst" onJoin={vi.fn()} />);
      await waitFor(() => expect(findJournalsSpy).toHaveBeenCalled());
      await settle();
      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /delete unsaved recording/i })).not.toBeInTheDocument();
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  it('re-reads the journals when the room changes', async () => {
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
    ]);
    try {
      const { rerender } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await screen.findByText(UNSAVED);
      findJournalsSpy.mockResolvedValue([]);
      rerender(<Lobby slug="klm-nopq-rst" onJoin={vi.fn()} />);
      await waitFor(() =>
        expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument()
      );
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  it('ignores a slow journal response from a previous room', async () => {
    let resolveFirst!: (value: TakeJournal[]) => void;
    const slowFirst = new Promise<TakeJournal[]>((res) => {
      resolveFirst = res;
    });
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals')
      .mockReturnValueOnce(slowFirst)
      .mockResolvedValueOnce([]);

    try {
      const { rerender } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      rerender(<Lobby slug="klm-nopq-rst" onJoin={vi.fn()} />);
      await settle();

      await act(async () => {
        resolveFirst([
          fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
        ]);
      });
      await settle();

      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  it('hides the unsaved recording while another tab records this room', async () => {
    const { request } = takeHeldElsewhere();
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
      fakeJournal('openmeet-take-1759812000000-xyz-abcd-pqr', { room: 'xyz-abcd-pqr', hostStartMs: 1759812000000 }, 1_000_000),
    ]);
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await waitFor(() => expect(findJournalsSpy).toHaveBeenCalled());
      await settle();
      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /delete unsaved recording/i })).not.toBeInTheDocument();
      // One lock for the room, not one per row.
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0]![0]).toBe('openmeet-take:xyz-abcd-pqr');
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  it('asks before deleting an unsaved recording, and keeps it when the user says no', async () => {
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
    ]);
    const deleteJournalSpy = vi.spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal').mockResolvedValue(undefined);
    try {
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const when = new Date(1759824000000).toLocaleString();
      await screen.findByText(unsavedRow(when));
      fireEvent.click(screen.getByRole('button', { name: /delete unsaved recording/i }));
      const question = await asked(DELETE_UNSAVED);
      expect(question).toHaveTextContent('It can’t be recovered.');
      expect(await axe(container)).toHaveNoViolations();
      answer(question, 'Cancel');
      await settle();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(deleteJournalSpy).not.toHaveBeenCalled();
      expect(screen.getByText(unsavedRow(when))).toBeInTheDocument();
    } finally {
      findJournalsSpy.mockRestore();
      deleteJournalSpy.mockRestore();
    }
  });

  it('deletes the unsaved recording when the user confirms', async () => {
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
    ]);
    const deleteJournalSpy = vi.spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal').mockResolvedValue(undefined);
    try {
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const when = new Date(1759824000000).toLocaleString();
      await screen.findByText(unsavedRow(when));
      fireEvent.click(screen.getByRole('button', { name: `Delete unsaved recording from ${when}` }));
      answer(await asked(DELETE_UNSAVED), 'Delete');
      await waitFor(() => {
        expect(deleteJournalSpy).toHaveBeenCalledWith(JOURNAL_A);
        expect(screen.queryByText(unsavedRow(when))).not.toBeInTheDocument();
      });
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      findJournalsSpy.mockRestore();
      deleteJournalSpy.mockRestore();
    }
  });

  it('asks for a folder once and reports the files it saved', async () => {
    // Removal that must fail this test: the save handler, or the setJournals filter.
    const { journal, when, findJournalsSpy } = await renderUnsaved();
    const folder = { getFileHandle: vi.fn() } as unknown as FsDirectoryHandle;
    const pickSpy = vi
      .spyOn(await import('@/lib/fs-writer'), 'pickRecordingDirectory')
      .mockResolvedValue(folder);
    const saveSpy = vi.spyOn(await import('@/lib/take-recovery'), 'saveRecoveredTake').mockResolvedValue({
      files: [{ name: 'guest_r.mp4', bytes: 1024, source: 'journal' }],
      json: 'sync_rec-1.json',
      chapters: false,
    });
    try {
      fireEvent.click(saveButton(when));
      const line = await screen.findByText('Saved 1 file to your folder.');

      expect(line).toHaveAttribute('role', 'status');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(pickSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy).toHaveBeenCalledWith(journal, folder);
      expect(screen.queryByText(unsavedRow(when))).not.toBeInTheDocument();
    } finally {
      pickSpy.mockRestore();
      saveSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  it('changes nothing when the folder prompt is cancelled', async () => {
    // Removal that must fail this test: the if (!folder) return.
    const { when, findJournalsSpy } = await renderUnsaved();
    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    const pickSpy = vi
      .spyOn(await import('@/lib/fs-writer'), 'pickRecordingDirectory')
      .mockRejectedValue(abort);
    const saveSpy = vi.spyOn(await import('@/lib/take-recovery'), 'saveRecoveredTake').mockResolvedValue({
      files: [],
      json: 'sync_rec-1.json',
      chapters: false,
    });
    try {
      fireEvent.click(saveButton(when));
      await waitFor(() => expect(pickSpy).toHaveBeenCalledTimes(1));
      await settle();

      expect(saveSpy).not.toHaveBeenCalled();
      expect(screen.getByText(unsavedRow(when))).toBeInTheDocument();
      expect(saveStatus()).toEqual([]);
    } finally {
      pickSpy.mockRestore();
      saveSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  it('does not start a second save while one is running', async () => {
    // Removal that must fail this test: the savingRef guard.
    const { when, findJournalsSpy } = await renderUnsaved();
    const folder = { getFileHandle: vi.fn() } as unknown as FsDirectoryHandle;
    let answer!: (dir: FsDirectoryHandle) => void;
    const pickSpy = vi
      .spyOn(await import('@/lib/fs-writer'), 'pickRecordingDirectory')
      .mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const saveSpy = vi.spyOn(await import('@/lib/take-recovery'), 'saveRecoveredTake').mockResolvedValue({
      files: [],
      json: 'sync_rec-1.json',
      chapters: false,
    });
    try {
      fireEvent.click(saveButton(when));
      fireEvent.click(saveButton(when));
      answer(folder);
      await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
      await settle();

      expect(pickSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy).toHaveBeenCalledTimes(1);
    } finally {
      pickSpy.mockRestore();
      saveSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  it('keeps the row and says so when the sync file could not be written', async () => {
    // Removal that must fail this test: the result.json === null branch.
    const { when, findJournalsSpy } = await renderUnsaved();
    const folder = { getFileHandle: vi.fn() } as unknown as FsDirectoryHandle;
    const pickSpy = vi
      .spyOn(await import('@/lib/fs-writer'), 'pickRecordingDirectory')
      .mockResolvedValue(folder);
    const saveSpy = vi.spyOn(await import('@/lib/take-recovery'), 'saveRecoveredTake').mockResolvedValue({
      files: [{ name: 'guest_r.mp4', bytes: 1024, source: 'journal' }],
      json: null,
      chapters: false,
      kept: true,
    });
    try {
      fireEvent.click(saveButton(when));
      const line = await screen.findByRole('alert');

      expect(line.textContent).toBe(
        'Saved 1 file to your folder. The sync file could not be written. The unsaved recording is still here: try again, or choose another folder.'
      );
      expect(saveStatus()).toEqual([]);
      expect(screen.getByText(unsavedRow(when))).toBeInTheDocument();
    } finally {
      pickSpy.mockRestore();
      saveSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  it('keeps the row and names the files that were not saved', async () => {
    const { when, findJournalsSpy } = await renderUnsaved();
    const folder = { getFileHandle: vi.fn() } as unknown as FsDirectoryHandle;
    const pickSpy = vi
      .spyOn(await import('@/lib/fs-writer'), 'pickRecordingDirectory')
      .mockResolvedValue(folder);
    const saveSpy = vi.spyOn(await import('@/lib/take-recovery'), 'saveRecoveredTake').mockResolvedValue({
      files: [
        { name: 'guest_r.mp4', bytes: 1024, source: 'journal' },
        { name: 'host_r.mp4', bytes: 2048, source: 'backup' },
        { name: 'guest2_r.mp4', bytes: 512, source: 'failed', reason: 'rebuilt only in part' },
        { name: 'guest2_r.wav', bytes: 0, source: 'failed', reason: 'nothing was committed' },
      ],
      json: 'sync_rec-1.json',
      chapters: false,
      kept: true,
      unsaved: ['guest2_r.mp4'],
    });
    try {
      fireEvent.click(saveButton(when));
      const line = await screen.findByRole('alert');

      expect(line.textContent).toBe(
        'Saved 2 files to your folder. Not saved: guest2_r.mp4. ' +
          'The unsaved recording is still here: try again, or choose another folder.'
      );
      expect(saveStatus()).toEqual([]);
      expect(screen.getByText(unsavedRow(when))).toBeInTheDocument();
      // The row can be saved again.
      expect(saveButton(when)).not.toHaveAttribute('aria-disabled');
    } finally {
      pickSpy.mockRestore();
      saveSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  it('says so when the host’s own file could not be copied, though the rest was saved', async () => {
    const { when, findJournalsSpy } = await renderUnsaved();
    const folder = { getFileHandle: vi.fn() } as unknown as FsDirectoryHandle;
    const pickSpy = vi
      .spyOn(await import('@/lib/fs-writer'), 'pickRecordingDirectory')
      .mockResolvedValue(folder);
    const saveSpy = vi.spyOn(await import('@/lib/take-recovery'), 'saveRecoveredTake').mockResolvedValue({
      files: [
        { name: 'guest_r.mp4', bytes: 1024, source: 'journal' },
        { name: 'host_r.mp4', bytes: 0, source: 'failed', reason: 'backup unavailable' },
      ],
      json: 'sync_rec-1.json',
      chapters: false,
      unsaved: ['host_r.mp4'],
    });
    try {
      fireEvent.click(saveButton(when));
      const line = await screen.findByRole('alert');

      expect(line.textContent).toBe('Saved 1 file to your folder. Not saved: host_r.mp4.');
      expect(screen.queryByText(unsavedRow(when))).not.toBeInTheDocument();
    } finally {
      pickSpy.mockRestore();
      saveSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  it('holds Save and Delete back while a rebuild runs, and says it is running', async () => {
    const { when, findJournalsSpy, container } = await renderUnsaved();
    const folder = { getFileHandle: vi.fn() } as unknown as FsDirectoryHandle;
    const pickSpy = vi
      .spyOn(await import('@/lib/fs-writer'), 'pickRecordingDirectory')
      .mockResolvedValue(folder);
    let finish!: (result: { files: []; json: string; chapters: boolean }) => void;
    const saveSpy = vi
      .spyOn(await import('@/lib/take-recovery'), 'saveRecoveredTake')
      .mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const deleteSpy = vi
      .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
      .mockResolvedValue(undefined);
    const deleteButton = () => screen.getByRole('button', { name: `Delete unsaved recording from ${when}` });
    try {
      fireEvent.click(saveButton(when));
      const running = await screen.findByText(
        'Saving the recording to your folder. Keep this tab open until it finishes.'
      );

      expect(running).toHaveAttribute('role', 'status');
      expect(saveButton(when)).toHaveAttribute('aria-disabled', 'true');
      expect(deleteButton()).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(deleteButton());
      await settle();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(deleteSpy).not.toHaveBeenCalled();
      expect(await axe(container)).toHaveNoViolations();

      await act(async () => { finish({ files: [], json: 'sync_rec-1.json', chapters: false }); });
      expect(screen.queryByText(/^Saving the recording/)).not.toBeInTheDocument();
      expect(screen.queryByText(unsavedRow(when))).not.toBeInTheDocument();
    } finally {
      pickSpy.mockRestore();
      saveSpy.mockRestore();
      deleteSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  for (const press of ['save', 'delete'] as const) {
    it(`does not ${press} under a take another tab started after this page opened`, async () => {
      const { request } = takeHeldElsewhere();
      let recording = false;
      request.mockImplementation(async (name: string, _opts: unknown, cb: (lock: unknown) => unknown) =>
        cb(recording && name === 'openmeet-take:xyz-abcd-pqr' ? null : {})
      );
      const { when, findJournalsSpy, container } = await renderUnsaved();
      const folder = { getFileHandle: vi.fn() } as unknown as FsDirectoryHandle;
      const pickSpy = vi
        .spyOn(await import('@/lib/fs-writer'), 'pickRecordingDirectory')
        .mockResolvedValue(folder);
      const saveSpy = vi.spyOn(await import('@/lib/take-recovery'), 'saveRecoveredTake').mockResolvedValue({
        files: [],
        json: 'sync_rec-1.json',
        chapters: false,
      });
      const deleteSpy = vi
        .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
        .mockResolvedValue(undefined);
      try {
        // The row was listed with the lock free; a take starts in another tab.
        recording = true;
        fireEvent.click(
          press === 'save'
            ? saveButton(when)
            : screen.getByRole('button', { name: `Delete unsaved recording from ${when}` })
        );
        if (press === 'delete') answer(await asked(DELETE_UNSAVED), 'Delete');
        const line = await screen.findByRole('alert');

        expect(line.textContent).toBe(
          'Another tab in this browser is recording this room, so nothing was changed here. ' +
            'End that recording, then reload this page.'
        );
        expect(screen.queryByText(unsavedRow(when))).not.toBeInTheDocument();
        expect(saveSpy).not.toHaveBeenCalled();
        expect(deleteSpy).not.toHaveBeenCalled();
        expect(await axe(container)).toHaveNoViolations();
      } finally {
        pickSpy.mockRestore();
        saveSpy.mockRestore();
        deleteSpy.mockRestore();
        findJournalsSpy.mockRestore();
      }
    });
  }

  it('still deletes an unsaved recording beside Save', async () => {
    // Removal that must fail this test: the Delete button's onClick.
    const { journal, when, findJournalsSpy, container } = await renderUnsaved();
    const deleteSpy = vi
      .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
      .mockResolvedValue(undefined);
    try {
      fireEvent.click(screen.getByRole('button', { name: `Delete unsaved recording from ${when}` }));
      answer(await asked(DELETE_UNSAVED), 'Delete');
      await waitFor(() => expect(screen.queryByText(unsavedRow(when))).not.toBeInTheDocument());

      expect(deleteSpy).toHaveBeenCalledWith(journal.dirName);
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      deleteSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  it.each([
    ['cannot be read', {}, false],
    ['was never written', { recordingId: '' }, true],
  ])('lists an unfinished recording whose record %s', async (_why, notes, notesOk) => {
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000, ...notes }, 1_000_000, notesOk),
    ]);
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const when = new Date(1759824000000).toLocaleString();
      // The number of the take is a placeholder then, so it is left out.
      expect(await screen.findByText(`${when} · 1 MB`)).toBeInTheDocument();
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  async function mockFinishedCopy() {
    const hostStartMs = 1759824000000;
    const when = new Date(hostStartMs).toLocaleString();
    const copy: FinishedTakeJournal = { dirName: JOURNAL_A, room: 'xyz-abcd-pqr', startedMs: hostStartMs, bytes: 1_000_000 };
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([]);
    const findFinishedSpy = vi.spyOn(await import('@/lib/take-journal'), 'findFinishedTakeJournals').mockResolvedValue([copy]);
    const renderLobby = () => render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    return { when, findJournalsSpy, findFinishedSpy, renderLobby };
  }

  it('lists a finished copy that could not be deleted with Delete only, even with no unsaved recordings', async () => {
    const { when, findJournalsSpy, findFinishedSpy, renderLobby } = await mockFinishedCopy();
    try {
      const { container } = renderLobby();
      const title = await screen.findByText('openMeet no longer needs this copy, but the browser could not delete it.');
      expect(title).toBeInTheDocument();
      const row = screen.getByText(`${when} · 1 MB`);
      const buttons = within(row.closest('li')!).getAllByRole('button');
      expect(buttons.map((b) => b.textContent)).toEqual(['Delete']);
      expect(buttons[0]).toHaveAttribute('aria-label', `Delete copy from ${when}`);
      expect(screen.queryByRole('button', { name: /save to folder/i })).not.toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      findJournalsSpy.mockRestore();
      findFinishedSpy.mockRestore();
    }
  });

  it('announces the undeletable copy title once and not again when Delete is pressed', async () => {
    const { when, findJournalsSpy, findFinishedSpy, renderLobby } = await mockFinishedCopy();
    const deleteSpy = vi
      .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
      .mockRejectedValue(Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' }));
    const finishedTitle = 'openMeet no longer needs this copy, but the browser could not delete it.';
    try {
      render(<Announcer />);
      const said = spoken();
      renderLobby();
      const btn = await screen.findByRole('button', { name: `Delete copy from ${when}` });
      await waitFor(() => expect(said()).toEqual([finishedTitle]));
      fireEvent.click(btn);
      await screen.findByRole('alert');
      expect(said()).toEqual([finishedTitle]);
    } finally {
      findJournalsSpy.mockRestore();
      findFinishedSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('keeps an undeletable copy and shows an alert when Delete rejects', async () => {
    const { when, findJournalsSpy, findFinishedSpy, renderLobby } = await mockFinishedCopy();
    const deleteSpy = vi
      .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
      .mockRejectedValue(Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' }));
    try {
      renderLobby();
      fireEvent.click(await screen.findByRole('button', { name: `Delete copy from ${when}` }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe('This copy could not be deleted. Close other openMeet tabs, then try again.');
      expect(screen.getByText(`${when} · 1 MB`)).toBeInTheDocument();
    } finally {
      findJournalsSpy.mockRestore();
      findFinishedSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('deletes an undeletable copy without a confirmation dialog when Delete succeeds', async () => {
    const { when, findJournalsSpy, findFinishedSpy, renderLobby } = await mockFinishedCopy();
    const deleteSpy = vi.spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal').mockResolvedValue(undefined);
    try {
      renderLobby();
      fireEvent.click(await screen.findByRole('button', { name: `Delete copy from ${when}` }));
      await waitFor(() => {
        expect(deleteSpy).toHaveBeenCalledWith(JOURNAL_A);
        expect(screen.queryByText(`${when} · 1 MB`)).not.toBeInTheDocument();
      });
      expect(screen.queryByRole('alertdialog')).toBeNull();
    } finally {
      findJournalsSpy.mockRestore();
      findFinishedSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it.each(['unsaved', 'short', 'finished'] as const)(
    'clears the delete alert after a retry succeeds on a %s row',
    async (kind) => {
      // Removal that must fail this test: setSaveNote(null) in deleteCopy.
      const hostStartMs = 1759824000000;
      const when = new Date(hostStartMs).toLocaleString();
      const findJournalsSpy = vi
        .spyOn(await import('@/lib/take-journal'), 'findTakeJournals')
        .mockResolvedValue(
          kind === 'finished'
            ? []
            : [fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs }, 2_500_000_000, true, kind === 'short')]
        );
      const findFinishedSpy = vi
        .spyOn(await import('@/lib/take-journal'), 'findFinishedTakeJournals')
        .mockResolvedValue(
          kind === 'finished'
            ? [{ dirName: JOURNAL_A, room: 'xyz-abcd-pqr', startedMs: hostStartMs, bytes: 1_000_000 }]
            : []
        );
      const deleteSpy = vi
        .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
        .mockRejectedValueOnce(Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' }))
        .mockResolvedValueOnce(undefined);
      const buttonName = kind === 'finished' ? `Delete copy from ${when}` : `Delete unsaved recording from ${when}`;
      try {
        render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
        const btn = await screen.findByRole('button', { name: buttonName });
        fireEvent.click(btn);
        if (kind !== 'finished') answer(await asked(DELETE_UNSAVED), 'Delete');
        await screen.findByRole('alert');

        fireEvent.click(screen.getByRole('button', { name: buttonName }));
        if (kind !== 'finished') answer(await asked(DELETE_UNSAVED), 'Delete');
        await waitFor(() => {
          expect(screen.queryByRole('button', { name: buttonName })).not.toBeInTheDocument();
        });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      } finally {
        findJournalsSpy.mockRestore();
        findFinishedSpy.mockRestore();
        deleteSpy.mockRestore();
      }
    }
  );

  it('re-mounts the alert when Delete on a finished row is refused twice', async () => {
    // Removal that must fail this test: clearing saveNote before the await in deleteCopy.
    const { when, findJournalsSpy, findFinishedSpy, renderLobby } = await mockFinishedCopy();
    const deleteSpy = vi
      .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
      .mockRejectedValue(Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' }));
    try {
      renderLobby();
      const btn = await screen.findByRole('button', { name: `Delete copy from ${when}` });
      fireEvent.click(btn);
      const firstAlert = await screen.findByRole('alert');
      fireEvent.click(btn);
      await waitFor(() => {
        const next = screen.getByRole('alert');
        expect(next).not.toBe(firstAlert);
      });
    } finally {
      findJournalsSpy.mockRestore();
      findFinishedSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('does not delete a finished row while another tab holds the take lock', async () => {
    // Removal that must fail this test: calling recordingElsewhere() in deleteCopy for finished rows.
    const { request } = takeHeldElsewhere();
    let recording = false;
    request.mockImplementation(async (name: string, _opts: unknown, cb: (lock: unknown) => unknown) =>
      cb(recording && name === 'openmeet-take:xyz-abcd-pqr' ? null : {})
    );
    const { when, findJournalsSpy, findFinishedSpy, renderLobby } = await mockFinishedCopy();
    const deleteSpy = vi
      .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
      .mockResolvedValue(undefined);
    try {
      renderLobby();
      const btn = await screen.findByRole('button', { name: `Delete copy from ${when}` });
      recording = true;
      fireEvent.click(btn);
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(
        'Another tab in this browser is recording this room, so nothing was changed here. ' +
          'End that recording, then reload this page.'
      );
      expect(deleteSpy).not.toHaveBeenCalled();
      expect(screen.queryByText(`${when} · 1 MB`)).not.toBeInTheDocument();
    } finally {
      findJournalsSpy.mockRestore();
      findFinishedSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('re-reads the crash copy at Save to folder and refuses when it is gone', async () => {
    // Removal that must fail this test: the findTakeJournals re-read and !now guard in saveUnsaved.
    const { when, findJournalsSpy } = await renderUnsaved();
    const fresh = fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000, true, true);
    const other = fakeJournal('openmeet-take-1759800000000-xyz-abcd-pqr', { room: 'xyz-abcd-pqr', hostStartMs: 1759800000000 }, 1_000_000, true, false);
    const folder = { getFileHandle: vi.fn() } as unknown as FsDirectoryHandle;
    const pickSpy = vi
      .spyOn(await import('@/lib/fs-writer'), 'pickRecordingDirectory')
      .mockResolvedValue(folder);
    const saveSpy = vi.spyOn(await import('@/lib/take-recovery'), 'saveRecoveredTake').mockResolvedValue({
      files: [{ name: 'guest_r.mp4', bytes: 1024, source: 'journal' }],
      json: 'sync_rec-1.json',
      chapters: false,
    });
    try {
      findJournalsSpy.mockResolvedValueOnce([other, fresh]);
      fireEvent.click(saveButton(when));
      await waitFor(() => expect(saveSpy).toHaveBeenCalledWith(fresh, folder));

      pickSpy.mockClear();
      saveSpy.mockClear();
      cleanup();
      const { when: w, findJournalsSpy: f } = await renderUnsaved();
      f.mockResolvedValueOnce([]);
      fireEvent.click(saveButton(w));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(
        'This copy could not be read, so nothing was saved. Reload this page to see what is still here.'
      );
      expect(saveSpy).not.toHaveBeenCalled();
      expect(screen.getByText(unsavedRow(w))).toBeInTheDocument();
      f.mockRestore();
    } finally {
      pickSpy.mockRestore();
      saveSpy.mockRestore();
      findJournalsSpy.mockRestore();
    }
  });

  it('orders the unsaved title before the missing-part title when both exist', async () => {
    // Change that must fail this test: rendering the unsaved callout after the short callout.
    const shortTitle = "This take was saved, but part of a guest's recording is missing in your folder.";
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000, true, true),
      fakeJournal('openmeet-take-1759800000000-xyz-abcd-pqr', { room: 'xyz-abcd-pqr', hostStartMs: 1759800000000 }, 1_000_000, true, false),
    ]);
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const unsavedEl = await screen.findByText(UNSAVED);
      const shortEl = screen.getByText(shortTitle);
      expect(unsavedEl.compareDocumentPosition(shortEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  it('keeps the unsaved recording and shows an alert when Delete rejects', async () => {
    const { when, findJournalsSpy } = await renderUnsaved();
    const deleteSpy = vi
      .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
      .mockRejectedValue(Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' }));
    try {
      fireEvent.click(screen.getByRole('button', { name: `Delete unsaved recording from ${when}` }));
      answer(await asked(DELETE_UNSAVED), 'Delete');
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe('This copy could not be deleted. Close other openMeet tabs, then try again.');
      expect(screen.getByText(unsavedRow(when))).toBeInTheDocument();
    } finally {
      findJournalsSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('lists finished copies only after findTakeJournals settles, and hides them under a held take lock', async () => {
    const order: string[] = [];
    let releaseFirst!: (v: TakeJournal[]) => void;
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockImplementation(() => {
      order.push('take-start');
      return new Promise((r) => {
        releaseFirst = (v) => {
          order.push('take-end');
          r(v);
        };
      });
    });
    const copy: FinishedTakeJournal = { dirName: JOURNAL_A, room: 'xyz-abcd-pqr', startedMs: 1759824000000, bytes: 1_000_000 };
    const findFinishedSpy = vi.spyOn(await import('@/lib/take-journal'), 'findFinishedTakeJournals').mockImplementation(async () => {
      order.push('finished-start');
      return [copy];
    });
    const { request } = takeHeldElsewhere();
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await settle();
      expect(order).toEqual(['take-start']);
      await act(async () => {
        releaseFirst([]);
      });
      await waitFor(() => expect(findFinishedSpy).toHaveBeenCalledTimes(1));
      await settle();
      expect(order).toEqual(['take-start', 'take-end', 'finished-start']);
      expect(screen.queryByText('openMeet no longer needs this copy, but the browser could not delete it.')).not.toBeInTheDocument();
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      findJournalsSpy.mockRestore();
      findFinishedSpy.mockRestore();
    }
  });

  it('lists an ended short take in its own missing-part callout and announces its title once', async () => {
    const hostStartMs = 1759824000000;
    const when = new Date(hostStartMs).toLocaleString();
    const shortTitle = "This take was saved, but part of a guest's recording is missing in your folder.";
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs }, 2_500_000_000, true, true),
    ]);
    const deleteSpy = vi
      .spyOn(await import('@/lib/take-journal'), 'deleteTakeJournal')
      .mockRejectedValue(Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' }));
    try {
      render(<Announcer />);
      const said = spoken();
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      expect(await screen.findByText(shortTitle)).toBeInTheDocument();
      expect(screen.getByText('This browser may still have it.')).toBeInTheDocument();
      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
      const row = screen.getByText(unsavedRow(when));
      const buttons = within(row.closest('li')!).getAllByRole('button');
      expect(buttons.map((b) => b.textContent)).toEqual(['Save to folder', 'Delete']);
      await waitFor(() => expect(said()).toEqual([shortTitle]));
      fireEvent.click(buttons[1]!);
      answer(await asked(DELETE_UNSAVED), 'Delete');
      await screen.findByRole('alert');
      expect(said()).toEqual([shortTitle]);
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      findJournalsSpy.mockRestore();
      deleteSpy.mockRestore();
    }
  });

  it('shows no unsaved recording on the producer or present-only pages', async () => {
    const findJournalsSpy = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([
      fakeJournal(JOURNAL_A, { room: 'xyz-abcd-pqr', hostStartMs: 1759824000000 }, 2_500_000_000),
    ]);
    try {
      const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} producer />);
      await waitFor(() => expect(findJournalsSpy).toHaveBeenCalled());
      await settle();
      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
      unmount();
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} present />);
      await settle();
      expect(screen.queryByText(UNSAVED)).not.toBeInTheDocument();
    } finally {
      findJournalsSpy.mockRestore();
    }
  });

  it('shows no backups on the producer or present-only pages', async () => {
    const file = new File(['a'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    try {
      const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} producer />);
      await waitFor(() => expect(findBackupsSpy).toHaveBeenCalled());
      await settle();
      expect(screen.queryByRole('heading', { name: 'Backups on this device' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Send to host:/ })).toBeNull();
      unmount();

      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} present />);
      await settle();
      expect(screen.queryByRole('heading', { name: 'Backups on this device' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Send to host:/ })).toBeNull();
    } finally {
      findBackupsSpy.mockRestore();
    }
  });

  it('shows guest recording disclosure when viewer is not host', async () => {
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    expect(
      screen.getByText(
        'The host may record this call. This browser can’t record, so your camera, mic and any screen you share are not saved. Your chat is saved on the host’s computer, not on a server. You’ll see a red REC badge while recording.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/You can record this call/i)).not.toBeInTheDocument();
    // Let the in-flight getUserMedia/enumerateDevices chain settle so it
    // doesn't update state after the test (and its act() scope) has returned.
    await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
  });

  it('shows host recording disclosure when viewer is host (host token present)', async () => {
    stubSavingBrowser();
    localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      expect(
        screen.getByText('Recordings save to this computer. Everyone sees a notice when recording starts.')
      ).toBeInTheDocument();
      expect(screen.queryByText(/(You can|The host (can|may)) record this call/i)).not.toBeInTheDocument();
      await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
    } finally {
      localStorage.removeItem('om_host_xyz-abcd-pqr');
    }
  });

  it('tells the guest about error reporting before they join, on a build with a Sentry DSN', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const notice = screen.getByText(/Error reports and page-load timings go to Sentry\./);
      const consent = screen.getByText(/The host may record this call\./);
      expect(consent.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('tells a producer about error reporting too', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} producer />);
      expect(screen.getByText(/sends error reports and page-load timings to Sentry/)).toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('tells a present-only screen about error reporting, under its recording notice', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} present />);
      const notice = screen.getByText(/sends error reports and page-load timings to Sentry/);
      const consent = screen.getByText(/your shared screen is not saved\. Your chat is saved on the host’s computer/);
      expect(consent.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('tells the visitor about error reporting on solo recording too', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} solo />);
      expect(screen.getByText(/sends error reports and page-load timings to Sentry/)).toBeInTheDocument();
      await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('tells the visitor about error reporting on the check-your-setup link too', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} checkOnly />);
      expect(screen.getByText(/Error reports and page-load timings go to Sentry\./)).toBeInTheDocument();
      await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('copyLink copies origin and pathname without query string', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    window.history.pushState({}, '', '/r/xyz-abcd-pqr/?producer=1');

    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} producer />);
    const copyBtn = screen.getByRole('button', { name: /copy invite link/i });
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(writeText).toHaveBeenCalledWith(`${location.origin}/r/xyz-abcd-pqr/`);
    expect(screen.getByRole('button', { name: 'Link copied' })).toBeInTheDocument();
  });

  // A plain-http self-host has no clipboard, and a denied permission rejects:
  // either way the button says what to do instead, and never "Link copied".
  it.each([
    ['there is no clipboard', {}],
    ['the browser refuses the write', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } }],
  ])('says so when the invite link cannot be copied: %s', async (_why, clipboard) => {
    Object.assign(navigator, clipboard);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }));

    expect(await screen.findByRole('button', { name: 'Couldn’t copy — use the address bar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Link copied' })).toBeNull();
  });

  it('tells the host how to build the check link by hand when the browser refuses it', async () => {
    localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
    try {
      Object.assign(navigator, { clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const checkLink = await screen.findByRole('button', { name: 'Copy check link' });
      expect(checkLink.closest('details')!.open).toBe(false);
      fireEvent.click(checkLink);

      expect(await screen.findByRole('button', { name: 'Couldn’t copy' })).toBeInTheDocument();
      expect(screen.getByText('Add ?check=1 to this page’s address.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Link copied' })).toBeNull();
      // The copy buttons keep a state each.
      expect(screen.getByRole('button', { name: 'Copy link only' })).toBeInTheDocument();
    } finally {
      localStorage.removeItem('om_host_xyz-abcd-pqr');
    }
  });

  it('producer copy in lobby says watching and not recorded, with no recording claim or quality picker', async () => {
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} producer />);
    expect(screen.getByText(/You’ll watch the call without being recorded/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/recording quality/i)).toBeNull();
    expect(screen.queryByText(/capturing/i)).toBeNull();
    expect(screen.queryByText(/The host (can|may) record this call/i)).toBeNull();
    expect(screen.queryByText(/You can record this call/i)).toBeNull();
    // A producer publishes nothing, so the lobby never opens (and lights) the camera.
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: /join as a producer/i })).toBeInTheDocument();
  });

  it('lets a producer join with a name alone, with a stream that has no tracks', () => {
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} producer />);
    const join = screen.getByRole('button', { name: /join now/i });
    expect(join).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Pat' } });
    expect(join).not.toBeDisabled();
    fireEvent.click(join);
    expect(onJoin).toHaveBeenCalledTimes(1);
    const [stream, name, companion] = onJoin.mock.calls[0]!;
    expect(name).toBe('Pat');
    expect(companion).toBeUndefined();
    expect(stream.getTracks()).toHaveLength(0);
  });

  // A producer joins recvonly and never sends the screen it picked, so the
  // people already in the room would never see it.
  it('offers a producer no Present only, even on a ?present=1 link', () => {
    navigator.mediaDevices.getDisplayMedia = vi.fn();
    const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} producer />);
    expect(screen.queryByRole('button', { name: /present only/i })).toBeNull();
    unmount();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} producer present />);
    expect(screen.queryByRole('button', { name: /share screen/i })).toBeNull();
    expect(screen.getByRole('heading', { name: /join as a producer/i })).toBeInTheDocument();
  });

  it('estimates disk for the preset the camera can deliver, not a remembered one it cannot', async () => {
    // A 720p webcam, with 4K remembered from another machine. The picker can only
    // offer 720p, so the estimate must be for 720p too — not for a hidden 4K.
    localStorage.setItem('om_quality', '4k');
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    try {
      vi.stubGlobal('navigator', {
        userAgent: 'test',
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(cam720Stream()),
          enumerateDevices: vi.fn().mockResolvedValue(DEVICES),
        },
        storage: { estimate: vi.fn().mockResolvedValue({ quota: 5e9, usage: 0 }) },
      });
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const expected = diskCheck(5e9, 0, presetById('720p')).message;
      // The DOM query collapses the message's non-breaking space.
      await waitFor(() => expect(screen.getByText(expected.replace(/\s+/g, ' '))).toBeInTheDocument());
      openTrouble();
      expect(radio('Quality', '720p')).toBeChecked();
    } finally {
      delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
      localStorage.removeItem('om_quality');
    }
  });

  // The host's storage holds the take's crash journal; a guest's does not, so
  // only the host is told the take will have no crash copy.
  it('tells a host when the take cannot keep a crash copy, and never a guest', async () => {
    stubSavingBrowser();
    localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
    try {
      vi.stubGlobal('navigator', {
        userAgent: 'test',
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(cam720Stream()),
          enumerateDevices: vi.fn().mockResolvedValue(DEVICES),
        },
        storage: { estimate: vi.fn().mockResolvedValue({ quota: 1e9, usage: 0 }) },
      });
      const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await waitFor(() => expect(screen.getByText(/without that copy/)).toBeInTheDocument());
      unmount();

      localStorage.removeItem('om_host_xyz-abcd-pqr');
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await waitFor(() => expect(screen.getByText(/under an hour at this quality/)).toBeInTheDocument());
      expect(screen.queryByText(/without that copy/)).toBeNull();
    } finally {
      localStorage.removeItem('om_host_xyz-abcd-pqr');
    }
  });

  // Lobby's isHost starts false and is set by its own effect, so a panel that
  // is already on screen has to learn the host flag later.
  it('re-runs the disk check when the host flag arrives after the first render', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      storage: { estimate: vi.fn().mockResolvedValue({ quota: 1e9, usage: 0 }) },
    });
    const { rerender } = render(
      <PreflightPanel slug="xyz-abcd-pqr" stream={null} qualityId="720p" bitrateId="standard" isHost={false} micStatus="waiting" />
    );
    await waitFor(() => expect(screen.getByText(/under an hour at this quality/)).toBeInTheDocument());
    expect(screen.queryByText(/without that copy/)).toBeNull();
    rerender(<PreflightPanel slug="xyz-abcd-pqr" stream={null} qualityId="720p" bitrateId="standard" isHost micStatus="waiting" />);
    await waitFor(() => expect(screen.getByText(/without that copy/)).toBeInTheDocument());
  });

  it('does not promise 24-bit uncompressed audio when this browser cannot capture a WAV master', async () => {
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockResolvedValue(cam720Stream());
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const line = await screen.findByText(/Capturing 1280x720/);
    expect(line.textContent).not.toMatch(/uncompressed/i);
    expect(line.textContent).toMatch(/audio \(compressed\)/);
    expect(line.textContent).not.toMatch(/kHz/);
  });

  it('states 24-bit uncompressed audio when the WAV master is available', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', class {});
    try {
      (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockResolvedValue(cam720Stream(30, 44100));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const line = await screen.findByText(/Capturing 1280x720/);
      expect(line.textContent).toMatch(/audio 48kHz\/24-bit mono uncompressed/);
    } finally {
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  // The control is only offered where it can change the recording: a two-channel
  // microphone in a browser that captures the uncompressed WAV master.
  it('offers the audio channel picker only when a stereo microphone and a WAV master are both there', async () => {
    try {
      vi.stubGlobal('MediaStreamTrackProcessor', class {});
      stubDevices(cam720Stream());
      const plain = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      await screen.findByRole('radiogroup', { name: 'Quality' });
      expect(screen.queryByRole('radiogroup', { name: 'Audio' })).toBeNull();
      plain.unmount();

      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
      stubDevices(cam720Stream(30, 48000, 2));
      const noMaster = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      await screen.findByRole('radiogroup', { name: 'Quality' });
      expect(screen.queryByRole('radiogroup', { name: 'Audio' })).toBeNull();
      noMaster.unmount();

      vi.stubGlobal('MediaStreamTrackProcessor', class {});
      stubDevices(cam720Stream(30, 48000, 2));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      const group = await screen.findByRole('radiogroup', { name: 'Audio' });
      expect(within(group).getByRole('radio', { name: 'Mono, for speech' })).toBeChecked();
      expect(within(group).getByRole('radio', { name: 'Stereo' })).not.toBeChecked();
      expect(group).not.toHaveAttribute('role', 'status');
      const mic = screen.getByLabelText('Microphone');
      expect(mic.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  it('remembers the audio channel choice, and does not re-open the microphone to change it', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', class {});
    try {
      localStorage.removeItem('om_stereo');
      stubDevices(cam720Stream(30, 48000, 2));
      const first = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      await screen.findByRole('radiogroup', { name: 'Audio' });
      fireEvent.click(radio('Audio', 'Stereo'));
      expect(localStorage.getItem('om_stereo')).toBe('1');
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
      first.unmount();

      const second = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      await waitFor(() => expect(radio('Audio', 'Stereo')).toBeChecked());
      fireEvent.click(radio('Audio', 'Mono, for speech'));
      expect(localStorage.getItem('om_stereo')).toBe('0');
      second.unmount();

      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      await screen.findByRole('radiogroup', { name: 'Audio' });
      expect(radio('Audio', 'Mono, for speech')).toBeChecked();
    } finally {
      localStorage.removeItem('om_stereo');
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  // A microphone that cannot feed stereo hides the control; the saved choice
  // stays for the next one that can.
  it('hides the audio channel picker when the microphone changes to a mono one, and keeps the choice', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', class {});
    try {
      localStorage.removeItem('om_stereo');
      vi.stubGlobal('navigator', {
        userAgent: 'test',
        mediaDevices: {
          getUserMedia: vi
            .fn()
            .mockResolvedValueOnce(cam720Stream(30, 48000, 2))
            .mockResolvedValueOnce(cam720Stream(30, 48000))
            .mockResolvedValueOnce(cam720Stream(30, 48000, 2)),
          enumerateDevices: vi.fn().mockResolvedValue([
            { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
            { kind: 'audioinput', deviceId: 'mic1', label: 'Stereo mic' },
            { kind: 'audioinput', deviceId: 'mic2', label: 'Mono mic' },
          ]),
        },
      });
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      await screen.findByRole('radiogroup', { name: 'Audio' });
      fireEvent.click(radio('Audio', 'Stereo'));

      fireEvent.change(screen.getByLabelText('Microphone'), { target: { value: 'mic2' } });
      await waitFor(() => expect(screen.queryByRole('radiogroup', { name: 'Audio' })).toBeNull());
      expect(screen.getByText(/Capturing 1280x720/).textContent).toMatch(/24-bit mono uncompressed/);
      expect(localStorage.getItem('om_stereo')).toBe('1');

      fireEvent.change(screen.getByLabelText('Microphone'), { target: { value: 'mic1' } });
      await screen.findByRole('radiogroup', { name: 'Audio' });
      expect(radio('Audio', 'Stereo')).toBeChecked();
    } finally {
      localStorage.removeItem('om_stereo');
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  // Storage can be blocked outright; the lobby still opens, in mono.
  it('opens in mono when storage cannot be read', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.stubGlobal('MediaStreamTrackProcessor', class {});
    try {
      stubDevices(cam720Stream(30, 48000, 2));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      await screen.findByRole('radiogroup', { name: 'Audio' });
      expect(radio('Audio', 'Mono, for speech')).toBeChecked();
    } finally {
      getItem.mockRestore();
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  it('sizes the estimate and the caption for the channels the choice records', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', class {});
    try {
      localStorage.removeItem('om_stereo');
      stubDevices(cam720Stream(30, 48000, 2));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      await screen.findByRole('radiogroup', { name: 'Audio' });
      expect(screen.getByText(`About ${sizePerHour(presetById('720p'), 1)} an hour.`)).toBeInTheDocument();
      expect((await screen.findByText(/Capturing 1280x720/)).textContent).toMatch(
        /audio 48kHz\/24-bit mono uncompressed/
      );

      fireEvent.click(radio('Audio', 'Stereo'));
      expect(screen.getByText(`About ${sizePerHour(presetById('720p'), 2)} an hour.`)).toBeInTheDocument();
      expect(screen.getByText(/Capturing 1280x720/).textContent).toMatch(/24-bit stereo uncompressed/);
    } finally {
      localStorage.removeItem('om_stereo');
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  it('hands the audio channel choice to onJoin', async () => {
    const onJoin = vi.fn();
    vi.stubGlobal('MediaStreamTrackProcessor', class {});
    try {
      localStorage.removeItem('om_stereo');
      stubDevices(cam720Stream(30, 48000, 2));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
      openTrouble();
      await screen.findByRole('radiogroup', { name: 'Audio' });
      fireEvent.click(radio('Audio', 'Stereo'));
      const join = screen.getByRole('button', { name: /join now/i });
      await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
      fireEvent.click(join);

      await waitFor(() =>
        expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, true)
      );
    } finally {
      localStorage.removeItem('om_stereo');
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  it('labels each backup row with its time and room, and names every control after its row', async () => {
    const a = new File(['a'], 'openmeet-backup-1700000000000-abc-defg-hij.mp4', { lastModified: 1700000000000 });
    const b = new File(['b'], 'openmeet-backup-host-1700000100000-klm-nopq-rst.mp4', { lastModified: 1700000100000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([b, a]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();

    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    const whenA = new Date(a.lastModified).toLocaleString();
    const whenB = new Date(b.lastModified).toLocaleString();
    await screen.findByText(`Recording backup (MP4) from ${whenA} in room abc-defg-hij`);
    expect(screen.getByText(`Recording backup (MP4) from ${whenB} in room klm-nopq-rst`)).toBeInTheDocument();
    // Two rows, two distinct names per control — a screen reader can tell them apart.
    expect(screen.getByRole('link', { name: `Download backup (MP4) from ${whenA} in room abc-defg-hij` })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `Delete backup (MP4) from ${whenB} in room klm-nopq-rst` })).toBeInTheDocument();

    findBackupsSpy.mockRestore();
  });

  it('shows a visible focus ring on the camera, microphone and bitrate pickers', async () => {
    (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockResolvedValue(DEVICES);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    openAdvanced();
    for (const name of ['Camera', 'Microphone', 'Recording bitrate']) {
      const select = await screen.findByLabelText(name);
      expect(select).toHaveClass('ds-select');
      expect(select.className).not.toMatch(/outline-(none|hidden)/);
    }
  });

  it('gives the name field a real label that survives typing', async () => {
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const input = screen.getByPlaceholderText(/your name/i) as HTMLInputElement;
    expect(input.labels?.[0]?.textContent).toBe('Your name');
    await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
  });

  it('tells a host on the check page that Brave works as host only after enabling brave://flags/#file-system-access-api and does not list Brave as a plain working host', async () => {
    localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
    try {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => false });
      const first = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} checkOnly />);
      expect(await screen.findByText('This browser can’t save recordings')).toBeInTheDocument();
      const msg = screen.getByText(/Recording needs a Chromium browser/i);
      expect(msg.textContent).toMatch(/brave:\/\/flags\/#file-system-access-api/);
      expect(msg.textContent).not.toMatch(/\(Chrome, Edge, Brave\)/);
      expect(msg.textContent).toMatch(/Brave works as host only after enabling/i);
      expect(screen.queryByRole('button', { name: 'Copy link to open in Chrome' })).toBeNull();
      first.unmount();

      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      delete (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker;
      const second = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} checkOnly />);
      expect(await screen.findByText('This browser can’t save recordings')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Copy link to open in Chrome' })).toBeNull();
      second.unmount();

      vi.stubGlobal('showDirectoryPicker', vi.fn());
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} checkOnly />);
      await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
      expect(screen.queryByText('This browser can’t save recordings')).toBeNull();
    } finally {
      delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
      delete (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker;
      localStorage.removeItem('om_host_xyz-abcd-pqr');
    }
  });

  // The Brave flag only matters to a host (it is about saving files); a guest
  // just needs to know they won't be recorded and what to do about it.
  it('tells a guest on a browser that cannot record once, before the form, while Copy result still names MP4', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/123.0 Safari/537.36',
      clipboard: { writeText },
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => false });
    try {
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const title = await screen.findByText('This browser can’t record you');
      expect(
        screen.getByText('You can still join the call. To be recorded, open the link in Chrome or Edge on a computer.')
      ).toBeInTheDocument();
      expect(screen.queryByText(/brave:\/\/flags/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Copy link to open in Chrome' })).toBeInTheDocument();
      const form = container.querySelector('form#join')!;
      expect(title.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(document.getElementById('preflight')).not.toHaveTextContent(/MP4|WAV|storage/);
      expect(screen.queryByRole('link', { name: /fix before recording/i })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
      expect(writeText.mock.lastCall![0]).toContain('Problem: This browser cannot record MP4. Use Google Chrome.');
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    }
  });

  it('shows guest on Safari the studio-audio note with a copy button that handles copied and refused states', async () => {
    const safariUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15';
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', {
      userAgent: safariUa,
      clipboard: { writeText },
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    window.history.replaceState({}, '', '/r/xyz-abcd-pqr/?audio=1');
    try {
      const { container } = render(
        <>
          <Announcer />
          <Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />
        </>
      );
      const title = await screen.findByText('This browser can’t record studio audio');
      expect(
        screen.getByText('Your video and compressed sound are still recorded. For the best recording, open the link in Chrome or Edge.')
      ).toBeInTheDocument();
      const form = container.querySelector('form#join')!;
      expect(title.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      const copy = screen.getByRole('button', { name: 'Copy link to open in Chrome' });
      // The small Button: the callout is 2 px too narrow for the middle one in a 320 px window.
      expect(copy).toHaveClass('min-h-8', 'px-3');
      expect(copy.querySelector('svg')).toBeNull();
      fireEvent.click(copy);
      expect(writeText).toHaveBeenLastCalledWith(location.href);
      expect(location.search).toBe('?audio=1');
      expect(await screen.findByRole('button', { name: 'Link copied' })).toBeInTheDocument();
      expect(liveRegion()).toHaveTextContent('Link copied');

      writeText.mockRejectedValueOnce(new Error('denied'));
      fireEvent.click(screen.getByRole('button', { name: 'Link copied' }));
      expect(await screen.findByRole('button', { name: 'Couldn’t copy' })).toBeInTheDocument();
      const help = screen.getByText('Use the address bar.');
      expect(help.closest('[role], [aria-live]')).toBeNull();
      expect(liveRegion('assertive')).toHaveTextContent('Couldn’t copy. Use the address bar.');
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      window.history.replaceState({}, '', '/');
      delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    }
  });

  it('shows guest on iPhone the keep-tab-open note with no copy button', async () => {
    const iphoneUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';
    vi.stubGlobal('navigator', {
      userAgent: iphoneUa,
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    try {
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      expect(await screen.findByText('Keep this tab open and in front while recording')).toBeInTheDocument();
      expect(screen.getByText('Phones can stop recording in the background.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Copy link to open in Chrome' })).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    }
  });

  it('lists WAV backups alongside camera backups and labels them distinguishably', async () => {
    const cameraBackup = new File(['camera-data'], 'openmeet-backup-1700000000000-room-xyz.mp4', {
      lastModified: 1700000000000,
    });
    const wavBackup = new File(['wav-data'], 'openmeet-backup-audio-1700000000000-room-xyz.wav', {
      lastModified: 1700000000000,
    });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups')
      .mockResolvedValue([cameraBackup, wavBackup]);

    URL.createObjectURL = vi.fn().mockImplementation((file: File) => `blob:http://localhost/${file.name}`);
    URL.revokeObjectURL = vi.fn();

    render(<Lobby slug="xyz" onJoin={vi.fn()} />);

    const when = new Date(1700000000000).toLocaleString();
    await screen.findByText(`Recording backup (MP4) from ${when} in room room-xyz`);
    expect(screen.getByText(`Recording backup (WAV) from ${when} in room room-xyz`)).toBeInTheDocument();

    const cameraDownload = screen.getByRole('link', { name: `Download backup (MP4) from ${when} in room room-xyz` });
    const wavDownload = screen.getByRole('link', { name: `Download backup (WAV) from ${when} in room room-xyz` });
    expect(cameraDownload).toHaveAttribute('download', 'openmeet-backup-1700000000000-room-xyz.mp4');
    expect(wavDownload).toHaveAttribute('download', 'openmeet-backup-audio-1700000000000-room-xyz.wav');

    findBackupsSpy.mockRestore();
  });

  it("the lobby's Present-only click calls getDisplayMedia before join and joins with companion=true and no camera/mic tracks", async () => {
    const fakeScreen = Object.assign(new EventTarget(), {
      getTracks: () => [{ kind: 'video', stop: vi.fn() }],
      getVideoTracks: () => [{ kind: 'video', stop: vi.fn() }],
      getAudioTracks: () => [],
    }) as unknown as MediaStream;
    const getDisplayMedia = vi.fn().mockResolvedValue(fakeScreen);
    navigator.mediaDevices.getDisplayMedia = getDisplayMedia;

    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);

    // Present only sits inside closed More ways to join and is disabled when name is blank
    const more = openRow('More ways to join');
    const presentBtn = within(more).getByRole('button', { name: /present only/i });
    expect(presentBtn).toHaveAttribute('aria-disabled', 'true');

    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Bob' } });
    expect(presentBtn).not.toHaveAttribute('aria-disabled');

    fireEvent.click(presentBtn);
    await waitFor(() => expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true }));
    await waitFor(() => expect(onJoin).toHaveBeenCalled());

    const [stream, name, companion, screenStream] = onJoin.mock.calls[0]!;
    expect(name).toBe('Bob');
    expect(companion).toBe(true);
    expect(stream.getTracks()).toHaveLength(0);
    expect(screenStream).toBe(fakeScreen);
  });

  it('?present=1 never calls getUserMedia', async () => {
    const getUserMedia = vi.fn();
    navigator.mediaDevices.getUserMedia = getUserMedia;
    navigator.mediaDevices.getDisplayMedia = vi.fn();
    window.history.replaceState({}, '', '/r/xyz-abcd-pqr?present=1');

    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} present={true} />);
      expect(getUserMedia).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: /share screen/i })).toBeInTheDocument();
      expect(screen.getByText(/This device joins only to share its screen — no camera or mic/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /join now/i })).toBeNull();
      expect(screen.getByPlaceholderText(/your name/i)).toBeInTheDocument();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('hides Present-only button in lobby when screen share is not supported', () => {
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    expect(screen.getByRole('button', { name: /join now/i })).toBeInTheDocument();
    expect(screen.queryByText('More ways to join')).toBeNull();
    expect(screen.queryByRole('button', { name: /present only/i })).toBeNull();
  });

  it('replaces Present-only button with unsupported message on device without screen share support', () => {
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} present={true} />);
    expect(screen.queryByRole('button', { name: /present only/i })).toBeNull();
    expect(
      screen.getByText("This device can't share its screen — open this link on a computer.")
    ).toBeInTheDocument();
  });

  it('shows Present-only button when screen share is supported, saying what it does', () => {
    navigator.mediaDevices.getDisplayMedia = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const more = screen.getByText('More ways to join').closest('details')!;
    expect(more.open).toBe(false);
    fireEvent.click(more.querySelector('summary')!);
    expect(screen.getByRole('button', { name: /present only/i })).toHaveAccessibleDescription(
      /only to share a screen, with no camera or mic/
    );
  });

  it('shows recording disclosure in present-only mode for guest', async () => {
    const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} present={true} />);
    await waitFor(() =>
      expect(
        screen.getByText(
          'The host may record this call. This browser can’t record, so your shared screen is not saved. Your chat is saved on the host’s computer, not on a server. You’ll see a red REC badge while recording.'
        )
      ).toBeInTheDocument()
    );
    unmount();

    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} present={true} />);
    await waitFor(() =>
      expect(
        screen.getByText(
          'The host may record this call. Your shared screen and chat are saved on the host’s computer, not on a server. When it can, this browser also keeps a safety copy, which you can delete. You’ll see a red REC badge while recording.'
        )
      ).toBeInTheDocument()
    );
  });

  it('shows recording disclosure in present-only mode for host', async () => {
    localStorage.setItem('om_host_host-room', 'token-123');
    try {
      render(<Lobby slug="host-room" onJoin={vi.fn()} present={true} />);
      await waitFor(() => expect(screen.getByText(/You can record this call/i)).toBeInTheDocument());
    } finally {
      localStorage.removeItem('om_host_host-room');
    }
  });

  it('says what to do when the camera and mic are blocked, and Try again starts them', async () => {
    const getUserMedia = navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Camera or microphone is blocked');
    // No live toggles for devices that aren't captured, and Join says why it waits.
    expect(screen.queryByRole('button', { name: /turn off microphone/i })).toBeNull();
    expect(screen.getByText('Join opens once your camera and mic are on.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /turn off microphone/i })).toBeInTheDocument());
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Camera or microphone is blocked')).toBeNull();
    expect(screen.queryByText('Join opens once your camera and mic are on.')).toBeNull();
  });

  it('names a busy camera as busy, not as a permission problem', async () => {
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error('Could not start video source'), { name: 'NotReadableError' })
    );
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    expect(await screen.findByText('Camera or mic is busy')).toBeInTheDocument();
    expect(screen.getByText(/Close it \(Zoom, Teams, another call\), then try again\./)).toBeInTheDocument();
  });

  it('asks for camera and mic while the browser prompt is still open', () => {
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    expect(screen.getByText('Allow camera and microphone')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: /turn off camera/i })).toBeNull();
  });

  it('clears a failed device switch once a later switch works', async () => {
    const devices = [...DEVICES, { kind: 'videoinput', deviceId: 'cam2', label: 'USB cam' }];
    (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockResolvedValue(devices);
    const getUserMedia = navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const camera = await screen.findByLabelText('Camera');

    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('busy'), { name: 'OverconstrainedError' }));
    fireEvent.change(camera, { target: { value: 'cam2' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(/no camera or microphone found/i);

    fireEvent.change(camera, { target: { value: 'cam2' } });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(camera).toHaveValue('cam2');
  });

  it('joins on Enter in the name field', async () => {
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    const input = screen.getByPlaceholderText(/your name/i);
    await screen.findByRole('button', { name: /turn off microphone/i });
    // No name yet: Enter does nothing.
    fireEvent.submit(input.closest('form')!);
    expect(onJoin).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Alice' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() =>
      expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, false)
    );
  });

  /** A browser where another tab holds this room's take lock. */
  function takeHeldElsewhere() {
    const stream = fakeStream();
    const request = vi.fn(async (name: string, _opts: unknown, cb: (lock: unknown) => unknown) =>
      cb(name === 'openmeet-take:xyz-abcd-pqr' ? null : {})
    );
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
      locks: { request },
    });
    return { stream, request };
  }
  const settle = () => act(async () => {});

  it('asks before joining while another tab records this room, and stays in the lobby on a no', async () => {
    const { stream } = takeHeldElsewhere();
    const onJoin = vi.fn();
    const { container, unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
    const join = screen.getByRole('button', { name: /join now/i });
    await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(join);
    const question = await asked(TAKEOVER);
    expect(question).toHaveTextContent(
      'Joining here takes over as host, and that recording’s files end at this point. ' +
        'To keep the recording whole, cancel, press End & save in the other tab, then join here.'
    );
    expect(within(question).getByRole('button', { name: 'Join here anyway' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    answer(question, 'Cancel');
    await settle();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onJoin).not.toHaveBeenCalled();
    for (const t of stream.getTracks()) expect(t.stop).not.toHaveBeenCalled();
    fireEvent.click(join);
    answer(await asked(TAKEOVER), 'Cancel');
    await settle();
    expect(onJoin).not.toHaveBeenCalled();
    // Still the lobby's stream: leaving the page turns the camera off.
    unmount();
    for (const t of stream.getTracks()) expect(t.stop).toHaveBeenCalled();
  });

  it('joins when the person answers yes', async () => {
    const { stream } = takeHeldElsewhere();
    const onJoin = vi.fn();
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
    const join = screen.getByRole('button', { name: /join now/i });
    await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(join);
    answer(await asked(TAKEOVER), 'Join here anyway');
    await waitFor(() => expect(onJoin).toHaveBeenCalled());
    expect(onJoin.mock.calls[0]!.slice(0, 2)).toEqual([stream, 'Alice']);
    // The stream is handed over once, however often Join is pressed after that.
    fireEvent.click(join);
    await settle();
    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('asks once and joins once when Join is pressed again while the question is open', async () => {
    const { stream, request } = takeHeldElsewhere();
    const onJoin = vi.fn();
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
    const join = screen.getByRole('button', { name: /join now/i });
    await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
    const takeLockAsks = () => request.mock.calls.filter(([name]) => name === 'openmeet-take:xyz-abcd-pqr').length;
    fireEvent.click(join);
    const question = await asked(TAKEOVER);
    // jsdom leaves the page behind a modal clickable, where a browser would not.
    fireEvent.click(join);
    await settle();
    expect(takeLockAsks()).toBe(1);
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
    answer(question, 'Join here anyway');
    await waitFor(() => expect(onJoin).toHaveBeenCalled());
    await settle();
    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(onJoin.mock.calls[0]!.slice(0, 2)).toEqual([stream, 'Alice']);
  });

  function sharedScreen() {
    const track = { kind: 'video', stop: vi.fn() };
    return { track, getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] };
  }

  it('Present only joins at once while another tab records this room, with no question', async () => {
    const { stream } = takeHeldElsewhere();
    const shared = sharedScreen();
    navigator.mediaDevices.getDisplayMedia = vi.fn().mockResolvedValue(shared);
    const onJoin = vi.fn();
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Bob' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /join now/i })).not.toHaveAttribute('aria-disabled'));
    openRow('More ways to join');
    fireEvent.click(screen.getByRole('button', { name: /present only/i }));
    await settle();

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Bob', true, shared);
    expect(shared.track.stop).not.toHaveBeenCalled();
    // The camera preview is not taken along.
    for (const t of stream.getTracks()) expect(t.stop).toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('joins at once on the ?present=1 page too', async () => {
    takeHeldElsewhere();
    const shared = sharedScreen();
    navigator.mediaDevices.getDisplayMedia = vi.fn().mockResolvedValue(shared);
    const onJoin = vi.fn();
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} present />);
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Bob' } });
    fireEvent.click(screen.getByRole('button', { name: /share screen/i }));
    await settle();

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Bob', true, shared);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('joins once when Present only is pressed twice, and gives the second screen back', async () => {
    const [first, second] = [sharedScreen(), sharedScreen()];
    navigator.mediaDevices.getDisplayMedia = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} present />);
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Bob' } });
    const share = screen.getByRole('button', { name: /share screen/i });
    fireEvent.click(share);
    fireEvent.click(share);
    await settle();

    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(onJoin.mock.calls[0]![3]).toBe(first);
    expect(first.track.stop).not.toHaveBeenCalled();
    expect(second.track.stop).toHaveBeenCalled();
  });

  it('does not ask a producer', async () => {
    takeHeldElsewhere();
    const onJoin = vi.fn();
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} producer />);
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Pat' } });
    fireEvent.click(screen.getByRole('button', { name: /join now/i }));
    await settle();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onJoin).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('joins once when Join is pressed twice before the check answers', async () => {
    const { request } = takeHeldElsewhere();
    // Every check stays open until the test answers it: "not held".
    const answers: (() => void)[] = [];
    request.mockImplementation(
      (_name: string, _opts: unknown, cb: (lock: unknown) => unknown) =>
        new Promise((resolve) => {
          answers.push(() => resolve(cb({})));
        })
    );
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
    const join = screen.getByRole('button', { name: /join now/i });
    await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(join);
    fireEvent.click(join);
    for (const answer of answers) answer();
    await settle();
    expect(onJoin).toHaveBeenCalledTimes(1);
  });

  it('mirrors the self-preview, but not a rear camera', async () => {
    const { container, unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('button', { name: /turn off camera/i });
    expect(container.querySelector('video')?.className).toMatch(/-scale-x-100/);
    unmount();

    const rear = { kind: 'video', enabled: true, stop: vi.fn(), getSettings: () => ({ facingMode: 'environment' }) };
    (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockResolvedValue(
      Object.assign(new EventTarget(), {
        getTracks: () => [rear],
        getAudioTracks: () => [],
        getVideoTracks: () => [rear],
      }),
    );
    const { container: c2 } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('button', { name: /turn off camera/i });
    expect(c2.querySelector('video')?.className).not.toMatch(/-scale-x-100/);
  });

  it('links the logo home, as on the landing page', () => {
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'openMeet home' })).toHaveAttribute('href', '/');
  });

  // A room used every week collects old backups, and sending all of them
  // unasked could be many gigabytes.
  it('offers Send to host on this room’s guest backups only', async () => {
    const mine = new File(['a'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const otherRoom = new File(['b'], 'openmeet-backup-1700000001000-abc-defg-hij.mp4', { lastModified: 1700000001000 });
    const noRoom = new File(['c'], 'openmeet-backup.mp4', { lastModified: 1700000002000 });
    const hostOwn = new File(['d'], 'openmeet-backup-host-1700000003000-xyz-abcd-pqr.mp4', { lastModified: 1700000003000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups')
      .mockResolvedValue([mine, otherRoom, noRoom, hostOwn]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    try {
      const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} onSendBackups={vi.fn()} />);
      const send = await screen.findByRole('button', { name: /^Send to host:/ });
      expect(send).toHaveAccessibleName(/^Send to host: backup \(MP4\) from .* in room xyz-abcd-pqr$/);
      expect(send).toHaveAttribute('type', 'button');
      expect(send).not.toHaveClass('bg-[#0b57d0]/10');
      expect(screen.getAllByRole('button', { name: /^Send to host:/ })).toHaveLength(1);
      // Between the row's other two controls, and wrapping with them on a phone.
      const row = send.closest('li')!;
      const download = within(row).getByRole('link', { name: /^Download / });
      const remove = within(row).getByRole('button', { name: /^Delete / });
      expect(download.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(send.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(send.parentElement!.className).toMatch(/(^|\s)flex-wrap(\s|$)/);
      unmount();

      // A host's own screen backup has a guest's name shape; the token is what
      // keeps the button off it.
      localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} onSendBackups={vi.fn()} />);
      await screen.findByRole('heading', { name: 'Backups on this device' });
      expect(screen.queryByRole('button', { name: /^Send to host:/ })).toBeNull();
    } finally {
      localStorage.removeItem('om_host_xyz-abcd-pqr');
      findBackupsSpy.mockRestore();
    }
  });

  it('marks a chosen backup and says it will go to the host, and undoes both on a second press', async () => {
    const file = new File(['a'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} onSendBackups={vi.fn()} />);
      const send = await screen.findByRole('button', { name: /^Send to host:/ });
      expect(send).toHaveAttribute('aria-pressed', 'false');

      fireEvent.click(send);
      expect(send).toHaveTextContent('Will send to host');
      expect(send).toHaveAttribute('aria-pressed', 'true');
      expect(send).toHaveClass('bg-[#0b57d0]/10');
      const sending = screen.getByText(/^Sent to the host after you join/);
      expect(sending).toHaveAttribute('role', 'status');
      expect(sending).toHaveTextContent(
        'Sent to the host after you join, once they’re in the room and accept. Keep the tab open until it finishes.'
      );

      fireEvent.click(send);
      expect(send).toHaveTextContent('Send to host');
      expect(send).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByText(/^Sent to the host after you join/)).toBeNull();
    } finally {
      findBackupsSpy.mockRestore();
    }
  });

  it('sends the chosen backup to the host just before joining', async () => {
    const file = new File(['a'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    const onSendBackups = vi.fn();
    const onJoin = vi.fn();
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} onSendBackups={onSendBackups} />);
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
      const join = screen.getByRole('button', { name: /join now/i });
      await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
      fireEvent.click(await screen.findByRole('button', { name: /^Send to host:/ }));
      fireEvent.click(join);

      await waitFor(() =>
        expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, false)
      );
      expect(onSendBackups).toHaveBeenCalledWith([file]);
      expect(onSendBackups.mock.invocationCallOrder[0]!).toBeLessThan(onJoin.mock.invocationCallOrder[0]!);
    } finally {
      findBackupsSpy.mockRestore();
    }
  });

  it('sends nothing when no backup was chosen', async () => {
    const file = new File(['a'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    const onSendBackups = vi.fn();
    const onJoin = vi.fn();
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} onSendBackups={onSendBackups} />);
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
      const join = screen.getByRole('button', { name: /join now/i });
      await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
      await screen.findByRole('button', { name: /^Send to host:/ });
      fireEvent.click(join);

      await waitFor(() =>
        expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, false)
      );
      expect(onSendBackups).not.toHaveBeenCalled();
    } finally {
      findBackupsSpy.mockRestore();
    }
  });

  it('drops a chosen backup that was deleted before joining', async () => {
    const file = new File(['a'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    const deleteBackupSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'deleteBackup').mockResolvedValue(undefined);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    const onSendBackups = vi.fn();
    const onJoin = vi.fn();
    try {
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} onSendBackups={onSendBackups} />);
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
      const join = screen.getByRole('button', { name: /join now/i });
      await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
      fireEvent.click(await screen.findByRole('button', { name: /^Send to host:/ }));
      fireEvent.click(screen.getByRole('button', { name: /^Delete / }));
      answer(await asked(DELETE_BACKUP), 'Delete');
      await waitFor(() => expect(screen.queryByRole('button', { name: /^Send to host:/ })).toBeNull());

      fireEvent.click(join);
      await waitFor(() =>
        expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, false)
      );
      expect(onSendBackups).not.toHaveBeenCalled();
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      deleteBackupSpy.mockRestore();
      findBackupsSpy.mockRestore();
    }
  });

  it('sends the chosen backup when the guest joins Present only', async () => {
    const file = new File(['a'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    const track = { kind: 'video', stop: vi.fn() };
    navigator.mediaDevices.getDisplayMedia = vi.fn().mockResolvedValue({
      getTracks: () => [track],
      getVideoTracks: () => [track],
      getAudioTracks: () => [],
    });
    const onSendBackups = vi.fn();
    const onJoin = vi.fn();
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} onSendBackups={onSendBackups} />);
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Bob' } });
      await waitFor(() => expect(screen.getByRole('button', { name: /join now/i })).not.toHaveAttribute('aria-disabled'));
      fireEvent.click(await screen.findByRole('button', { name: /^Send to host:/ }));
      openRow('More ways to join');
      fireEvent.click(screen.getByRole('button', { name: /present only/i }));

      await waitFor(() => expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Bob', true, expect.anything()));
      expect(onSendBackups).toHaveBeenCalledWith([file]);
      expect(onSendBackups.mock.invocationCallOrder[0]!).toBeLessThan(onJoin.mock.invocationCallOrder[0]!);
    } finally {
      findBackupsSpy.mockRestore();
    }
  });

  it('sends no backup when the takeover question is answered no', async () => {
    takeHeldElsewhere();
    const file = new File(['a'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    const onSendBackups = vi.fn();
    const onJoin = vi.fn();
    try {
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} onSendBackups={onSendBackups} />);
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
      const join = screen.getByRole('button', { name: /join now/i });
      await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
      fireEvent.click(await screen.findByRole('button', { name: /^Send to host:/ }));
      fireEvent.click(join);

      answer(await asked(TAKEOVER), 'Cancel');
      await settle();
      expect(onSendBackups).not.toHaveBeenCalled();
      expect(onJoin).not.toHaveBeenCalled();
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      findBackupsSpy.mockRestore();
    }
  });

  it('stops at eight chosen backups at a time, and says so', async () => {
    const files = Array.from(
      { length: 9 },
      (_, i) => new File([`f${i}`], `openmeet-backup-${1700000000000 + i}-xyz-abcd-pqr.mp4`, { lastModified: 1700000000000 + i })
    );
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue(files);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} onSendBackups={vi.fn()} />);
      const buttons = await screen.findAllByRole('button', { name: /^Send to host:/ });
      expect(buttons).toHaveLength(9);

      for (const button of buttons.slice(0, 8)) fireEvent.click(button);
      expect(buttons[8]).toBeDisabled();
      expect(buttons[8]).toHaveClass('disabled:cursor-not-allowed', 'disabled:opacity-50');
      const sending = screen.getByText(/^Sent to the host after you join/);
      expect(sending).toHaveAttribute('role', 'status');
      expect(sending).toHaveTextContent(
        'Sent to the host after you join, once they’re in the room and accept. Keep the tab open until it finishes. You can send 8 at a time.'
      );

      fireEvent.click(buttons[0]!);
      expect(buttons[8]).not.toBeDisabled();
    } finally {
      findBackupsSpy.mockRestore();
    }
  });

  it('tells a guest with a backup of this room to press Send to host, and leaves the host’s own text alone', async () => {
    const file = new File(['a'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    try {
      const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} onSendBackups={vi.fn()} />);
      expect(await screen.findByText(/press Send to host on the matching backup and join/)).toBeInTheDocument();
      unmount();

      localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} onSendBackups={vi.fn()} />);
      expect(await screen.findByText(/guests, send it to the host/)).toBeInTheDocument();
      expect(screen.queryByText(/press Send to host on the matching backup and join/)).toBeNull();
    } finally {
      localStorage.removeItem('om_host_xyz-abcd-pqr');
      findBackupsSpy.mockRestore();
    }
  });

  // On a phone the checklist is below Join, so a failing check would go unseen.
  it('points to the checks from the Join panel when a check fails', async () => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
      storage: { estimate: vi.fn().mockResolvedValue({ quota: 1e6, usage: 0 }) },
    });
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const link = await screen.findByRole('link', { name: /fix before recording/i });
      expect(link).toHaveAttribute('href', '#preflight');
      expect(document.getElementById('preflight')).toHaveTextContent(/under an hour at this quality/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says a silent mic in the preview, not as a failed check', async () => {
    const restore = stubFastAudio(() => 0);
    // An MP4 encoder, so the silent mic is the only trouble.
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      expect(await screen.findByText('No sound from your mic yet')).toBeInTheDocument();
      expect(document.getElementById('preflight')).not.toHaveTextContent(/No sound|Fix before recording/);
      expect(screen.queryByRole('link', { name: /fix before recording/i })).toBeNull();
    } finally {
      restore();
      vi.unstubAllGlobals();
    }
  });

  describe('frame rate', () => {
    const gum = () => navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    const lastVideo = () => gum().mock.calls.at(-1)![0].video as MediaTrackConstraints;
    const firstVideo = () => gum().mock.calls[0]![0].video as MediaTrackConstraints;

    beforeEach(() => {
      (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockResolvedValue([
        ...DEVICES,
        { kind: 'videoinput', deviceId: 'cam2', label: 'USB cam' },
      ]);
    });
    afterEach(() => localStorage.removeItem('om_fps'));

    /** The lobby with its preview up, returning the frame-rate radiogroup inside the opened trouble row. */
    async function renderWithPicker() {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();
      return await screen.findByRole('radiogroup', { name: 'Frame rate' });
    }

    it('offers 24, 25, 29.97 and 30 fps, starting at 30', async () => {
      gum().mockResolvedValue(cam720Stream(30, undefined, undefined, 30));
      const picker = await renderWithPicker();
      expect(within(picker).getAllByRole('radio').map((r) => r.parentElement!.textContent)).toEqual([
        '24 fps',
        '25 fps',
        '29.97 fps',
        '30 fps',
      ]);
      expect(within(picker).getByRole('radio', { name: '30 fps' })).toBeChecked();
      expect(lastVideo().frameRate).toEqual({ ideal: 30 });
    });

    it('adds 50 and 60 on a camera that reaches them, and asks for the pick', async () => {
      gum().mockResolvedValue(cam720Stream(30, undefined, undefined, 60));
      const picker = await renderWithPicker();
      expect(within(picker).getAllByRole('radio').map((r) => r.parentElement!.textContent)).toEqual([
        '24 fps',
        '25 fps',
        '29.97 fps',
        '30 fps',
        '50 fps',
        '60 fps',
      ]);

      fireEvent.click(within(picker).getByRole('radio', { name: '60 fps' }));
      await waitFor(() => expect(localStorage.getItem('om_fps')).toBe('60'));
      expect(lastVideo().frameRate).toEqual({ ideal: 60 });
    });

    it('shows a remembered rate the camera cannot reach as the best it can do, without a false alarm', async () => {
      localStorage.setItem('om_fps', '60');
      gum().mockResolvedValue(cam720Stream(30, undefined, undefined, 30));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();

      await screen.findByText(/Capturing 1280x720/);
      expect(radio('Frame rate', '30 fps')).toBeChecked();
      // The pick stays in state and is still what the camera is asked for.
      expect(firstVideo().frameRate).toEqual({ ideal: 60 });
      expect(screen.queryByText(/This camera gives/)).toBeNull();
      expect(screen.queryByText(/need a faster computer/)).toBeNull();
    });

    it('measures a shortfall against the rate the picker shows', async () => {
      localStorage.setItem('om_fps', '60');
      gum().mockResolvedValue(cam720Stream(15, undefined, undefined, 30));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();

      expect(
        await screen.findByText('This camera gives 15 fps at this quality, not 30.')
      ).toBeInTheDocument();
    });

    it('states the cost when the camera delivers a high rate', async () => {
      localStorage.setItem('om_fps', '60');
      gum().mockResolvedValue(cam720Stream(59.94005994, undefined, undefined, 60));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();

      const note = await screen.findByText('50 and 60 fps need a faster computer');
      expect(note.closest('[role="status"]')).not.toBeNull();
      expect(
        screen.getByText('The video files are larger too. If the picture stutters, pick a lower frame rate.')
      ).toBeInTheDocument();
      expect(radio('Frame rate', '60 fps')).toBeChecked();
      expect(screen.queryByText(/This camera gives/)).toBeNull();
    });

    it('follows what the camera delivers, not the pick, for the cost note', async () => {
      localStorage.setItem('om_fps', '60');
      gum().mockResolvedValue(cam720Stream(30, undefined, undefined, 60));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();

      expect(
        await screen.findByText('This camera gives 30 fps at this quality, not 60.')
      ).toBeInTheDocument();
      expect(radio('Frame rate', '60 fps')).toBeChecked();
      expect(screen.queryByText(/need a faster computer/)).toBeNull();
    });

    it('asks the camera for the picked rate and remembers it', async () => {
      await renderWithPicker();
      fireEvent.click(radio('Frame rate', '29.97 fps'));
      await waitFor(() => expect(localStorage.getItem('om_fps')).toBe('29.97'));
      expect(lastVideo().frameRate).toEqual({ ideal: 29.97 });
      expect(radio('Frame rate', '29.97 fps')).toBeChecked();
    });

    it('starts at a rate remembered in this browser', async () => {
      localStorage.setItem('om_fps', '24');
      await renderWithPicker();
      expect(radio('Frame rate', '24 fps')).toBeChecked();
      // The first preview, not a later switch: a remembered rate is asked for
      // from the moment the camera opens.
      expect(firstVideo().frameRate).toEqual({ ideal: 24 });
    });

    it('ignores a remembered rate that is not on offer', async () => {
      localStorage.setItem('om_fps', '999');
      await renderWithPicker();
      expect(radio('Frame rate', '30 fps')).toBeChecked();
      expect(firstVideo().frameRate).toEqual({ ideal: 30 });
    });

    it('keeps the rate when the camera or the quality changes', async () => {
      await renderWithPicker();
      fireEvent.click(radio('Frame rate', '25 fps'));
      // The handlers read state, so the switches below wait for this to settle.
      await waitFor(() => expect(radio('Frame rate', '25 fps')).toBeChecked());

      fireEvent.change(screen.getByLabelText('Camera'), { target: { value: 'cam2' } });
      await waitFor(() => expect(lastVideo().deviceId).toEqual({ exact: 'cam2' }));
      expect(lastVideo().frameRate).toEqual({ ideal: 25 });

      fireEvent.click(radio('Quality', '720p'));
      await waitFor(() => expect(lastVideo().width).toEqual({ ideal: 1280 }));
      expect(lastVideo().frameRate).toEqual({ ideal: 25 });
      expect(radio('Frame rate', '25 fps')).toBeChecked();
    });

    it('changes nothing when the camera refuses the switch', async () => {
      await renderWithPicker();
      gum().mockRejectedValueOnce(Object.assign(new Error('busy'), { name: 'NotReadableError' }));
      fireEvent.click(radio('Frame rate', '25 fps'));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('busy'));
      expect(radio('Frame rate', '30 fps')).toBeChecked();
      expect(localStorage.getItem('om_fps')).toBeNull();
    });

    it('asks for the remembered rate when Try again starts the preview', async () => {
      localStorage.setItem('om_fps', '25');
      gum().mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      openTrouble();
      await waitFor(() => expect(radio('Frame rate', '25 fps')).toBeChecked());
      expect(gum()).toHaveBeenCalledTimes(2);
      expect(lastVideo().frameRate).toEqual({ ideal: 25 });
    });

    it('says the camera gives another rate than the pick, with both figures exact', async () => {
      gum().mockResolvedValue(cam720Stream(14.985014915466309));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();

      const notice = await screen.findByText('This camera gives 14.985 fps at this quality, not 30.');
      expect(notice.closest('[role="status"]')).not.toBeNull();
      expect(screen.getByText(/Capturing 1280x720 @ 14\.985fps/)).toBeInTheDocument();
    });

    it('compares the delivered rate with the pick, not with the default', async () => {
      localStorage.setItem('om_fps', '24');
      gum().mockResolvedValue(cam720Stream(30));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

      expect(
        await screen.findByText('This camera gives 30 fps at this quality, not 24.')
      ).toBeInTheDocument();
    });

    it('stays quiet when the camera delivers the pick, within half a frame', async () => {
      const pairs: [string, number][] = [
        ['30', 30.000030517578125],
        ['24', 24],
        ['29.97', 30],
        ['30', 30.4],
      ];
      for (const [picked, delivered] of pairs) {
        localStorage.setItem('om_fps', picked);
        gum().mockResolvedValue(cam720Stream(delivered));
        const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
        await screen.findByText(/Capturing 1280x720/);
        expect(screen.queryByText(/This camera gives/)).toBeNull();
        unmount();
      }
    });

    it('reports a difference of more than half a frame, half a frame exactly being the same mode', async () => {
      gum().mockResolvedValue(cam720Stream(30.6));
      const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      expect(
        await screen.findByText('This camera gives 30.6 fps at this quality, not 30.')
      ).toBeInTheDocument();
      unmount();

      gum().mockResolvedValue(cam720Stream(30.5));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await screen.findByText(/Capturing 1280x720/);
      expect(screen.queryByText(/This camera gives/)).toBeNull();
    });

    it('stays quiet when the track reports no usable rate, and prints no rate', async () => {
      gum().mockResolvedValue(cam720Stream(0));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

      expect(await screen.findByText(/Capturing 1280x720 · audio/)).toBeInTheDocument();
      expect(screen.queryByText(/This camera gives/)).toBeNull();
    });

    it('sits under the Capturing line, at the same size and alignment', async () => {
      gum().mockResolvedValue(cam720Stream(14.985014915466309));
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      openTrouble();

      const capturing = await screen.findByText(/Capturing 1280x720 @ 14\.985fps/);
      const notice = await screen.findByText('This camera gives 14.985 fps at this quality, not 30.');
      expect(capturing.nextElementSibling?.firstElementChild).toBe(notice);
      expect(notice.className).toMatch(/\btext-xs\b/);
      expect(notice.className).toMatch(/\btext-warn\b/);
    });

    describe('size figures on the host’s page', () => {
      // A camera of the given size that delivers `frameRate`.
      const cam = (width: number, height: number, frameRate: number) => {
        const audio = { kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ sampleRate: 48000 }) };
        const video = {
          kind: 'video',
          enabled: true,
          stop: vi.fn(),
          getSettings: () => ({ width, height, frameRate }),
          getCapabilities: () => ({ width: { max: width }, height: { max: height } }),
        };
        return Object.assign(new EventTarget(), {
          getTracks: () => [audio, video],
          getAudioTracks: () => [audio],
          getVideoTracks: () => [video],
        }) as unknown as MediaStream;
      };
      // Little enough storage for a warning: a figure that passes is not drawn.
      const lobbyWith = (stream: MediaStream, quota = 5e9) => {
        const estimate = vi.fn().mockResolvedValue({ quota, usage: 0 });
        vi.stubGlobal('navigator', {
          userAgent: 'test',
          mediaDevices: {
            getUserMedia: vi.fn().mockResolvedValue(stream),
            enumerateDevices: vi
              .fn()
              .mockResolvedValue([...DEVICES, { kind: 'videoinput', deviceId: 'cam2', label: 'USB cam' }]),
          },
          storage: { estimate },
        });
        stubSavingBrowser();
        localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
        render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
        return estimate;
      };
      // The DOM query collapses the message's non-breaking space.
      const shown = (message: string) => screen.findByText(message.replace(/\s+/g, ' '));
      const optionTexts = (label: string) =>
        [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.textContent);

      afterEach(() => {
        for (const key of ['om_host_xyz-abcd-pqr', 'om_quality', 'om_bitrate']) localStorage.removeItem(key);
      });

      it('grows every figure for a camera that delivers 60 fps', async () => {
        const estimate = lobbyWith(cam(1280, 720, 60));
        const p = presetAt(presetById('720p'), 60);

        expect(await shown(diskCheck(5e9, 0, p).message)).toBeInTheDocument();
        const qualityGroup = screen.getByRole('radiogroup', { name: 'Quality' });
        expect(qualityGroup.closest('details')!.querySelector('summary')).toHaveTextContent(
          `720p · 60 fps · about ${sizePerHour(p, 1)} an hour`
        );
        expect(within(qualityGroup).getAllByRole('radio').map((r) => r.parentElement!.textContent)).toEqual([
          '720p',
        ]);
        expect(optionTexts('Recording bitrate')[0]).toBe(
          `Standard · up to ${p.videoBps / 1e6} Mbps`
        );
        expect(estimate).toHaveBeenCalledTimes(1);
      });

      it('leaves every figure as it was for a camera that delivers 30 fps', async () => {
        lobbyWith(cam(1280, 720, 30));
        const p = presetById('720p');

        expect(await shown(diskCheck(5e9, 0, p).message)).toBeInTheDocument();
        const qualityGroup = screen.getByRole('radiogroup', { name: 'Quality' });
        expect(qualityGroup.closest('details')!.querySelector('summary')).toHaveTextContent(
          `720p · 30 fps · about ${sizePerHour(p, 1)} an hour`
        );
        expect(within(qualityGroup).getAllByRole('radio').map((r) => r.parentElement!.textContent)).toEqual([
          '720p',
        ]);
        expect(optionTexts('Recording bitrate')[0]).toBe(
          `Standard · up to ${p.videoBps / 1e6} Mbps`
        );
      });

      it('follows the delivered rate when the camera changes', async () => {
        lobbyWith(cam(1280, 720, 30));
        await shown(diskCheck(5e9, 0, presetById('720p')).message);

        (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mockResolvedValue(
          cam(1280, 720, 60)
        );
        fireEvent.change(screen.getByLabelText('Camera'), { target: { value: 'cam2' } });

        expect(
          await shown(diskCheck(5e9, 0, presetAt(presetById('720p'), 60)).message)
        ).toBeInTheDocument();
      });

      it('applies the bitrate level before the frame rate, as the recorder does', async () => {
        localStorage.setItem('om_quality', '1440p');
        localStorage.setItem('om_bitrate', 'max');
        lobbyWith(cam(2560, 1440, 60), 20e9);
        const p = presetAt(atBitrate(presetById('1440p'), 'max'), 60);

        expect(await shown(diskCheck(20e9, 0, p).message)).toBeInTheDocument();
        const qualityGroup = screen.getByRole('radiogroup', { name: 'Quality' });
        expect(qualityGroup.closest('details')!.querySelector('summary')).toHaveTextContent(
          `1440p · 60 fps · about ${sizePerHour(p, 1)} an hour`
        );
        expect(within(qualityGroup).getAllByRole('radio').at(-1)!.parentElement!.textContent).toBe('1440p');
        expect(optionTexts('Recording bitrate').at(-1)).toBe(
          `Maximum · up to ${p.videoBps / 1e6} Mbps`
        );
      });
    });
  });

  describe('camera settings under the preview', () => {
    const exposureOf = (id: string, at: number, lists = true) => {
      const audio = { kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ deviceId: 'mic1' }) };
      const video = {
        id,
        kind: 'video',
        enabled: true,
        stop: vi.fn(),
        getSettings: () => ({ deviceId: 'cam1', width: 1280, height: 720, frameRate: 30, exposureTime: at }),
        getCapabilities: () => (lists ? { exposureTime: { min: 10, max: 1000, step: 10 } } : {}),
        getConstraints: () => ({ frameRate: 30 }),
        applyConstraints: vi.fn().mockResolvedValue(undefined),
      };
      const stream = Object.assign(new EventTarget(), {
        getTracks: () => [audio, video],
        getAudioTracks: () => [audio],
        getVideoTracks: () => [video],
      }) as unknown as MediaStream;
      return { stream, video };
    };
    const micStream = () => {
      const audio = { kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ deviceId: 'mic1' }) };
      return Object.assign(new EventTarget(), {
        getTracks: () => [audio],
        getAudioTracks: () => [audio],
        getVideoTracks: () => [],
      }) as unknown as MediaStream;
    };
    const lobbyWith = (getUserMedia: ReturnType<typeof vi.fn>, checkOnly = false) => {
      vi.stubGlobal('navigator', {
        userAgent: 'test',
        mediaDevices: {
          getUserMedia,
          enumerateDevices: vi
            .fn()
            .mockResolvedValue([...DEVICES, { kind: 'videoinput', deviceId: 'cam2', label: 'USB cam' }]),
        },
      });
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} checkOnly={checkOnly} />);
    };
    const settingsButton = () => screen.queryByRole('button', { name: 'Camera settings' });

    it('keeps the panel closed until the button is pressed, and a slider changes the previewed camera', async () => {
      const { stream, video } = exposureOf('t1', 100);
      lobbyWith(vi.fn().mockResolvedValue(stream));
      openTrouble();
      const button = await screen.findByRole('button', { name: 'Camera settings' });
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('dialog', { name: 'Camera settings' })).toBeNull();
      expect(screen.getByText(/Brightness, zoom and focus\./)).toBeInTheDocument();
      const micOnlyButton = screen.getByRole('button', { name: 'Use microphone only' });
      expect(button.compareDocumentPosition(micOnlyButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      fireEvent.click(button);

      expect(button).toHaveAttribute('aria-expanded', 'true');
      expect(await axe(screen.getByRole('dialog', { name: 'Camera settings' }))).toHaveNoViolations();
      fireEvent.change(screen.getByRole('slider', { name: 'Exposure time' }), { target: { value: '300' } });
      await waitFor(() => expect(video.applyConstraints).toHaveBeenCalledTimes(1));
      expect(video.applyConstraints).toHaveBeenCalledWith({ frameRate: 30, advanced: [{ exposureTime: 300 }] });
    });

    it('hides the panel when the button is pressed again', async () => {
      lobbyWith(vi.fn().mockResolvedValue(exposureOf('t1', 100).stream));
      openTrouble();
      const button = await screen.findByRole('button', { name: 'Camera settings' });
      fireEvent.click(button);
      expect(screen.getByRole('dialog', { name: 'Camera settings' })).toBeInTheDocument();

      fireEvent.click(button);

      expect(screen.queryByRole('dialog', { name: 'Camera settings' })).toBeNull();
      expect(button).toHaveAttribute('aria-expanded', 'false');
    });

    it('asks the camera for its controls once, not on every key typed in the name field', async () => {
      const { stream, video } = exposureOf('t1', 100);
      // Only the camera-controls code reads this key; the lobby's own quality and frame rate reads do not.
      let reads = 0;
      video.getCapabilities = () => ({
        get exposureTime() {
          reads++;
          return { min: 10, max: 1000, step: 10 };
        },
      });
      lobbyWith(vi.fn().mockResolvedValue(stream));
      openTrouble();
      await screen.findByRole('button', { name: 'Camera settings' });
      const asked = reads;
      expect(asked).toBeGreaterThan(0);

      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'A' } });
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ab' } });

      expect(reads).toBe(asked);
    });

    it('closes the panel from its own Close button and returns focus to Camera settings', async () => {
      lobbyWith(vi.fn().mockResolvedValue(exposureOf('t1', 100).stream));
      openTrouble();
      const button = await screen.findByRole('button', { name: 'Camera settings' });
      fireEvent.click(button);

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));

      expect(screen.queryByRole('dialog', { name: 'Camera settings' })).toBeNull();
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(button).toHaveFocus();
    });

    it('offers no button for a camera that lists none of the controls', async () => {
      lobbyWith(vi.fn().mockResolvedValue(exposureOf('t1', 100, false).stream));
      openTrouble();

      await screen.findByLabelText('Camera');

      expect(settingsButton()).toBeNull();
    });

    it('offers no button with Microphone only', async () => {
      lobbyWith(
        vi.fn().mockImplementation(async (c: MediaStreamConstraints) =>
          c.video === false ? micStream() : exposureOf('t1', 100).stream
        )
      );
      openTrouble();
      await screen.findByRole('button', { name: 'Camera settings' });

      fireEvent.click(screen.getByRole('button', { name: 'Use microphone only' }));

      await waitFor(() => expect(screen.getByText('Microphone only')).toBeInTheDocument());
      expect(settingsButton()).toBeNull();
    });

    it('drops an open panel when Microphone only is chosen', async () => {
      lobbyWith(
        vi.fn().mockImplementation(async (c: MediaStreamConstraints) =>
          c.video === false ? micStream() : exposureOf('t1', 100).stream
        )
      );
      openTrouble();
      fireEvent.click(await screen.findByRole('button', { name: 'Camera settings' }));

      fireEvent.click(screen.getByRole('button', { name: 'Use microphone only' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Camera settings' })).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'Use camera' }));
      await screen.findByRole('button', { name: 'Camera settings' });
      expect(screen.queryByRole('dialog', { name: 'Camera settings' })).toBeNull();
    });

    it('is on the check page too', async () => {
      lobbyWith(vi.fn().mockResolvedValue(exposureOf('t1', 100).stream), true);
      openTrouble();

      expect(await screen.findByRole('button', { name: 'Camera settings' })).toBeInTheDocument();
    });

    it('shows the new camera’s value when the camera picker opens another capture', async () => {
      const first = exposureOf('t1', 100);
      const getUserMedia = vi.fn().mockResolvedValue(first.stream);
      lobbyWith(getUserMedia);
      openTrouble();
      fireEvent.click(await screen.findByRole('button', { name: 'Camera settings' }));
      expect(screen.getByRole('slider', { name: 'Exposure time' })).toHaveValue('100');

      getUserMedia.mockResolvedValue(exposureOf('t2', 300).stream);
      fireEvent.change(screen.getByLabelText('Camera'), { target: { value: 'cam2' } });

      await waitFor(() => expect(screen.getByRole('slider', { name: 'Exposure time' })).toHaveValue('300'));
    });
  });
});

describe('Lobby: a title under the name', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
  });

  afterEach(() => {
    chooseTitle('');
    vi.unstubAllGlobals();
  });

  it('has a title field under the name in the main form, for any phone to type in', () => {
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const title = screen.getByLabelText('Your title, optional') as HTMLInputElement;
    const name = screen.getByLabelText('Your name') as HTMLInputElement;
    expect(title.tagName).toBe('INPUT');
    expect(title.placeholder).toBe('Title or company (optional)');
    expect(title.maxLength).toBe(60);
    expect(title.autocomplete).toBe('organization-title');
    expect(name.form).toBe(title.form);
    expect(name.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('has no title field for a producer, on the Present-only screen, or on the check page', () => {
    const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} producer />);
    expect(screen.queryByLabelText('Your title, optional')).toBeNull();
    unmount();

    const present = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} present />);
    expect(screen.queryByLabelText('Your title, optional')).toBeNull();
    present.unmount();

    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} checkOnly />);
    expect(screen.queryByLabelText('Your title, optional')).toBeNull();
  });

  it('joins with the title typed, and with none when it was left empty', async () => {
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByRole('button', { name: /turn off microphone/i });
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
    fireEvent.change(screen.getByLabelText('Your title, optional'), { target: { value: '  Founder, Acme ' } });
    fireEvent.submit(screen.getByLabelText('Your title, optional').closest('form')!);
    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
    expect(titleField()).toEqual({ title: 'Founder, Acme' });
    cleanup();

    const again = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={again} />);
    await screen.findByRole('button', { name: /turn off microphone/i });
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
    fireEvent.submit(screen.getByLabelText('Your title, optional').closest('form')!);
    await waitFor(() => expect(again).toHaveBeenCalledTimes(1));
    expect(titleField()).toEqual({});
  });
});

describe('Lobby: the host picks a name tag colour', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    localStorage.setItem('om_host_xyz-look-pqr', 'host-tok');
  });

  afterEach(() => {
    localStorage.removeItem('om_host_xyz-look-pqr');
    localStorage.removeItem('om_look_xyz-look-pqr');
    localStorage.removeItem('om_look_xyz-other-pqr');
    vi.unstubAllGlobals();
  });

  it('has seven colour swatches for the host in closed Room options, with the hint under it', async () => {
    const { container } = render(<Lobby slug="xyz-look-pqr" onJoin={vi.fn()} />);
    const group = await screen.findByRole('radiogroup', { name: 'Name tag colour' });
    expect(group.closest('details')!.open).toBe(false);
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.getAttribute('aria-label'))).toEqual([
      'No colour',
      'Blue',
      'Red',
      'Green',
      'Yellow',
      'Purple',
      'Pink',
    ]);
    expect(radios[0]).toBeChecked();
    expect(
      screen.getByText('Everyone in the call sees these. To change them, leave and join again.')
    ).toBeInTheDocument();
    expect(radios[0]!.name).not.toBe('');
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);
    for (const radio of radios) {
      expect(radio).toHaveAccessibleDescription(
        'Everyone in the call sees these. To change them, leave and join again.'
      );
    }
    expect(radios[0]!.closest('label')).toHaveClass('p-1.5');
    const nameTag = screen.getByRole('heading', { name: 'Name tag' });
    const calendar = screen.getByRole('heading', { name: 'Calendar' });
    expect(nameTag.compareDocumentPosition(calendar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has none for a guest and none on the check page', async () => {
    const guest = render(<Lobby slug="xyz-other-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('button', { name: /turn off microphone/i });
    expect(screen.queryByRole('radiogroup', { name: 'Name tag colour' })).toBeNull();
    guest.unmount();

    render(<Lobby slug="xyz-look-pqr" onJoin={vi.fn()} checkOnly />);
    await screen.findByRole('button', { name: /turn off microphone/i });
    expect(screen.queryByRole('radiogroup', { name: 'Name tag colour' })).toBeNull();
  });

  it('saves the colour chosen for that room at once, and shows it again next time', async () => {
    const first = render(<Lobby slug="xyz-look-pqr" onJoin={vi.fn()} />);
    const group = await screen.findByRole('radiogroup', { name: 'Name tag colour' });
    fireEvent.click(within(group).getByRole('radio', { name: 'Red' }));
    expect(localStorage.getItem('om_look_xyz-look-pqr')).toBe('{"accent":"red"}');
    expect(localStorage.getItem('om_look_xyz-other-pqr')).toBeNull();
    first.unmount();

    render(<Lobby slug="xyz-look-pqr" onJoin={vi.fn()} />);
    const again = await screen.findByRole('radiogroup', { name: 'Name tag colour' });
    expect(within(again).getByRole('radio', { name: 'Red' })).toBeChecked();
    fireEvent.click(within(again).getByRole('radio', { name: 'No colour' }));
    expect(localStorage.getItem('om_look_xyz-look-pqr')).toBe('{}');
  });
});

describe('Lobby: the host adds a logo', () => {
  // A room of its own for each test: the page keeps its own copy of a saved look.
  let SLUG = '';
  let rooms = 0;
  const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  // The first 24 bytes of a PNG: signature, the IHDR chunk header, width, height.
  const logoOf = (width: number, height: number) =>
    'data:image/png;base64,' +
    btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), 0x49, 0x48, 0x44, 0x52, ...be32(width), ...be32(height))) +
    'AAAA';
  const pick = (input: HTMLElement, name = 'logo.png') =>
    fireEvent.change(input, { target: { files: [new File(['x'], name, { type: 'image/png' })] } });

  beforeEach(() => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    stubSavingBrowser();
    SLUG = `xyz-logo${++rooms}-pqr`;
    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
  });

  afterEach(() => {
    localStorage.removeItem(`om_host_${SLUG}`);
    localStorage.removeItem(`om_look_${SLUG}`);
    localStorage.removeItem('om_look_xyz-other-pqr');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('has an Add a logo button for the host, under the colour swatches, and none for a guest', async () => {
    const guest = render(<Lobby slug="xyz-other-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('button', { name: /turn off microphone/i });
    expect(screen.queryByLabelText('Add a logo')).toBeNull();
    guest.unmount();

    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    const input = (await screen.findByLabelText('Add a logo')) as HTMLInputElement;
    expect(input.type).toBe('file');
    expect(input.accept).toBe('image/png,image/jpeg,image/webp');
    expect(input.closest('label')!.className).toContain('min-h-11');
    expect(screen.queryByRole('button', { name: 'Remove logo' })).toBeNull();
    expect(screen.queryByAltText('Your logo')).toBeNull();
    const group = screen.getByRole('radiogroup', { name: 'Name tag colour' });
    expect(group.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the picture, Change logo and Remove logo for a saved logo, and Remove clears it', async () => {
    const logo = logoOf(160, 80);
    localStorage.setItem(`om_look_${SLUG}`, JSON.stringify({ accent: 'red', logo }));
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    const img = (await screen.findByAltText('Your logo')) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(logo);
    expect(img.className).toContain('h-10');
    expect(screen.getByLabelText('Change logo')).toBeInTheDocument();
    expect(screen.queryByLabelText('Add a logo')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Remove logo' }));
    expect(JSON.parse(localStorage.getItem(`om_look_${SLUG}`)!)).toEqual({ accent: 'red' });
    expect(screen.queryByAltText('Your logo')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove logo' })).toBeNull();
    expect(screen.getByLabelText('Add a logo')).toBeInTheDocument();
  });

  it('saves a picked picture, redrawn, at once and keeps the colour', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 640, height: 320, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
      return logoOf(this.width, this.height);
    });
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Green' }));
    pick(await screen.findByLabelText('Add a logo'));

    const img = await screen.findByAltText('Your logo');
    expect(img.getAttribute('src')).toBe(logoOf(160, 80));
    expect(JSON.parse(localStorage.getItem(`om_look_${SLUG}`)!)).toEqual({ accent: 'green', logo: logoOf(160, 80) });
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'No colour' }));
    expect(JSON.parse(localStorage.getItem(`om_look_${SLUG}`)!)).toEqual({ logo: logoOf(160, 80) });
  });

  it('keeps the logo for this visit when storage refuses the save', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 40, height: 40, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(logoOf(40, 40));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const first = render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    pick(await screen.findByLabelText('Add a logo'));
    await screen.findByAltText('Your logo');
    expect(localStorage.getItem(`om_look_${SLUG}`)).toBeNull();
    first.unmount();

    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    expect((await screen.findByAltText('Your logo')).getAttribute('src')).toBe(logoOf(40, 40));
  });

  it('keeps a colour picked while a picture is still being read', async () => {
    let decoded!: (bitmap: { width: number; height: number; close: () => void }) => void;
    vi.stubGlobal('createImageBitmap', vi.fn().mockReturnValue(new Promise((resolve) => (decoded = resolve))));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(logoOf(30, 30));
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    pick(await screen.findByLabelText('Add a logo'));
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }));
    decoded({ width: 30, height: 30, close: vi.fn() });

    await screen.findByAltText('Your logo');
    expect(JSON.parse(localStorage.getItem(`om_look_${SLUG}`)!)).toEqual({ accent: 'blue', logo: logoOf(30, 30) });
    expect(screen.getByRole('radio', { name: 'Blue' })).toBeChecked();
  });

  it('lets the same file be picked again', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('no')));
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    const input = (await screen.findByLabelText('Add a logo')) as HTMLInputElement;
    const file = new File(['x'], 'logo.png', { type: 'image/png' });
    Object.defineProperty(input, 'value', { writable: true, value: 'C:\\fakepath\\logo.png' });
    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByRole('alert');
    expect(input.value).toBe('');
  });

  it('does nothing when the picker is closed without a file', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('no')));
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText('Add a logo'), { target: { files: [] } });
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Add a logo')).toBeInTheDocument();
  });

  it('says so, and keeps what was there, for a picture that cannot be used', async () => {
    const logo = logoOf(50, 50);
    localStorage.setItem(`om_look_${SLUG}`, JSON.stringify({ logo }));
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('not a picture')));
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    pick(await screen.findByLabelText('Change logo'), 'x.svg');

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not use that picture. Try a PNG or a JPEG.');
    expect(screen.getByAltText('Your logo').getAttribute('src')).toBe(logo);
    expect(JSON.parse(localStorage.getItem(`om_look_${SLUG}`)!)).toEqual({ logo });

    // The line goes when a picture works.
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 20, height: 20, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(logoOf(20, 20));
    pick(screen.getByLabelText('Change logo'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByAltText('Your logo').getAttribute('src')).toBe(logoOf(20, 20));
  });
});

describe('Lobby: a take recorded alone, listed in the room’s own lobby', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers a guest Send to host on both files of a solo take of this room', async () => {
    const video = new File(['a'], 'openmeet-backup-solo-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 });
    const wav = new File(['b'], 'openmeet-backup-solo-audio-1700000000000-xyz-abcd-pqr.wav', { lastModified: 1700000000000 });
    const elsewhere = new File(['c'], 'openmeet-backup-solo-1700000001000-abc-defg-hij.mp4', { lastModified: 1700000001000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups')
      .mockResolvedValue([video, wav, elsewhere]);
    try {
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} onSendBackups={vi.fn()} />);
      const sends = await screen.findAllByRole('button', { name: /^Send to host:/ });
      expect(sends.map((b) => b.getAttribute('aria-label'))).toEqual([
        expect.stringMatching(/^Send to host: recording made alone \(MP4\) from .* in room xyz-abcd-pqr$/),
        expect.stringMatching(/^Send to host: recording made alone \(WAV\) from .* in room xyz-abcd-pqr$/),
      ]);
    } finally {
      findBackupsSpy.mockRestore();
    }
  });
});

describe('Lobby: the host’s page', () => {
  const SLUG = 'xyz-host-pqr';
  const INVITE = `${location.origin}/r/${SLUG}/`;
  const LINE = 'Add your name to join.';
  const join = () => screen.getByRole('button', { name: 'Join now' });
  const nameField = () => screen.getByRole('textbox', { name: 'Your name' });
  const badge = () => screen.queryByText('Ready to record', { selector: 'span' });
  const ready = () => screen.findByRole('button', { name: 'Turn off microphone' });
  const gum = () => navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
  const micStream = () => {
    const mic = { kind: 'audio', enabled: true, stop: vi.fn() };
    return Object.assign(new EventTarget(), {
      getTracks: () => [mic],
      getAudioTracks: () => [mic],
      getVideoTracks: () => [],
    }) as unknown as MediaStream;
  };

  beforeEach(() => {
    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
        enumerateDevices: vi.fn().mockResolvedValue(DEVICES),
        getDisplayMedia: vi.fn(),
      },
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    stubSavingBrowser();
    window.history.replaceState({}, '', `/r/${SLUG}/?audio=0`);
  });

  afterEach(() => {
    localStorage.removeItem(`om_host_${SLUG}`);
    window.history.replaceState({}, '', '/');
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('is the host’s from the first paint', async () => {
    let first = '';
    // A layout effect runs before the lobby's own effects have changed anything.
    function FirstPaint() {
      useLayoutEffect(() => {
        first = document.body.textContent ?? '';
      }, []);
      return null;
    }
    const { container } = render(
      <>
        <Lobby slug={SLUG} onJoin={vi.fn()} />
        <FirstPaint />
      </>
    );
    expect(first).toContain('Get ready to record');
    expect(first).not.toContain('Ready to join?');
    await ready();
    expect(screen.getByRole('heading', { level: 1, name: 'Get ready to record' })).toBeInTheDocument();
    expect(nameField()).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['blank', ''],
    ['only spaces', '   '],
  ])('asks for the name at Join when it is %s, and joins once there is one', async (_what, typed) => {
    const onJoin = vi.fn();
    const { container } = render(<Lobby slug={SLUG} onJoin={onJoin} />);
    await ready();
    fireEvent.change(nameField(), { target: { value: typed } });
    expect(join()).not.toHaveAttribute('aria-disabled');
    expect(screen.getByText(LINE)).toBeInTheDocument();
    expect(nameField()).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('alert')).toBeNull();
    nameField().blur();

    fireEvent.click(join());
    expect(screen.getAllByText(LINE)).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent(LINE);
    expect(screen.getByRole('alert').querySelector('svg')).not.toBeNull();
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(nameField()).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
    expect(onJoin).not.toHaveBeenCalled();

    fireEvent.change(nameField(), { target: { value: 'Alice' } });
    expect(nameField()).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByText(LINE)).toBeNull();
    fireEvent.click(join());
    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, false));
  });

  it('does nothing at Join, by press or by Enter, while there is no preview, and says why', async () => {
    gum().mockReturnValue(new Promise(() => {}));
    const onJoin = vi.fn();
    render(<Lobby slug={SLUG} onJoin={onJoin} />);
    expect(join()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Join opens once your camera and mic are on.')).toBeInTheDocument();

    fireEvent.click(join());
    fireEvent.submit(nameField().closest('form')!);
    expect(nameField()).toHaveAttribute('aria-invalid', 'false');
    fireEvent.change(nameField(), { target: { value: 'Alice' } });
    fireEvent.click(join());
    fireEvent.submit(nameField().closest('form')!);
    await act(async () => {});
    expect(onJoin).not.toHaveBeenCalled();
  });

  it('keeps Join off while another camera is being opened, with the preview still up', async () => {
    (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockResolvedValue([
      ...DEVICES,
      { kind: 'videoinput', deviceId: 'cam2', label: 'Other webcam' },
    ]);
    const onJoin = vi.fn();
    render(<Lobby slug={SLUG} onJoin={onJoin} />);
    const camera = await screen.findByLabelText('Camera');
    fireEvent.change(nameField(), { target: { value: 'Alice' } });
    expect(join()).not.toHaveAttribute('aria-disabled');

    let open!: (s: MediaStream) => void;
    gum().mockImplementationOnce(() => new Promise<MediaStream>((resolve) => (open = resolve)));
    fireEvent.change(camera, { target: { value: 'cam2' } });
    expect(screen.getByRole('button', { name: 'Turn off microphone' })).toBeInTheDocument();
    expect(join()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(join());
    expect(onJoin).not.toHaveBeenCalled();

    await act(async () => open(fakeStream()));
    expect(join()).not.toHaveAttribute('aria-disabled');
  });

  it('is a dark page', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    expect(screen.getByRole('main')).toHaveClass('theme-dark');
  });

  it('remembers the name typed in this tab', async () => {
    const { unmount } = render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    fireEvent.change(nameField(), { target: { value: 'Alice' } });
    unmount();
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    expect(nameField()).toHaveValue('Alice');
  });

  it('says Ready to record in the header of a browser that can record and save', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    expect(badge()).toBeInTheDocument();
  });

  it.each([
    ['cannot save to a folder', () => delete (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker],
    ['cannot record', () => vi.stubGlobal('MediaRecorder', { isTypeSupported: () => false })],
  ])('does not say it in a browser that %s', async (_what, take) => {
    take();
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    expect(badge()).toBeNull();
  });

  describe('a browser that can’t save recordings', () => {
    const TITLE = 'This browser can’t save recordings';
    const TEXT =
      'To record, start a new room in Chrome, Edge or Arc on a computer. Opening this link in another browser makes you a guest, not the host.';
    const BRAVE = 'In Brave, turn on brave://flags/#file-system-access-api.';
    const noFolders = () => delete (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    const joinWithout = () => screen.getByRole('button', { name: 'Join without recording' });
    /** The notice's words and its button. */
    const notice = () => screen.getByText(TITLE, onScreen).parentElement!;

    it('says what to do in place of the recording parts, and still joins', async () => {
      noFolders();
      const onJoin = vi.fn();
      const { container } = render(<Lobby slug={SLUG} onJoin={onJoin} />);
      await ready();
      expect(screen.getByRole('heading', { level: 1, name: 'Get ready to join' })).toBeInTheDocument();
      expect(notice()).toHaveTextContent(TITLE + TEXT);
      // Only the folder access is missing, as in Brave, which does not say its name.
      expect(notice()).toHaveTextContent(BRAVE);
      expect(notice().compareDocumentPosition(screen.getByText('You’re hosting')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // Said once on the page.
      expect(screen.queryByText(/Recording needs a Chromium browser/)).toBeNull();
      expect(screen.queryByText('Recording settings')).toBeNull();
      expect(screen.queryByText(/^Recordings save to this computer/)).toBeNull();
      expect(screen.getByText('Room options')).toBeInTheDocument();
      expect(screen.getByText('More ways to join')).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();

      expect(screen.queryByRole('button', { name: 'Join now' })).toBeNull();
      expect(joinWithout()).toHaveClass('bg-control');
      fireEvent.change(nameField(), { target: { value: 'Alice' } });
      fireEvent.click(joinWithout());
      await waitFor(() => expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, false));
    });

    it('says the title and what to do once, and holds the notice in no live region, where its button would be read again', async () => {
      noFolders();
      render(<Announcer />);
      const said = spoken();
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await ready();
      const expected = `${TITLE}. To record, start a new room in Chrome, Edge or Arc on a computer.`;
      expect(said()).toEqual([expected]);
      expect(notice().closest('[role="alert"], [role="status"], [aria-live]')).toBeNull();
      const copy = screen.getByRole('button', { name: 'Copy openMeet address' });
      expect(notice()).toContainElement(copy);
      fireEvent.click(copy);
      await screen.findByRole('button', { name: 'Address copied' });
      expect(said()).toEqual([expected, 'Address copied']);
    });

    it('says nothing about saving where recording and folder access are there', async () => {
      render(<Announcer />);
      const said = spoken();
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await ready();
      expect(said().some((line) => line.includes(TITLE))).toBe(false);
    });

    it('keeps the join button off, and says why, until the camera and mic are on', () => {
      noFolders();
      gum().mockReturnValue(new Promise(() => {}));
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      expect(joinWithout()).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByText('Join opens once your camera and mic are on.')).toBeInTheDocument();
    });

    it('leaves the Brave line out where no MP4 can be recorded, and does not say that a second time', async () => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => false });
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await ready();
      expect(notice()).toHaveTextContent(TITLE + TEXT);
      expect(notice()).not.toHaveTextContent(/Brave|brave:/);
      expect(screen.queryByText(/Recording needs a Chromium browser/)).toBeNull();
      const panel = document.getElementById('preflight')!;
      expect(panel).not.toHaveTextContent(/MP4|WAV|storage/);
      const writeText = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
      fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
      expect(writeText.mock.lastCall![0]).toContain('Problem: This browser cannot record MP4. Use Google Chrome.');
      expect(writeText.mock.lastCall![0]).not.toMatch(/WAV|storage/);
      expect(screen.queryByRole('link', { name: /fix before recording/i })).toBeNull();
    });

    it('copies the site’s address, not the room’s, and says where to go when the copy is refused', async () => {
      noFolders();
      const writeText = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
      writeText.mockRejectedValueOnce(new Error('denied'));
      render(
        <>
          <Announcer />
          <Lobby slug={SLUG} onJoin={vi.fn()} />
        </>
      );
      await ready();
      const copy = screen.getByRole('button', { name: 'Copy openMeet address' });
      fireEvent.click(copy);
      expect(await screen.findByText('Go to the openMeet home page.')).toBeInTheDocument();
      expect(liveRegion('assertive')).toHaveTextContent(/^Couldn’t copy\. Go to the openMeet home page\.$/);
      expect(screen.queryByText('Use the address bar.')).toBeNull();
      fireEvent.click(copy);
      expect(await screen.findByRole('button', { name: 'Address copied' })).toBeInTheDocument();
      expect(writeText).toHaveBeenLastCalledWith(`${location.origin}/`);
    });

    it('promises no recording to a host with the microphone alone', async () => {
      noFolders();
      gum().mockResolvedValue(micStream());
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await ready();
      expect(screen.getByText('You’ll join with your microphone only.')).toBeInTheDocument();
    });
  });

  it('copies what the preview heard of the microphone', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    fireEvent.click(await ready());
    fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
    const text = (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.lastCall![0] as string;
    expect(text.split('\n').slice(0, 2)).toEqual(['openMeet setup check', 'Problem: Mic is off.']);
  });

  it('copies that a microphone it had heard gives nothing any more', async () => {
    let level = 0.3;
    const restore = stubFastAudio(() => level);
    try {
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await screen.findByText('Mic OK');
      level = 0;
      await screen.findByText('No sound from your mic yet');
      // An effect hands the line on to the checks, so on a busy computer they know it a moment later.
      await waitFor(async () => {
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
        });
        const text = (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.lastCall![0] as string;
        expect(text.split('\n')[1]).toBe('Problem: No sound detected.');
      });
    } finally {
      restore();
    }
  });

  it('does not say it, and draws no mic status, while the camera and mic are blocked', async () => {
    gum().mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Camera or microphone is blocked');
    expect(badge()).toBeNull();
    // RecordingControls and CalendarInvite keep empty status regions mounted; no mic status is drawn.
    for (const status of screen.queryAllByRole('status')) expect(status).toBeEmptyDOMElement();
    expect(
      screen.queryByText(/Waiting for permission|Say something to check your mic|Mic OK|No sound from your mic yet/)
    ).toBeNull();
  });

  describe('a camera or microphone that does not open, and the microphone alone', () => {
    const denied = () => Object.assign(new Error('no'), { name: 'NotAllowedError' });
    const onlyMic = (c: MediaStreamConstraints) => c.video === false;
    const button = (name: string) => screen.getByRole('button', { name });
    /** A press leaves the focus on the button, as a mouse or a key does. */
    const press = (name: string) => {
      button(name).focus();
      fireEvent.click(button(name));
    };
    const TITLE = 'Camera or microphone is blocked';
    // The announcer's assertive region is an alert as well, so only a test about it mounts it.
    const lobby = (announcer?: ReactNode) =>
      render(
        <>
          <Lobby slug={SLUG} onJoin={vi.fn()} />
          {announcer}
        </>
      );

    it('says what is blocked and offers Try again and the microphone alone', async () => {
      gum().mockRejectedValue(denied());
      const { container } = lobby();
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(TITLE);
      expect(alert).toHaveTextContent('Allow them in the address bar, then press Try again.');
      expect(within(alert).getAllByRole('button').map((b) => b.textContent)).toEqual([
        'Try again',
        'Use microphone only',
      ]);
      // Dark on a light page too, as the tile it lies on.
      expect(alert).toHaveClass('theme-dark');
      expect(join()).toHaveAttribute('aria-disabled', 'true');
      expect(await axe(container)).toHaveNoViolations();
    });

    it('asks once for two presses of Try again, keeps the callout and the focus, and says a repeated refusal', async () => {
      gum().mockRejectedValueOnce(denied());
      lobby(<Announcer />);
      await screen.findByText(TITLE);
      let refuse!: (e: unknown) => void;
      let open!: (s: MediaStream) => void;
      gum().mockReturnValue(
        new Promise<MediaStream>((resolve, reject) => {
          open = resolve;
          refuse = reject;
        })
      );
      press('Try again');
      press('Try again');
      press('Use microphone only');
      button('Try again').focus();
      expect(gum()).toHaveBeenCalledTimes(2);
      expect(screen.getByText(TITLE)).toBeInTheDocument();
      expect(button('Try again')).toHaveAttribute('aria-disabled', 'true');
      expect(button('Try again')).toHaveFocus();
      expect(liveRegion('assertive')).toBeEmptyDOMElement();

      await act(async () => refuse(denied()));
      expect(liveRegion('assertive')).toHaveTextContent(TITLE);
      expect(button('Try again')).not.toHaveAttribute('aria-disabled');
      expect(button('Try again')).toHaveFocus();

      gum().mockReturnValue(new Promise<MediaStream>((resolve) => (open = resolve)));
      press('Try again');
      expect(join()).toHaveAttribute('aria-disabled', 'true');
      await act(async () => open(fakeStream()));
      expect(screen.queryByText(TITLE, onScreen)).toBeNull();
      expect(join()).not.toHaveAttribute('aria-disabled');
      expect(button('Turn off microphone')).toHaveFocus();
    });

    it('names only the microphone when the speakers box is refused without a camera, and says the same answer again', async () => {
      localStorage.setItem(`om_mic_only_${SLUG}`, '1');
      try {
        gum().mockResolvedValueOnce(micStream());
        lobby(<Announcer />);
        await ready();
        gum().mockRejectedValue(denied());
        fireEvent.click(screen.getByRole('checkbox', { name: 'I’m on speakers (reduce echo)' }));
        expect(await screen.findByText('Microphone is blocked')).toBeInTheDocument();
        expect(screen.queryByText(TITLE)).toBeNull();
        expect(liveRegion('assertive')).toBeEmptyDOMElement();
        press('Try again');
        await waitFor(() => expect(liveRegion('assertive')).toHaveTextContent('Microphone is blocked'));
      } finally {
        localStorage.removeItem(`om_mic_only_${SLUG}`);
      }
    });

    it('says a second refusal of the microphone alone, whose words under the preview do not change', async () => {
      const REFUSED = 'Camera/microphone permission denied';
      gum().mockRejectedValue(denied());
      lobby(<Announcer />);
      await screen.findByText(TITLE);
      press('Use microphone only');
      expect(await screen.findByText(REFUSED)).toHaveAttribute('role', 'alert');
      expect(liveRegion('assertive')).toBeEmptyDOMElement();
      press('Use microphone only');
      await waitFor(() => expect(liveRegion('assertive')).toHaveTextContent(REFUSED));
      expect(gum()).toHaveBeenCalledTimes(3);
    });

    it('leaves a different refusal to the callout alone', async () => {
      gum().mockRejectedValueOnce(denied());
      lobby(<Announcer />);
      await screen.findByText(TITLE);
      gum().mockRejectedValueOnce(Object.assign(new Error('busy'), { name: 'NotReadableError' }));
      press('Try again');
      expect(await screen.findByText('Camera or mic is busy')).toBeInTheDocument();
      expect(liveRegion('assertive')).toBeEmptyDOMElement();
    });

    it('keeps the callout when the microphone alone is refused too, and clears that alert once Try again works', async () => {
      gum().mockRejectedValue(denied());
      const { container } = lobby();
      await screen.findByText(TITLE);
      press('Use microphone only');
      expect(await screen.findByText('Camera/microphone permission denied')).toHaveAttribute('role', 'alert');
      expect(onlyMic(gum().mock.calls.at(-1)![0])).toBe(true);
      expect(screen.getByText(TITLE)).toBeInTheDocument();
      expect(button('Use microphone only')).not.toHaveAttribute('aria-disabled');
      // The camera is still the choice: Try again asks for both.
      expect(screen.getByText('Join opens once your camera and mic are on.')).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();

      gum().mockResolvedValue(fakeStream());
      press('Try again');
      await ready();
      expect(onlyMic(gum().mock.calls.at(-1)![0])).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('opens the microphone alone from the callout, says so on the tile, and hands the focus to Use camera', async () => {
      gum().mockImplementation(async (c: MediaStreamConstraints) => {
        if (onlyMic(c)) return micStream();
        throw denied();
      });
      const { container } = lobby();
      await screen.findByText(TITLE);
      press('Use microphone only');
      await ready();
      expect(screen.queryByText(TITLE)).toBeNull();
      expect(screen.getByText('Microphone only')).toBeInTheDocument();
      await waitFor(() => expect(button('Use camera')).toHaveFocus());
      expect(screen.queryByRole('button', { name: /turn (on|off) camera/i })).toBeNull();
      expect(
        screen.getByText(
          'You’ll join with sound only: your audio (and any screen you share) can be recorded, with no camera picture.'
        )
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Use microphone only' })).toBeNull();
      await act(async () => {});
      expect(await axe(container)).toHaveNoViolations();

      // Refused again: the microphone stays, and so does the way back.
      press('Use camera');
      expect(await screen.findByRole('alert')).toHaveTextContent('Camera/microphone permission denied');
      expect(screen.getByText('Microphone only')).toBeInTheDocument();
      expect(button('Use camera')).not.toHaveAttribute('aria-disabled');
      expect(button('Turn off microphone')).toBeInTheDocument();
    });

    it('offers the microphone alone quietly beside a working camera, and moves the focus with the button', async () => {
      gum().mockImplementation(async (c: MediaStreamConstraints) => (onlyMic(c) ? micStream() : fakeStream()));
      lobby();
      await screen.findByLabelText('Camera');
      expect(button('Use microphone only')).toHaveAccessibleDescription(
        'No camera, or a slow computer? Join with microphone only.'
      );
      press('Use microphone only');
      await waitFor(() => expect(button('Use camera')).toHaveFocus());

      let open!: (s: MediaStream) => void;
      gum().mockReturnValue(new Promise<MediaStream>((resolve) => (open = resolve)));
      press('Use camera');
      expect(join()).toHaveAttribute('aria-disabled', 'true');
      expect(button('Use camera')).toHaveAttribute('aria-disabled', 'true');
      await act(async () => open(fakeStream()));
      expect(join()).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByText('Microphone only')).toBeNull();
      expect(button('Use microphone only')).toHaveFocus();
    });

    it('leaves the focus in the name field when the person went there while Try again waited', async () => {
      gum().mockRejectedValueOnce(denied());
      lobby();
      await screen.findByText(TITLE);
      let open!: (s: MediaStream) => void;
      gum().mockReturnValue(new Promise<MediaStream>((resolve) => (open = resolve)));
      press('Try again');
      nameField().focus();
      await act(async () => open(fakeStream()));
      expect(screen.queryByText(TITLE)).toBeNull();
      expect(nameField()).toHaveFocus();
    });

    it('asks for nothing more at Use microphone only while the browser asks for the first time', () => {
      gum().mockReturnValue(new Promise(() => {}));
      lobby();
      press('Use microphone only');
      expect(gum()).toHaveBeenCalledTimes(1);
      expect(button('Use microphone only')).toHaveAttribute('aria-disabled', 'true');
    });

    it('takes no focus from the name while the page starts with the microphone alone', async () => {
      localStorage.setItem(`om_mic_only_${SLUG}`, '1');
      try {
        gum().mockResolvedValue(micStream());
        lobby();
        await ready();
        expect(button('Use camera')).toBeInTheDocument();
        expect(nameField()).toHaveFocus();
      } finally {
        localStorage.removeItem(`om_mic_only_${SLUG}`);
      }
    });

    it('offers the way back to the camera when the microphone chosen before is refused now', async () => {
      localStorage.setItem(`om_mic_only_${SLUG}`, '1');
      try {
        gum().mockRejectedValueOnce(denied());
        lobby();
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Microphone is blocked');
        expect(alert).toHaveTextContent('Allow it in the address bar, then press Try again.');
        expect(within(alert).getAllByRole('button').map((b) => b.textContent)).toEqual(['Try again', 'Use camera']);

        gum().mockResolvedValueOnce(fakeStream());
        press('Use camera');
        await ready();
        expect(onlyMic(gum().mock.calls.at(-1)![0])).toBe(false);
        await waitFor(() => expect(button('Use microphone only')).toHaveFocus());
      } finally {
        localStorage.removeItem(`om_mic_only_${SLUG}`);
      }
    });

    it('gives a guest Try again and Use microphone only in the callout, and focuses the microphone when Try again works', async () => {
      localStorage.removeItem(`om_host_${SLUG}`);
      gum().mockRejectedValueOnce(denied());
      const { container } = lobby();
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveClass('theme-dark');
      expect(within(alert).getAllByRole('button').map((b) => b.textContent)).toEqual([
        'Try again',
        'Use microphone only',
      ]);
      const trouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
      fireEvent.click(trouble.querySelector('summary')!);
      const rowBtn = within(trouble).getByRole('button', { name: 'Use microphone only' });
      expect(rowBtn).not.toHaveAttribute('aria-pressed');
      expect(await axe(container)).toHaveNoViolations();
      const tryAgain = within(alert).getByRole('button', { name: 'Try again' });
      tryAgain.focus();
      fireEvent.click(tryAgain);
      await waitFor(() => expect(button('Turn off microphone')).toHaveFocus());
    });

    it('greys out a guest’s Microphone only while Try again waits for the answer', async () => {
      localStorage.removeItem(`om_host_${SLUG}`);
      gum().mockRejectedValueOnce(denied());
      lobby();
      const alert = await screen.findByRole('alert');
      const blockedBtn = within(alert).getByRole('button', { name: 'Use microphone only' });
      const trouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
      fireEvent.click(trouble.querySelector('summary')!);
      const rowBtn = within(trouble).getByRole('button', { name: 'Use microphone only' });
      expect(blockedBtn).not.toHaveAttribute('aria-disabled');
      expect(rowBtn).not.toHaveAttribute('aria-disabled');
      let open!: (s: MediaStream) => void;
      gum().mockReturnValue(new Promise<MediaStream>((resolve) => (open = resolve)));
      press('Try again');
      expect(blockedBtn).toHaveAttribute('aria-disabled', 'true');
      expect(rowBtn).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(blockedBtn);
      expect(gum()).toHaveBeenCalledTimes(2);
      await act(async () => open(fakeStream()));
      expect(rowBtn).not.toHaveAttribute('aria-disabled');
      expect(rowBtn).toBeEnabled();
    });

    it('greys out a guest’s Microphone only while its own press is answered, and does not disable it', async () => {
      localStorage.removeItem(`om_host_${SLUG}`);
      lobby();
      await ready();
      const trouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
      fireEvent.click(trouble.querySelector('summary')!);
      const rowBtn = within(trouble).getByRole('button', { name: 'Use microphone only' });
      gum().mockReturnValue(new Promise(() => {}));
      fireEvent.click(rowBtn);
      expect(rowBtn).toHaveAttribute('aria-disabled', 'true');
      // A disabled button would lose the focus in a browser.
      expect(rowBtn).toBeEnabled();
    });
  });

  describe('a list of devices that comes after the preview', () => {
    const SPEAKERS = 'I’m on speakers (reduce echo)';
    const inUse = (kind: string, deviceId: string) => ({
      kind,
      enabled: true,
      stop: vi.fn(),
      getSettings: () => ({ deviceId }),
    });
    /** The second microphone, with the second camera unless the request leaves the camera out. */
    const opened = (c: MediaStreamConstraints) => {
      const mic = inUse('audio', 'mic2');
      const cam = inUse('video', 'cam2');
      const video = c.video === false ? [] : [cam];
      return Object.assign(new EventTarget(), {
        getTracks: () => [mic, ...video],
        getAudioTracks: () => [mic],
        getVideoTracks: () => video,
      }) as unknown as MediaStream;
    };
    let arrive: () => Promise<void>;

    beforeEach(() => {
      let give!: (list: unknown) => void;
      const held = new Promise((resolve) => (give = resolve));
      (navigator.mediaDevices.enumerateDevices as ReturnType<typeof vi.fn>).mockReturnValue(held);
      arrive = () =>
        act(async () =>
          give([
            { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
            { kind: 'videoinput', deviceId: 'cam2', label: 'USB camera' },
            { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
            { kind: 'audioinput', deviceId: 'mic2', label: 'USB mic' },
          ])
        );
      gum().mockImplementation(async (c: MediaStreamConstraints) => opened(c));
    });

    it('leaves the camera out after Use microphone only', async () => {
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await ready();
      fireEvent.click(screen.getByRole('button', { name: 'Use microphone only' }));
      await screen.findByRole('button', { name: 'Use camera' });
      await arrive();
      fireEvent.click(screen.getByRole('checkbox', { name: SPEAKERS }));
      await waitFor(() => expect(gum()).toHaveBeenCalledTimes(3));
      expect(gum().mock.calls.at(-1)![0].video).toBe(false);
      await ready();
    });

    it('fills the pickers in after a change made before it came', async () => {
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await ready();
      fireEvent.click(screen.getByRole('checkbox', { name: SPEAKERS }));
      await waitFor(() => expect(screen.getByRole('checkbox', { name: SPEAKERS })).toBeChecked());
      await ready();
      await arrive();
      expect(screen.getByLabelText('Camera')).toHaveValue('cam2');
      expect(screen.getByLabelText('Microphone')).toHaveValue('mic2');
    });

    it('shows the camera in use after Use camera', async () => {
      localStorage.setItem(`om_mic_only_${SLUG}`, '1');
      try {
        render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Use camera' }));
        await screen.findByRole('button', { name: 'Use microphone only' });
        await arrive();
        expect(screen.getByLabelText('Camera')).toHaveValue('cam2');
      } finally {
        localStorage.removeItem(`om_mic_only_${SLUG}`);
      }
    });

    it('shows the microphone opened by Use microphone only when the list arrives meanwhile', async () => {
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await ready();
      let open!: (s: MediaStream) => void;
      gum().mockImplementationOnce(() => new Promise<MediaStream>((resolve) => (open = resolve)));
      fireEvent.click(screen.getByRole('button', { name: 'Use microphone only' }));
      await arrive();
      await act(async () => open(opened({ video: false })));
      expect(screen.getByLabelText('Microphone')).toHaveValue('mic2');
    });

    it('names the open capture’s size on the guest’s page', async () => {
      localStorage.removeItem(`om_host_${SLUG}`);
      const sized = (width: number, height: number, deviceId: string) => {
        const mic = inUse('audio', 'mic2');
        const cam = {
          kind: 'video',
          enabled: true,
          stop: vi.fn(),
          getSettings: () => ({ deviceId, width, height, frameRate: 30 }),
        };
        return Object.assign(new EventTarget(), {
          getTracks: () => [mic, cam],
          getAudioTracks: () => [mic],
          getVideoTracks: () => [cam],
        }) as unknown as MediaStream;
      };
      gum()
        .mockResolvedValueOnce(sized(640, 480, 'cam1'))
        .mockResolvedValueOnce(sized(1280, 720, 'cam2'));
      render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await ready();
      fireEvent.click(screen.getByRole('checkbox', { name: SPEAKERS }));
      await screen.findByText(/Capturing 1280x720/);
      await arrive();
      expect(screen.getByText(/Capturing 1280x720/)).toBeInTheDocument();
    });
  });

  it('copies the invite message, and the link without what follows it, and says each', async () => {
    const writeText = navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    for (const name of [/^Copy room link$/, /^Copy link only$/]) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(await screen.findByRole('button', { name: 'Link copied' })).toBeInTheDocument();
      expect(writeText).toHaveBeenLastCalledWith(INVITE);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Link copied' })).toBeNull(), { timeout: 3000 });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite message' }));
    expect(await screen.findByRole('button', { name: 'Message copied' })).toBeInTheDocument();
    const message = writeText.mock.lastCall![0] as string;
    expect(message.split('\n').slice(0, 2)).toEqual(['Join here:', INVITE]);
    expect(message).toContain('The host can record this session.');
    expect(message).toContain('and a red REC badge shows while recording.');
  });

  it.each(['Copy room link', 'Copy invite message', 'Copy link only'])(
    'keeps %s short when the browser refuses the copy, with what to do on a line of its own',
    async (name) => {
      (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('denied'));
      render(
        <>
          <Announcer />
          <Lobby slug={SLUG} onJoin={vi.fn()} />
        </>
      );
      await ready();
      const button = screen.getByRole('button', { name });
      fireEvent.click(button);
      await waitFor(() => expect(button).toHaveAccessibleName('Couldn’t copy'));
      const help = screen.getByText('Use the address bar.');
      expect(button.nextElementSibling).toBe(help);
      expect(help).toHaveClass('basis-full');
      expect(help.parentElement).toHaveClass('flex-wrap');
      expect(liveRegion('assertive')).toHaveTextContent(/^Couldn’t copy\. Use the address bar\.$/);
      expect(help.closest('[role], [aria-live]')).toBeNull();
    }
  );

  it('keeps Present only off while the name is blank', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    const present = screen.getByRole('button', { name: 'Present only' });
    expect(present.closest('details')!.open).toBe(false);
    expect(present).toHaveAccessibleDescription(/only to share a screen/);
    fireEvent.click(present);
    expect(navigator.mediaDevices.getDisplayMedia).not.toHaveBeenCalled();
    fireEvent.change(nameField(), { target: { value: 'Alice' } });
    fireEvent.click(present);
    expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledTimes(1);
  });

  it('starts all three host disclosures closed and passes axe with all three open', async () => {
    const { container } = render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    const titles = ['Recording settings', 'Room options', 'More ways to join'];
    const rows = titles.map((t) => {
      const summary = Array.from(container.querySelectorAll('summary')).find((s) =>
        s.textContent?.includes(t)
      )!;
      const details = summary.closest('details')!;
      expect(details.open).toBe(false);
      return { details, summary };
    });
    expect(rows[0]!.summary).toHaveTextContent('1080p · 30 fps · about 2.8 GB an hour');
    expect(rows[1]!.summary).toHaveTextContent('Name tag, logo, calendar');
    for (const row of rows) fireEvent.click(row.summary);
    for (const row of rows) expect(row.details.open).toBe(true);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps the host title tied to form="join" across closing Room options and submits or focuses name', async () => {
    const onJoin = vi.fn();
    render(<Lobby slug={SLUG} onJoin={onJoin} />);
    await ready();
    const name = nameField() as HTMLInputElement;
    const title = screen.getByLabelText('Title or company') as HTMLInputElement;
    const roomOptions = title.closest('details')!;
    expect(roomOptions.open).toBe(false);
    expect(title).toHaveAttribute('form', 'join');
    expect(title.form).toBe(name.form);
    expect(title.required).toBe(false);

    fireEvent.submit(title.form!);
    expect(name).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('Add your name to join.');
    expect(onJoin).not.toHaveBeenCalled();

    fireEvent.click(roomOptions.querySelector('summary')!);
    fireEvent.change(title, { target: { value: '  Host, My Show ' } });
    fireEvent.click(roomOptions.querySelector('summary')!);
    expect(roomOptions.open).toBe(false);
    fireEvent.change(name, { target: { value: 'Alice' } });
    fireEvent.submit(title.form!);
    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
    expect(titleField()).toEqual({ title: 'Host, My Show' });
  });

  it('has one mic test, beside the device pickers', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    const test = await screen.findByRole('button', { name: 'Test mic' });
    expect(test.closest('#preflight')).toBeNull();
    const panel = document.getElementById('preflight')!;
    expect(test.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    ['a host on the check page', true, { checkOnly: true }, 'Copy a summary for the host', 'my microphone is off'],
    ['a host on the record-alone page', true, { checkOnly: true, solo: true }, 'Copy result', 'Problem: Mic is off.'],
    ['a guest', false, {}, 'Copy result', 'Problem: Mic is off.'],
  ])('offers one mic test to %s, and copies what the preview heard', async (_who, host, page, button, text) => {
    if (!host) localStorage.removeItem(`om_host_${SLUG}`);
    render(<Lobby slug={SLUG} onJoin={vi.fn()} {...page} />);
    fireEvent.click(await ready());
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.lastCall![0]).toContain(text);
    expect(document.getElementById('preflight')).not.toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Test mic' })).toHaveLength(1);
  });

  it('puts the preview, then the join column, then the pickers and the checklist', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    const mic = await ready();
    const order = [
      mic,
      screen.getByRole('heading', { level: 1 }),
      join(),
      await screen.findByLabelText('Camera'),
      document.getElementById('preflight')!,
    ];
    for (const [i, el] of order.slice(1).entries())
      expect(order[i]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens the camera’s settings from a gear, even for a camera that lists none, with the framing guide in them', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    const gear = await screen.findByRole('button', { name: 'Camera settings' });
    expect(screen.queryByRole('button', { name: 'Framing guide' })).toBeNull();
    expect(gear).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(gear);
    expect(gear).toHaveAttribute('aria-expanded', 'true');
    const dialog = screen.getByRole('dialog', { name: 'Camera settings' });
    const guide = within(dialog).getByRole('switch', { name: 'Framing guide (only you see it)' });
    fireEvent.click(guide);
    expect(screen.getByTestId('framing-guide')).toBeInTheDocument();
    // Nothing to frame without a picture; it is back with the camera.
    fireEvent.click(screen.getByRole('button', { name: 'Turn off camera' }));
    expect(screen.queryByTestId('framing-guide')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on camera' }));
    fireEvent.click(guide);
    expect(screen.queryByTestId('framing-guide')).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Camera settings' })).toBeNull();
    expect(gear).toHaveFocus();
  });

  it('leaves a guest the Camera settings button inside Trouble with camera or mic?, Framing guide on the tile, and no gear', async () => {
    localStorage.removeItem(`om_host_${SLUG}`);
    const camera = { kind: 'video', enabled: true, readyState: 'live', stop() {}, getCapabilities: () => ({ exposureTime: { min: 10, max: 1000, step: 10 } }), getSettings: () => ({ exposureTime: 100 }) };
    gum().mockResolvedValue(
      Object.assign(new EventTarget(), {
        getTracks: () => [camera],
        getVideoTracks: () => [camera],
        getAudioTracks: () => [],
      })
    );
    const { container } = render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    const trouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
    expect(trouble.open).toBe(false);
    fireEvent.click(trouble.querySelector('summary')!);
    const settings = await within(trouble).findByRole('button', { name: 'Camera settings' });
    expect(settings).toHaveTextContent('Camera settings');
    expect(screen.getByRole('button', { name: 'Framing guide' })).toBeInTheDocument();
    fireEvent.click(settings);
    expect(within(screen.getByRole('dialog')).queryByRole('switch', { name: /Framing guide/ })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('ends with what the build reports, and with only a Privacy link on a build that reports nothing', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    const { unmount } = render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    const link = screen.getByRole('link', { name: /^What is sent to Sentry and PostHog/ });
    expect(link.parentElement).toHaveTextContent(
      'Error reports and page-load timings go to Sentry. Page views go to PostHog, which stores nothing in this browser. No room links or media are sent.'
    );
    unmount();

    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();
    expect(screen.queryByText(/Sentry|PostHog/)).toBeNull();
    const links = screen.getAllByRole('link', { name: /^Privacy/ });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', DATA_MAP_URL);
  });

  describe('folder row', () => {
    const HINT =
      'Make a new folder, for example Podcast. Chrome won’t save into Desktop, Documents or Downloads themselves.';
    const Q10 =
      'openMeet can’t save into that folder. Make a new folder, for example Podcast, and choose that one.';
    const rowGroup = () => screen.getByRole('group', { name: 'Recordings save to' });

    it('shows the hint and Choose folder before a folder is picked, and hides it when the browser cannot save', async () => {
      const choose = vi.fn(async () => {});
      const { container, unmount } = render(
        <Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: null, refused: false, choose }} />
      );
      await ready();
      const group = rowGroup();
      expect(within(group).getByRole('status')).toHaveTextContent('Not chosen yet');
      expect(within(group).getByText(HINT)).toBeInTheDocument();
      const btn = within(group).getByRole('button', { name: 'Choose folder' });
      expect(badge()).toBeInTheDocument();
      // Right after the invite row and before Recording settings.
      const invite = screen.getByRole('button', { name: 'Copy link only' });
      const settings = screen.getByText('Recording settings');
      expect(invite.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(group.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(btn);
      expect(choose).toHaveBeenCalledTimes(1);
      expect(await axe(container)).toHaveNoViolations();
      unmount();

      delete (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker;
      render(<Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: null, refused: false, choose }} />);
      await ready();
      expect(screen.queryByRole('group', { name: 'Recordings save to' })).toBeNull();
    });

    it('shows the chosen folder with ready and Change, and hides the hint', async () => {
      const choose = vi.fn(async () => {});
      const { container } = render(
        <Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: 'Podcast', refused: false, choose }} />
      );
      await ready();
      const group = rowGroup();
      const status = within(group).getByRole('status');
      expect(within(status).getByText('Podcast')).toBeInTheDocument();
      expect(within(status).getByText('ready')).toBeInTheDocument();
      expect(status.textContent).not.toContain('·');
      expect(within(group).getByRole('button', { name: 'Change' })).toBeInTheDocument();
      expect(screen.queryByText(HINT)).toBeNull();
      expect(badge()).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('shows the refusal alert without a folder and hides Ready to record', async () => {
      const choose = vi.fn(async () => {});
      const { container } = render(
        <Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: null, refused: true, choose }} />
      );
      await ready();
      const group = rowGroup();
      expect(within(group).getByRole('status')).toHaveTextContent('Not chosen yet');
      expect(within(group).getByRole('alert')).toHaveTextContent(Q10);
      expect(screen.queryByText(HINT)).toBeNull();
      expect(badge()).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('keeps the previous folder and Change after a refusal while hiding Ready to record', async () => {
      const choose = vi.fn(async () => {});
      const { container } = render(
        <Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: 'Podcast', refused: true, choose }} />
      );
      await ready();
      const group = rowGroup();
      const status = within(group).getByRole('status');
      expect(within(status).getByText('Podcast')).toBeInTheDocument();
      expect(within(status).getByText('ready')).toBeInTheDocument();
      expect(within(group).getByRole('button', { name: 'Change' })).toBeInTheDocument();
      expect(within(group).getByRole('alert')).toHaveTextContent(
        'Permission to write to that folder was denied. Still using Podcast.'
      );
      expect(badge()).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('keeps the same button element and focus across Choose folder, Change, and refused states', async () => {
      const choose = vi.fn(async () => {});
      const { rerender } = render(
        <Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: null, refused: false, choose }} />
      );
      await ready();
      const btn = within(rowGroup()).getByRole('button', { name: 'Choose folder' });
      btn.focus();
      expect(btn).toHaveFocus();

      rerender(<Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: 'Podcast', refused: false, choose }} />);
      expect(within(rowGroup()).getByRole('button', { name: 'Change' })).toBe(btn);
      expect(btn).toHaveFocus();

      rerender(<Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: 'Podcast', refused: true, choose }} />);
      expect(within(rowGroup()).getByRole('button', { name: 'Change' })).toBe(btn);
      expect(btn).toHaveFocus();

      rerender(<Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: 'Podcast2', refused: false, choose }} />);
      expect(within(rowGroup()).getByRole('button', { name: 'Change' })).toBe(btn);
      expect(btn).toHaveFocus();
    });
  });

  it('lets the hosting line wrap and relies on Button wrapping for long labels', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();

    expect(screen.getByText('You’re hosting').closest('p')).toHaveClass('flex-wrap');
    expect(screen.getByRole('button', { name: 'Copy invite message' })).toHaveClass(
      'max-[20rem]:whitespace-normal',
      'max-[20rem]:py-1.5',
    );
    expect(screen.getByRole('button', { name: 'Use microphone only' })).toHaveClass(
      'max-[20rem]:whitespace-normal',
      'max-[20rem]:py-1.5',
    );
  });

  it('keeps preview controls inside the tile and at 44px so they clear the gear button', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await ready();

    const mic = screen.getByRole('button', { name: 'Turn off microphone' });
    const cam = screen.getByRole('button', { name: 'Turn off camera' });
    const gear = screen.getByRole('button', { name: 'Camera settings' });
    for (const button of [mic, cam, gear]) {
      expect(button).toHaveClass('size-[44px]');
      expect(button).not.toHaveClass('size-11');
    }
    expect(mic.parentElement).toHaveClass(
      'bottom-[min(4.25rem,calc(100%-44px))]',
      'sm:bottom-[min(3.75rem,calc(100%-44px))]',
    );
    expect(mic.parentElement).not.toHaveClass('bottom-17', 'sm:bottom-15');
  });

  it('lets the folder row be narrower than its status box, and a long folder name break, with large text', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} folder={{ name: 'Podcast', refused: false, choose: vi.fn() }} />);
    await ready();

    const name = screen.getByText('Podcast');
    expect(name).toHaveClass('truncate', 'max-[20rem]:whitespace-normal', 'max-[20rem]:wrap-anywhere');
    expect(name.closest('[role="status"]')).toHaveClass('min-w-[min(11rem,100%)]');
    expect(name.closest('[role="status"]')).not.toHaveClass('min-w-44');
  });
});

describe('PreviewTile: the line about the microphone', () => {
  const ASKING = 'Waiting for permission';
  const SPEAK = 'Say something to check your mic';
  const OK = 'Mic OK';
  const SILENT = 'No sound from your mic yet';
  let level: number;
  let audioState: string;
  let closed: ReturnType<typeof vi.fn>;

  class FakeAudioContext {
    get state() { return audioState; }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(level) };
    }
    close() { return closed() as Promise<void>; }
  }

  const micTrack = () =>
    Object.assign(new EventTarget(), { kind: 'audio', enabled: true, muted: false, readyState: 'live' });
  const streamOf = (mic: object) =>
    Object.assign(new EventTarget(), {
      getTracks: () => [mic],
      getAudioTracks: () => [mic],
      getVideoTracks: () => [],
    }) as unknown as MediaStream;
  const tile = (capture: Partial<LobbyCapture>, onMicStatus?: (status: MicStatus) => void) => (
    <PreviewTile
      slug="xyz-abcd-pqr"
      solo={false}
      isHost
      name=""
      capture={
        { stream: null, previewError: null, error: null, micOn: true, camOn: true, micOnly: true, ...capture } as LobbyCapture
      }
      onMicStatus={onMicStatus}
    />
  );
  const line = () => screen.getByRole('status');
  const run = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  beforeEach(() => {
    level = 0;
    audioState = 'running';
    closed = vi.fn().mockResolvedValue(undefined);
    vi.useFakeTimers();
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits for permission, asks for a word, and keeps Mic OK from the first sound until the stream changes', () => {
    const { container, rerender } = render(tile({}));
    const first = line();
    expect(first).toHaveTextContent(ASKING);
    const stream = streamOf(micTrack());
    rerender(tile({ stream }));
    // The element was there before its words changed, so a screen reader hears them.
    expect(line()).toBe(first);
    expect(first).toHaveTextContent(SPEAK);
    run(1000);
    expect(first).toHaveTextContent(SPEAK);

    level = 0.02;
    run(16);
    expect(first).toHaveTextContent(OK);
    const meter = container.querySelector<HTMLElement>('[aria-hidden="true"] > [style]')!;
    expect(parseFloat(meter.style.width)).toBeCloseTo(2.8, 1);
    level = 0.001; // a pause: quiet, but not the zeros of a dead microphone
    run(20_000);
    expect(first).toHaveTextContent(OK);

    rerender(tile({ stream: streamOf(micTrack()) }));
    expect(first).toHaveTextContent(SPEAK);
  });

  it('says there is no sound after 8 seconds of silence, and takes it back at the first sound', () => {
    render(tile({ stream: streamOf(micTrack()) }));
    level = 0.004; // below what counts as sound
    run(7500);
    expect(line()).toHaveTextContent(SPEAK);
    run(1000);
    expect(line()).toHaveTextContent(SILENT);
    level = 0.0051;
    run(16);
    expect(line()).toHaveTextContent(OK);
  });

  it('says there is no sound 10 seconds after a microphone that was heard goes dead, and takes it back', () => {
    render(tile({ stream: streamOf(micTrack()) }));
    level = 0.3;
    run(500);
    expect(line()).toHaveTextContent(OK);
    level = 0;
    run(9500);
    expect(line()).toHaveTextContent(OK);
    run(1000);
    expect(line()).toHaveTextContent(SILENT);
    level = 0.3;
    run(16);
    expect(line()).toHaveTextContent(OK);
  });

  it('counts no dead time while the microphone is off, and starts the count again after it', () => {
    const mic = micTrack();
    const stream = streamOf(mic);
    const { rerender } = render(tile({ stream }));
    level = 0.3;
    run(500);
    level = 0;
    run(9000);
    mic.enabled = false;
    rerender(tile({ stream, micOn: false }));
    run(100);
    mic.enabled = true;
    rerender(tile({ stream }));
    run(5000);
    expect(line()).toHaveTextContent(OK);
  });

  it('never calls a microphone silent that the browser is not analysing yet', () => {
    audioState = 'suspended';
    render(tile({ stream: streamOf(micTrack()) }));
    run(30_000);
    expect(line()).toHaveTextContent(SPEAK);
    audioState = 'running';
    run(7500);
    expect(line()).toHaveTextContent(SPEAK);
    run(1000);
    expect(line()).toHaveTextContent(SILENT);
  });

  it.each([
    ['switched off', { enabled: false }, { enabled: true }],
    ['muted', { muted: true }, { muted: false }],
  ])('does not count the time the microphone is %s', (_how, off, on) => {
    const mic = Object.assign(micTrack(), off);
    const stream = streamOf(mic);
    const { rerender } = render(tile({ stream, micOn: mic.enabled }));
    run(30_000);
    Object.assign(mic, on);
    rerender(tile({ stream }));
    expect(line()).toHaveTextContent(SPEAK);
    run(7500);
    expect(line()).toHaveTextContent(SPEAK);
    run(1000);
    expect(line()).toHaveTextContent(SILENT);
  });

  it('resets the dead-microphone count at each sound', () => {
    const said: MicStatus[] = [];
    render(tile({ stream: streamOf(micTrack()) }, (status) => said.push(status)));
    for (let i = 0; i < 4; i++) {
      level = 0.3;
      run(300);
      level = 0;
      run(9000);
    }
    expect(said).toEqual(['waiting', 'ok']);
  });

  it('does not count the time a hidden tab drew no frame', () => {
    render(tile({ stream: streamOf(micTrack()) }));
    run(100);
    vi.setSystemTime(Date.now() + 60_000);
    run(100);
    expect(line()).toHaveTextContent(SPEAK);
  });

  it('does not count the time a hidden tab drew no frame after a sound', () => {
    render(tile({ stream: streamOf(micTrack()) }));
    level = 0.3;
    run(100);
    expect(line()).toHaveTextContent(OK);
    level = 0;
    run(5000);
    vi.setSystemTime(Date.now() + 60_000);
    run(4000);
    expect(line()).toHaveTextContent(OK);
  });

  it('puts a microphone that is off before one that was heard, and reports each change once', () => {
    const mic = micTrack();
    const stream = streamOf(mic);
    const said: MicStatus[] = [];
    const show = (micOn: boolean) => tile({ stream, micOn }, (status) => said.push(status));
    const { rerender } = render(show(true));
    level = 0.5;
    run(500);
    expect(line()).toHaveTextContent(OK);

    rerender(show(false));
    expect(line()).toHaveTextContent(SILENT);
    run(500);
    expect(line()).toHaveTextContent(SILENT);
    rerender(show(true));
    expect(line()).toHaveTextContent(OK);

    for (const [muted, event] of [[true, 'mute'], [false, 'unmute']] as const) {
      mic.muted = muted;
      act(() => void mic.dispatchEvent(new Event(event)));
      expect(line()).toHaveTextContent(muted ? SILENT : OK);
    }
    mic.readyState = 'ended';
    act(() => void mic.dispatchEvent(new Event('ended')));
    expect(line()).toHaveTextContent(SILENT);
    expect(said).toEqual(['waiting', 'ok', 'off', 'ok', 'off', 'ok', 'off']);
  });

  it('follows only the mic switch without Web Audio, also for a track with no events', () => {
    vi.stubGlobal('AudioContext', undefined);
    const stream = streamOf({ kind: 'audio', enabled: true });
    const { rerender } = render(tile({ stream }));
    run(20_000);
    expect(line()).toHaveTextContent(SPEAK);
    rerender(tile({ stream, micOn: false }));
    expect(line()).toHaveTextContent(SILENT);
    rerender(tile({ stream }));
    expect(line()).toHaveTextContent(SPEAK);
  });

  it('lets go of the audio graph, the frames and the track when the stream changes and when it leaves', () => {
    const mic = micTrack();
    const gone = vi.spyOn(mic, 'removeEventListener');
    const { rerender, unmount } = render(tile({ stream: streamOf(mic) }));
    run(100);
    rerender(tile({ stream: streamOf(micTrack()) }));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(gone.mock.calls.map(([event]) => event).sort()).toEqual(['ended', 'mute', 'unmute']);
    unmount();
    expect(closed).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('a microphone that is too loud', () => {
    const LOUD = 'Too loud. Turn your microphone down.';
    // The last sample a Float32Array can hold that is not above MIC_CLIP_PEAK: 0.98 itself rounds up in it.
    const JUST_UNDER = MIC_CLIP_PEAK - 6e-8;
    /** Shows a tile and collects each status it reports. */
    const listen = () => {
      const said: MicStatus[] = [];
      const { container } = render(tile({ stream: streamOf(micTrack()) }, (status) => said.push(status)));
      return { said, container };
    };
    /** Swings between the two levels, each held for 250 ms. */
    const swing = (a: number, b: number, ms: number) => {
      for (let at = 0; at < ms; at += 500) {
        level = a;
        run(250);
        level = b;
        run(250);
      }
    };

    it('says so in the warning colour, and Mic OK again after 3 seconds without a clipped sample', async () => {
      const { said, container } = listen();
      level = JUST_UNDER;
      run(100);
      expect(line()).toHaveTextContent(OK);
      expect(line()).not.toHaveClass('text-(--warn)');

      level = 0.99;
      run(16);
      expect(line()).toHaveTextContent(LOUD);
      expect(line()).toHaveClass('text-(--warn)');
      level = 0.3;
      run(2900);
      expect(line()).toHaveTextContent(LOUD);
      run(200);
      expect(line()).toHaveTextContent(OK);
      expect(said).toEqual(['waiting', 'ok', 'loud', 'ok']);
      vi.useRealTimers();
      expect(await axe(container)).toHaveNoViolations();
    });

    it.each([
      ['a clipping voice with pauses', 0.99, ['waiting', 'loud']],
      ['an ordinary voice with pauses', 0.3, ['waiting', 'ok']],
    ])('does not flicker for %s', (_voice, peak, expected) => {
      const { said } = listen();
      swing(peak, 0, 10_000);
      expect(said).toEqual(expected);
    });

    it('goes back to Mic OK after a loud moment, and to no sound when nothing at all follows', () => {
      const { said } = listen();
      level = 0.99;
      run(100);
      level = 0;
      run(3500);
      expect(line()).toHaveTextContent(OK);
      run(8000);
      expect(line()).toHaveTextContent(SILENT);
      expect(said).toEqual(['waiting', 'loud', 'ok', 'silent']);
    });

    it('reports nothing more once the browser stops analysing after a loud moment', () => {
      const { said } = listen();
      level = 0.99;
      run(100);
      audioState = 'suspended';
      run(10_000);
      level = 0.3;
      run(10_000);
      expect(said).toEqual(['waiting', 'loud']);
    });
  });

  it('draws no line under the alert of a preview that failed', () => {
    render(tile({ previewError: { title: 'Camera or microphone is blocked', body: 'Allow them.' } }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('Guest lobby', () => {
  const GUEST_CAN_RECORD =
    'The host may record this call. Your camera, mic, chat and any screen you share are saved on the host’s computer, not on a server. When it can, this browser also keeps a safety copy, which you can delete. You’ll see a red REC badge while recording.';
  const GUEST_CANT_RECORD =
    'The host may record this call. This browser can’t record, so your camera, mic and any screen you share are not saved. Your chat is saved on the host’s computer, not on a server. You’ll see a red REC badge while recording.';
  const PRESENT_CAN_RECORD =
    'The host may record this call. Your shared screen and chat are saved on the host’s computer, not on a server. When it can, this browser also keeps a safety copy, which you can delete. You’ll see a red REC badge while recording.';
  const PRESENT_CANT_RECORD =
    'The host may record this call. This browser can’t record, so your shared screen is not saved. Your chat is saved on the host’s computer, not on a server. You’ll see a red REC badge while recording.';
  const HOST_WORDS =
    'You can record this call. Files save straight to your computer\u00a0— nothing is uploaded\u00a0— and everyone is told on screen when recording starts.';
  const PERMISSION_CAM =
    'Your browser will ask. openMeet needs them so you can see yourself and test your sound before you join. Nothing is sent to the host before you join.';
  const PERMISSION_MIC =
    'Your browser will ask. openMeet needs it so you can test your sound before you join. Nothing is sent to the host before you join.';

  const stubMedia = (getUserMedia = vi.fn().mockResolvedValue(fakeStream())) => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia,
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    return getUserMedia;
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    stubMedia();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('draws the dark guest lobby with header, consent before the name, sample badge and before-you-join lines', async () => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const main = container.querySelector('main')!;
    expect(main).toHaveClass('theme-dark');
    const header = main.querySelector('header')!;
    expect(within(header).getByRole('link', { name: 'openMeet home' })).toHaveAttribute('href', '/');
    expect(within(header).getByText('xyz-abcd-pqr')).toBeInTheDocument();
    const idleBadge = within(header).getByText('The host may record this call');
    expect(idleBadge.closest('.hidden')).toHaveClass('sm:inline-flex');

    const roleChip = screen.getByText('You’re joining xyz-abcd-pqr');
    expect(roleChip.parentElement).toHaveClass('max-w-full');
    const heading = screen.getByRole('heading', { name: 'Ready to join?' });
    const earlyLine = screen.getByText(
      'Open this link early to test. You join the call only when you press Join now.'
    );
    const consent = screen.getByText(GUEST_CAN_RECORD);
    const nameInput = screen.getByLabelText('Your name');
    expect(roleChip.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(heading.compareDocumentPosition(earlyLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(earlyLine.compareDocumentPosition(consent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(consent.compareDocumentPosition(nameInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const sampleTime = screen.getByText('00:12:31');
    const hiddenWrap = sampleTime.closest('[aria-hidden="true"]')!;
    expect(hiddenWrap).toHaveTextContent('REC');
    expect(hiddenWrap).toHaveTextContent('00:12:31');
    expect(hiddenWrap.textContent).not.toContain('Take');

    const beforeHeading = screen.getByRole('heading', { level: 2, name: 'Before you join' });
    expect(screen.getByText('Use Chrome or Edge on a computer.')).toBeInTheDocument();
    expect(screen.getByText('Sit in a quiet room.')).toBeInTheDocument();
    expect(beforeHeading.parentElement).toHaveTextContent('Wear headphones.');
    const hostHint = screen.getByText(
      'Did you create this room? You can host it only in the browser where you made it.'
    );
    const invite = screen.getByRole('button', { name: 'Copy invite link' });
    const singleKeys = screen.getByRole('switch', { name: /Single-key shortcuts/i });
    expect(beforeHeading.compareDocumentPosition(hostHint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(hostHint.compareDocumentPosition(invite) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(invite.compareDocumentPosition(singleKeys) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows cannot-record consent before Your name and the permission explanation while getUserMedia is pending', async () => {
    stubMedia(vi.fn().mockReturnValue(new Promise<MediaStream>(() => {})));
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    const consent = screen.getByText(GUEST_CANT_RECORD);
    const nameInput = screen.getByLabelText('Your name');
    expect(consent.compareDocumentPosition(nameInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const hiddenWrap = screen.getByText('00:12:31').closest('[aria-hidden="true"]')!;
    expect(hiddenWrap).toHaveTextContent('REC');
    expect(hiddenWrap.textContent).not.toContain('Take');

    expect(screen.getByText('Allow camera and microphone')).toBeInTheDocument();
    expect(screen.getByText(PERMISSION_CAM)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Join now' })).toHaveAttribute('aria-disabled', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps Join now on when the name is blank, shows the error and focuses Your name on press, and ignores presses while reopening', async () => {
    const onJoin = vi.fn();
    let resolveMic!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockReturnValueOnce(new Promise<MediaStream>(() => {}));
    stubMedia(getUserMedia);
    const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);

    const pendingJoin = screen.getByRole('button', { name: 'Join now' });
    expect(pendingJoin).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(pendingJoin);
    fireEvent.submit(pendingJoin.closest('form')!);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onJoin).not.toHaveBeenCalled();
    unmount();

    const gum = stubMedia(vi.fn().mockResolvedValue(fakeStream()));
    const view = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    const join = screen.getByRole('button', { name: 'Join now' });
    const nameInput = screen.getByLabelText('Your name');
    await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
    expect(join).not.toBeDisabled();
    expect(screen.getByText('Add your name to join.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(join);
    expect(screen.getByRole('alert')).toHaveTextContent('Add your name to join.');
    expect(screen.getAllByText('Add your name to join.')).toHaveLength(1);
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput).toHaveFocus();
    expect(onJoin).not.toHaveBeenCalled();
    expect(await axe(view.container)).toHaveNoViolations();

    fireEvent.change(nameInput, { target: { value: '   ' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Add your name to join.');
    nameInput.blur();
    fireEvent.submit(join.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent('Add your name to join.');
    expect(nameInput).toHaveFocus();
    expect(onJoin).not.toHaveBeenCalled();

    fireEvent.change(nameInput, { target: { value: 'A' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(nameInput).toHaveAttribute('aria-invalid', 'false');

    fireEvent.change(nameInput, { target: { value: '' } });
    gum.mockReturnValueOnce(new Promise<MediaStream>((resolve) => (resolveMic = resolve)));
    fireEvent.click(screen.getByText('Trouble with camera or mic?').closest('summary')!);
    fireEvent.click(screen.getByRole('button', { name: 'Use microphone only' }));
    await waitFor(() => expect(join).toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(join);
    fireEvent.submit(join.closest('form')!);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onJoin).not.toHaveBeenCalled();
    await act(async () => resolveMic(fakeStream()));
    await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));

    fireEvent.change(nameInput, { target: { value: 'Alice' } });
    fireEvent.click(join);
    fireEvent.click(join);
    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
    expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, false);
  });

  it('explains the permission prompt for guest camera and mic-only, and keeps host and solo words', async () => {
    const baseCapture = {
      stream: null,
      previewError: null,
      error: null,
      micOn: true,
      camOn: true,
      micOnly: false,
      rearCamera: false,
      portrait: false,
      reopening: false,
      live: false,
      toggleMic: vi.fn(),
      toggleCam: vi.fn(),
      retryPreview: vi.fn(),
      chooseMicOnly: vi.fn(),
    } as unknown as LobbyCapture;

    const cases = [
      { isHost: false, solo: false, micOnly: false, title: 'Allow camera and microphone', body: PERMISSION_CAM },
      { isHost: false, solo: false, micOnly: true, title: 'Allow microphone', body: PERMISSION_MIC },
      { isHost: true, solo: false, micOnly: false, title: 'Allow camera and mic', body: 'Choose Allow if your browser asks.' },
      { isHost: false, solo: true, micOnly: false, title: 'Allow camera and mic', body: 'Choose Allow if your browser asks.' },
      { isHost: false, solo: true, micOnly: true, title: 'Allow microphone', body: 'Choose Allow if your browser asks.' },
    ];
    for (const c of cases) {
      const { container, unmount } = render(
        <PreviewTile
          slug="xyz-abcd-pqr"
          solo={c.solo}
          isHost={c.isHost}
          name=""
          capture={{ ...baseCapture, micOnly: c.micOnly }}
        />
      );
      expect(screen.getByText(c.title)).toBeInTheDocument();
      expect(screen.getByText(c.body)).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
      unmount();
    }
  });

  it.each([
    { isHost: true, presenting: false, canRecord: true, words: HOST_WORDS, badge: false },
    { isHost: true, presenting: false, canRecord: false, words: HOST_WORDS, badge: false },
    { isHost: false, presenting: false, canRecord: true, words: GUEST_CAN_RECORD, badge: true },
    { isHost: false, presenting: false, canRecord: false, words: GUEST_CANT_RECORD, badge: true },
    { isHost: false, presenting: true, canRecord: true, words: PRESENT_CAN_RECORD, badge: true },
    { isHost: false, presenting: true, canRecord: false, words: PRESENT_CANT_RECORD, badge: true },
  ])(
    'renders RecordingDisclosure for isHost=$isHost presenting=$presenting canRecord=$canRecord',
    async ({ isHost, presenting, canRecord, words, badge }) => {
      if (canRecord) vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      else vi.stubGlobal('MediaRecorder', undefined);
      const { container } = render(
        <div className="theme-dark">
          <RecordingDisclosure isHost={isHost} presenting={presenting} />
        </div>
      );
      expect(container.querySelector('p')?.textContent).toBe(words);
      if (badge) {
        const hiddenWrap = screen.getByText('00:12:31').closest('[aria-hidden="true"]');
        expect(hiddenWrap).not.toBeNull();
        expect(hiddenWrap).toHaveClass('hidden', '@min-[10rem]:inline-flex');
        expect(hiddenWrap?.parentElement).toHaveClass('@container');
        expect(hiddenWrap).toHaveTextContent('REC');
        expect(hiddenWrap?.textContent).not.toContain('Take');
      } else {
        expect(screen.queryByText('00:12:31')).toBeNull();
        expect(screen.queryByText('REC')).toBeNull();
      }
      expect(await axe(container)).toHaveNoViolations();
    }
  );

  it('passes axe on the guest Present-only lobby', async () => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    Object.assign(navigator.mediaDevices, { getDisplayMedia: vi.fn() });
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} present />);
    expect(screen.getByText(PRESENT_CAN_RECORD)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('styles InviteLinks with theme tokens', async () => {
    const { container } = render(<InviteLinks slug="xyz-abcd-pqr" isHost={false} />);
    const button = screen.getByRole('button', { name: 'Copy invite link' });
    const slugLine = screen.getByText('Room: xyz-abcd-pqr');
    expect(button).toHaveClass('text-link');
    expect(slugLine).toHaveClass('text-fg-2');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('puts the short TelemetryNotice in the footer on builds with and without telemetry keys', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    const withKeys = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const main1 = withKeys.container.querySelector('main')!;
    const notice1 = screen.getByText(
      /Error reports and page-load timings go to Sentry\. Page views go to PostHog, which stores nothing in this browser\. No room links or media are sent\./
    );
    expect(main1.lastElementChild).toBe(notice1);
    const detailsLink = within(notice1).getByRole('link', { name: /^What is sent to Sentry and PostHog/ });
    expect(detailsLink).toHaveAttribute('href', DATA_MAP_URL);
    await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
    withKeys.unmount();

    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
    const noKeys = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const main2 = noKeys.container.querySelector('main')!;
    expect(screen.queryByText(/Sentry|PostHog/)).toBeNull();
    const privacyLinks = screen.getAllByRole('link', { name: /^Privacy/ });
    expect(privacyLinks).toHaveLength(1);
    expect(privacyLinks[0]).toHaveAttribute('href', DATA_MAP_URL);
    expect(main2.lastElementChild).toBe(privacyLinks[0]!.closest('p'));
    await waitFor(() => expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalled());
  });

  it('starts Trouble with camera or mic? and More ways to join closed, keeps them open while typing, hides Test mic without audio, and passes axe', async () => {
    Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', {
      configurable: true,
      writable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
    const audio = { kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ deviceId: 'mic1' }) };
    const video = { kind: 'video', enabled: true, stop: vi.fn(), getSettings: () => ({ deviceId: 'cam1', width: 1280, height: 720, frameRate: 30 }) };
    const withAudio = Object.assign(new EventTarget(), {
      getTracks: () => [audio, video],
      getAudioTracks: () => [audio],
      getVideoTracks: () => [video],
    }) as unknown as MediaStream;
    const videoOnly = Object.assign(new EventTarget(), {
      getTracks: () => [video],
      getAudioTracks: () => [],
      getVideoTracks: () => [video],
    }) as unknown as MediaStream;
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValueOnce(withAudio).mockResolvedValueOnce(videoOnly),
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
          { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
          { kind: 'audiooutput', deviceId: 'spk1', label: 'Headphones' },
        ]),
        getDisplayMedia: vi.fn(),
      },
    });
    try {
      const { container, unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const trouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
      const more = screen.getByText('More ways to join').closest('details')!;
      expect(trouble.open).toBe(false);
      expect(more.open).toBe(false);
      expect(screen.getAllByText(/Wear headphones\./)).toHaveLength(1);

      fireEvent.click(trouble.querySelector('summary')!);
      fireEvent.click(more.querySelector('summary')!);
      expect(trouble.open).toBe(true);
      expect(more.open).toBe(true);

      fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Ana' } });
      expect(trouble.open).toBe(true);
      expect(more.open).toBe(true);

      expect(await within(trouble).findByLabelText('Camera')).toBeInTheDocument();
      expect(within(trouble).getByLabelText('Microphone')).toBeInTheDocument();
      expect(within(trouble).getByLabelText('Speaker')).toBeInTheDocument();
      expect(within(trouble).getByRole('button', { name: 'Test mic' })).toBeInTheDocument();
      expect(within(trouble).getByText(/Records 5 seconds, then plays it back\./)).toBeInTheDocument();
      expect(within(trouble).getByRole('button', { name: 'Use microphone only' })).toBeInTheDocument();
      expect(within(trouble).getByText(/Join with microphone only\./)).toBeInTheDocument();
      expect(within(trouble).getByRole('radiogroup', { name: 'Quality' })).toBeInTheDocument();
      expect(within(trouble).getByRole('radiogroup', { name: 'Frame rate' })).toBeInTheDocument();
      expect(within(trouble).getByRole('radiogroup', { name: 'Shape' })).toBeInTheDocument();
      expect(within(trouble).getByText('Advanced').closest('details')!.open).toBe(false);
      expect(within(more).getByRole('button', { name: 'Present only' })).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
      unmount();

      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const noAudioTrouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
      fireEvent.click(noAudioTrouble.querySelector('summary')!);
      await within(noAudioTrouble).findByLabelText('Camera');
      expect(within(noAudioTrouble).queryByRole('button', { name: 'Test mic' })).toBeNull();
      expect(within(noAudioTrouble).queryByText(/Records 5 seconds/)).toBeNull();
    } finally {
      delete (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId;
    }
  });

  it('moves focus across mic-only, camera, and retry on the guest page without pulling focus away from Your name', async () => {
    const mic = { kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ deviceId: 'mic1' }) };
    const cam = { kind: 'video', enabled: true, stop: vi.fn(), getSettings: () => ({ deviceId: 'cam1', width: 1280, height: 720, frameRate: 30 }) };
    const streamOf = (...tracks: unknown[]) =>
      Object.assign(new EventTarget(), {
        getTracks: () => tracks,
        getAudioTracks: () => tracks.filter((t) => (t as { kind: string }).kind === 'audio'),
        getVideoTracks: () => tracks.filter((t) => (t as { kind: string }).kind === 'video'),
      }) as unknown as MediaStream;
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) =>
      c.video === false ? streamOf(mic) : streamOf(mic, cam)
    );
    stubMedia(getUserMedia);
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });

    const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('button', { name: 'Turn off camera' });
    const trouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
    fireEvent.click(trouble.querySelector('summary')!);
    const rowBtn = within(trouble).getByRole('button', { name: 'Use microphone only' });

    // Refused switch keeps camId and shows alert; second press while waiting asks once.
    let rejectMic!: (e: unknown) => void;
    getUserMedia.mockImplementationOnce(() => new Promise((_, reject) => (rejectMic = reject)));
    rowBtn.focus();
    fireEvent.click(rowBtn);
    fireEvent.click(rowBtn);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    await act(async () => rejectMic(Object.assign(new Error('Mic busy'), { name: 'NotReadableError' })));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mic busy');
    expect(screen.queryByText('Microphone only')).toBeNull();

    // Switching to mic-only focuses Use camera; switching back with camera off focuses Turn on camera.
    rowBtn.focus();
    fireEvent.click(rowBtn);
    const useCam = await screen.findByRole('button', { name: 'Use camera' });
    await waitFor(() => expect(useCam).toHaveFocus());

    let openCam!: (s: MediaStream) => void;
    getUserMedia.mockImplementationOnce(() => new Promise<MediaStream>((resolve) => (openCam = resolve)));
    useCam.focus();
    fireEvent.click(useCam);
    const nameInput = screen.getByLabelText('Your name');
    nameInput.focus();
    await act(async () => openCam(streamOf(mic, cam)));
    expect(nameInput).toHaveFocus();

    const rowBtn2 = within(trouble).getByRole('button', { name: 'Use microphone only' });
    fireEvent.click(screen.getByRole('button', { name: 'Turn off camera' }));
    rowBtn2.focus();
    fireEvent.click(rowBtn2);
    const useCam2 = await screen.findByRole('button', { name: 'Use camera' });
    useCam2.focus();
    fireEvent.click(useCam2);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Turn on camera' })).toHaveFocus());
    unmount();

    // Blocked mic-only callout offers Use camera, which asks for the camera again.
    localStorage.setItem('om_mic_only_xyz-abcd-pqr', '1');
    const gum2 = stubMedia(vi.fn().mockRejectedValueOnce(Object.assign(new Error('no mic'), { name: 'NotAllowedError' })).mockResolvedValueOnce(streamOf(mic, cam)));
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const alert = await screen.findByRole('alert');
    const blockedCam = within(alert).getByRole('button', { name: 'Use camera' });
    blockedCam.focus();
    fireEvent.click(blockedCam);
    await screen.findByRole('button', { name: 'Turn off camera' });
    expect(gum2.mock.calls.at(-1)![0].video).not.toBe(false);
    localStorage.removeItem('om_mic_only_xyz-abcd-pqr');
    cleanup();

    // Blocked camera callout offers Use microphone only, which focuses Use camera once the mic opens.
    const gum3 = stubMedia(
      vi.fn().mockRejectedValueOnce(Object.assign(new Error('no cam'), { name: 'NotFoundError' })).mockResolvedValueOnce(streamOf(mic))
    );
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const blockedMic = within(await screen.findByRole('alert')).getByRole('button', { name: 'Use microphone only' });
    blockedMic.focus();
    fireEvent.click(blockedMic);
    const useCam3 = await screen.findByRole('button', { name: 'Use camera' });
    expect(gum3.mock.calls.at(-1)![0].video).toBe(false);
    await waitFor(() => expect(useCam3).toHaveFocus());
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['check', { checkOnly: true }],
    ['record-alone', { checkOnly: true, solo: true }],
  ])('folds controls into a closed trouble row on the %s page and shows Wear headphones once', async (_label, props) => {
    const mic = { kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ deviceId: 'mic1' }) };
    const cam = { kind: 'video', enabled: true, stop: vi.fn(), getSettings: () => ({ deviceId: 'cam1', width: 1280, height: 720, frameRate: 30 }) };
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) =>
      Object.assign(new EventTarget(), {
        getTracks: () => (c.video === false ? [mic] : [mic, cam]),
        getAudioTracks: () => [mic],
        getVideoTracks: () => (c.video === false ? [] : [cam]),
      })
    );
    stubMedia(getUserMedia);
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} {...props} />);
    await screen.findByRole('button', { name: 'Turn off microphone' });
    const trouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
    expect(trouble.open).toBe(false);
    expect(screen.getAllByText(/Wear headphones\./)).toHaveLength(1);
    fireEvent.click(trouble.querySelector('summary')!);
    fireEvent.click(within(trouble).getByRole('button', { name: 'Use microphone only' }));
    const useCam = await screen.findByRole('button', { name: 'Use camera' });
    expect(screen.getByText('Microphone only')).toBeInTheDocument();
    fireEvent.click(useCam);
    await waitFor(() => expect(screen.queryByText('Microphone only')).toBeNull());
    expect(await axe(container)).toHaveNoViolations();
  });
});

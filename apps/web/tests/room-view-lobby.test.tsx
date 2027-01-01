import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { RoomView } from '@/components/RoomView';
import { axe } from './helpers/axe';

let state: Record<string, unknown>;
let hook: Record<string, unknown>;

vi.mock('@/hooks/useRoom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useRoom')>()),
  useRoom: () => ({ state, join: vi.fn(), leave: vi.fn(), setMic: vi.fn(), setCam: vi.fn(), ...hook }),
}));

const empty = Object.assign(new EventTarget(), { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] }) as unknown as MediaStream;

beforeEach(() => {
  hook = {};
  state = {
    phase: 'left',
    role: 'host',
    companion: false,
    localStream: null,
    localName: 'Ana',
    connectionWarning: null,
    links: {},
    syncReportUrl: null,
    chaptersUrl: null,
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
    takes: [],
  };
});

describe('lobby', () => {
  it('sends the copy the host may not have through the hook when the guest joins', async () => {
    const file = new File(['a'], 'openmeet-backup-1700000000000-abc-defg-hij.mp4', { lastModified: 1700000000000 });
    const findBackupsSpy = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(empty),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    hook.sendBackups = vi.fn();
    Object.assign(state, { phase: 'lobby' });
    try {
      render(<RoomView slug="abc-defg-hij" />);
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Asha' } });
      const join = screen.getByRole('button', { name: /join now/i });
      await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
      expect(await screen.findByRole('checkbox', { name: 'Send it to the host when I join' })).toBeChecked();
      fireEvent.click(join);

      await waitFor(() => expect(hook.sendBackups).toHaveBeenCalledWith([file]));
    } finally {
      findBackupsSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('hands the lobby’s audio channel choice to join', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', class {});
    const mic = { kind: 'audio', stop: vi.fn(), getSettings: () => ({ channelCount: 2 }) };
    const cam = { kind: 'video', stop: vi.fn(), getSettings: () => ({ width: 1280, height: 720 }) };
    const theStream = Object.assign(new EventTarget(), {
      getTracks: () => [mic, cam],
      getAudioTracks: () => [mic],
      getVideoTracks: () => [cam],
    }) as unknown as MediaStream;
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(theStream),
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
          { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
        ]),
      },
    });
    hook.join = vi.fn();
    Object.assign(state, { phase: 'lobby' });
    try {
      render(<RoomView slug="abc-defg-hij" />);
      fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
      fireEvent.click(screen.getByText('Trouble with camera or mic?').closest('summary')!);
      fireEvent.click(
        within(await screen.findByRole('radiogroup', { name: 'Audio' })).getByRole('radio', { name: 'Stereo' })
      );
      const join = screen.getByRole('button', { name: /join now/i });
      await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
      fireEvent.click(join);

      await waitFor(() =>
        expect(hook.join).toHaveBeenCalledWith(theStream, 'Alice', false, false, undefined, true)
      );
    } finally {
      vi.unstubAllGlobals();
      localStorage.removeItem('om_stereo');
    }
  });
});

describe('lobby, on the microphone-only link', () => {
  const stubMics = () => {
    const mic = { kind: 'audio', stop: vi.fn(), getSettings: () => ({ deviceId: 'mic1' }) };
    const micAlone = Object.assign(new EventTarget(), {
      getTracks: () => [mic],
      getAudioTracks: () => [mic],
      getVideoTracks: () => [],
    }) as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(micAlone);
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });
    return getUserMedia;
  };

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
    vi.unstubAllGlobals();
  });

  it('opens the lobby on Microphone only for ?audio=1', async () => {
    const getUserMedia = stubMics();
    window.history.replaceState({}, '', '/r/abc-defg-hij/?audio=1');
    Object.assign(state, { phase: 'lobby' });
    render(<RoomView slug="abc-defg-hij" />);

    await waitFor(() => expect(screen.getByText('Microphone only')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Use camera' })).toBeInTheDocument();
    expect(getUserMedia.mock.calls[0]![0].video).toBe(false);
  });

  it('opens the lobby on the camera with no ?audio=1', async () => {
    const getUserMedia = stubMics();
    Object.assign(state, { phase: 'lobby' });
    render(<RoomView slug="abc-defg-hij" />);

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    expect(getUserMedia.mock.calls[0]![0].video).not.toBe(false);
  });

  it('is the producer’s lobby, with no capture, when the link also says producer', async () => {
    const getUserMedia = stubMics();
    window.history.replaceState({}, '', '/r/abc-defg-hij/?audio=1&producer=1');
    Object.assign(state, { phase: 'lobby' });
    const { container } = render(<RoomView slug="abc-defg-hij" />);

    expect(screen.getByRole('heading', { name: 'Join to watch' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    expect(getUserMedia).not.toHaveBeenCalled();
  });
});

describe('lobby, host folder row', () => {
  afterEach(() => {
    localStorage.removeItem('om_host_abc-defg-hij');
    vi.unstubAllGlobals();
  });

  it('wires Choose folder and refusal state from useRoom into the host lobby', async () => {
    localStorage.setItem('om_host_abc-defg-hij', 'host-tok');
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(empty),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    const chooseFolder = vi.fn(async () => {});
    hook.chooseFolder = chooseFolder;
    Object.assign(state, { phase: 'lobby', folderName: null, folderRefused: false, recordingError: 'The connection to the room was lost.' });

    const { container, rerender } = render(<RoomView slug="abc-defg-hij" />);
    const choose = await screen.findByRole('button', { name: 'Choose folder' });
    // Another problem does not blame the folder.
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(choose);
    expect(chooseFolder).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();

    Object.assign(state, { folderRefused: true });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'openMeet can’t save into that folder. Make a new folder, for example Podcast, and choose that one.'
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

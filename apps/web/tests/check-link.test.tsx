import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { Lobby } from '@/components/Lobby';
import { RoomView } from '@/components/RoomView';
import { DATA_MAP_URL } from '@/components/TelemetryNotice';
import type { TakeJournal } from '@/lib/take-journal';
import { liveRegion, onScreen } from './helpers/announce';
import { axe } from './helpers/axe';

const SLUG = 'xyz-abcd-pqr';

let state: Record<string, unknown>;
let hook: Record<string, unknown>;

vi.mock('@/hooks/useRoom', () => ({
  useRoom: () => ({ state, join: vi.fn(), leave: vi.fn(), setMic: vi.fn(), setCam: vi.fn(), ...hook }),
}));

function fakeStream(): MediaStream {
  const tracks = [
    { kind: 'audio', enabled: true, stop: vi.fn() },
    { kind: 'video', enabled: true, stop: vi.fn() },
  ];
  // An EventTarget: the preview listens for `removetrack` on the stream it shows.
  return Object.assign(new EventTarget(), {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  }) as unknown as MediaStream;
}

/** Lets the lobby's own lookups (camera, backups, unsaved recordings, the host token) land. */
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

beforeEach(() => {
  hook = {};
  state = {
    phase: 'lobby',
    role: null,
    companion: false,
    localStream: null,
    localName: '',
    connectionWarning: null,
    links: {},
    syncReportUrl: null,
    chaptersUrl: null,
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
    takes: [],
  };
  vi.stubGlobal('navigator', {
    userAgent: 'test',
    mediaDevices: {
      getUserMedia: vi.fn().mockResolvedValue(fakeStream()),
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
        { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
      ]),
      // The ordinary lobby offers Present only with this; its absence on the
      // check page is then the check page's doing.
      getDisplayMedia: vi.fn(),
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState({}, '', '/');
  localStorage.removeItem(`om_host_${SLUG}`);
  localStorage.removeItem(`om_mic_only_${SLUG}`);
  sessionStorage.removeItem('om_name');
  delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
});

describe('check link', () => {
  it('shows the lobby’s preview, pickers and checks, with no way into the room', async () => {
    const onJoin = vi.fn();
    render(<Lobby slug={SLUG} onJoin={onJoin} checkOnly />);
    expect(screen.getByText('Check your setup')).toBeInTheDocument();
    expect(screen.getByText('Nothing is recorded on this page')).toBeInTheDocument();

    expect(await screen.findByLabelText('Microphone')).toBeInTheDocument();
    expect(screen.getByLabelText('Camera')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('One thing to check'));
    expect(screen.getByText('Trouble with camera or mic?').closest('details')!.open).toBe(false);
    expect(screen.getByRole('button', { name: 'Turn off microphone' })).toBeInTheDocument();
    expect(screen.getByText(/Wear headphones/)).toBeInTheDocument();
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);

    expect(screen.queryByRole('heading', { name: 'Ready to join?' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Your name' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Join now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Present only' })).toBeNull();
    expect(onJoin).not.toHaveBeenCalled();
  });

  it('links to the room, and to no list of checks', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} checkOnly />);
    const room = screen.getByRole('link', { name: 'Go to the room' });
    expect(room).toHaveAttribute('href', `/r/${SLUG}/`);
    // The checks are on the page only once the camera and mic are.
    await screen.findByText(/Wear headphones/);
    await waitFor(() => expect(document.getElementById('preflight')).not.toBeNull());
    expect(screen.queryByRole('link', { name: /See your checks/ })).toBeNull();
  });

  it('leaves the ordinary lobby as it is', async () => {
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await settle();
    expect(screen.getByRole('heading', { name: 'Ready to join?' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Your name' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Join now' })).toBeInTheDocument();
    const more = screen.getByText('More ways to join').closest('details')!;
    expect(more.open).toBe(false);
    fireEvent.click(more.querySelector('summary')!);
    expect(screen.getByRole('button', { name: 'Present only' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Go to the room' })).toBeNull();
    expect(screen.queryByText('Nothing is recorded on this page')).toBeNull();
  });

  it('keeps leftover backups and an unsaved recording off the check page', async () => {
    const file = new File(['a'], `openmeet-backup-1700000000000-${SLUG}.mp4`, { lastModified: 1700000000000 });
    const journal = {
      dirName: `openmeet-take-1759824000000-${SLUG}`,
      notes: { room: SLUG, hostStartMs: 1759824000000 },
      notesOk: true,
      bytes: 1_000_000,
    } as unknown as TakeJournal;
    const findBackups = vi.spyOn(await import('@/lib/backup-recorder'), 'findBackups').mockResolvedValue([file]);
    const findJournals = vi.spyOn(await import('@/lib/take-journal'), 'findTakeJournals').mockResolvedValue([journal]);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    URL.revokeObjectURL = vi.fn();
    try {
      // The ordinary lobby lists both, so the two fixtures are real.
      const { unmount } = render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
      await settle();
      expect(screen.getByRole('button', { name: 'Safety copies in this browser (1)' })).toBeInTheDocument();
      expect(screen.getByText('Your last recording wasn’t saved')).toBeInTheDocument();
      unmount();

      render(<Lobby slug={SLUG} onJoin={vi.fn()} checkOnly />);
      await settle();
      expect(screen.getByLabelText('Microphone')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Safety copies/ })).toBeNull();
      expect(screen.queryByText('Your last recording wasn’t saved')).toBeNull();
    } finally {
      findBackups.mockRestore();
      findJournals.mockRestore();
    }
  });

  it('gives the host a check link to copy, and a guest none', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    window.history.replaceState({}, '', `/r/${SLUG}/`);

    const { unmount } = render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await settle();
    expect(screen.getByRole('button', { name: 'Copy invite link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy check link' })).toBeNull();
    unmount();

    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
    // A browser that can record and save.
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    const { container } = render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await settle();
    expect(screen.getByRole('heading', { name: 'Get ready to record' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    const copy = screen.getByRole('button', { name: 'Copy check link' });
    expect(copy).toHaveAccessibleDescription(/to test their camera and mic before the call, without joining/);
    expect(copy.className).toMatch(/(^|\s)min-h-11(\s|$)/);
    fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/r/${SLUG}/?check=1`);
    expect(await screen.findByRole('button', { name: 'Link copied' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy link only' })).toBeInTheDocument();
  });

  // No clipboard at all (a plain-http self-host) and a refused write read the same.
  it.each([
    ['there is no clipboard', {}],
    ['the browser refuses the write', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } }],
  ])('says how to build the check link by hand when it cannot be copied: %s', async (_why, clipboard) => {
    Object.assign(navigator, clipboard);
    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
    render(
      <>
        <Announcer />
        <Lobby slug={SLUG} onJoin={vi.fn()} />
      </>
    );
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Copy check link' }));

    const button = await screen.findByRole('button', { name: 'Couldn’t copy' });
    const help = screen.getByText('Add ?check=1 to this page’s address.');
    expect(button.nextElementSibling).toBe(help);
    expect(liveRegion('assertive')).toHaveTextContent(/^Couldn’t copy\. Add \?check=1 to this page’s address\.$/);
    expect(help.closest('[role], [aria-live]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Link copied' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy link only' })).toBeInTheDocument();
  });

  it('opens the check page from ?check=1 on the room link, and the lobby without it', async () => {
    window.history.replaceState({}, '', `/r/${SLUG}/?check=1`);
    const { unmount } = render(<RoomView slug={SLUG} />);
    await settle();
    expect(screen.getByText('Check your setup')).toBeInTheDocument();
    expect(screen.getByText('Nothing is recorded on this page')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join now' })).toBeNull();
    unmount();

    for (const search of ['', '?check=0', '?check=true']) {
      window.history.replaceState({}, '', `/r/${SLUG}/${search}`);
      const view = render(<RoomView slug={SLUG} />);
      await settle();
      expect(screen.getByRole('heading', { name: 'Ready to join?' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Join now' })).toBeInTheDocument();
      view.unmount();
    }
  });

  it('copies the same check link from an address that already carries a word', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
    for (const word of ['check', 'producer']) {
      window.history.replaceState({}, '', `/r/${SLUG}/?${word}=1`);
      const view = render(
        <Lobby slug={SLUG} onJoin={vi.fn()} checkOnly={word === 'check'} producer={word === 'producer'} />
      );
      await settle();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy check link' }));
      });
      expect(writeText).toHaveBeenLastCalledWith(`${location.origin}/r/${SLUG}/?check=1`);
      view.unmount();
    }
  });

  it('reads Copy check link again a second and a half after a press', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
    render(<Lobby slug={SLUG} onJoin={vi.fn()} />);
    await settle();
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy check link' }));
      });
      expect(screen.getByRole('button', { name: 'Link copied' })).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1499);
      });
      expect(screen.getByRole('button', { name: 'Link copied' })).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByRole('button', { name: 'Copy check link' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the way to the room one path segment, whatever the address held', async () => {
    render(<Lobby slug="abc-defg-hij?x=1#/y" onJoin={vi.fn()} checkOnly />);
    expect(screen.getByRole('link', { name: 'Go to the room' })).toHaveAttribute(
      'href',
      '/r/abc-defg-hij%3Fx%3D1%23%2Fy/'
    );
    await settle();
  });

  it('is the producer or the Present-only link when the address carries that word too', async () => {
    window.history.replaceState({}, '', `/r/${SLUG}/?check=1&producer=1`);
    const first = render(<RoomView slug={SLUG} />);
    await settle();
    expect(screen.getByRole('heading', { name: 'Join to watch' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Join to watch' })).toBeInTheDocument();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(await axe(first.container)).toHaveNoViolations();
    first.unmount();

    window.history.replaceState({}, '', `/r/${SLUG}/?check=1&present=1`);
    const second = render(<RoomView slug={SLUG} />);
    await settle();
    expect(screen.getByRole('heading', { name: 'Share a screen from this device' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Join and share screen' })).toBeInTheDocument();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(await axe(second.container)).toHaveNoViolations();
  });
});

describe('check page verdict and summary', () => {
  const COPIED = 'Summary copied. Paste it into a message to the host.';
  const FAILED = 'Couldn’t copy. Press the button to try again.';
  const MIC_LABEL = 'USB Podcast Mic';
  const CAM_LABEL = 'Built-in FaceTime Cam';
  const TAB_NAME = 'Jordan Secret';

  function track(kind: 'audio' | 'video', label = '') {
    return Object.assign(new EventTarget(), {
      kind,
      label,
      enabled: true,
      muted: false,
      readyState: 'live',
      stop: vi.fn(),
      getSettings: () => (kind === 'video' ? { width: 1280, height: 720, frameRate: 30 } : { deviceId: 'mic1' }),
    });
  }

  function mediaStream(audio = track('audio', MIC_LABEL), video: ReturnType<typeof track> | null = track('video', CAM_LABEL)) {
    const tracks = video ? [audio, video] : [audio];
    return {
      stream: Object.assign(new EventTarget(), {
        getTracks: () => tracks,
        getAudioTracks: () => [audio],
        getVideoTracks: () => (video ? [video] : []),
      }) as unknown as MediaStream,
      audio,
      video,
    };
  }

  function stubSetup({
    mp4 = true,
    wav = true,
    canSave = true,
    quota = 1e12,
    candidate = 'relay',
    connWait,
    connError = false,
    peak = 0.3,
    devices = [
      { kind: 'videoinput', deviceId: 'cam1', label: CAM_LABEL },
      { kind: 'audioinput', deviceId: 'mic1', label: MIC_LABEL },
    ],
    getUserMedia,
    writeText = vi.fn().mockResolvedValue(undefined),
    clipboard = true,
  }: {
    mp4?: boolean;
    wav?: boolean;
    canSave?: boolean;
    quota?: number | undefined;
    candidate?: string;
    connWait?: Promise<Response>;
    connError?: boolean;
    peak?: number;
    devices?: Array<{ kind: string; deviceId: string; label: string }>;
    getUserMedia?: ReturnType<typeof vi.fn>;
    writeText?: ReturnType<typeof vi.fn>;
    clipboard?: boolean;
  } = {}) {
    sessionStorage.setItem('om_name', TAB_NAME);
    const level = { value: peak };
    class FakeAudioContext {
      state = 'running';
      createMediaStreamSource() {
        return { connect() {} };
      }
      createAnalyser() {
        return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(level.value) };
      }
      close() {
        return Promise.resolve();
      }
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('MediaRecorder', mp4 ? { isTypeSupported: () => true } : undefined);
    if (wav) vi.stubGlobal('MediaStreamTrackProcessor', class {});
    else delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    if (canSave) vi.stubGlobal('showDirectoryPicker', vi.fn());
    else delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    const estimate = vi.fn().mockResolvedValue({ quota, usage: 0 });
    const gum = getUserMedia ?? vi.fn().mockImplementation(async (c: MediaStreamConstraints) => mediaStream(track('audio', MIC_LABEL), c.video === false ? null : track('video', CAM_LABEL)).stream);
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      ...(clipboard ? { clipboard: { writeText } } : {}),
      storage: { estimate },
      mediaDevices: {
        getUserMedia: gum,
        enumerateDevices: vi.fn().mockResolvedValue(devices),
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => {
        if (connWait) return connWait;
        if (connError) return Promise.resolve(new Response('fail', { status: 500 }));
        return Promise.resolve(new Response(JSON.stringify({ iceServers: [] })));
      })
    );
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        onicecandidate: ((e: { candidate: { type: string } | null }) => void) | null = null;
        createDataChannel() {}
        createOffer() {
          return Promise.resolve({});
        }
        setLocalDescription() {
          setTimeout(() => {
            if (candidate) this.onicecandidate?.({ candidate: { type: candidate } });
            this.onicecandidate?.({ candidate: null });
          });
          return Promise.resolve();
        }
        close() {}
      }
    );
    return { level, writeText, gum };
  }

  const renderCheck = () =>
    render(
      <>
        <Lobby slug={SLUG} onJoin={vi.fn()} checkOnly />
        <Announcer />
      </>
    );
  const verdict = () => screen.getByRole('heading', { level: 1 });
  const copyBtn = () => screen.getByRole('button', { name: 'Copy a summary for the host' });
  const expectPrivate = (text: string) => {
    expect(text).not.toContain(MIC_LABEL);
    expect(text).not.toContain(CAM_LABEL);
    expect(text).not.toContain(TAB_NAME);
    expect(text).not.toContain(SLUG);
  };

  it('walks checking -> all set, omits form and consent, copies a private summary, and handles copy failure', async () => {
    let resolveStream!: (s: MediaStream) => void;
    let resolveConn!: (r: Response) => void;
    const { level, writeText } = stubSetup({
      peak: 0,
      getUserMedia: vi.fn().mockReturnValue(new Promise<MediaStream>((r) => (resolveStream = r))),
      connWait: new Promise<Response>((r) => (resolveConn = r)),
    });
    const { container } = renderCheck();

    expect(container.querySelector('main')).toHaveClass('theme-dark');
    expect(screen.getByText('Check your setup')).toBeInTheDocument();
    expect(screen.getByText('Nothing is recorded on this page')).toBeInTheDocument();
    expect(verdict()).toHaveTextContent('Checking your setup');
    expect(screen.getByText('Choose Allow if your browser asks.')).toBeInTheDocument();
    expect(copyBtn()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Copies one sentence you can paste into a message.')).toBeInTheDocument();
    expect(screen.queryByText(/The host may record this call/)).toBeNull();
    expect(document.querySelector('form')).toBeNull();
    expect(screen.queryByLabelText('Your title, optional')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy result' })).toBeNull();
    fireEvent.click(copyBtn());
    expect(writeText).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();

    const { stream } = mediaStream();
    await act(async () => resolveStream(stream));
    expect(verdict()).toHaveTextContent('Checking your setup');
    expect(screen.getByText('Testing your connection…')).toBeInTheDocument();
    expect(copyBtn()).toHaveAttribute('aria-disabled', 'true');

    await act(async () => resolveConn(new Response(JSON.stringify({ iceServers: [] }))));
    await waitFor(() => expect(screen.getByText('Say a word so we can hear your microphone.')).toBeInTheDocument());
    expect(verdict()).toHaveTextContent('Checking your setup');
    expect(copyBtn()).toHaveAttribute('aria-disabled', 'true');

    level.value = 0.3;
    await waitFor(() => expect(verdict()).toHaveTextContent('You’re all set'));
    expect(screen.getByText('Your camera, microphone and connection all work.')).toBeInTheDocument();
    expect(copyBtn()).not.toHaveAttribute('aria-disabled');
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(copyBtn());
    const expected = 'openMeet setup check: my camera, microphone and connection all work.';
    expect(writeText).toHaveBeenCalledWith(expected);
    expectPrivate(expected);
    const line = await screen.findByText(COPIED, onScreen);
    expect(line).not.toHaveAttribute('role');
    expect(liveRegion().textContent).toBe(COPIED);

    writeText.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(copyBtn());
    const failed = await screen.findByText(FAILED, onScreen);
    expect(failed).toHaveClass('text-rec');
    expect(failed).not.toHaveAttribute('role');
    expect(liveRegion('assertive').textContent).toBe(FAILED);
  });

  it('says camera is off in mic-only mode, when its button turns it off, and when a live camera track ends', async () => {
    localStorage.setItem(`om_mic_only_${SLUG}`, '1');
    const { writeText } = stubSetup();
    const { unmount } = renderCheck();
    await waitFor(() => expect(verdict()).toHaveTextContent('You’re all set'));
    expect(screen.getByText('Your microphone and connection work. Your camera is off.')).toBeInTheDocument();
    fireEvent.click(copyBtn());
    const micOnlySummary = 'openMeet setup check: my microphone and connection work, my camera is off.';
    expect(writeText).toHaveBeenCalledWith(micOnlySummary);
    expectPrivate(micOnlySummary);
    unmount();

    localStorage.removeItem(`om_mic_only_${SLUG}`);
    const live = mediaStream();
    const setup = stubSetup({ getUserMedia: vi.fn().mockResolvedValue(live.stream) });
    const { container } = renderCheck();
    await waitFor(() => expect(screen.getByText('Your camera, microphone and connection all work.')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Turn off camera' }));
    expect(screen.getByText('Your microphone and connection work. Your camera is off.')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on camera' }));
    expect(await screen.findByText('Your camera, microphone and connection all work.')).toBeInTheDocument();
    act(() => {
      live.video!.readyState = 'ended';
      live.video!.dispatchEvent(new Event('ended'));
    });
    expect(screen.getByText('Your microphone and connection work. Your camera is off.')).toBeInTheDocument();
    fireEvent.click(copyBtn());
    expect(setup.writeText).toHaveBeenCalledWith(micOnlySummary);
  });

  it.each([
    ['NotAllowedError', 'openMeet setup check: my camera or microphone is blocked.'],
    ['NotFoundError', 'openMeet setup check: something needs a look: No camera or mic found.'],
    ['NotReadableError', 'openMeet setup check: something needs a look: Camera or mic is busy.'],
  ])('summarizes previewError for %s', async (name, expected) => {
    const { writeText } = stubSetup({
      getUserMedia: vi.fn().mockRejectedValue(Object.assign(new Error('err'), { name })),
    });
    renderCheck();
    await screen.findByRole('alert');
    expect(verdict()).toHaveTextContent('One thing to check');
    expect(verdict().nextElementSibling).toBeNull();
    fireEvent.click(copyBtn());
    expect(writeText).toHaveBeenCalledWith(expected);
    expectPrivate(expected);
  });

  it('counts no MP4 and full disk as 2 things to check and leaves unknown parts out of The rest works', async () => {
    let resolveConn!: (r: Response) => void;
    const { level, writeText } = stubSetup({
      mp4: false,
      quota: 1e8,
      peak: 0,
      connWait: new Promise<Response>((r) => (resolveConn = r)),
    });
    const { container } = renderCheck();
    await screen.findByLabelText('Microphone');
    await waitFor(() => expect(verdict()).toHaveTextContent('2 things to check'));
    expect(screen.getByText('The rest works: your camera is fine.')).toBeInTheDocument();
    expect(screen.getByText('This browser cannot record MP4. Use Google Chrome.')).toBeInTheDocument();
    expect(screen.getByText('This browser can’t record you')).toBeInTheDocument();

    level.value = 0.3;
    await act(async () => resolveConn(new Response(JSON.stringify({ iceServers: [] }))));
    await waitFor(() =>
      expect(screen.getByText('The rest works: your camera, microphone and connection are fine.')).toBeInTheDocument()
    );
    fireEvent.click(copyBtn());
    const copied = writeText.mock.lastCall![0] as string;
    expect(copied).toBe(
      'openMeet setup check: something needs a look: This browser cannot record MP4. Use Google Chrome; Only 0.1 GB of browser storage available (for backups) — under an hour at this quality. Free up space or lower the quality.'
    );
    expectPrivate(copied);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('counts host cannot save once and includes the BrowserNote title in the summary', async () => {
    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
    const first = stubSetup({ mp4: true, canSave: false });
    const { unmount } = renderCheck();
    await waitFor(() => expect(verdict()).toHaveTextContent('One thing to check'));
    expect(screen.getByText('This browser can’t save recordings')).toBeInTheDocument();
    fireEvent.click(copyBtn());
    expect(first.writeText).toHaveBeenCalledWith(
      'openMeet setup check: something needs a look: this browser can’t save recordings.'
    );
    unmount();

    const second = stubSetup({ mp4: false, canSave: false });
    renderCheck();
    await waitFor(() => expect(verdict()).toHaveTextContent('One thing to check'));
    fireEvent.click(copyBtn());
    const copied = second.writeText.mock.lastCall![0] as string;
    expect(copied).not.toContain('this browser can’t save recordings');
    expect(copied).toContain('This browser cannot record MP4. Use Google Chrome');
  });

  it('keeps You’re all set on WAV or disk warnings, but turns to One thing to check on connection warn', async () => {
    stubSetup({ wav: false, quota: 6e9 });
    const { unmount } = renderCheck();
    await waitFor(() => expect(verdict()).toHaveTextContent('You’re all set'));
    expect(screen.getByText('No uncompressed WAV master in this browser.')).toBeInTheDocument();
    expect(screen.getByText(/about .* hours at this quality\./)).toBeInTheDocument();
    unmount();

    const { writeText } = stubSetup({ candidate: '' });
    renderCheck();
    await waitFor(() => expect(verdict()).toHaveTextContent('One thing to check'));
    expect(await screen.findByText('The rest works: your camera and microphone are fine.')).toBeInTheDocument();
    expect(screen.getByText(/Couldn’t reach the connection server/)).toBeInTheDocument();
    fireEvent.click(copyBtn());
    expect(writeText).toHaveBeenCalledWith(
      'openMeet setup check: something needs a look: Couldn’t reach the connection server — a firewall may block the call. Try another network if it won’t connect.'
    );
  });

  it('handles silent, loud, and off microphones and opens TroubleRow to Microphone twice', async () => {
    vi.useFakeTimers();
    const raf = (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16);
    const caf = (id: number) => clearTimeout(id);
    const live = mediaStream();
    const { level, writeText } = stubSetup({
      peak: 0,
      getUserMedia: vi.fn().mockResolvedValue(live.stream),
    });
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', caf);
    const { container, unmount } = renderCheck();
    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(verdict()).toHaveTextContent('One thing to check');
    expect(screen.getByText('Your microphone isn’t picking up sound')).toBeInTheDocument();
    expect(verdict().closest('[role="status"]')).not.toContainElement(screen.getByText('Your microphone isn’t picking up sound'));
    const trouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
    expect(trouble.open).toBe(false);
    const choose = screen.getByRole('button', { name: 'Choose another microphone' });
    fireEvent.click(choose);
    expect(trouble.open).toBe(true);
    const micSelect = screen.getByLabelText('Microphone');
    expect(micSelect).toHaveFocus();
    fireEvent.click(choose);
    expect(trouble.open).toBe(true);
    expect(micSelect).toHaveFocus();
    fireEvent.click(copyBtn());
    expect(writeText).toHaveBeenLastCalledWith(
      'openMeet setup check: something needs a look: my microphone isn’t picking up sound.'
    );

    level.value = 0.99;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByText('Your microphone is too loud')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose another microphone' })).toBeInTheDocument();
    fireEvent.click(copyBtn());
    expect(writeText).toHaveBeenLastCalledWith(
      'openMeet setup check: something needs a look: my microphone is too loud.'
    );

    // Button off -> off wording and no Choose another microphone action.
    fireEvent.click(screen.getByRole('button', { name: 'Turn off microphone' }));
    expect(screen.getByText('Your microphone is off')).toBeInTheDocument();
    expect(screen.getByText('Turn it on with the button on the preview.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose another microphone' })).toBeNull();
    fireEvent.click(copyBtn());
    expect(writeText).toHaveBeenLastCalledWith('openMeet setup check: something needs a look: my microphone is off.');

    // Button back on while track is OS-muted -> silent wording and Choose another microphone action.
    fireEvent.click(screen.getByRole('button', { name: 'Turn on microphone' }));
    act(() => {
      live.audio.muted = true;
      live.audio.dispatchEvent(new Event('mute'));
    });
    expect(screen.getByText('Your microphone isn’t picking up sound')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose another microphone' })).toBeInTheDocument();
    fireEvent.click(copyBtn());
    expect(writeText).toHaveBeenLastCalledWith(
      'openMeet setup check: something needs a look: my microphone isn’t picking up sound.'
    );
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
    unmount();

    vi.useFakeTimers();
    stubSetup({ peak: 0.99, devices: [{ kind: 'videoinput', deviceId: 'cam1', label: CAM_LABEL }] });
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', caf);
    renderCheck();
    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByText('Your microphone is too loud')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose another microphone' })).toBeNull();
  });

  it('shows the short telemetry footer when keys are set and only Privacy when none are', async () => {
    stubSetup();
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    const first = renderCheck();
    await waitFor(() => expect(verdict()).toHaveTextContent('You’re all set'));
    const notice = screen.getByText(
      /Error reports and page-load timings go to Sentry\. Page views go to PostHog, which stores nothing in this browser\. No room links or media are sent\./
    );
    expect(within(notice).getByRole('link', { name: /^What is sent to Sentry and PostHog/ })).toHaveAttribute(
      'href',
      DATA_MAP_URL
    );
    first.unmount();

    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
    renderCheck();
    await waitFor(() => expect(verdict()).toHaveTextContent('You’re all set'));
    expect(screen.queryByText(/Sentry|PostHog/)).toBeNull();
    const links = screen.getAllByRole('link', { name: /^Privacy/ });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', DATA_MAP_URL);
  });
});

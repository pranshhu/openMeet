import { useState, type ComponentProps } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { CopyCheckResult } from '@/components/CopyCheckResult';
import { PreflightPanel } from '@/components/PreflightPanel';
import { resultText, type Check } from '@/lib/preflight';
import { liveRegion, onScreen } from './helpers/announce';
import { axe } from './helpers/axe';

const CHECKS: Check[] = [
  { id: 'mic', level: 'ok', message: 'Mic is picking up sound.' },
  { id: 'wav', level: 'warn', message: 'No uncompressed WAV master in this browser.' },
  { id: 'disk', level: 'fail', message: 'Only 0.4 GB of browser storage available (for backups)\u00a0— under an hour.' },
];

function streamWith(labels: { mic?: string; cam?: string } = {}): MediaStream {
  const audio = { kind: 'audio', enabled: true, label: labels.mic ?? '' };
  const video = {
    kind: 'video',
    enabled: true,
    label: labels.cam ?? '',
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
  };
  return Object.assign(new EventTarget(), {
    getTracks: () => [audio, video],
    getAudioTracks: () => [audio],
    getVideoTracks: () => [video],
  }) as unknown as MediaStream;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const COPIED =
  'Result copied: your setup checks and the names of your camera and microphone. Paste it into a message to send it.';
const FAILED = 'Couldn’t copy. Press Copy result to try again.';

const withRegions = (stream: MediaStream | null) => (
  <>
    <CopyCheckResult checks={CHECKS} stream={stream} />
    <Announcer />
  </>
);

describe('resultText', () => {
  it('gives a title and one labelled line per check, with ordinary spaces', () => {
    expect(resultText(CHECKS, ['Microphone: USB Mic'])).toBe(
      [
        'openMeet setup check',
        'OK: Mic is picking up sound.',
        'Warning: No uncompressed WAV master in this browser.',
        'Problem: Only 0.4 GB of browser storage available (for backups) — under an hour.',
        'Microphone: USB Mic',
      ].join('\n')
    );
    expect(resultText([])).toBe('openMeet setup check');
  });
});

describe('CopyCheckResult', () => {
  it('copies the checks with the camera and microphone, and says what was copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText } });
    const { container } = render(withRegions(streamWith({ mic: 'USB Mic', cam: 'Webcam' })));
    expect(liveRegion()).toBeEmptyDOMElement();
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
    expect(screen.queryByText(/^Result copied/)).toBeNull();
    const button = screen.getByRole('button', { name: 'Copy result' });
    expect(button).toHaveClass('min-h-10');

    fireEvent.click(button);
    expect(writeText).toHaveBeenCalledWith(
      resultText(CHECKS, ['Microphone: USB Mic', 'Camera: Webcam, 1280x720 @ 30fps'])
    );
    const line = await screen.findByText(COPIED, onScreen);
    expect(line).not.toHaveAttribute('role');
    expect(liveRegion().textContent).toBe(COPIED);
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('leaves out a camera and a microphone that are not there', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText } });
    render(withRegions(null));
    fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
    expect(writeText).toHaveBeenCalledWith(resultText(CHECKS));
    expect(await screen.findByText(/^Result copied:/, onScreen)).toBeInTheDocument();
  });

  it('says so when the clipboard refuses, or is not there', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    const { unmount } = render(withRegions(null));
    fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
    const line = await screen.findByText(FAILED, onScreen);
    expect(line).not.toHaveAttribute('role');
    expect(liveRegion('assertive').textContent).toBe(FAILED);
    expect(liveRegion()).toBeEmptyDOMElement();
    unmount();

    vi.stubGlobal('navigator', { userAgent: 'test' });
    render(withRegions(null));
    fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
    expect(await screen.findByText(FAILED, onScreen)).toBeInTheDocument();
    expect(liveRegion('assertive').textContent).toBe(FAILED);
  });

  it('says a later copy worked after one that did not', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText } });
    render(withRegions(null));
    const button = screen.getByRole('button', { name: 'Copy result' });
    fireEvent.click(button);
    expect(await screen.findByText(FAILED, onScreen)).toBeInTheDocument();
    fireEvent.click(button);
    expect(await screen.findByText(COPIED, onScreen)).toBeInTheDocument();
    expect(screen.queryByText(FAILED, onScreen)).toBeNull();
    expect(liveRegion().textContent).toBe(COPIED);
  });

  // The invite buttons give a moment's feedback; this line says what the last copy did.
  it('keeps saying what the last copy did until the next press', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText } });
    render(withRegions(null));
    const button = screen.getByRole('button', { name: 'Copy result' });
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(button);
      });
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText(FAILED, onScreen)).toBeInTheDocument();
      expect(liveRegion('assertive')).toBeEmptyDOMElement();

      await act(async () => {
        fireEvent.click(button);
      });
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText(COPIED, onScreen)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('PreflightPanel', () => {
  const NO_MP4 = 'This browser cannot record MP4. Use Google Chrome.';
  const NO_WAV = 'No uncompressed WAV master in this browser.';
  const callouts = () => document.querySelectorAll('#preflight [role="status"] > *');
  const copied = (writeText: ReturnType<typeof vi.fn>) => {
    fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
    return (writeText.mock.lastCall![0] as string).split('\n');
  };
  const panel = (props: Partial<ComponentProps<typeof PreflightPanel>> = {}) => (
    <PreflightPanel
      slug="xyz-abcd-pqr"
      stream={streamWith()}
      qualityId="720p"
      bitrateId="standard"
      isHost={false}
      micStatus="ok"
      {...props}
    />
  );
  /** A browser where the storage, the recorders and the connection are as given. */
  function browser({ mp4 = true, wav = true, quota = 1e12, candidate = 'relay' } = {}) {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const estimate = vi.fn().mockResolvedValue({ quota, usage: 0 });
    vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText }, storage: { estimate } });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => mp4 });
    if (wav) vi.stubGlobal('MediaStreamTrackProcessor', class {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ iceServers: [] }))));
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        onicecandidate: ((e: { candidate: { type: string } | null }) => void) | null = null;
        createDataChannel() {}
        createOffer() { return Promise.resolve({}); }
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
    return { writeText, estimate };
  }

  it('draws nothing for checks that pass, and still copies every one of them', async () => {
    const { writeText } = browser();
    const onLevel = vi.fn();
    const { container } = render(panel({ onLevel }));
    await waitFor(() => expect(copied(writeText)).toHaveLength(7));
    const lines = copied(writeText);
    expect(lines.slice(0, 4)).toEqual([
      'openMeet setup check',
      'OK: Mic is picking up sound.',
      'OK: This browser can record MP4.',
      'OK: This browser can capture an uncompressed WAV master.',
    ]);
    expect(lines[4]).toMatch(/^OK: .* GB of browser storage available/);
    expect(lines[5]).toBe('OK: Relay available — this call can connect from any network.');
    expect(callouts()).toHaveLength(0);
    // Not hidden: a region that was display: none is not reliably read out when its text arrives.
    expect(container.querySelector('#preflight > [role="status"]')).toHaveClass('empty:sr-only');
    expect(screen.queryByText(/This browser can record MP4/)).toBeNull();
    expect(screen.queryByRole('meter')).toBeNull();
    expect(onLevel.mock.calls).toEqual([['ok']]);
  });

  it('draws a callout for each warning and each failure, and one that comes later lands in a region that was there before', async () => {
    browser({ mp4: false, wav: false, candidate: '' });
    const onLevel = vi.fn();
    const { container } = render(panel({ onLevel }));
    const region = container.querySelector('#preflight > [role="status"]')!;
    // The connection's answer is the one that comes later.
    expect(callouts()).toHaveLength(2);
    await waitFor(() => expect(callouts()).toHaveLength(3));
    expect(container.querySelector('#preflight > [role="status"]')).toBe(region);
    const [mp4, wav, connection] = [...callouts()];
    expect(mp4).toHaveTextContent('Fix before recording' + NO_MP4);
    expect(mp4).toHaveClass('bg-rec-tint');
    expect(wav).toHaveTextContent('Ready, with a warning' + NO_WAV);
    expect(wav).toHaveClass('bg-warn-tint');
    expect(connection).toHaveTextContent(/^Ready, with a warningCouldn’t reach the connection server/);
    expect(onLevel).toHaveBeenLastCalledWith('fail');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('asks only about the connection where nothing can be recorded', async () => {
    const { writeText, estimate } = browser({ mp4: false, wav: false });
    const { rerender } = render(panel({ recording: false }));
    await waitFor(() => expect(copied(writeText)).toHaveLength(5));
    expect(copied(writeText).slice(1, 4)).toEqual([
      'OK: Mic is picking up sound.',
      'Problem: This browser cannot record MP4. Use Google Chrome.',
      'OK: Relay available — this call can connect from any network.',
    ]);
    expect(callouts()).toHaveLength(0);
    expect(estimate).not.toHaveBeenCalled();
    rerender(panel({ recording: true }));
    await waitFor(() => expect(copied(writeText)).toHaveLength(7));
  });

  it('puts what the preview heard of the microphone into the copied text only', async () => {
    const { writeText } = browser();
    const onLevel = vi.fn();
    const { rerender } = render(panel({ onLevel }));
    await waitFor(() => expect(copied(writeText)).toHaveLength(7));
    for (const [micStatus, line] of [
      ['ok', 'OK: Mic is picking up sound.'],
      ['silent', 'Problem: No sound detected.'],
      ['off', 'Problem: Mic is off.'],
      ['loud', 'Warning: Mic is too loud.'],
      ['waiting', 'Warning: Mic not heard yet.'],
    ] as const) {
      rerender(panel({ onLevel, micStatus }));
      expect(copied(writeText)[1]).toBe(line);
      expect(callouts()).toHaveLength(0);
    }
    expect(onLevel.mock.calls).toEqual([['ok']]);
  });

  it('copies the checks it shows', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText } });
    render(
      <PreflightPanel
        slug="xyz-abcd-pqr"
        stream={streamWith({ mic: 'USB Mic' })}
        qualityId="720p"
        bitrateId="standard"
        isHost={false}
        micStatus="waiting"
      />
    );
    // jsdom has no MP4 recorder, so this line is on screen.
    expect(screen.getByText(NO_MP4)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
    const text = writeText.mock.calls[0]![0] as string;
    const lines = text.split('\n');
    expect(lines[0]).toBe('openMeet setup check');
    expect(lines).toContain('Warning: Mic not heard yet.');
    expect(lines).toContain(`Problem: ${NO_MP4}`);
    expect(lines).toContain('Microphone: USB Mic');
    expect(lines).toContain('Camera: 1280x720 @ 30fps');
  });

  it('hides Copy result when copyResult is false and reports checks without mic or looping', async () => {
    browser({ mp4: false, wav: false });
    const spy = vi.fn();
    function Harness() {
      const [, setChecks] = useState<readonly Check[]>([]);
      return panel({
        micStatus: 'waiting',
        copyResult: false,
        onChecks: (c) => {
          spy(c);
          setChecks(c);
        },
      });
    }
    const { container } = render(<Harness />);
    await waitFor(() => {
      const last = spy.mock.lastCall?.[0] as readonly Check[] | undefined;
      expect(last?.some((c) => c.id === 'disk')).toBe(true);
      expect(last?.some((c) => c.id === 'connection')).toBe(true);
    });
    expect(screen.queryByRole('button', { name: 'Copy result' })).toBeNull();
    expect(callouts()).toHaveLength(2);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(3);
    for (const [list] of spy.mock.calls as [readonly Check[]][]) {
      expect(list.some((c) => c.id === 'mic')).toBe(false);
    }
    expect(await axe(container)).toHaveNoViolations();
  });
});

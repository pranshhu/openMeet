import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { CopyCheckResult } from '@/components/CopyCheckResult';
import { PreflightPanel } from '@/components/PreflightPanel';
import { resultText, type Check } from '@/lib/preflight';
import { liveRegion, onScreen } from './helpers/announce';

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
  'Result copied: the checks above and the names of your camera and microphone. Paste it into a message to send it.';
const FAILED = 'Couldn’t copy. Select the checks above and copy them by hand.';

/** The component beside the page's two live regions, as the layout draws them. */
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
    render(withRegions(streamWith({ mic: 'USB Mic', cam: 'Webcam' })));
    // Nothing is said, and no line is drawn, until the button is pressed.
    expect(liveRegion()).toBeEmptyDOMElement();
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
    expect(screen.queryByText(/^Result copied/)).toBeNull();
    const button = screen.getByRole('button', { name: 'Copy result' });
    expect(button.className).toMatch(/(^|\s)min-h-11(\s|$)/);

    fireEvent.click(button);
    expect(writeText).toHaveBeenCalledWith(
      resultText(CHECKS, ['Microphone: USB Mic', 'Camera: Webcam, 1280x720 @ 30fps'])
    );
    // The line is drawn without a live role of its own: the polite region says it, once, in the same words.
    const line = await screen.findByText(COPIED, onScreen);
    expect(line).not.toHaveAttribute('role');
    expect(liveRegion().textContent).toBe(COPIED);
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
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
    // The recovery instruction is on screen with no role, and the assertive region speaks all of it.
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
      // The region has long been emptied: the line on screen is what stays.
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
      />
    );
    // jsdom has no MP4 recorder and no Web Audio, so these two lines are on screen.
    expect(screen.getByText('This browser cannot record MP4. Use Google Chrome.')).toBeInTheDocument();
    expect(screen.getByText('Listening…')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy result' }));
    const text = writeText.mock.calls[0]![0] as string;
    const lines = text.split('\n');
    expect(lines[0]).toBe('openMeet setup check');
    expect(lines).toContain('Warning: Listening…');
    expect(lines).toContain('Problem: This browser cannot record MP4. Use Google Chrome.');
    expect(lines).toContain('Microphone: USB Mic');
    expect(lines).toContain('Camera: 1280x720 @ 30fps');
  });
});

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { FakeAudioContext } from './fake-audio-context';
import { axe } from './helpers/axe';
import { moreKey, moreRow, pressMore } from './helpers/call-stage';

// EventTargets, because a tile listens on the stream it is given.
const bob = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
const carol = Object.assign(new EventTarget(), { id: 'stream-carol' }) as unknown as MediaStream;
const shared = Object.assign(new EventTarget(), { id: 'stream-screen' }) as unknown as MediaStream;

// Bob and Carol have a tile. Pat (a producer) and Dana's present-only device
// send no voice of their own, so they have none.
const props = {
  role: 'guest' as const,
  phase: 'in-call' as const,
  localStream: null,
  remoteStream: bob,
  remotePeers: [
    { peerId: 'p-bob', name: 'Bob', stream: bob },
    { peerId: 'p-carol', name: 'Carol', stream: carol },
    { peerId: 'p-pat', name: 'Pat', stream: null, role: 'producer' as const },
    { peerId: 'p-dana', name: 'Dana', stream: null, role: 'guest' as const, companion: true },
  ],
  remoteScreenStream: null,
  localScreenStream: null,
  localName: 'Alice',
  hostName: null,
  screenSharing: false,
  canRecord: false,
  roomRecording: false,
  recordBlocked: false,
  messages: [],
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

/** How loud each <video> that plays this stream is set. */
const volumesOf = (container: HTMLElement, stream: MediaStream) =>
  Array.from(container.querySelectorAll('video'))
    .filter((v) => (v as { srcObject?: unknown }).srcObject === stream)
    .map((v) => v.volume);

describe('CallStage: levels', () => {
  it('turns one person down in this tab, and nobody else', () => {
    const { container } = render(<CallStage {...props} />);
    for (const v of container.querySelectorAll('video')) expect(v.volume).toBe(1);

    pressMore('Volume');
    const panel = screen.getByRole('tabpanel', { name: 'Show' });
    expect(within(panel).getAllByRole('slider').map((s) => s.getAttribute('aria-label'))).toEqual([
      'Volume for Bob',
      'Volume for Carol',
    ]);

    fireEvent.change(within(panel).getByRole('slider', { name: 'Volume for Bob' }), { target: { value: '30' } });
    expect(volumesOf(container, bob)).toEqual([0.3]);
    expect(volumesOf(container, carol)).toEqual([1]);

    fireEvent.change(within(panel).getByRole('slider', { name: 'Volume for Carol' }), { target: { value: '50' } });
    expect(volumesOf(container, carol)).toEqual([0.5]);
    expect(volumesOf(container, bob)).toEqual([0.3]);
  });

  it('reaches the one tile of a person while a screen is presented, and leaves the screen’s own sound alone', () => {
    const { container } = render(<CallStage {...props} remoteScreenStream={shared} />);
    pressMore('Volume');
    fireEvent.change(screen.getByRole('slider', { name: 'Volume for Bob' }), { target: { value: '30' } });
    expect(volumesOf(container, bob)).toEqual([0.3]);
    expect(volumesOf(container, shared)).toEqual([1]);
  });

  it('keeps a level while the panel is hidden, and says so on the More key and on the row', () => {
    const { container } = render(<CallStage {...props} />);
    expect(moreKey()).toHaveAccessibleName('More');
    expect(within(moreKey()).queryByTestId('badge')).toBeNull();
    pressMore('Volume');
    fireEvent.change(screen.getByRole('slider', { name: 'Volume for Bob' }), { target: { value: '30' } });

    pressMore('Volume');
    expect(screen.queryByRole('slider')).toBeNull();
    expect(volumesOf(container, bob)).toEqual([0.3]);

    const marked = screen.getByRole('button', { name: 'More, someone is turned down' });
    // A dot: a count would read as something that waits.
    expect(within(marked).getByTestId('badge')).toBeEmptyDOMElement();
    expect(moreRow('Volume')).toHaveAccessibleDescription('Someone is turned down');
    pressMore('Volume');
    expect((screen.getByRole('slider', { name: 'Volume for Bob' }) as HTMLInputElement).value).toBe('30');
  });

  it('draws an icon on the row, and ticks it while the panel is open', async () => {
    const { container } = render(<CallStage {...props} />);
    expect(moreRow('Volume').querySelector('svg path')).not.toBeNull();
    expect(moreRow('Volume')).toHaveAttribute('aria-checked', 'false');
    pressMore('Volume');
    expect(moreRow('Volume')).toHaveAttribute('aria-checked', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('is a tool of the Show tab, and closing the tab hides it as its row does', () => {
    render(<CallStage {...props} />);
    pressMore('Volume');
    expect(screen.getByRole('radio', { name: 'Volume' })).toBeChecked();
    expect(screen.getByRole('tabpanel', { name: 'Show' })).toContainElement(screen.getByRole('slider', { name: 'Volume for Bob' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(moreRow('Volume')).toHaveAttribute('aria-checked', 'false');
  });

  it('listens in one audio context each time it is on screen, and closes it when it goes', () => {
    FakeAudioContext.made = [];
    vi.stubGlobal('AudioContext', FakeAudioContext);
    try {
      render(<CallStage {...props} />);
      for (const times of [1, 2]) {
        pressMore('Volume');
        expect(FakeAudioContext.made).toHaveLength(times);
        fireEvent.click(screen.getByRole('radio', { name: 'Prompter' }));
        expect(FakeAudioContext.made.at(-1)!.close).toHaveBeenCalledTimes(1);
      }
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it('is offered to a producer, and not to a present-only device, which plays nobody', () => {
    render(<CallStage {...props} role="producer" />);
    expect(moreRow('Volume')).toBeInTheDocument();
    cleanup();

    render(<CallStage {...props} companion />);
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
  });

  it('meters the people it lists from their own streams', () => {
    FakeAudioContext.made = [];
    vi.stubGlobal('AudioContext', FakeAudioContext);
    try {
      render(<CallStage {...props} />);
      pressMore('Volume');
      expect(FakeAudioContext.made[0]!.sources.map((s) => s.stream)).toEqual([bob, carol]);
      expect(screen.getByRole('meter', { name: 'What Bob sends' })).toBeInTheDocument();
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  // The tiles only get another size and place: a level set before it stays.
  it('keeps a level when somebody starts to share a screen', () => {
    const { container, rerender } = render(<CallStage {...props} />);
    pressMore('Volume');
    fireEvent.change(screen.getByRole('slider', { name: 'Volume for Bob' }), { target: { value: '30' } });
    rerender(<CallStage {...props} remoteScreenStream={shared} />);
    expect(volumesOf(container, bob)).toEqual([0.3]);
    expect(volumesOf(container, shared)).toEqual([1]);
  });

  it('silences a person at 0 and leaves the fader there', () => {
    const { container } = render(<CallStage {...props} />);
    pressMore('Volume');
    fireEvent.change(screen.getByRole('slider', { name: 'Volume for Bob' }), { target: { value: '0' } });
    fireEvent.change(screen.getByRole('slider', { name: 'Volume for Carol' }), { target: { value: '0' } });
    expect(volumesOf(container, bob)).toEqual([0]);
    expect(volumesOf(container, carol)).toEqual([0]);
    expect((screen.getByRole('slider', { name: 'Volume for Bob' }) as HTMLInputElement).value).toBe('0');
  });

  it('drops the dot once the fader is back at full, and for a person who has left', () => {
    const { rerender } = render(<CallStage {...props} />);
    pressMore('Volume');
    fireEvent.change(screen.getByRole('slider', { name: 'Volume for Bob' }), { target: { value: '30' } });
    fireEvent.change(screen.getByRole('slider', { name: 'Volume for Bob' }), { target: { value: '100' } });
    pressMore('Volume');
    expect(within(screen.getByRole('button', { name: 'More' })).queryByTestId('badge')).toBeNull();

    pressMore('Volume');
    fireEvent.change(screen.getByRole('slider', { name: 'Volume for Carol' }), { target: { value: '30' } });
    pressMore('Volume');
    expect(screen.getByRole('button', { name: 'More, someone is turned down' })).toBeInTheDocument();
    rerender(<CallStage {...props} remotePeers={props.remotePeers.filter((p) => p.peerId !== 'p-carol')} />);
    expect(within(screen.getByRole('button', { name: 'More' })).queryByTestId('badge')).toBeNull();
  });
});

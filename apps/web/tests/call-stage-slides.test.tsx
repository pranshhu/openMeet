import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { PresentedSlides } from '@/lib/slides';
import { CallStage } from '@/components/CallStage';
import { axe } from './helpers/axe';
import { notice, notices } from './helpers/notices';

const props = {
  role: 'guest' as const,
  phase: 'in-call' as const,
  localStream: null,
  remoteStream: null,
  remotePeers: [],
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


const deck = {
  count: 3,
  index: 0,
  show: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn(),
  stream: Object.assign(new EventTarget(), { id: 'stream-deck' }) as unknown as MediaStream,
} satisfies PresentedSlides;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const openPresentMenu = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Share options' }));
  return screen.getByRole('menu', { name: 'Present options' });
};

describe('CallStage: slides', () => {
  it('offers Present slides (PDF or pictures) in the Share menu and hands the chosen files over as a list', () => {
    const onToggleScreen = vi.fn();
    render(<CallStage {...props} onToggleScreen={onToggleScreen} />);
    const menu = openPresentMenu();
    const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;
    // Inside the press, or the browser opens no file window.
    const opened = vi.spyOn(input, 'click');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Present slides (PDF or pictures)' }));
    expect(opened).toHaveBeenCalledTimes(1);
    expect(onToggleScreen).not.toHaveBeenCalled();
    expect(input.accept).toBe('image/*,application/pdf,.pdf');
    expect(input.multiple).toBe(true);

    const a = new File(['a'], 'a.png', { type: 'image/png' });
    const b = new File(['b'], 'b.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [a, b] } });

    expect(onToggleScreen).toHaveBeenCalledTimes(1);
    expect(onToggleScreen).toHaveBeenCalledWith([a, b]);
    expect(screen.queryByRole('menu', { name: 'Present options' })).toBeNull();
  });

  it('gives every item of the Share menu a 48 px minimum height on a phone', () => {
    render(<CallStage {...props} screenShareSupported={false} onToggleScreen={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share, present a photo, video or your rear camera' }));
    const items = within(screen.getByRole('menu', { name: 'Present options' })).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Present slides (PDF or pictures)', 'A photo or video', 'Rear camera']);
    expect(items.filter((item) => !item.className.split(' ').includes('min-h-12'))).toEqual([]);
  });

  it('does nothing when no file was chosen', () => {
    const onToggleScreen = vi.fn();
    render(<CallStage {...props} onToggleScreen={onToggleScreen} />);
    openPresentMenu();
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!, { target: { files: [] } });
    expect(onToggleScreen).not.toHaveBeenCalled();
    expect(screen.getByRole('menu', { name: 'Present options' })).toBeInTheDocument();
  });

  it('keeps A photo or video as it was', () => {
    const onToggleScreen = vi.fn();
    render(<CallStage {...props} onToggleScreen={onToggleScreen} />);
    const menu = openPresentMenu();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]:not([multiple])')!;
    const opened = vi.spyOn(input, 'click');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'A photo or video' }));
    expect(opened).toHaveBeenCalledTimes(1);
    expect(input.accept).toBe('image/*,video/*');
    const photo = new File(['p'], 'p.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [photo] } });
    expect(onToggleScreen).toHaveBeenCalledWith(photo);
  });

  it('shows the Previous and Next row while a deck is presented, and only then', () => {
    const { rerender } = render(<CallStage {...props} />);
    expect(screen.queryByRole('group', { name: 'Slides' })).toBeNull();

    rerender(<CallStage {...props} screenSharing slides={deck} />);
    const row = screen.getByRole('group', { name: 'Slides' });
    expect(within(row).getByRole('button', { name: 'Next' })).toBeInTheDocument();
    expect(within(row).getByText('Slide 1 of 3')).toBeInTheDocument();

    rerender(<CallStage {...props} slides={null} />);
    expect(screen.queryByRole('group', { name: 'Slides' })).toBeNull();
  });

  it('starts a second deck from its own first slide', () => {
    const second = { ...deck, count: 5, stream: Object.assign(new EventTarget(), { id: 'stream-deck-2' }) as unknown as MediaStream };
    const { rerender } = render(<CallStage {...props} screenSharing slides={deck} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Slide 2 of 3')).toBeInTheDocument();

    rerender(<CallStage {...props} screenSharing slides={second} />);
    expect(screen.getByText('Slide 1 of 5')).toBeInTheDocument();
  });

  it('leaves the arrow keys alone while the chat sheet of a phone covers the slides', () => {
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    try {
      render(<CallStage {...props} screenSharing slides={deck} />);
      fireEvent.click(screen.getByLabelText('Chat'));
      const sheet = screen.getByRole('dialog', { name: 'Chat' });
      fireEvent.keyDown(within(sheet).getByRole('button', { name: 'Close' }), { key: 'ArrowRight' });
      fireEvent.keyDown(window, { key: 'PageDown' });
      expect(deck.show).not.toHaveBeenCalled();
      fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
      fireEvent.keyDown(window, { key: 'PageDown' });
      expect(screen.getByText('Slide 2 of 3')).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says why the files cannot be presented, and shows nothing when they can', async () => {
    const onToggleScreen = vi
      .fn()
      .mockResolvedValueOnce('It couldn’t be opened.')
      .mockResolvedValueOnce('Pick one PDF, or one or more pictures.')
      .mockResolvedValueOnce(null);
    const { container } = render(<CallStage {...props} onToggleScreen={onToggleScreen} />);
    const choose = () => {
      openPresentMenu();
      fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!, { target: { files: [new File(['x'], 'deck.pdf', { type: 'application/pdf' })] } });
    };

    choose();
    await waitFor(() => expect(notice('warn')).toHaveTextContent('Can’t present this PDFIt couldn’t be opened.'));
    expect(await axe(container)).toHaveNoViolations();

    choose();
    await waitFor(() => expect(notice('warn')).toHaveTextContent('Can’t present thisPick one PDF, or one or more pictures.'));

    choose();
    await waitFor(() => expect(notices('warn')).toEqual([]));
    expect(onToggleScreen).toHaveBeenCalledTimes(3);
  });
});

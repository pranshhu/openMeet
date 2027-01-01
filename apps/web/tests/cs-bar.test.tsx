import { useLayoutEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { CallStage } from '@/components/CallStage';
import { recordMicSample } from '@/lib/mic-test';
import type { PresentedSlides } from '@/lib/slides';
import { baseProps, doneProps, moreKey, moreRow, pressMore } from './helpers/call-stage';
import { spoken } from './helpers/announce';
import { axe } from './helpers/axe';

vi.mock('@/lib/mic-test', async (original) => ({
  ...(await original<typeof import('@/lib/mic-test')>()),
  recordMicSample: vi.fn(() => new Promise<Blob>(() => {})),
}));

// The host can't tell who is actually being captured until it's too
// late (playback). This label is that warning, shown before Record is pressed.
describe('CallStage recording-capability labels', () => {
  it('gives a guest neither the Marker key, which is in More, nor "End & save recording" during recording', () => {
    render(<CallStage {...baseProps} role="guest" phase="recording" />);
    expect(screen.queryByRole('button', { name: /^Marker/ })).toBeNull();
    expect(moreRow('Mark this moment')).toBeInTheDocument();
    expect(screen.queryByLabelText('End & save recording')).toBeNull();
  });

  it('gives the host Marker, which counts, and End & save, which ends the take once, and no Pause', async () => {
    const onMark = vi.fn();
    const onEnd = vi.fn();
    const props = { ...baseProps, role: 'host' as const, phase: 'recording' as const, onMark, onEnd };
    const { container, rerender } = render(<CallStage {...props} />);
    expect(screen.getByRole('button', { name: 'Marker, mark this moment (M)' })).toHaveTextContent(/^Marker$/);
    fireEvent.click(screen.getByRole('button', { name: 'Marker, mark this moment (M)' }));
    expect(onMark.mock.calls).toEqual([['']]);
    rerender(<CallStage {...props} markerCount={1} />);
    expect(screen.getByRole('button', { name: 'Marker, mark this moment (M) — 1 so far' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'End & save recording' }));
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /pause/i })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  // Record was a red circle beside the red Leave button, and both Record and
  // End & save were the same unlabeled disc, so neither said what it did.
  it('labels Record and Leave in words, and only their icons are red', () => {
    render(<CallStage {...baseProps} role="host" phase="in-call" />);
    const record = screen.getByRole('button', { name: 'Start recording' });
    const leave = screen.getByRole('button', { name: 'Leave call' });
    expect(record).toHaveTextContent('Record');
    expect(leave).toHaveTextContent('Leave');
    for (const key of [record, leave]) expect(key.className).not.toMatch(/rec/);
    expect(record.querySelector('svg')).toHaveClass('text-rec-fill');
    expect(leave.querySelector('svg')).toHaveClass('text-rec');
  });

  it('shows End & save in words with the stop icon, not the record dot', () => {
    render(<CallStage {...baseProps} role="host" phase="recording" />);
    const end = screen.getByRole('button', { name: 'End & save recording' });
    expect(end).toHaveTextContent('End & save');
    expect(end.querySelector('svg path')).not.toBeNull();
    expect(end.querySelector('rect, circle')).toBeNull();
  });

  it.each([
    ['in-call', 'Start recording', 'Record'],
    ['recording', 'End & save recording', 'End & save'],
  ] as const)('%s: "%s" keeps its word in both sizes, and the size follows the room its keys have', async (phase, name, word) => {
    const { container } = render(<CallStage {...baseProps} role="host" phase={phase} />);
    const pill = screen.getByRole('button', { name });
    const shown = within(pill).getByText(word);
    expect(shown.className).not.toMatch(/hidden|sr-only/);
    expect(pill.closest('.sm\\:\\@container')).toContainElement(screen.getByRole('button', { name: 'More' }));
    expect(pill.className).toMatch(/ sm:text-xs .*@\[\w+\]:text-base/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("gives the guest's recovery button the words its banner tells them to press", () => {
    render(
      <CallStage
        {...baseProps}
        role="guest"
        phase="recording"
        recordingError="The connection to the room ended. Press Stop and save my recording to keep this recording."
        recordingReason="disconnected"
      />
    );
    const stop = screen.getByRole('button', { name: 'Stop and save my recording' });
    expect(stop).toHaveTextContent('Stop and save');
    expect(stop.querySelector('svg path')).not.toBeNull();
  });

  // Whatever the sentence says: a guest whose host is gone reads "To stop recording, press Leave."
  it.each([
    ['disconnected', true],
    ['removed', true],
    ['host-gone', false],
    ['disk-full', false],
    ['failed', false],
    [null, false],
  ] as const)('gives a recording guest Stop and save for %s: %s', (recordingReason, offered) => {
    const onEnd = vi.fn();
    render(
      <CallStage
        {...baseProps}
        role="guest"
        phase="recording"
        recordingError={offered ? 'Something happened.' : 'Press Stop and save my recording.'}
        recordingReason={recordingReason}
        onEnd={onEnd}
      />
    );
    const stop = screen.queryByRole('button', { name: 'Stop and save my recording' });
    expect(stop !== null).toBe(offered);
    if (stop) fireEvent.click(stop);
    expect(onEnd).toHaveBeenCalledTimes(offered ? 1 : 0);
  });

  it('without getDisplayMedia the Present control offers photo/video and rear camera options', () => {
    const onToggleScreen = vi.fn();
    render(<CallStage {...baseProps} screenShareSupported={false} onToggleScreen={onToggleScreen} />);

    // The Share key is enabled (not disabled with phones can't present message),
    // and says what a phone can actually present.
    const presentBtn = screen.getByRole('button', { name: /^Share/ });
    expect(presentBtn).not.toHaveAttribute('aria-disabled');
    expect(presentBtn).toHaveAttribute('aria-haspopup', 'menu');
    expect(presentBtn).toHaveAttribute('aria-expanded', 'false');
    expect(presentBtn).toHaveAccessibleName('Share, present a photo, video or your rear camera');
    expect(screen.queryByText('A photo or video')).toBeNull();
    expect(screen.queryByText('Rear camera')).toBeNull();

    // Clicking opens menu
    fireEvent.click(presentBtn);
    expect(screen.getByText('A photo or video')).toBeInTheDocument();
    expect(screen.getByText('Rear camera')).toBeInTheDocument();
    // A phone's browser shares no screen.
    expect(screen.queryByText('Share your screen')).toBeNull();

    const fileInput = document.querySelector('input[type="file"][accept*="image/"][accept*="video/"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();

    // Selecting a file triggers onToggleScreen with the file
    const file = new File(['test'], 'photo.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    expect(onToggleScreen).toHaveBeenCalledWith(file);

    // Clean up and test clicking Rear camera option
    cleanup();
    const onToggleScreen2 = vi.fn();
    render(<CallStage {...baseProps} screenShareSupported={false} onToggleScreen={onToggleScreen2} />);
    const presentBtn2 = screen.getByRole('button', { name: /^Share/ });
    fireEvent.click(presentBtn2);
    const rearBtn = screen.getByText('Rear camera');
    fireEvent.click(rearBtn);
    expect(onToggleScreen2).toHaveBeenCalledWith('rear-camera');
  });

  it('with getDisplayMedia present, Present control toggles directly with no menu', () => {
    const onToggleScreen = vi.fn();
    render(<CallStage {...baseProps} screenShareSupported={true} onToggleScreen={onToggleScreen} />);

    const presentBtn = screen.getByLabelText('Share, present your screen');
    fireEvent.click(presentBtn);
    expect(onToggleScreen).toHaveBeenCalled();
    expect(screen.queryByText('A photo or video')).toBeNull();
    expect(screen.queryByText('Rear camera')).toBeNull();
  });

  it('with getDisplayMedia, the arrow beside Present offers a photo or video and no rear camera', () => {
    const onToggleScreen = vi.fn();
    render(<CallStage {...baseProps} onToggleScreen={onToggleScreen} />);
    const arrow = screen.getByRole('button', { name: 'Share options' });
    expect(arrow).toHaveAttribute('aria-haspopup', 'menu');
    expect(arrow).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('A photo or video')).toBeNull();

    fireEvent.click(arrow);
    expect(arrow).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu', { name: 'Present options' })).toBeInTheDocument();
    expect(screen.getByText('A photo or video')).toBeInTheDocument();
    expect(screen.queryByText('Rear camera')).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Share your screen' })).toBeInTheDocument();
    // Opening the menu presents nothing by itself.
    expect(onToggleScreen).not.toHaveBeenCalled();

    const fileInput = document.querySelector('input[type="file"][accept*="image/"][accept*="video/"]') as HTMLInputElement;
    const file = new File(['test'], 'clip.mp4', { type: 'video/mp4' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    expect(onToggleScreen).toHaveBeenCalledTimes(1);
    expect(onToggleScreen).toHaveBeenCalledWith(file);
    expect(screen.queryByText('A photo or video')).toBeNull();
  });

  it('presenting the screen from the button closes the photo or video menu', () => {
    const onToggleScreen = vi.fn();
    render(<CallStage {...baseProps} onToggleScreen={onToggleScreen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share options' }));
    fireEvent.click(screen.getByRole('button', { name: 'Share, present your screen' }));
    expect(onToggleScreen).toHaveBeenCalledWith();
    expect(screen.queryByText('A photo or video')).toBeNull();
  });

  // Kept in place while presenting, so the bar does not move under the pointer.
  it('switches the arrow off and hides its menu while presenting, and has no arrow where the button opens the menu', () => {
    const { rerender } = render(<CallStage {...baseProps} />);
    const arrow = screen.getByRole('button', { name: 'Share options' });
    expect(arrow).toBeEnabled();
    fireEvent.click(arrow);
    expect(screen.getByText('A photo or video')).toBeInTheDocument();

    rerender(<CallStage {...baseProps} screenSharing />);
    expect(screen.getByRole('button', { name: 'Stop options' })).toBeDisabled();
    expect(screen.queryByText('A photo or video')).toBeNull();

    rerender(<CallStage {...baseProps} screenShareSupported={false} />);
    expect(screen.queryByRole('button', { name: /^(Share|Stop) options$/ })).toBeNull();
  });

  it('draws the present arrow attached to its key with its menu above the control', () => {
    const { rerender } = render(<CallStage {...baseProps} />);
    const arrow = screen.getByRole('button', { name: 'Share options' });
    expect(arrow.className).toMatch(/h-12 w-11/);
    expect(arrow).toHaveClass('sm:h-16', 'sm:w-6');
    expect(arrow.parentElement).toHaveClass('rounded-full', 'bg-control', 'sm:gap-px');

    fireEvent.click(arrow);
    const menu = screen.getByRole('menu', { name: 'Present options' });
    expect(menu.className).toMatch(/bottom-full/);
    expect(menu.className).toMatch(/left-1\/2 -translate-x-1\/2/);
    // On a phone it is centred on the bar, or it would leave a 360 px screen.
    expect(menu.parentElement).toHaveClass('max-sm:static');

    rerender(<CallStage {...baseProps} screenShareSupported={false} />);
    expect(
      screen.getByRole('button', { name: 'Share, present a photo, video or your rear camera' }).parentElement?.className
    ).not.toMatch(/rounded-full/);
  });

  it('leaves a menu 7rem of height in a very low window, such as a laptop at 400% zoom', () => {
    render(<CallStage {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share options' }));
    expect(screen.getByRole('menu', { name: 'Present options' })).toHaveClass(
      'max-h-[min(28rem,60dvh,max(7rem,100dvh-11rem))]'
    );
  });

  it('draws an open menu over Leave, also where the box of the keys stacks on its own', () => {
    render(<CallStage {...baseProps} />);
    const box = screen.getByRole('button', { name: 'Share options' }).closest('.sm\\:\\@container');
    expect(box).toHaveClass('sm:z-1');
    expect(box).not.toContainElement(screen.getByRole('button', { name: 'Leave call' }));
  });

  it('closes the photo or video menu on Escape and hands focus back to its arrow', () => {
    render(<CallStage {...baseProps} />);
    const arrow = screen.getByRole('button', { name: 'Share options' });
    fireEvent.click(arrow);
    screen.getByRole('menuitem', { name: 'A photo or video' }).focus();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText('A photo or video')).toBeNull();
    expect(document.activeElement).toBe(arrow);
  });

  // Sharing disables the chevron, and a disabled button that has focus drops the keyboard's place.
  it('shares the screen from its row and leaves focus on the Share key, also once it shares', async () => {
    const onToggleScreen = vi.fn();
    const { container, rerender } = render(<CallStage {...baseProps} onToggleScreen={onToggleScreen} />);
    const arrow = screen.getByRole('button', { name: 'Share options' });
    arrow.focus();
    fireEvent.click(arrow);
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Share your screen' }));
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(document.activeElement!);
    expect(onToggleScreen).toHaveBeenCalledTimes(1);
    expect(onToggleScreen).toHaveBeenCalledWith();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Share, present your screen' }));

    rerender(<CallStage {...baseProps} onToggleScreen={onToggleScreen} screenSharing />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stop, stop sharing' }));
  });

  it('leaves focus on the Share key after files were chosen, and after the rear camera on a phone', () => {
    const { unmount } = render(<CallStage {...baseProps} />);
    for (const row of ['Present slides (PDF or pictures)', 'A photo or video']) {
      fireEvent.click(screen.getByRole('button', { name: 'Share options' }));
      const input = document.querySelector<HTMLInputElement>(
        `input[type="file"]${row.startsWith('Present') ? '[multiple]' : ':not([multiple])'}`
      )!;
      fireEvent.click(screen.getByRole('menuitem', { name: row }));
      fireEvent.change(input, { target: { files: [new File(['x'], 'x.png', { type: 'image/png' })] } });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Share, present your screen' }));
    }
    unmount();

    render(<CallStage {...baseProps} screenShareSupported={false} />);
    const key = screen.getByRole('button', { name: /^Share/ });
    fireEvent.click(key);
    expect(key).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rear camera' }));
    expect(document.activeElement).toBe(key);
  });

  // Two menus open at once sit on top of each other above the bar.
  it('closes the photo or video menu when the microphone, camera or record menu opens', () => {
    render(
      <CallStage
        {...baseProps}
        remotePeers={[{ peerId: 'g1', name: 'Bob', role: 'guest', stream: null }]}
        onSetPeerRecorded={vi.fn()}
      />
    );
    for (const other of ['Mic options', 'Camera options', 'Choose who is recorded']) {
      fireEvent.click(screen.getByRole('button', { name: 'Share options' }));
      expect(screen.getByText('A photo or video')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: other }));
      expect(screen.queryByText('A photo or video')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: other }));
    }
  });

  it('opening the photo or video menu closes the microphone, camera and record menus', () => {
    render(
      <CallStage
        {...baseProps}
        remotePeers={[{ peerId: 'g1', name: 'Bob', role: 'guest', stream: null }]}
        onSetPeerRecorded={vi.fn()}
      />
    );
    for (const other of ['Mic options', 'Camera options', 'Choose who is recorded']) {
      const arrow = screen.getByRole('button', { name: other });
      fireEvent.click(arrow);
      expect(arrow).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Share options' }));
      expect(arrow).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(screen.getByRole('button', { name: 'Share options' }));
    }
  });
});

describe('CallStage control bar from the keyboard', () => {
  const bar = () => screen.getByRole('toolbar', { name: 'Call controls' });
  const button = (name: string) => screen.getByRole('button', { name });

  it('is a toolbar named Call controls that holds the bar buttons and not the strips above them', async () => {
    const { container } = render(
      <CallStage {...baseProps} remoteStream={doneProps.remoteStream} remotePeers={doneProps.remotePeers} />
    );
    expect(within(bar()).getByRole('button', { name: 'Mic, turn off microphone' })).toBeInTheDocument();
    expect(within(bar()).getByRole('button', { name: 'Leave call' })).toBeInTheDocument();
    pressMore('Volume');
    expect(screen.getAllByRole('slider').length).toBeGreaterThan(0);
    expect(within(bar()).queryByRole('slider')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('moves over the bar buttons with the arrows in DOM order, and Home and End reach the ends', () => {
    render(<CallStage {...baseProps} />);
    button('Mic, turn off microphone').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('Mic options'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('Camera, turn off camera'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(button('Mic options'));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(button('Leave call'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('Mic, turn off microphone'));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(button('Mic, turn off microphone'));
  });

  // A person who speaks to their computer says the word they see (WCAG 2.5.3).
  it('names every key by the word on it, in both states, and Record alone keeps its name', async () => {
    const words = () =>
      within(bar())
        .getAllByRole('button')
        .filter((b) => b.textContent && !b.closest('[role="menu"]'))
        .map((b) => [b.querySelector('span:not([aria-hidden])')?.textContent, b.getAttribute('aria-label')] as const);
    const unnamed = () => words().filter(([word, name]) => !word || !name!.startsWith(word));
    const props = { ...doneProps, onMutePeer: vi.fn(), onSetHandRaised: vi.fn() };
    const { container, rerender } = render(<CallStage {...props} />);
    expect(words().map(([word]) => word)).toEqual(['Mic', 'Camera', 'Share', 'Chat', 'People', 'Record', 'More', 'Leave']);
    expect(unnamed()).toEqual([['Record', 'Start recording']]);

    fireEvent.click(button('Mic, turn off microphone'));
    fireEvent.click(button('Camera, turn off camera'));
    // One panel at a time: People takes the place of the take's.
    fireEvent.click(button('People'));
    expect(button('People')).toHaveAttribute('aria-expanded', 'true');
    rerender(<CallStage {...props} screenSharing messages={[{ from: 'guest', text: 'hi', ts: 1 }]} />);
    expect(words()).toEqual([
      ['Muted', 'Muted, turn on microphone'],
      ['Camera off', 'Camera off, turn on camera'],
      ['Stop', 'Stop, stop sharing'],
      ['Chat', 'Chat, 1 unread'],
      ['People', 'People'],
      ['Record', 'Start recording'],
      ['More', 'More'],
      ['Leave', 'Leave call'],
    ]);
    for (const name of ['Muted options', 'Camera off options', 'Stop options']) expect(button(name)).toBeInTheDocument();
    expect(within(button('Chat, 1 unread')).getByTestId('badge')).toHaveTextContent('1');
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...props} phase="recording" />);
    expect(unnamed()).toEqual([]);
    rerender(<CallStage {...props} phase="finalizing" />);
    expect(unnamed()).toEqual([]);
  });

  it('keeps Leave last and off while the take is saved, still in reach of the keyboard', () => {
    const onLeave = vi.fn();
    render(<CallStage {...baseProps} phase="finalizing" onLeave={onLeave} />);
    const leave = button('Leave call');
    expect(within(bar()).getAllByRole('button').at(-1)).toBe(leave);
    button('Mic, turn off microphone').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(leave);
    fireEvent.click(leave);
    leave.click();
    expect(onLeave).not.toHaveBeenCalled();
  });

  it.each([
    ['host', baseProps],
    ['guest', { ...baseProps, role: 'guest' as const, canRecord: false }],
  ])('says beside Leave why it is off while the take is saved, on the %s’s page, and only then', async (_, props) => {
    const { container, rerender } = render(<CallStage {...props} phase="recording" />);
    const leave = button('Leave call');
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(leave).not.toHaveAccessibleDescription(/saving/);

    rerender(<CallStage {...props} phase="finalizing" />);
    expect(button('Leave call')).toBe(leave);
    expect(leave).toHaveAccessibleDescription('Leave is available once saving finishes.');
    leave.focus();
    expect(leave).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent(/^Leave is available once saving finishes\.$/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows an open panel by the hover fill, never by the white of Stop', () => {
    render(<CallStage {...baseProps} />);
    fireEvent.click(button('Chat'));
    fireEvent.click(button('More'));
    for (const name of ['Chat', 'More']) {
      expect(button(name)).toHaveClass('bg-hover');
      expect(button(name)).not.toHaveClass('bg-fg');
    }
  });

  it('lets A through from a focused bar button, so it still turns the microphone off', () => {
    const onToggleMic = vi.fn();
    render(<CallStage {...baseProps} onToggleMic={onToggleMic} />);
    button('Chat').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'a' });
    expect(onToggleMic).toHaveBeenCalledWith(false);
    expect(button('Muted, turn on microphone')).toBeInTheDocument();
    expect(document.activeElement).toBe(button('Chat'));
  });

  it('leaves the arrows to the slides while a deck is shown', () => {
    const deck = {
      count: 3,
      index: 0,
      show: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      stream: Object.assign(new EventTarget(), { id: 'stream-deck' }) as unknown as MediaStream,
    } satisfies PresentedSlides;
    render(<CallStage {...baseProps} screenSharing localScreenStream={deck.stream} slides={deck} />);
    button('Mic, turn off microphone').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('Mic, turn off microphone'));
    expect(deck.show).toHaveBeenCalledWith(1);
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(button('Mic, turn off microphone'));
  });

  it('opens the Share menu from the keyboard on its first entry, and the arrows move through it', async () => {
    const { container } = render(<CallStage {...baseProps} />);
    const arrow = button('Share options');
    arrow.focus();
    fireEvent.click(arrow);
    const rows = within(screen.getByRole('menu', { name: 'Present options' })).getAllByRole('menuitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Share your screen',
      'Present slides (PDF or pictures)',
      'A photo or video',
    ]);
    expect(document.activeElement).toBe(rows[0]);
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rows[2]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement!, { key: 'p' });
    expect(document.activeElement).toBe(rows[1]);

    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(screen.queryByRole('menu', { name: 'Present options' })).toBeNull();
    expect(document.activeElement).toBe(arrow);
  });
});

describe('CallStage initial device state from stream', () => {
  it('initializes mic control as off when local stream audio track is disabled', () => {
    const disabledAudioTrack = { kind: 'audio', enabled: false } as MediaStreamTrack;
    const stream = Object.assign(new EventTarget(), {
      getAudioTracks: () => [disabledAudioTrack],
      getVideoTracks: () => [],
    }) as unknown as MediaStream;

    render(<CallStage {...baseProps} localStream={stream} />);

    const micBtn = screen.getByLabelText('Muted, turn on microphone');
    expect(micBtn).toBeInTheDocument();
    expect(screen.queryByLabelText('Mic, turn off microphone')).toBeNull();

    // Clicking turns it on with a single click
    fireEvent.click(micBtn);
    expect(baseProps.onToggleMic).toHaveBeenCalledWith(true);
    expect(screen.getByLabelText('Mic, turn off microphone')).toBeInTheDocument();
  });

  it('initializes cam control as off when local stream video track is disabled', () => {
    const disabledVideoTrack = { kind: 'video', enabled: false } as MediaStreamTrack;
    const stream = Object.assign(new EventTarget(), {
      getAudioTracks: () => [],
      getVideoTracks: () => [disabledVideoTrack],
    }) as unknown as MediaStream;

    render(<CallStage {...baseProps} localStream={stream} />);

    const camBtn = screen.getByLabelText('Camera off, turn on camera');
    expect(camBtn).toBeInTheDocument();
    expect(screen.queryByLabelText('Camera, turn off camera')).toBeNull();

    // Clicking turns it on with a single click
    fireEvent.click(camBtn);
    expect(baseProps.onToggleCam).toHaveBeenCalledWith(true);
    expect(screen.getByLabelText('Camera, turn off camera')).toBeInTheDocument();
  });

  // A producer joins with no tracks: the toggles showed red and did nothing,
  // and the media board opened empty with no mic to mix into.
  it('producer client has no mic or camera buttons and no media board', () => {
    render(<CallStage {...baseProps} role="producer" canRecord={false} />);
    expect(screen.queryByRole('button', { name: /turn (on|off) microphone/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /turn (on|off) camera/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^(mic|muted|camera|camera off) options$/i })).toBeNull();
    fireEvent.click(moreKey());
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Sounds' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave call' })).toBeInTheDocument();
  });

  it('gives a producer the ways to share under More, and no Share key', () => {
    const onToggleScreen = vi.fn();
    const producer = { ...baseProps, role: 'producer' as const, canRecord: false, onToggleScreen };
    const { rerender } = render(<CallStage {...producer} />);
    expect(screen.queryByRole('button', { name: /^Share/ })).toBeNull();
    // A press gives the key the focus, which fireEvent does not.
    moreKey().focus();
    fireEvent.click(moreKey());
    fireEvent.click(within(screen.getByRole('group', { name: 'Share' })).getByRole('menuitem', { name: 'Share your screen' }));
    // In the press itself: a browser opens its picker only then.
    expect(onToggleScreen).toHaveBeenCalledTimes(1);
    expect(moreKey()).toHaveFocus();

    fireEvent.click(moreKey());
    const input = document.querySelector<HTMLInputElement>('input[type="file"]:not([multiple])')!;
    fireEvent.click(screen.getByRole('menuitem', { name: 'A photo or video' }));
    // The browser's own file window is over the page now: the field has to be there when it closes.
    expect(input).toBeInTheDocument();
    const photo = new File(['x'], 'photo.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [photo] } });
    expect(onToggleScreen).toHaveBeenLastCalledWith(photo);

    rerender(<CallStage {...producer} screenSharing />);
    fireEvent.click(moreKey());
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stop sharing' }));
    expect(onToggleScreen).toHaveBeenLastCalledWith();
  });

  it('companion client has no mic or camera buttons but keeps present, chat, leave', () => {
    render(
      <CallStage
        {...baseProps}
        companion={true}
      />
    );

    expect(screen.queryByLabelText(/microphone/i)).toBeNull();
    expect(screen.queryByLabelText(/camera/i)).toBeNull();
    expect(screen.queryByLabelText(/^(mic|muted)/i)).toBeNull();
    expect(screen.getByLabelText('Share, present your screen')).toBeInTheDocument();
    expect(screen.getByLabelText(/chat/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/leave call/i)).toBeInTheDocument();
  });
});

describe('CallStage after a take', () => {
  // It used to only reset the take and drop the host back on the call, not
  // recording, while its label said otherwise.
  it('really records when Record another take is pressed', () => {
    const onNewTake = vi.fn();
    const onRecord = vi.fn();
    render(<CallStage {...doneProps} onNewTake={onNewTake} onRecord={onRecord} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record another take' }));
    expect(onNewTake).toHaveBeenCalledTimes(1);
    expect(onRecord).toHaveBeenCalledTimes(1);
    expect(onNewTake.mock.invocationCallOrder[0]!).toBeLessThan(onRecord.mock.invocationCallOrder[0]!);
  });

  it('keeps a Record button in the bar between takes', () => {
    const onNewTake = vi.fn();
    const onRecord = vi.fn();
    render(<CallStage {...doneProps} onNewTake={onNewTake} onRecord={onRecord} />);
    const record = screen.getByRole('button', { name: 'Start recording' });
    expect(record).toHaveTextContent('Record');
    fireEvent.click(record);
    expect(onNewTake).toHaveBeenCalledTimes(1);
    expect(onRecord).toHaveBeenCalledTimes(1);
  });

  describe('in the first second after a save', () => {
    const record = () => screen.getByRole('button', { name: 'Start recording' });
    const spies = () => ({ onNewTake: vi.fn(), onRecord: vi.fn() });
    const advance = (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms);
      });

    beforeEach(() => {
      vi.useFakeTimers();
      return () => {
        vi.useRealTimers();
      };
    });

    it.each(['recording', 'finalizing'] as const)('keeps Record off after %s, then on, also when the bar is drawn again', (phase) => {
      const calls = spies();
      const { rerender } = render(<CallStage {...doneProps} {...calls} phase={phase} />);
      rerender(<CallStage {...doneProps} {...calls} />);
      expect(record()).toHaveAttribute('aria-disabled', 'true');
      expect(record()).toBeEnabled();
      fireEvent.click(record());
      record().click();

      advance(500);
      rerender(<CallStage {...doneProps} {...calls} markerCount={3} />);
      advance(499);
      record().click();
      expect(calls.onNewTake).not.toHaveBeenCalled();
      expect(calls.onRecord).not.toHaveBeenCalled();

      advance(1);
      expect(record()).not.toHaveAttribute('aria-disabled');
      fireEvent.click(record());
      expect(calls.onNewTake).toHaveBeenCalledTimes(1);
      expect(calls.onRecord).toHaveBeenCalledTimes(1);
    });

    it('draws Record off from its first frame', () => {
      const seen: (string | null | undefined)[] = [];
      // Read before React runs the effects that follow a frame.
      const Probe = ({ phase }: { phase: string }) => {
        useLayoutEffect(() => {
          seen.push(screen.queryByRole('button', { name: 'Start recording' })?.getAttribute('aria-disabled'));
        }, [phase]);
        return null;
      };
      const draw = (phase: 'finalizing' | 'done') => (
        <>
          <CallStage {...doneProps} phase={phase} />
          <Probe phase={phase} />
        </>
      );
      const { rerender } = render(draw('finalizing'));
      rerender(draw('done'));
      expect(seen).toEqual([undefined, 'true']);
    });

    it('leaves the choice of who is recorded on', () => {
      const props = { ...doneProps, remotePeers: [{ peerId: 'p-bob', name: 'Bob', role: 'guest' as const, stream: null }], onSetPeerRecorded: vi.fn() };
      const { rerender } = render(<CallStage {...props} phase="finalizing" />);
      rerender(<CallStage {...props} />);
      expect(record()).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('button', { name: 'Choose who is recorded' })).not.toHaveAttribute('aria-disabled');
    });

    it('has Record on at once for a page that opens on a saved take', () => {
      render(<CallStage {...doneProps} />);
      expect(record()).not.toHaveAttribute('aria-disabled');
    });

    it('leaves no timer behind when the call goes in that second', () => {
      const { rerender, unmount } = render(<CallStage {...doneProps} phase="finalizing" />);
      rerender(<CallStage {...doneProps} />);
      // jsdom tells of a focus that moved in a timer of its own.
      act(() => void vi.advanceTimersByTime(0));
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('while the take is saved', () => {
    const host = { ...doneProps, summary: null, markerCount: 2 };
    const end = () => screen.getByRole('button', { name: 'End & save recording' });
    const saving = () => screen.getByRole('button', { name: 'Saving…' });

    it('keeps Marker and End & save in their places, off, and the focus on the pill', async () => {
      const onEnd = vi.fn();
      const onMark = vi.fn();
      const props = { ...host, onEnd, onMark };
      const { container, rerender } = render(<CallStage {...props} phase="recording" />);
      const pill = end();
      const marker = screen.getByRole('button', { name: 'Marker, mark this moment (M) — 2 so far' });
      pill.focus();
      rerender(<CallStage {...props} phase="finalizing" />);

      expect(saving()).toBe(pill);
      expect(pill).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Marker, mark this moment (M) — 2 so far' })).toBe(marker);
      for (const key of [pill, marker]) {
        expect(key).toHaveAttribute('aria-disabled', 'true');
        expect(key).toBeEnabled();
        fireEvent.click(key);
        key.click();
      }
      fireEvent.keyDown(document.body, { key: 's', keyCode: 83, altKey: true });
      fireEvent.keyDown(document.body, { key: 'm' });
      expect(onEnd).not.toHaveBeenCalled();
      expect(onMark).not.toHaveBeenCalled();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('turns a ring in place of the stop icon, and keeps the room of the old words', () => {
      const { rerender } = render(<CallStage {...host} phase="recording" />);
      rerender(<CallStage {...host} phase="finalizing" />);
      const old = within(saving()).getByText('End & save');
      expect(old).toHaveAttribute('aria-hidden', 'true');
      expect(old).toHaveClass('invisible', 'col-start-2', 'row-start-1');
      expect(within(saving()).getByText('Saving…')).toHaveClass('col-start-2', 'row-start-1');
      expect(saving().querySelector('svg')).toBeNull();
      const ring = saving().querySelector('.animate-spin')!;
      expect(ring).toHaveClass('motion-reduce:animate-none');
      expect(ring).toHaveAttribute('aria-hidden', 'true');
    });

    it('gives a guest neither key', () => {
      render(<CallStage {...host} role="guest" canRecord={false} companion phase="finalizing" />);
      expect(screen.queryByRole('button', { name: /^Marker|Saving|End & save/ })).toBeNull();
    });

    it.each([
      ['the pill', () => end()],
      ['Marker', () => screen.getByRole('button', { name: /^Marker/ })],
    ])('hands the focus from %s to Record, which is off for that second', (_what, key) => {
      const { rerender } = render(<CallStage {...host} phase="recording" />);
      key().focus();
      rerender(<CallStage {...host} phase="finalizing" />);
      rerender(<CallStage {...host} phase="done" />);
      const record = screen.getByRole('button', { name: 'Start recording' });
      expect(record).toHaveFocus();
      expect(record).toHaveAttribute('aria-disabled', 'true');
    });

    it('hands it to Chat where there is no Record', () => {
      const { rerender } = render(<CallStage {...host} canRecord={false} phase="finalizing" />);
      saving().focus();
      rerender(<CallStage {...host} canRecord={false} phase="done" />);
      expect(screen.getByRole('button', { name: 'Chat' })).toHaveFocus();
    });

    it('moves nothing when the focus was somewhere else', () => {
      const { rerender } = render(<CallStage {...host} phase="recording" />);
      moreKey().focus();
      rerender(<CallStage {...host} phase="finalizing" />);
      expect(moreKey()).toHaveFocus();
      rerender(<CallStage {...host} phase="done" />);
      expect(moreKey()).toHaveFocus();
      act(() => moreKey().blur());
      rerender(<CallStage {...host} phase="recording" />);
      rerender(<CallStage {...host} phase="finalizing" />);
      rerender(<CallStage {...host} phase="done" />);
      expect(document.body).toHaveFocus();
    });
  });

  describe('the focus as a take starts', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const count = () => ({ countdownEndsAt: Date.now() + 3000, onCancelCountdown: vi.fn() });
    const record = () => screen.getByRole('button', { name: 'Start recording' });
    const marker = () => screen.getByRole('button', { name: /^Marker/ });
    const stage = () => screen.getByTestId('stage-main');

    it('goes from Record to Marker, never to End & save', () => {
      const { rerender } = render(<CallStage {...baseProps} />);
      record().focus();
      rerender(<CallStage {...baseProps} {...count()} />);
      expect(record()).toHaveFocus();
      rerender(<CallStage {...baseProps} countdownEndsAt={null} />);
      rerender(<CallStage {...baseProps} phase="recording" roomRecording />);
      expect(marker()).toHaveFocus();
    });

    it('goes from Cancel to Record as the count ends by itself, and on to Marker', () => {
      const props = { ...baseProps, ...count() };
      const { rerender } = render(<CallStage {...props} />);
      screen.getByRole('button', { name: 'Cancel' }).focus();
      act(() => void vi.advanceTimersByTime(3000));
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(record()).toHaveFocus();
      rerender(<CallStage {...baseProps} phase="recording" roomRecording />);
      expect(marker()).toHaveFocus();
    });

    it('goes from Cancel to Marker when the count and Record go at once', () => {
      const { rerender } = render(<CallStage {...baseProps} {...count()} />);
      screen.getByRole('button', { name: 'Cancel' }).focus();
      rerender(<CallStage {...baseProps} phase="recording" roomRecording />);
      expect(marker()).toHaveFocus();
    });

    it('goes from the count to the stage for a guest, who has neither key', () => {
      const guest = { ...baseProps, role: 'guest' as const, canRecord: false };
      const { rerender } = render(<CallStage {...guest} {...count()} />);
      // A browser lets the keyboard into a box that scrolls; jsdom does not.
      const box = within(stage()).getByRole('alert');
      box.tabIndex = 0;
      box.focus();
      expect(box).toHaveFocus();
      rerender(<CallStage {...guest} phase="recording" roomRecording />);
      expect(stage()).toHaveFocus();
    });

    it('stays where it is anywhere else', () => {
      const { rerender } = render(<CallStage {...baseProps} />);
      moreKey().focus();
      rerender(<CallStage {...baseProps} {...count()} />);
      rerender(<CallStage {...baseProps} phase="recording" roomRecording />);
      expect(moreKey()).toHaveFocus();
    });
  });

  it('takes the focus as it opens, when what had it went with the page before, and from nothing that has it', () => {
    const { unmount } = render(<CallStage {...baseProps} />);
    expect(screen.getByTestId('stage-main')).toHaveFocus();
    unmount();
    render(<button type="button">Elsewhere</button>);
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    render(<CallStage {...baseProps} />);
    expect(elsewhere).toHaveFocus();
  });

  // A take needs no guest, so nobody left to record is no reason to stop.
  it('records another take when everyone else has left', () => {
    const onNewTake = vi.fn();
    const onRecord = vi.fn();
    render(
      <CallStage {...doneProps} remoteStream={null} remotePeers={[]} onNewTake={onNewTake} onRecord={onRecord} />
    );
    expect(screen.getByRole('button', { name: 'Invite' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Record another take' }));
    expect(onNewTake).toHaveBeenCalledTimes(1);
    expect(onRecord).toHaveBeenCalledTimes(1);
    expect(onNewTake.mock.invocationCallOrder[0]!).toBeLessThan(onRecord.mock.invocationCallOrder[0]!);
  });

  // A reconnect lists the guest again before their camera is back.
  it('keeps Record and Record another take while a person who can be on camera is listed', () => {
    render(<CallStage {...doneProps} remoteStream={null} remotePeers={[{ peerId: 'p-bob', name: 'Bob', stream: null }]} />);
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record another take' })).toBeInTheDocument();
  });
});

describe('CallStage: who is recorded', () => {
  const carol = { peerId: 'p-carol', name: 'Carol', stream: null, role: 'guest' as const };
  const dan = { peerId: 'p-dan', name: 'Dan', stream: null, role: 'guest' as const, notRecorded: true };
  const withGuests = { ...baseProps, remoteStream: new EventTarget() as MediaStream, remotePeers: [carol, dan] };

  it('lists the guests and asks the Room to record or drop each one', () => {
    const onSetPeerRecorded = vi.fn();
    render(<CallStage {...withGuests} onSetPeerRecorded={onSetPeerRecorded} />);

    const arrow = screen.getByRole('button', { name: 'Choose who is recorded' });
    expect(arrow).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(arrow);
    expect(arrow).toHaveAttribute('aria-expanded', 'true');

    const menu = screen.getByRole('menu', { name: 'Who is recorded' });
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'Carol' })).toHaveAttribute('aria-checked', 'true');
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'Dan' })).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: 'Carol' }));
    expect(onSetPeerRecorded).toHaveBeenLastCalledWith('p-carol', false);
    expect(screen.getByRole('menu', { name: 'Who is recorded' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Dan' }));
    expect(onSetPeerRecorded).toHaveBeenLastCalledWith('p-dan', true);
    expect(screen.getByRole('menu', { name: 'Who is recorded' })).toBeInTheDocument();
  });

  it('offers no arrow to a guest, while the room records, with no choosable guest, or with no host wiring', () => {
    render(<CallStage {...withGuests} role="guest" canRecord={false} onSetPeerRecorded={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Choose who is recorded' })).toBeNull();
    cleanup();

    render(<CallStage {...withGuests} roomRecording onSetPeerRecorded={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Choose who is recorded' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();
    cleanup();

    render(
      <CallStage
        {...baseProps}
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[
          { peerId: 'p-prod', name: 'Pia', stream: null, role: 'producer' },
          { peerId: 'p-view', name: 'Vic', stream: null, role: 'guest', companion: true },
        ]}
        onSetPeerRecorded={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Choose who is recorded' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();
    cleanup();

    render(<CallStage {...withGuests} />);
    expect(screen.queryByRole('button', { name: 'Choose who is recorded' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();
    cleanup();
  });

  it('offers a Present-only guest that is already set, so the host can tick it back', () => {
    render(
      <CallStage
        {...baseProps}
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[
          { peerId: 'p-view', name: 'Vic', stream: null, role: 'guest', companion: true, notRecorded: true },
        ]}
        onSetPeerRecorded={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Choose who is recorded' }));
    expect(screen.getByRole('menuitemcheckbox', { name: 'Vic' })).toHaveAttribute('aria-checked', 'false');
  });

  it('offers the arrow between takes, beside the Record button', () => {
    render(<CallStage {...withGuests} phase="done" onSetPeerRecorded={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose who is recorded' })).toBeInTheDocument();
  });

  it('keeps the arrow closed while a resume or a save runs', () => {
    render(<CallStage {...withGuests} onSetPeerRecorded={vi.fn()} recoveryBusy />);

    const arrow = screen.getByRole('button', { name: 'Choose who is recorded' });
    expect(arrow).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(arrow);
    arrow.click();
    expect(screen.queryByRole('menu', { name: 'Who is recorded' })).toBeNull();
  });

  describe('its menu', () => {
    const host = { ...withGuests, onSetPeerRecorded: vi.fn() };
    const chevron = () => screen.getByRole('button', { name: 'Choose who is recorded' });
    const menu = () => screen.queryByRole('menu', { name: 'Who is recorded' });
    const item = (name: string) => screen.getByRole('menuitem', { name });

    it.each([
      ['Saving to Podcast', 'Change', 'Podcast'],
      ['No folder chosen yet', 'Choose folder', null],
    ])('lists the people, then "%s" with "%s", then the notes', async (line, action, folderName) => {
      const { container } = render(<CallStage {...host} folderName={folderName} onChooseFolder={vi.fn()} />);
      fireEvent.click(chevron());
      expect(Array.from(menu()!.children, (part) => part.textContent)).toEqual([
        'Who is recordedCarolDan',
        `${line}${action}`,
        'Recording starts after a 3-second countdown.You are always recorded.',
      ]);
      expect(item(action)).toHaveAccessibleDescription(line);
      expect(await axe(container)).toHaveNoViolations();
    });

    it.each([
      ['there is no way to choose one', { folderName: 'Podcast' }],
      ['the page says nothing about one', { onChooseFolder: vi.fn() }],
    ])('has no folder row when %s', (_, props) => {
      render(<CallStage {...host} {...props} />);
      fireEvent.click(chevron());
      expect(within(menu()!).queryByRole('menuitem')).toBeNull();
      expect(menu()).not.toHaveTextContent(/folder|Saving to/i);
      expect(menu()).toHaveTextContent('You are always recorded.');
    });

    it.each([
      ['Change', 'Podcast'],
      ['Choose folder', null],
    ])('%s asks for the folder once, in the press itself, and leaves focus on the arrow', async (action, folderName) => {
      let picked = () => {};
      const onChooseFolder = vi.fn(() => new Promise<void>((resolve) => { picked = resolve; }));
      const { rerender } = render(<CallStage {...host} folderName={folderName} onChooseFolder={onChooseFolder} />);
      fireEvent.click(chevron());
      item(action).focus();
      fireEvent.click(item(action));
      expect(onChooseFolder).toHaveBeenCalledTimes(1);
      expect(menu()).toBeNull();
      expect(chevron()).toHaveFocus();

      await act(async () => picked());
      rerender(<CallStage {...host} folderName="Interviews" onChooseFolder={onChooseFolder} />);
      expect(chevron()).toHaveFocus();
      fireEvent.click(chevron());
      expect(menu()).toHaveTextContent('Saving to Interviews');
    });

    it.each([
      ['a count', { countdownEndsAt: Date.now() + 3000 }, 'Podcast', 'Change'],
      ['a count', { countdownEndsAt: Date.now() + 3000 }, null, 'Choose folder'],
      ['a recovery', { recoveryBusy: true }, 'Podcast', 'Change'],
      ['a recovery', { recoveryBusy: true }, null, 'Choose folder'],
    ])('stays readable when %s begins, and its folder action does nothing', async (_, during, folderName, action) => {
      const onChooseFolder = vi.fn(async () => {});
      const props = { ...host, folderName, onChooseFolder };
      const { container, rerender } = render(<CallStage {...props} />);
      fireEvent.click(chevron());
      expect(item(action)).not.toHaveAttribute('aria-disabled');

      rerender(<CallStage {...props} {...during} />);
      expect(item(action)).toHaveAttribute('aria-disabled', 'true');
      expect(item(action)).toBeEnabled();
      fireEvent.click(item(action));
      item(action).click();
      expect(onChooseFolder).not.toHaveBeenCalled();
      expect(menu()).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    });

    it.each([
      ['a take', { phase: 'recording' as const }],
      ['the saving of a take', { phase: 'finalizing' as const }],
      ['the last guest leaving', { remotePeers: [] }],
      ['an interrupted take that can be resumed', { resumeOffer: { take: 1, canResume: true } }],
    ])('goes with its arrow on %s, and does not open by itself when the arrow is back', (_, during) => {
      const { rerender } = render(<CallStage {...host} />);
      fireEvent.click(chevron());
      expect(menu()).toBeInTheDocument();

      rerender(<CallStage {...host} {...during} />);
      expect(screen.queryByRole('button', { name: 'Choose who is recorded' })).toBeNull();
      expect(menu()).toBeNull();

      rerender(<CallStage {...host} />);
      expect(chevron()).toHaveAttribute('aria-expanded', 'false');
      expect(menu()).toBeNull();
    });

    it('hangs from the bar on a phone, where hanging from its key took it off the screen', () => {
      render(<CallStage {...host} />);
      fireEvent.click(chevron());
      expect(chevron().closest('[data-picker-container]')).toHaveClass('max-sm:static');
    });
  });

  it('offers no arrow while an interrupted take can still be resumed or saved', () => {
    // After a host reload the guests are still capturing that take; who is
    // recorded must not change under them.
    const { rerender } = render(
      <CallStage {...withGuests} onSetPeerRecorded={vi.fn()} resumeOffer={{ take: 1, canResume: true }} />
    );
    expect(screen.queryByRole('button', { name: 'Choose who is recorded' })).toBeNull();

    rerender(<CallStage {...withGuests} onSetPeerRecorded={vi.fn()} resumeOffer={{ take: 1, canResume: false }} />);
    expect(screen.queryByRole('button', { name: 'Choose who is recorded' })).toBeNull();

    rerender(<CallStage {...withGuests} onSetPeerRecorded={vi.fn()} resumeOffer={null} />);
    expect(screen.getByRole('button', { name: 'Choose who is recorded' })).toBeInTheDocument();
  });

  it.each([
    ['an interrupted take', { phase: 'in-call' as const, resumeOffer: { take: 1, canResume: true } }],
    ['a save that failed', { phase: 'done' as const, resumeOffer: { take: 1, canResume: false, failed: 'Error: gone', lengthMs: 1 } }],
    ['an interrupted take beside a summary', { ...doneProps, resumeOffer: { take: 1, canResume: false } }],
  ])('starts nothing while %s waits for the host’s choice', (_, during) => {
    const onRecord = vi.fn();
    const onNewTake = vi.fn();
    render(<CallStage {...withGuests} {...during} onSetPeerRecorded={vi.fn()} onRecord={onRecord} onNewTake={onNewTake} />);
    const record = screen.getByRole('button', { name: 'Start recording' });
    // Off, and still a place for the focus.
    expect(record).toHaveAttribute('aria-disabled', 'true');
    expect(record).toBeEnabled();
    fireEvent.click(record);
    record.focus();
    fireEvent.keyDown(record, { key: 'Enter' });
    record.click();
    fireEvent.keyDown(document.body, { key: 'r', code: 'KeyR', altKey: true });
    const another = screen.queryByRole('button', { name: 'Record another take' });
    if (another) fireEvent.click(another);
    expect(onRecord).not.toHaveBeenCalled();
    expect(onNewTake).not.toHaveBeenCalled();
    expect(record).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Save what was recorded' })).toBeInTheDocument();
  });

  it('closes on Escape back to the arrow, on Record, and when another menu opens', () => {
    const onRecord = vi.fn();
    render(<CallStage {...withGuests} onSetPeerRecorded={vi.fn()} onRecord={onRecord} onSwitchMic={vi.fn()} />);

    const arrow = screen.getByRole('button', { name: 'Choose who is recorded' });
    fireEvent.click(arrow);
    const row = screen.getByRole('menuitemcheckbox', { name: 'Carol' });
    row.focus();
    fireEvent.keyDown(row, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Who is recorded' })).toBeNull();
    expect(arrow).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(arrow);

    fireEvent.click(arrow);
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(onRecord).toHaveBeenCalled();
    expect(screen.queryByRole('menu', { name: 'Who is recorded' })).toBeNull();

    fireEvent.click(arrow);
    expect(screen.getByRole('menu', { name: 'Who is recorded' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mic options' }));
    expect(screen.queryByRole('menu', { name: 'Who is recorded' })).toBeNull();
  });

  // The arrow goes with the last person to choose. On Record, the next Space or Enter would start the count.
  const pat = { peerId: 'p-pat', name: 'Pat', stream: null, role: 'producer' as const };
  const vic = { peerId: 'p-view', name: 'Vic', stream: null, role: 'guest' as const, companion: true };
  it.each([
    ['the last guest leaves after a take', { ...doneProps, remotePeers: [carol] }, 'Carol', []],
    ['the last guest leaves and a producer stays', { ...withGuests, remotePeers: [carol, pat] }, 'Carol', [pat]],
    ['a Present-only guest, the only row, is ticked back', { ...withGuests, remotePeers: [{ ...vic, notRecorded: true }] }, 'Vic', [vic]],
  ])('never puts the keyboard on Record when %s', (_, props, name, left) => {
    const onRecord = vi.fn();
    const onNewTake = vi.fn();
    const all = { ...props, onRecord, onNewTake, onSetPeerRecorded: vi.fn() };
    const { rerender } = render(<CallStage {...all} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose who is recorded' }));
    const row = screen.getByRole('menuitemcheckbox', { name });
    row.focus();
    fireEvent.click(row);

    rerender(<CallStage {...all} remotePeers={left} />);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start recording' })).not.toHaveFocus();
    // Space and Enter click whatever has focus.
    (document.activeElement as HTMLElement).click();
    expect(onRecord).not.toHaveBeenCalled();
    expect(onNewTake).not.toHaveBeenCalled();
  });
});

describe('CallStage: stop incoming video', () => {
  it('offers it in the More menu, ticked while it is on, and asks for the other state', () => {
    const spy = vi.fn();
    const { rerender } = render(<CallStage {...baseProps} onSetIncomingVideoOff={spy} />);

    const item = moreRow('Stop incoming video');
    expect(item).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(item);
    expect(spy).toHaveBeenLastCalledWith(true);
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Stop incoming video' })).toBeNull();

    rerender(<CallStage {...baseProps} incomingVideoOff onSetIncomingVideoOff={spy} />);
    const ticked = moreRow('Stop incoming video');
    expect(ticked).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(ticked);
    expect(spy).toHaveBeenLastCalledWith(false);
  });

  it('offers no such item without a way to change it', () => {
    render(<CallStage {...baseProps} />);
    fireEvent.click(moreKey());
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Stop incoming video' })).toBeNull();
  });
});

describe('CallStage: the More menu', () => {
  const streamOf = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
  const maya = { peerId: 'p-maya', name: 'Maya Chen', role: 'host' as const, stream: streamOf('s-maya') };
  const sam = { peerId: 'p-sam', name: 'Sam', role: 'guest' as const, stream: streamOf('s-sam') };
  // Everything the page can hand the call, so that a row is missing only because the role has none.
  const wired = {
    ...baseProps,
    onSetHandRaised: vi.fn(),
    onReact: vi.fn(),
    onSetIncomingVideoOff: vi.fn(),
    onSetSendLater: vi.fn(),
  };
  const host = { ...wired, remotePeers: [sam] };
  const guest = { ...wired, role: 'guest' as const, canRecord: false, remotePeers: [maya], hostName: 'Maya' };
  const menu = () => screen.queryByRole('menu', { name: 'More' });
  /** The parts of the open menu: a heading or null, then each row as [name] or [name, the line under it]. */
  const parts = () =>
    Array.from(menu()!.children, (part) => [
      document.getElementById(part.getAttribute('aria-labelledby') ?? '')?.textContent ?? null,
      ...Array.from(part.querySelectorAll('[role^="menuitem"]'), (row) => {
        const text = (attr: string) => document.getElementById(row.getAttribute(attr) ?? '')?.textContent;
        const name = row.getAttribute('aria-label') ?? text('aria-labelledby') ?? row.querySelector('[id$="-label"]')!.textContent;
        const note = text('aria-describedby');
        return note ? [name, note] : [name];
      }),
    ]);
  const REACTIONS = [['Thumbs up'], ['Clap'], ['Laugh'], ['Heart']];

  beforeEach(() => {
    Object.defineProperty(document, 'pictureInPictureEnabled', { configurable: true, value: true });
    return () => {
      delete (document as { pictureInPictureEnabled?: unknown }).pictureInPictureEnabled;
    };
  });

  it('comes after the Record keys and before Leave', () => {
    const names = () => within(screen.getByRole('toolbar')).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    const { rerender } = render(<CallStage {...host} />);
    expect(names().slice(-3)).toEqual(['Start recording', 'More', 'Leave call']);
    expect(moreKey()).toHaveAttribute('aria-haspopup', 'menu');
    expect(moreKey()).toHaveAttribute('aria-expanded', 'false');
    rerender(<CallStage {...host} phase="recording" />);
    expect(names().slice(-3)).toEqual(['End & save recording', 'More', 'Leave call']);
  });

  it('holds the show tools, the call and the view for a host', async () => {
    const { container } = render(<CallStage {...host} />);
    fireEvent.click(moreKey());
    expect(moreKey()).toHaveAttribute('aria-expanded', 'true');
    expect(parts()).toEqual([
      ['Show tools', ['Teleprompter'], ['Rundown'], ['Sounds'], ['Volume']],
      ['In the call', ['Raise hand'], ...REACTIONS],
      [
        'View',
        ['Pop out Sam', 'Float their picture in a window'],
        ['Stop incoming video', 'You still hear everyone'],
      ],
      [null, ['Use in OBS', 'Copy a link with no controls'], ['Keyboard shortcuts']],
    ]);
    expect(within(moreRow('Keyboard shortcuts')).getByText('?')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('holds the call, the connection and the view for a guest, Sounds and Pop out too', async () => {
    const { container } = render(<CallStage {...guest} />);
    fireEvent.click(moreKey());
    expect(parts()).toEqual([
      ['In the call', ['Raise hand'], ...REACTIONS, ['Teleprompter'], ['Volume', 'Only changes what you hear'], ['Sounds']],
      [
        'Connection and view',
        ['Send my recording later', 'Offered to Maya after the take. Keep this tab open.'],
        ['Stop incoming video', 'You still hear everyone'],
        ['Pop out Maya Chen'],
      ],
      [null, ['Keyboard shortcuts']],
    ]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('holds the ways to share, Teleprompter, Volume and Keyboard shortcuts for a producer', async () => {
    const { container } = render(<CallStage {...guest} role="producer" />);
    fireEvent.click(moreKey());
    expect(parts()).toEqual([
      ['Share', ['Share your screen'], ['Present slides (PDF or pictures)'], ['A photo or video']],
      [null, ['Teleprompter'], ['Volume'], ['Keyboard shortcuts']],
    ]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('is not there on a Present-only device, whose ? still opens the shortcuts', () => {
    render(<CallStage {...guest} companion />);
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
    fireEvent.keyDown(document.body, { key: '?', shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
  });

  it('offers no rundown to a host who cannot record', () => {
    render(<CallStage {...host} canRecord={false} />);
    fireEvent.click(moreKey());
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Rundown' })).toBeNull();
  });

  it('names a waiting script before a person turned down, with a 1 and then a dot', () => {
    const { rerender } = render(<CallStage {...guest} remoteStream={maya.stream} />);
    expect(moreKey()).toHaveAccessibleName('More');
    expect(within(moreKey()).queryByTestId('badge')).toBeNull();

    pressMore('Volume');
    fireEvent.change(screen.getByRole('slider', { name: 'Volume for Maya Chen' }), { target: { value: '30' } });
    expect(moreKey()).toHaveAccessibleName('More, someone is turned down');
    expect(within(moreKey()).getByTestId('badge')).toBeEmptyDOMElement();
    expect(moreRow('Volume')).toHaveAccessibleDescription('Someone is turned down');

    rerender(<CallStage {...guest} remoteStream={maya.stream} incomingScript="Welcome" />);
    expect(moreKey()).toHaveAccessibleName('More, 1 script waiting');
    expect(within(moreKey()).getByTestId('badge')).toHaveTextContent('1');
    expect(moreRow('Teleprompter')).toHaveAccessibleDescription('Maya sent a script');
  });

  it('says the host where the host has no name', () => {
    render(<CallStage {...guest} hostName={null} remotePeers={[{ ...maya, name: null }]} incomingScript="Welcome" />);
    expect(moreRow('Teleprompter')).toHaveAccessibleDescription('The host sent a script');
    expect(moreRow('Send my recording later')).toHaveAccessibleDescription(
      'Offered to the host after the take. Keep this tab open.'
    );
  });

  it.each([
    ['Keyboard shortcuts', 'a plain row'],
    ['Raise hand', 'a row with a state'],
    ['Clap', 'a reaction'],
  ])('closes on %s, %s, and hands focus back to More', (name) => {
    let focusedAsListOpened: Element | null = null;
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) {
      focusedAsListOpened = document.activeElement;
      this.setAttribute('open', '');
    });
    try {
      const props = { ...guest, onSetHandRaised: vi.fn(), onReact: vi.fn() };
      render(<CallStage {...props} />);
      moreRow(name).focus();
      pressMore(name);
      expect(menu()).toBeNull();
      expect(moreKey()).toHaveFocus();
      expect(props.onSetHandRaised.mock.calls).toEqual(name === 'Raise hand' ? [[true]] : []);
      expect(props.onReact.mock.calls).toEqual(name === 'Clap' ? [['clap']] : []);
      // The browser hands focus back to what had it when the list opened, and the row is gone by then.
      expect(focusedAsListOpened).toBe(name === 'Keyboard shortcuts' ? moreKey() : null);
    } finally {
      showModal.mockRestore();
    }
  });

  it('closes on Escape back to its key, and never stays open beside another menu', () => {
    render(<CallStage {...host} onSetPeerRecorded={vi.fn()} />);
    moreRow('Rundown').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(moreKey()).toHaveFocus();
    for (const other of ['Mic options', 'Camera options', 'Share options', 'Choose who is recorded']) {
      fireEvent.click(moreKey());
      expect(menu()).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: other }));
      expect(menu()).toBeNull();
      expect(screen.getAllByRole('menu')).toHaveLength(1);
      fireEvent.click(moreKey());
      expect(screen.getAllByRole('menu')).toEqual([menu()]);
      fireEvent.click(moreKey());
    }
  });

  it('closes when the host’s ask opens a device list', () => {
    render(<CallStage {...guest} helpAsk="microphone" onDismissHelpAsk={vi.fn()} />);
    fireEvent.click(moreKey());
    fireEvent.click(screen.getByRole('button', { name: 'Choose microphone' }));
    expect(menu()).toBeNull();
    expect(screen.getByRole('menu', { name: 'Microphone and speaker' })).toBeInTheDocument();
  });

  describe('Use in OBS', () => {
    const FAILED = 'Couldn’t copy. Add ?view=stage to this page’s address.';
    // Letters no real token or passcode has: they stand for what must not leave with the link.
    const at = '/r/abc-defg-hij/?host=HOST-TOKEN-STANDIN&passcode=PASSCODE-STANDIN#token=HOST-TOKEN-STANDIN';
    const clipboard = (writeText: (text: string) => Promise<void>) =>
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    beforeEach(() => {
      const before = location.pathname + location.search + location.hash;
      history.replaceState(null, '', at);
      return () => {
        history.replaceState(null, '', before);
        delete (navigator as { clipboard?: unknown }).clipboard;
      };
    });

    it('copies the room’s address with the stage view alone, and says so with the menu still open', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      clipboard(writeText);
      const { container } = render(
        <>
          <Announcer />
          <CallStage {...host} />
        </>
      );
      const said = spoken();
      const row = moreRow('Use in OBS');
      row.focus();
      await act(async () => fireEvent.click(row));
      expect(writeText.mock.calls).toEqual([[`${location.origin}/r/abc-defg-hij/?view=stage`]]);
      expect(writeText.mock.calls[0]![0]).not.toMatch(/STANDIN|#/);
      expect(menu()).toBeInTheDocument();
      expect(moreRow('Use in OBS')).toHaveFocus();
      expect(moreRow('Use in OBS')).toHaveAccessibleDescription('Link copied');
      expect(said()).toEqual(['Link copied']);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('says how to make the link by hand when the browser refuses the copy', async () => {
      clipboard(() => Promise.reject(new Error('denied')));
      render(
        <>
          <Announcer />
          <CallStage {...host} />
        </>
      );
      const said = spoken('assertive');
      const row = moreRow('Use in OBS');
      await act(async () => fireEvent.click(row));
      expect(moreRow('Use in OBS')).toHaveAccessibleDescription(FAILED);
      expect(said()).toEqual([FAILED]);
    });
  });

  it('hangs from the bar on a phone, not from the strips above it, which would push it off the top', () => {
    render(<CallStage {...host} />);
    fireEvent.click(moreKey());
    expect(moreKey().closest('[data-picker-container]')).toHaveClass('max-sm:static');
    expect(screen.getByRole('toolbar')).toHaveClass('max-sm:relative');
  });

  it('took Send my recording later out of the camera menu', () => {
    render(<CallStage {...guest} />);
    fireEvent.click(screen.getByRole('button', { name: 'Camera options' }));
    expect(within(screen.getByRole('menu', { name: 'Camera' })).queryByText('Send my recording later')).toBeNull();
  });
});

describe('CallStage: camera settings', () => {
  function streamWith(capabilities: Record<string, unknown> | null) {
    const mic = { kind: 'audio', enabled: true, getSettings: () => ({}) };
    const cam = {
      kind: 'video',
      enabled: true,
      readyState: 'live',
      getSettings: () => ({ deviceId: 'cam1' }),
      getCapabilities: () => capabilities ?? {},
      getConstraints: () => ({}),
      applyConstraints: vi.fn().mockResolvedValue(undefined),
    };
    return Object.assign(new EventTarget(), {
      getTracks: () => (capabilities ? [mic, cam] : [mic]),
      getAudioTracks: () => [mic],
      getVideoTracks: () => (capabilities ? [cam] : []),
    }) as unknown as MediaStream;
  }

  it('offers it under the cameras when the camera lists a setting, and opens the panel', async () => {
    render(<CallStage {...baseProps} localStream={streamWith({ exposureTime: { min: 1, max: 9 } })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Camera options' }));

    const item = screen.getByRole('menuitem', { name: 'Camera settings…' });
    expect(item).toHaveClass('min-h-12', 'sm:min-h-10');
    expect(
      screen.getByText('Camera', { selector: 'div' }).compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Camera settings' })).toBeNull();

    fireEvent.click(item);
    expect(screen.queryByRole('menu')).toBeNull();
    const panel = screen.getByRole('dialog', { name: 'Camera settings' });
    expect(within(panel).getByRole('slider', { name: 'Exposure time' })).toBeInTheDocument();
    expect(await axe(panel)).toHaveNoViolations();

    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Camera settings' })).toBeNull();
  });

  it('starts the panel over on the new camera after a change of camera', () => {
    const stream = streamWith({ zoom: { min: 1, max: 9, step: 1 } });
    const settings = { zoom: 2 };
    (stream.getVideoTracks()[0] as unknown as { getSettings: () => object }).getSettings = () => settings;
    const { rerender } = render(<CallStage {...baseProps} localStream={stream} activeCamId="cam1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Camera options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Camera settings…' }));
    expect((screen.getByRole('slider', { name: 'Zoom' }) as HTMLInputElement).value).toBe('2');

    settings.zoom = 7;
    rerender(<CallStage {...baseProps} localStream={stream} activeCamId="cam2" />);
    expect((screen.getByRole('slider', { name: 'Zoom' }) as HTMLInputElement).value).toBe('7');
  });

  it('is absent for a camera that lists none of the settings', () => {
    render(<CallStage {...baseProps} localStream={streamWith({ width: { min: 1, max: 9 } })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Camera options' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Camera settings…' })).toBeNull();
  });

  it('is absent for a person who joined without a camera', () => {
    render(<CallStage {...baseProps} localStream={streamWith(null)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Camera off options' }));
    expect(screen.getByText(/You joined without a camera/)).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Camera settings…' })).toBeNull();
  });

  it('reads the camera only while the menu is open', () => {
    const stream = streamWith({ zoom: { min: 1, max: 3 } });
    const spy = vi.spyOn(stream.getVideoTracks()[0]!, 'getCapabilities');
    const { rerender } = render(<CallStage {...baseProps} localStream={stream} />);
    rerender(<CallStage {...baseProps} localStream={stream} messages={[]} />);
    expect(spy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Camera options' }));
    expect(spy).toHaveBeenCalled();
  });
});

describe('CallStage: background blur', () => {
  function streamWith(capabilities: Record<string, unknown>) {
    const mic = { kind: 'audio', enabled: true, getSettings: () => ({}) };
    const cam = {
      kind: 'video',
      enabled: true,
      readyState: 'live',
      getSettings: () => ({ deviceId: 'cam1' }),
      getCapabilities: () => capabilities,
      getConstraints: () => ({}),
      applyConstraints: vi.fn().mockResolvedValue(undefined),
    };
    return Object.assign(new EventTarget(), {
      getTracks: () => [mic, cam],
      getAudioTracks: () => [mic],
      getVideoTracks: () => [cam],
    }) as unknown as MediaStream;
  }

  it('offers Camera settings for a camera whose only setting is the blur, with a switch for it', async () => {
    render(<CallStage {...baseProps} localStream={streamWith({ backgroundBlur: [false, true] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Camera options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Camera settings…' }));

    const panel = screen.getByRole('dialog', { name: 'Camera settings' });
    expect((within(panel).getByRole('switch', { name: 'Background blur' }) as HTMLInputElement).checked).toBe(false);
    expect(await axe(panel)).toHaveNoViolations();
  });
});

describe('CallStage: test your mic', () => {
  const mic = { kind: 'audio', enabled: true, getSettings: () => ({}) };
  const guest = {
    ...baseProps,
    role: 'guest' as const,
    localStream: Object.assign(new EventTarget(), {
      getTracks: () => [mic],
      getAudioTracks: () => [mic],
      getVideoTracks: () => [],
    }) as unknown as MediaStream,
  };
  // Every state in which somebody's mic is, or is about to be, recorded.
  const recorded = [
    ['your own Take', { phase: 'recording' as const }],
    ['a Take being saved', { phase: 'finalizing' as const }],
    ['the room recording without you', { roomRecording: true }],
    ['a count that is running', { countdownEndsAt: Date.now() + 3000 }],
  ] as const;
  const chevron = () => screen.getByRole('button', { name: 'Mic options' });
  const row = () => screen.getByRole('menuitem', { name: 'Test your mic' });
  const dialog = () => screen.queryByRole('dialog', { name: 'Test your mic' });

  // In braces: a function that this returns, vitest would call after the test.
  beforeEach(() => {
    vi.mocked(recordMicSample).mockClear();
  });

  it('opens from the mic menu in a dialog outside the bar, and closing it ends the test', async () => {
    const { container } = render(<CallStage {...guest} />);
    chevron().focus();
    fireEvent.click(chevron());
    expect(row()).not.toHaveAttribute('aria-disabled');
    fireEvent.click(row());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('toolbar', { name: 'Call controls' })).not.toContainElement(dialog());
    // The test alone never starts by itself: it listens only once its own button is pressed.
    expect(recordMicSample).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(within(dialog()!).getByRole('button', { name: 'Test mic' }));
    const [track, , signal] = vi.mocked(recordMicSample).mock.calls[0]!;
    expect(track).toBe(mic);
    expect(signal.aborted).toBe(false);
    fireEvent.click(within(dialog()!).getByRole('button', { name: 'Close' }));
    expect(dialog()).toBeNull();
    expect(signal.aborted).toBe(true);
    expect(document.activeElement).toBe(chevron());
  });

  it('says everyone hears it before it starts, and does not say afterwards that it stayed in this browser', async () => {
    URL.createObjectURL = vi.fn().mockReturnValue('blob:mic-test');
    URL.revokeObjectURL = vi.fn();
    vi.mocked(recordMicSample).mockResolvedValueOnce(new Blob(['sound']));
    const { container } = render(<CallStage {...guest} />);
    fireEvent.click(chevron());
    fireEvent.click(row());
    const heard = 'Everyone in the call can hear you while you test.';
    expect(dialog()).toHaveAccessibleDescription(heard);
    const start = within(dialog()!).getByRole('button', { name: 'Test mic' });
    expect(within(dialog()!).getByText(heard).compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(start);
    fireEvent.ended(await screen.findByLabelText('Your microphone test'));
    expect(within(dialog()!).getByRole('status')).toHaveTextContent(/^Test deleted\.$/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each(recorded)('opens nothing during %s, says when it can, and works again after', async (_, during) => {
    const { container, rerender } = render(<CallStage {...guest} {...during} />);
    fireEvent.click(chevron());
    expect(row()).toHaveAttribute('aria-disabled', 'true');
    expect(row()).toHaveAccessibleDescription('Available between takes');
    expect(within(row()).getByText('Available between takes')).toBeInTheDocument();
    fireEvent.click(row());
    row().click();
    expect(dialog()).toBeNull();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...guest} />);
    expect(row()).not.toHaveAttribute('aria-disabled');
    fireEvent.click(row());
    expect(dialog()).toBeInTheDocument();
  });

  it.each(recorded)('closes and stops listening as soon as %s begins', (_, during) => {
    const { rerender } = render(<CallStage {...guest} />);
    fireEvent.click(chevron());
    fireEvent.click(row());
    fireEvent.click(within(dialog()!).getByRole('button', { name: 'Test mic' }));
    const signal = vi.mocked(recordMicSample).mock.calls[0]![2];
    expect(signal.aborted).toBe(false);

    rerender(<CallStage {...guest} {...during} />);
    expect(signal.aborted).toBe(true);
    expect(dialog()).toBeNull();
    rerender(<CallStage {...guest} />);
    expect(dialog()).toBeNull();
  });

  it('stops a clip that is playing as soon as a count begins, and drops it', async () => {
    URL.createObjectURL = vi.fn().mockReturnValue('blob:mic-test');
    URL.revokeObjectURL = vi.fn();
    vi.mocked(recordMicSample).mockResolvedValueOnce(new Blob(['sound']));
    const { container, rerender } = render(<CallStage {...guest} />);
    fireEvent.click(chevron());
    fireEvent.click(row());
    fireEvent.click(within(dialog()!).getByRole('button', { name: 'Test mic' }));
    expect(await screen.findByLabelText('Your microphone test')).toHaveAttribute('src', 'blob:mic-test');
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    rerender(<CallStage {...guest} countdownEndsAt={Date.now() + 3000} />);
    expect(dialog()).toBeNull();
    expect(container.querySelector('audio')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mic-test');
  });
});

describe('CallStage: the menus of a guest on a phone', () => {
  const streamOf = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
  const mic = { kind: 'audio', enabled: true, getSettings: () => ({}) };
  /** This person's own stream. `settings` is what the browser says of the camera; null is no camera. */
  const own = (settings: object | null, capabilities: object = {}) => {
    const cam = {
      kind: 'video',
      enabled: true,
      readyState: 'live',
      getSettings: () => settings,
      getCapabilities: () => capabilities,
      getConstraints: () => ({}),
      applyConstraints: vi.fn().mockResolvedValue(undefined),
    };
    return Object.assign(new EventTarget(), {
      getTracks: () => (settings ? [mic, cam] : [mic]),
      getAudioTracks: () => [mic],
      getVideoTracks: () => (settings ? [cam] : []),
    }) as unknown as MediaStream;
  };
  const maya = { peerId: 'p-maya', name: 'Maya Chen', role: 'host' as const, stream: streamOf('s-maya') };
  const onToggleScreen = vi.fn();
  const onSwitchCamera = vi.fn();
  const guest = {
    ...baseProps,
    role: 'guest' as const,
    canRecord: false,
    localStream: own({ deviceId: 'cam-1', facingMode: 'user' }),
    remoteStream: maya.stream,
    remotePeers: [maya], hostName: 'Maya',
    onSetHandRaised: vi.fn(),
    onReact: vi.fn(),
    onSetIncomingVideoOff: vi.fn(),
    onSetSendLater: vi.fn(),
    onSwitchCamera,
    onToggleScreen,
    onDismissHelpAsk: vi.fn(),
    onDismissScript: vi.fn(),
  };
  const getUserMedia = vi.fn();
  const useCameras = (labels: string[]) =>
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: Object.assign(new EventTarget(), {
        getUserMedia,
        enumerateDevices: () =>
          Promise.resolve([
            { deviceId: 'mic-1', kind: 'audioinput', label: 'Desk Mic', groupId: 'a' },
            ...labels.map((label, i) => ({ deviceId: `cam-${i + 1}`, kind: 'videoinput', label, groupId: 'b' })),
          ]),
      }),
    });
  /** A window that is a phone's or not; the returned function changes its width. */
  function windowThatIs(narrow: boolean) {
    const query = Object.assign(new EventTarget(), { matches: narrow });
    vi.stubGlobal('matchMedia', (q: string) => (q === '(max-width: 639px)' ? query : { matches: false }));
    return (next: boolean) =>
      act(() => {
        query.matches = next;
        query.dispatchEvent(new Event('change'));
      });
  }
  /** Waits for the device list too. */
  async function draw(props: object = {}) {
    const view = render(<CallStage {...guest} {...props} />);
    await act(async () => {});
    return view;
  }
  let turn: ReturnType<typeof windowThatIs>;
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useCameras(['Front', 'Back']);
    turn = windowThatIs(true);
    return () => {
      cleanup();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, 'mediaDevices');
    };
  });

  const MIC = 'Microphone and speaker';
  const sheet = (name: string) => screen.queryByRole('dialog', { name });
  const menu = (name: string) => screen.queryByRole('menu', { name });
  const button = (name: string) => screen.getByRole('button', { name });
  const items = () => Array.from(screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]'));
  /** Each row of the open menu as [name] or [name, the line under it]. */
  const rows = () =>
    items().map((row) => {
      const text = (attr: string) => document.getElementById(row.getAttribute(attr) ?? '')?.textContent;
      const name = row.getAttribute('aria-label') ?? text('aria-labelledby') ?? row.querySelector('[id$="-label"]')!.textContent;
      const note = text('aria-describedby');
      return note ? [name, note] : [name];
    });
  const openMenu = () => fireEvent.click(moreKey());
  const openCamera = () => fireEvent.click(button('Camera options'));
  const openMic = () => pressMore('Microphone options');
  const pressRow = (name: string) => fireEvent.click(screen.getByRole('menuitem', { name }));
  const videos = () => Array.from(document.querySelectorAll('video'));

  it('has everything in More, from the top, in rows of 48 px on the bar', async () => {
    const { container, rerender } = await draw({ incomingScript: 'Hello' });
    openMenu();
    expect(within(sheet('More')!).getByRole('menu', { name: 'More' })).toBeInTheDocument();
    // No box between them is positioned, or the sheet would be as wide as that.
    for (const key of [moreKey(), button('Camera options')])
      expect(key.closest('[data-picker-container]')).toHaveClass('group-data-five/bar:static');
    expect(screen.getByRole('toolbar')).toHaveClass('relative', 'w-full');
    expect(rows()).toEqual([
      ['Raise hand'],
      ['Thumbs up'],
      ['Clap'],
      ['Laugh'],
      ['Heart'],
      ['Teleprompter', 'Maya sent a script'],
      ['Volume', 'Only changes what you hear'],
      ['Sounds'],
      ['Send my recording later', 'Offered to Maya after the take. Keep this tab open.'],
      ['Stop incoming video', 'You still hear everyone'],
      ['Share', 'Your screen, a photo, video or slides'],
      ['Microphone options'],
      ['Keyboard shortcuts'],
    ]);
    for (const row of items()) expect(row.className).toMatch(/(^| )(min-)?h-12( |$)/);
    // Large text leaves the room of a low window to the rows.
    expect(within(sheet('More')!).getByRole('button', { name: 'Close' }).parentElement).toHaveClass('[&>button]:min-h-[48px]');
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...guest} phase="recording" screenShareSupported={false} />);
    expect(rows().slice(4, 8)).toEqual([
      ['Heart'],
      ['Mark this moment'],
      ['Mark with a note'],
      ['Teleprompter'],
    ]);
    expect(rows()).toContainEqual(['Share', 'A photo, video, slides or your rear camera']);
    rerender(<CallStage {...guest} phase="recording" screenSharing />);
    expect(rows().flat()).not.toContain('Share');
    pressMore('Stop sharing');
    expect(onToggleScreen.mock.calls).toEqual([[]]);
    expect(sheet('More')).toBeNull();
  });

  it('draws the two that stay on as switches, and the row itself says how they stand', async () => {
    const { rerender } = await draw();
    const names = ['Send my recording later', 'Stop incoming video'];
    for (const name of names) {
      expect(moreRow(name)).toHaveAttribute('aria-checked', 'false');
      expect(moreRow(name).lastElementChild).toHaveClass('rounded-full', 'border-edge');
      expect(moreRow(name).lastElementChild).toHaveAttribute('aria-hidden', 'true');
    }
    rerender(<CallStage {...guest} sendLater incomingVideoOff />);
    for (const name of names) {
      expect(moreRow(name)).toHaveAttribute('aria-checked', 'true');
      expect(moreRow(name).lastElementChild).toHaveClass('bg-fg');
    }
  });

  it('is a menu, with the rows it had, for everybody else and in a wide window', async () => {
    const { rerender } = await draw({ role: 'host', canRecord: true });
    openMenu();
    expect(menu('More')).toBeInTheDocument();
    openCamera();
    expect(screen.getByRole('menuitem', { name: 'Flip camera' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    openCamera();
    rerender(<CallStage {...guest} role="producer" />);
    openMenu();
    expect(within(screen.getByRole('group', { name: 'Share' })).getAllByRole('menuitem')).toHaveLength(3);
    expect(screen.queryByRole('dialog')).toBeNull();
    openMenu();
    turn(false);
    rerender(<CallStage {...guest} />);
    openMenu();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('group', { name: 'Connection and view' })).toBeInTheDocument();
  });

  describe('Share, the second step', () => {
    it('has the focus on its first row, and More starts from its own the next time', async () => {
      const { container } = await draw();
      pressMore('Share');
      expect(sheet('More')).toBeNull();
      expect(within(sheet('Share')!).getByRole('heading', { name: 'Share' })).toBeInTheDocument();
      expect(menu('Present options')).toBeInTheDocument();
      expect(rows()).toEqual([['Share your screen'], ['Present slides (PDF or pictures)'], ['A photo or video']]);
      expect(items()[0]).toHaveFocus();
      expect(onToggleScreen).not.toHaveBeenCalled();
      expect(await axe(container)).toHaveNoViolations();
      fireEvent.keyDown(items()[0]!, { key: 'Escape' });
      expect(moreKey()).toHaveFocus();
      openMenu();
      expect(sheet('More')).toBeInTheDocument();
    });

    it('has the rear camera where the browser shares no screen', async () => {
      await draw({ screenShareSupported: false });
      pressMore('Share');
      expect(rows()).toEqual([['Present slides (PDF or pictures)'], ['A photo or video'], ['Rear camera']]);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rear camera' }));
      expect(onToggleScreen.mock.calls).toEqual([['rear-camera']]);
      expect(sheet('Share')).toBeNull();
      expect(moreKey()).toHaveFocus();
    });

    it('keeps its file field while the system’s picker is over the page, then hands the file over and closes', async () => {
      await draw();
      pressMore('Share');
      const field = () => document.querySelector<HTMLInputElement>('input[type="file"]:not([multiple])')!;
      const input = field();
      const opened = vi.spyOn(input, 'click');
      fireEvent.click(screen.getByRole('menuitem', { name: 'A photo or video' }));
      expect(opened).toHaveBeenCalledTimes(1);
      fireEvent(document, new Event('visibilitychange'));
      fireEvent.blur(window);
      turn(false);
      expect(field()).toBe(input);
      const file = new File(['p'], 'p.png', { type: 'image/png' });
      fireEvent.change(input, { target: { files: [file] } });
      expect(onToggleScreen.mock.calls).toEqual([[file]]);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(moreKey()).toHaveFocus();
      // Only now the bar is the wide one.
      expect(button('Mic options')).toBeInTheDocument();
    });
  });

  describe('the camera’s sheet', () => {
    const radios = () => screen.getAllByRole('menuitemradio').map((r) => [r.textContent, r.getAttribute('aria-checked')]);

    it('has the two ways a phone’s camera looks, then the mirror', async () => {
      const { container } = await draw();
      openCamera();
      expect(within(sheet('Camera')!).getByRole('menu', { name: 'Camera' })).toBeInTheDocument();
      expect(radios()).toEqual([
        ['Front camera', 'true'],
        ['Back camera', 'false'],
      ]);
      expect(rows()).toEqual([['Front camera'], ['Back camera'], ['Mirror my picture']]);
      expect(await axe(container)).toHaveNoViolations();
      const press = (name: string) =>
        act(async () => {
          const radio = screen.getByRole('menuitemradio', { name });
          radio.focus();
          fireEvent.click(radio);
        });
      await press('Back camera');
      expect(onSwitchCamera.mock.calls).toEqual([['environment']]);
      expect(sheet('Camera')).toBeNull();
      expect(button('Camera options')).toHaveFocus();
      openCamera();
      await press('Front camera');
      expect(onSwitchCamera).toHaveBeenLastCalledWith('user');
    });

    it('also has every camera by name when there are three', async () => {
      useCameras(['Front', 'Back', 'Tele']);
      await draw({ localStream: own({ deviceId: 'cam-3', facingMode: 'environment' }) });
      openCamera();
      expect(radios().slice(0, 2)).toEqual([
        ['Front camera', 'false'],
        ['Back camera', 'true'],
      ]);
      const all = within(screen.getByRole('group', { name: 'All cameras' }));
      expect(all.getAllByRole('menuitemradio').map((r) => r.textContent)).toEqual(['Front', 'Back', 'Tele']);
      await act(async () => fireEvent.click(all.getByRole('menuitemradio', { name: 'Tele' })));
      expect(onSwitchCamera.mock.calls).toEqual([['cam-3']]);
    });

    it('has the cameras by name where the browser does not say which way they look', async () => {
      await draw({ localStream: own({ deviceId: 'cam-2' }) });
      openCamera();
      expect(radios()).toEqual([
        ['Front', 'false'],
        ['Back', 'true'],
      ]);
      expect(screen.queryByRole('group', { name: 'All cameras' })).toBeNull();
    });

    it('has Camera settings… last, for a camera that offers any', async () => {
      await draw({ localStream: own({ deviceId: 'cam-1', facingMode: 'user' }, { zoom: { min: 1, max: 3 } }) });
      openCamera();
      expect(rows().slice(-2)).toEqual([['Mirror my picture'], ['Camera settings…']]);
      pressRow('Camera settings…');
      expect(sheet('Camera')).toBeNull();
      expect(sheet('Camera settings')).toBeInTheDocument();
    });

    it.each([
      ['during a take that cannot switch', { isFallbackMedia: true, phase: 'recording' }, 'Switch after this take'],
      ['with none', { localStream: own({}) }, 'No cameras found'],
      ['without a camera', { localStream: own(null) }, 'You joined without a camera. To use one, leave and join again.'],
    ])('says %s what holds', async (_when, props, words) => {
      useCameras([]);
      await draw(props);
      fireEvent.click(screen.getByRole('button', { name: /^Camera.* options$/ }));
      expect(sheet('Camera')).toHaveTextContent(words);
      expect(screen.queryByRole('menuitemradio')).toBeNull();
    });
  });

  it('gives the focus from the microphone’s sheet to More on Close', async () => {
    const { container } = await draw();
    openMic();
    expect(within(sheet(MIC)!).getByRole('menu', { name: MIC })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Desk Mic' })).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(within(sheet(MIC)!).getByRole('button', { name: 'Close' }));
    expect(sheet(MIC)).toBeNull();
    expect(moreKey()).toHaveFocus();
  });

  it.each([
    ['microphone', MIC, 'Desk Mic'],
    ['camera', 'Camera', 'Front camera'],
  ] as const)('opens the right sheet on its first row when the host asks for another %s, in the place of More', async (ask, title, first) => {
    await draw({ helpAsk: ask });
    openMenu();
    fireEvent.click(button(`Choose ${ask}`));
    expect(sheet('More')).toBeNull();
    expect(sheet(title)).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: first })).toHaveFocus();
  });

  it('leaves the focus in the note’s field after Mark with a note', async () => {
    await draw({ phase: 'recording' });
    moreRow('Mark with a note').focus();
    pressMore('Mark with a note');
    expect(sheet('More')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Note for this marker' })).toHaveFocus();
  });

  it('closes when the phone is turned, and touches no device and no picture', async () => {
    await draw({ phase: 'recording', roomRecording: true });
    const before = videos();
    expect(before).toHaveLength(2);
    const same = () => {
      expect(videos()).toHaveLength(2);
      videos().forEach((v, i) => expect(v === before[i]).toBe(true));
    };
    for (const [open, title] of [
      [openMenu, 'More'],
      [openCamera, 'Camera'],
      [openMic, MIC],
    ] as const) {
      open();
      expect(sheet(title)).toBeInTheDocument();
      items()[0]!.focus();
      same();
      turn(false);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('menu')).toBeNull();
      expect(button('Mic options')).toBeInTheDocument();
      expect(document.body).not.toHaveFocus();
      turn(true);
      expect(screen.queryByRole('menu')).toBeNull();
      same();
    }
    pressMore('Share');
    same();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(onSwitchCamera).not.toHaveBeenCalled();
  });

  it('ends the pictures and the notices above every sheet, takes the slide keys, and leaves the bar in view', async () => {
    const deck = {
      count: 9,
      index: 0,
      show: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      stream: streamOf('stream-deck'),
    } satisfies PresentedSlides;
    await draw({ screenSharing: true, localScreenStream: deck.stream, slides: deck, hostMuted: true });
    const EDGE = 'bottom-[min((100dvh+var(--kb,0px))/2,100%)]';
    const box = () => Array.from(screen.getByTestId('stage-main').children).find((c) => c.querySelector('video'))!;
    const tray = () => screen.getByTestId('notice-tray').parentElement!;
    for (const [open, title] of [
      [openMenu, 'More'],
      [openCamera, 'Camera'],
      [openMic, MIC],
      [() => pressMore('Volume'), 'Volume'],
    ] as const) {
      expect(box()).toHaveClass('bottom-0');
      open();
      expect(sheet(title)).toBeInTheDocument();
      expect(box()).toHaveClass(EDGE);
      expect(tray()).toHaveClass(EDGE);
      expect(tray()).toHaveTextContent(/muted your microphone/);
      expect(screen.getByRole('toolbar').parentElement).not.toHaveClass('hidden');
      fireEvent.keyDown(window, { key: 'PageDown' });
      expect(deck.show).not.toHaveBeenCalled();
      fireEvent.click(within(sheet(title)!).getByRole('button', { name: 'Close' }));
    }
    fireEvent.keyDown(window, { key: 'PageDown' });
    expect(deck.show).toHaveBeenCalledTimes(1);
  });

  it('has Stop and save first in the bar as it is drawn, and it stays the same key when the phone is turned', async () => {
    await draw({ phase: 'recording', recordingError: 'You were removed.', recordingReason: 'removed' });
    const stop = button('Stop and save my recording');
    const keys = () => within(screen.getByRole('toolbar')).getAllByRole('button');
    expect(keys()[0]).toBe(stop);
    stop.focus();
    fireEvent.keyDown(stop, { key: 'ArrowRight' });
    expect(keys()[1]).toHaveFocus();
    expect(keys()[1]).toHaveAccessibleName(/microphone$/);
    openMenu();
    expect(sheet('More')).not.toContainElement(stop);
    openMenu();
    const chat = button('Chat');
    chat.focus();
    turn(false);
    expect(button('Stop and save my recording')).toBe(stop);
    expect(keys().indexOf(stop)).toBeGreaterThan(keys().indexOf(chat));
    expect(chat).toHaveFocus();
    turn(true);
    expect(keys()[0]).toBe(stop);
    expect(chat).toHaveFocus();
  });

  describe('the script', () => {
    const SCRIPT = 'om_prompter_abc-defg-hij';
    const region = (name: string) => screen.queryByRole('region', { name });
    const words = () => screen.getByTestId('prompter-text');
    const field = () => screen.queryByRole('textbox', { name: 'Script' });
    const press = (name: string) => {
      button(name).focus();
      fireEvent.click(button(name));
    };

    it('comes as an offer that can be looked at, and after Use it scrolls from its first line', async () => {
      localStorage.setItem(SCRIPT, 'Mine');
      const { container, rerender } = await draw({ incomingScript: 'Hi, I’m Sam.' });
      pressMore('Teleprompter');
      const offer = region('Script from Maya');
      expect(sheet('Teleprompter')).toContainElement(offer);
      expect(offer).toHaveTextContent('Maya sent a script, about 1 min to read. Using it replaces yours.');
      expect(offer).toHaveTextContent('Hi, I’m Sam.');
      expect(field()).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
      press('Use it');
      expect(guest.onDismissScript).toHaveBeenCalledTimes(1);
      rerender(<CallStage {...guest} />);
      expect(within(region('Script')!).getAllByRole('button').map((b) => b.textContent)).toEqual([
        'Stop scrolling',
        'Top',
        'Edit',
      ]);
      expect(words()).toHaveTextContent('Hi, I’m Sam.');
      expect(words().scrollTop).toBe(0);
      expect(document.body).not.toHaveFocus();
      press('Stop scrolling');
      expect(button('Start scrolling')).toHaveFocus();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('is written in the sheet where there is none, also after Ignore', async () => {
      const { rerender } = await draw({ hostName: null, remotePeers: [{ ...maya, name: null }], incomingScript: 'Theirs' });
      pressMore('Teleprompter');
      expect(region('Script from the host')).toHaveTextContent(/The host sent a script, about 1 min to read\.Theirs/);
      press('Ignore');
      rerender(<CallStage {...guest} />);
      expect(field()).toHaveValue('');
      expect(document.body).not.toHaveFocus();
      expect(button('Done')).toHaveAttribute('aria-disabled', 'true');
      fireEvent.change(field()!, { target: { value: 'My own' } });
      // The reading view does not come under somebody's hands.
      expect(field()).toHaveValue('My own');
      press('Done');
      expect(field()).toBeNull();
      expect(words()).toHaveTextContent('My own');
      expect(button('Stop scrolling')).toHaveFocus();
      press('Edit');
      expect(field()).toHaveFocus();
      // A script that comes now takes no letter from the hands that write.
      rerender(<CallStage {...guest} incomingScript="Theirs" />);
      expect(field()).toHaveFocus();
      expect(screen.getByRole('group', { name: 'Script from Maya' })).toBeInTheDocument();
      press('Done');
      expect(words()).toHaveTextContent('My own');
      expect(screen.getByRole('group', { name: 'Script from Maya' })).toBeInTheDocument();
    });

    it('stays where it is, scrolling or stopped, when an offer comes while it is read, and after Ignore', async () => {
      localStorage.setItem(SCRIPT, 'line\n'.repeat(200));
      const { container, rerender } = await draw();
      vi.useFakeTimers();
      try {
        pressMore('Teleprompter');
        const text = words();
        Object.defineProperty(text, 'scrollHeight', { value: 5000 });
        text.scrollTop = 900;
        const key = button('Stop scrolling');
        key.focus();
        rerender(<CallStage {...guest} incomingScript="Theirs" />);
        expect(words()).toBe(text);
        expect(text.scrollTop).toBe(900);
        expect(key).toHaveFocus();
        const offer = screen.getByRole('group', { name: 'Script from Maya' });
        expect(offer).toHaveTextContent('Maya sent a script, about 1 min to read. Using it replaces yours.');
        expect(button('Edit').compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        act(() => void vi.advanceTimersByTime(1000));
        const at = text.scrollTop;
        expect(at).toBeGreaterThan(900);
        press('Ignore');
        expect(guest.onDismissScript).toHaveBeenCalledTimes(1);
        rerender(<CallStage {...guest} />);
        expect(offer).not.toBeInTheDocument();
        expect(words()).toBe(text);
        expect(text.scrollTop).toBe(at);
        expect(button('Stop scrolling')).toHaveFocus();

        press('Stop scrolling');
        rerender(<CallStage {...guest} incomingScript="Theirs again" />);
        act(() => void vi.advanceTimersByTime(1000));
        expect(words()).toBe(text);
        expect(text.scrollTop).toBe(at);
        expect(button('Start scrolling')).toHaveFocus();
      } finally {
        vi.useRealTimers();
      }
      expect(await axe(container)).toHaveNoViolations();
    });

    it.each(['Ignore', 'Use it'])('keeps the 1 on More while an offer waits under the keys, until %s', async (answer) => {
      localStorage.setItem(SCRIPT, 'Mine');
      const { rerender } = await draw({ incomingScript: 'The first' });
      const one = () => within(moreKey()).queryByTestId('badge') !== null;
      expect(one()).toBe(true);
      pressMore('Teleprompter');
      // The sheet shows the offer itself.
      expect(one()).toBe(false);
      press('Ignore');
      rerender(<CallStage {...guest} />);
      expect(one()).toBe(false);
      rerender(<CallStage {...guest} incomingScript="The second" />);
      expect(moreKey()).toHaveAccessibleName('More, 1 script waiting');
      expect(within(moreKey()).getByTestId('badge')).toHaveTextContent('1');
      // So does the editor, in the sheet and in the drawer.
      press('Edit');
      expect(one()).toBe(false);
      press('Done');
      expect(one()).toBe(true);
      turn(false);
      expect(one()).toBe(false);
      turn(true);
      press('Ignore');
      rerender(<CallStage {...guest} />);
      rerender(<CallStage {...guest} incomingScript="The third" />);
      expect(one()).toBe(true);
      press(answer);
      rerender(<CallStage {...guest} />);
      expect(one()).toBe(false);
    });

    it('starts at the first line of the host’s script after Use it on an offer that came while reading', async () => {
      localStorage.setItem(SCRIPT, 'Mine');
      const { rerender } = await draw({ incomingScript: 'The first' });
      pressMore('Teleprompter');
      expect(region('Script from Maya')).toHaveTextContent('The first');
      press('Ignore');
      rerender(<CallStage {...guest} />);
      press('Stop scrolling');
      words().scrollTop = 900;
      rerender(<CallStage {...guest} incomingScript="The second" />);
      expect(words()).toHaveTextContent('Mine');
      press('Use it');
      expect(guest.onDismissScript).toHaveBeenCalledTimes(2);
      rerender(<CallStage {...guest} />);
      expect(words()).toHaveTextContent('The second');
      expect(words().scrollTop).toBe(0);
      expect(button('Stop scrolling')).toHaveFocus();
    });

    it('scrolls from the first line again when Start scrolling is pressed at the end', async () => {
      localStorage.setItem(SCRIPT, 'line\n'.repeat(200));
      await draw();
      vi.useFakeTimers();
      try {
        pressMore('Teleprompter');
        Object.defineProperty(words(), 'scrollHeight', { value: 5000 });
        words().scrollTop = 4999;
        act(() => void vi.advanceTimersByTime(100));
        press('Start scrolling');
        expect(words().scrollTop).toBe(0);
        act(() => void vi.advanceTimersByTime(1000));
        expect(words().scrollTop).toBeGreaterThan(0);
        expect(button('Stop scrolling')).toBeInTheDocument();
        // Anywhere else it goes on from its line.
        press('Stop scrolling');
        const at = words().scrollTop;
        press('Start scrolling');
        expect(words().scrollTop).toBe(at);
      } finally {
        vi.useRealTimers();
      }
    });

    it('scrolls with the size and the speed of the editor', async () => {
      localStorage.setItem(SCRIPT, 'line\n'.repeat(200));
      await draw();
      vi.useFakeTimers();
      try {
        pressMore('Teleprompter');
        press('Edit');
        fireEvent.change(screen.getByRole('slider', { name: 'Text size' }), { target: { value: '40' } });
        fireEvent.change(screen.getByRole('slider', { name: 'Scroll speed' }), { target: { value: '100' } });
        press('Done');
        expect(words().style.fontSize).toBe('40px');
        Object.defineProperty(words(), 'scrollHeight', { value: 5000 });
        act(() => void vi.advanceTimersByTime(1000));
        expect(words().scrollTop).toBeGreaterThan(90);
        expect(words().scrollTop).toBeLessThanOrEqual(100);
        press('Stop scrolling');
        const at = words().scrollTop;
        act(() => void vi.advanceTimersByTime(1000));
        expect(words().scrollTop).toBe(at);
      } finally {
        vi.useRealTimers();
      }
    });

    it('goes to the top of the stage with Top, the sheet closed and the focus on its Stop scrolling', async () => {
      localStorage.setItem(SCRIPT, 'line\n'.repeat(200));
      const cara = (n: number) => ({ peerId: `p-${n}`, name: `Cara ${n}`, role: 'guest' as const, stream: streamOf(`s-${n}`) });
      await draw({ remotePeers: [maya, cara(1), cara(2)] });
      const before = videos();
      pressMore('Teleprompter');
      press('Top, move the script to the top of the screen');
      expect(sheet('Teleprompter')).toBeNull();
      const stage = region('Teleprompter')!;
      expect(screen.getByTestId('stage-main')).toContainElement(stage);
      // Three tiles or more would put a text that nobody placed at the bottom.
      expect(stage).not.toHaveClass('mt-auto');
      expect(within(stage).getByRole('button', { name: 'Stop scrolling' })).toHaveFocus();
      videos().forEach((v, i) => expect(v === before[i]).toBe(true));
    });

    it('is the editor alone for a host, and for a guest in a wide window', async () => {
      localStorage.setItem(SCRIPT, 'Mine');
      const { rerender } = await draw({ role: 'host', canRecord: true });
      pressMore('Teleprompter');
      expect(field()).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
      rerender(<CallStage {...guest} />);
      expect(field()).toBeNull();
      turn(false);
      expect(field()).toBeInTheDocument();
    });
  });
});

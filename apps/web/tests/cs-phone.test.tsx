import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { axe } from './helpers/axe';
import { baseProps, moreKey, moreRow, pressMore } from './helpers/call-stage';

const streamOf = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
const maya = { peerId: 'p-maya', name: 'Maya Chen', role: 'host' as const, stream: streamOf('s-maya') };
const cara = { peerId: 'p-cara', name: 'Cara', role: 'guest' as const, stream: streamOf('s-cara') };
const guest = {
  ...baseProps,
  role: 'guest' as const,
  canRecord: false,
  remoteStream: maya.stream,
  remotePeers: [maya],
  onToggleMic: vi.fn(),
  onToggleCam: vi.fn(),
  onToggleScreen: vi.fn(),
  onEnd: vi.fn(),
};
const FIVE = ['Mic, turn off microphone', 'Camera, turn off camera', 'Camera options', 'Chat', 'More', 'Leave call'];

const bar = () => screen.getByRole('toolbar', { name: 'Call controls', hidden: true });
/** The bar's own keys, in page order, without the rows of an open menu. */
const keys = () =>
  Array.from(bar().querySelectorAll('button'))
    .filter((b) => !b.closest('[role="menu"]'))
    .map((b) => b.getAttribute('aria-label'));
const row = (name: string) => screen.getByRole('menuitem', { name });
const menu = (name: string) => screen.queryByRole('menu', { name });
const MIC_MENU = 'Microphone and speaker';
const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]:not([multiple])');
const photo = () => new File(['p'], 'p.png', { type: 'image/png' });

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

const getUserMedia = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  const device = (deviceId: string, label: string) => ({ deviceId, kind: 'audioinput', label, groupId: deviceId });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      getUserMedia,
      enumerateDevices: () => Promise.resolve([device('mic-1', 'Desk Mic'), device('mic-2', 'USB Mic')]),
    }),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

/** Waits for the device list too. */
async function draw(props: object = {}) {
  const view = render(<CallStage {...guest} {...props} />);
  await act(async () => {});
  return view;
}

describe('a guest’s bar on a phone', () => {
  beforeEach(() => void windowThatIs(true));

  it('has five keys that say what they do, and the camera’s arrow', async () => {
    const { container } = await draw();
    expect(keys()).toEqual(FIVE);
    expect(Array.from(bar().querySelectorAll('button'), (b) => b.textContent)).toEqual(['Mic', 'Camera', '', 'Chat', 'More', 'Leave']);
    expect(bar()).toHaveAttribute('data-five');
    for (const name of FIVE.filter((n) => n !== 'Camera options'))
      expect(screen.getByRole('button', { name })).toHaveClass('group-data-five/bar:flex-[1_0_44px]');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: FIVE[0]! }));
    fireEvent.click(screen.getByRole('button', { name: FIVE[1]! }));
    expect(keys().slice(0, 3)).toEqual(['Muted, turn on microphone', 'Camera off, turn on camera', 'Camera off options']);
  });

  it('has the same five in a take', async () => {
    await draw({ phase: 'recording', roomRecording: true });
    expect(keys()).toEqual(FIVE);
  });

  it.each([
    ['where the browser can share a screen', true, ['Share your screen', 'Present slides (PDF or pictures)', 'A photo or video']],
    ['where it cannot', false, ['Present slides (PDF or pictures)', 'A photo or video', 'Rear camera']],
  ])('keeps everything it gave up in More, %s', async (_where, screenShareSupported, rows) => {
    const { container, rerender } = await draw({ screenShareSupported });
    fireEvent.click(moreKey());
    const share = () => within(screen.getByRole('group', { name: 'Share' })).getAllByRole('menuitem').map((r) => r.textContent);
    expect(share()).toEqual(rows);
    expect(row('Microphone options')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    const direct = screenShareSupported ? 'Share your screen' : 'Rear camera';
    fireEvent.click(row(direct));
    expect(guest.onToggleScreen.mock.calls).toEqual([screenShareSupported ? [] : ['rear-camera']]);
    expect(menu('More')).toBeNull();
    expect(moreKey()).toHaveFocus();

    rerender(<CallStage {...guest} screenShareSupported={screenShareSupported} screenSharing />);
    fireEvent.click(moreKey());
    expect(share()).toEqual(['Stop sharing']);
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(row('Stop sharing'));
    expect(guest.onToggleScreen).toHaveBeenCalledTimes(2);
    expect(guest.onToggleScreen).toHaveBeenLastCalledWith();
    expect(moreKey()).toHaveFocus();

    rerender(<CallStage {...guest} phase="recording" />);
    expect(moreRow('Mark this moment')).toBeInTheDocument();
    expect(moreRow('Mark with a note')).toBeInTheDocument();
  });

  it('keeps the file field from the press on its row until a file is there, also when the phone is turned', async () => {
    const turn = windowThatIs(true);
    await draw();
    fireEvent.click(moreKey());
    const input = fileInput()!;
    const opened = vi.spyOn(input, 'click');
    fireEvent.click(row('A photo or video'));
    expect(opened).toHaveBeenCalledTimes(1);
    turn(false);
    expect(fileInput()).toBe(input);
    const file = photo();
    fireEvent.change(input, { target: { files: [file] } });
    expect(guest.onToggleScreen.mock.calls).toEqual([[file]]);
    expect(menu('More')).toBeNull();
    // Only now the bar is the wide one.
    expect(keys()).toContain('Mic options');
  });

  it('keeps the file field of the wide bar’s Share menu when the phone is turned upright', async () => {
    const turn = windowThatIs(false);
    await draw();
    fireEvent.click(screen.getByRole('button', { name: 'Share options' }));
    const input = fileInput()!;
    turn(true);
    expect(fileInput()).toBe(input);
    fireEvent.change(input, { target: { files: [photo()] } });
    expect(guest.onToggleScreen).toHaveBeenCalledTimes(1);
    expect(keys()).toEqual(FIVE);
  });

  it('says in the call why files cannot be presented', async () => {
    guest.onToggleScreen.mockResolvedValueOnce('Could not open this PDF.');
    await draw();
    fireEvent.click(moreKey());
    const slides = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;
    fireEvent.change(slides, { target: { files: [new File(['x'], 'deck.pdf', { type: 'application/pdf' })] } });
    expect((await screen.findAllByText('Could not open this PDF.')).length).toBeGreaterThan(0);
  });

  // The only way to close a recording when the room is gone.
  it.each(['removed', 'disconnected'] as const)('keeps Stop and save in the bar, not behind More: %s', async (recordingReason) => {
    const { container } = await draw({ phase: 'recording', recordingError: 'You were removed.', recordingReason });
    const stop = within(bar()).getByRole('button', { name: 'Stop and save my recording' });
    expect(stop).toHaveTextContent('Stop and save');
    expect(stop.closest('[role="menu"]')).toBeNull();
    expect(keys()).toHaveLength(FIVE.length + 1);
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(stop);
    expect(guest.onEnd).toHaveBeenCalledTimes(1);
  });
});

describe('the microphone menu without its arrow', () => {
  beforeEach(() => void windowThatIs(true));

  it('opens from More on its first row, and gives the focus to More on Escape and on Tab', async () => {
    const { container } = await draw();
    for (const key of ['Escape', 'Tab']) {
      pressMore('Microphone options');
      expect(menu('More')).toBeNull();
      expect(menu(MIC_MENU)).toBeInTheDocument();
      expect(screen.getByRole('menuitemradio', { name: 'Desk Mic' })).toHaveFocus();
      expect(await axe(container)).toHaveNoViolations();
      fireEvent.keyDown(document.activeElement!, { key });
      expect(menu(MIC_MENU)).toBeNull();
      expect(moreKey()).toHaveFocus();
    }
  });

  it('gives the focus to More after a microphone was chosen', async () => {
    const onSwitchMic = vi.fn().mockResolvedValue(undefined);
    await draw({ onSwitchMic });
    pressMore('Microphone options');
    await act(async () => fireEvent.click(screen.getByRole('menuitemradio', { name: 'USB Mic' })));
    expect(onSwitchMic.mock.calls).toEqual([['mic-2']]);
    expect(menu(MIC_MENU)).toBeNull();
    expect(moreKey()).toHaveFocus();
  });

  it('gives the focus to More when the microphone test closes', async () => {
    await draw();
    pressMore('Microphone options');
    fireEvent.click(row('Test your mic'));
    const test = screen.getByRole('dialog', { name: 'Test your mic' });
    fireEvent.click(within(test).getByRole('button', { name: 'Close' }));
    expect(moreKey()).toHaveFocus();
  });

  it('opens on its first row when the host asks, over a closed chat, and also when it is open already', async () => {
    await draw({ helpAsk: 'microphone', onDismissHelpAsk: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    const choose = () => fireEvent.click(screen.getByRole('button', { name: 'Choose microphone' }));
    for (let i = 0; i < 2; i++) {
      choose();
      expect(screen.queryByRole('dialog', { name: 'Chat' })).toBeNull();
      expect(screen.getByRole('menuitemradio', { name: 'Desk Mic' })).toHaveFocus();
      screen.getByRole('button', { name: 'Choose microphone' }).focus();
    }
  });

  it('leaves another question of the host’s alone when it is opened from More', async () => {
    const onDismissHelpAsk = vi.fn();
    await draw({ helpAsk: 'camera', onDismissHelpAsk });
    pressMore('Microphone options');
    expect(onDismissHelpAsk).not.toHaveBeenCalled();
  });
});

describe('everybody else’s bar on a phone', () => {
  const host = { ...guest, role: 'host' as const, canRecord: true, remotePeers: [cara], onMutePeer: vi.fn(), onSetPeerRecorded: vi.fn() };
  it.each([
    ['a host', host, ['Mic, turn off microphone', 'Mic options', 'Camera, turn off camera', 'Camera options', 'Share, present your screen', 'Share options', 'Chat', 'People', 'Start recording', 'Choose who is recorded', 'More', 'Leave call']],
    ['a producer', { ...guest, role: 'producer' as const }, ['Chat', 'People', 'More', 'Leave call']],
    ['a Present-only device', { ...guest, companion: true }, ['Share, present your screen', 'Share options', 'Chat', 'Leave call']],
  ])('keeps the keys of %s', (_who, props, names) => {
    windowThatIs(true);
    render(<CallStage {...props} />);
    expect(keys()).toEqual(names);
    expect(bar()).not.toHaveAttribute('data-five');
    if (_who === 'a Present-only device') return;
    fireEvent.click(moreKey());
    expect(screen.queryByRole('group', { name: 'Share' }) !== null).toBe(_who === 'a producer');
    expect(screen.queryByRole('menuitem', { name: 'Microphone options' })).toBeNull();
  });

  it('is a guest’s own bar as soon as the window is wide', () => {
    windowThatIs(false);
    render(<CallStage {...guest} />);
    expect(keys()).toContain('Mic options');
    expect(keys()).toContain('Share options');
  });
});

describe('a phone that is turned', () => {
  const videos = () => Array.from(document.querySelectorAll('video'));

  it('gets other keys and calls no device', async () => {
    const turn = windowThatIs(true);
    await draw({ phase: 'recording', roomRecording: true });
    const before = videos();
    expect(before).toHaveLength(2);
    turn(false);
    expect(keys()).toContain('Mic options');
    turn(true);
    expect(keys()).toEqual(FIVE);
    expect(videos()).toEqual(before);
    videos().forEach((v, i) => expect(v === before[i]).toBe(true));
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(guest.onToggleMic).not.toHaveBeenCalled();
    expect(guest.onToggleCam).not.toHaveBeenCalled();
  });

  it('keeps the pictures when chat opens and closes, and when a third person comes and goes', async () => {
    windowThatIs(true);
    const { rerender } = await draw();
    const [theirs, mine] = videos();
    const same = () => {
      const now = videos();
      expect(now[0] === theirs).toBe(true);
      expect(now.at(-1) === mine).toBe(true);
    };
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    same();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Chat' })).getByRole('button', { name: 'Close' }));
    same();
    rerender(<CallStage {...guest} remotePeers={[maya, cara]} />);
    expect(videos()).toHaveLength(3);
    same();
    rerender(<CallStage {...guest} />);
    expect(videos()).toHaveLength(2);
    same();
  });

  // On the page itself one letter switches the microphone.
  it('hands the focus to More when the key that had it is gone', async () => {
    const turn = windowThatIs(false);
    await draw();
    screen.getByRole('button', { name: 'Mic options' }).focus();
    turn(true);
    expect(moreKey()).toHaveFocus();
  });
});

describe('the stage above a phone’s sheet', () => {
  it('ends where the sheet begins, on the keyboard too, and fills the stage without one', () => {
    windowThatIs(true);
    vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { height: window.innerHeight - 300, scale: 1 }));
    render(<CallStage {...guest} />);
    // The box in stage-main that holds the pictures.
    const main = screen.getByTestId('stage-main');
    const box = () => Array.from(main.children).find((c) => c.querySelector('video')) as HTMLElement;
    const before = box();
    expect(before).toHaveClass('absolute', 'inset-x-0', 'top-0', 'bottom-0');
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(box() === before).toBe(true);
    expect(box()).not.toHaveClass('bottom-0');
    expect(box().style.getPropertyValue('--kb')).toBe('300px');
    // One edge for the pictures and the notices.
    const edge = (el: Element) => Array.from(el.classList).filter((c) => c.includes('bottom-[')).filter((c) => !c.startsWith('sm:'));
    expect(edge(box())).toEqual(edge(screen.getByTestId('notice-tray').parentElement!));
    expect(edge(box())).toHaveLength(2);
  });
});

describe('the status bar on a phone', () => {
  const HINT = 'The host starts the recording — you’ll be captured automatically.';
  const status = () => screen.getByTestId('status-bar');

  it('shows a guest the mark, the badge and the number of people, and says the rest', async () => {
    windowThatIs(true);
    const { container } = await draw({ recordUnavailableReason: HINT });
    expect(status()).not.toHaveTextContent('abc-defg-hij');
    expect(within(status()).getByText('openMeet')).toHaveClass('sr-only');
    expect(within(status()).getByText(HINT)).toHaveClass('sr-only');
    expect(within(status()).getByText('The host may record this call')).toBeInTheDocument();
    expect(within(status()).getByText(/in the call$/).parentElement).toHaveTextContent(/^2 people in the call$/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps a warning in words in view', () => {
    windowThatIs(true);
    render(<CallStage {...guest} phase="recording" unprotectedRecording />);
    const warning = within(status()).getByText('This take isn’t protected if the browser crashes.');
    expect(warning.closest('.sr-only')).toBeNull();
  });

  it('keeps the room’s name for a host, who shares it from there, beside the mark', () => {
    const turn = windowThatIs(true);
    render(<CallStage {...baseProps} />);
    expect(within(status()).getByText('abc-defg-hij')).toBeInTheDocument();
    expect(within(status()).getByText('openMeet')).toHaveClass('sr-only');
    turn(false);
    expect(status()).toHaveTextContent(/^openMeet/);
    expect(within(status()).getByText('openMeet')).not.toHaveClass('sr-only');
  });

  it('gives a guest in a wide window the room’s name and the words', () => {
    windowThatIs(false);
    render(<CallStage {...guest} recordUnavailableReason={HINT} />);
    expect(within(status()).getByText('abc-defg-hij')).toBeInTheDocument();
    expect(within(status()).getByText(HINT)).not.toHaveClass('sr-only');
  });
});

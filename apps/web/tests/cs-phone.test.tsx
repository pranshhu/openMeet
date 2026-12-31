import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { CallStage } from '@/components/CallStage';
import { axe } from './helpers/axe';
import { baseProps, doneProps, guestFile, moreKey, moreRow, pressMore, remoteMsg } from './helpers/call-stage';
import { liveRegion, onScreen, spoken } from './helpers/announce';
import { notices } from './helpers/notices';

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
    expect(moreRow('Microphone options')).toBeInTheDocument();
    pressMore('Share');
    expect(within(menu('Present options')!).getAllByRole('menuitem').map((r) => r.textContent)).toEqual(rows);
    expect(await axe(container)).toHaveNoViolations();

    const direct = screenShareSupported ? 'Share your screen' : 'Rear camera';
    fireEvent.click(row(direct));
    expect(guest.onToggleScreen.mock.calls).toEqual([screenShareSupported ? [] : ['rear-camera']]);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(moreKey()).toHaveFocus();

    rerender(<CallStage {...guest} screenShareSupported={screenShareSupported} screenSharing />);
    fireEvent.click(moreKey());
    expect(screen.queryByRole('menuitem', { name: 'Share' })).toBeNull();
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
    pressMore('Share');
    const input = fileInput()!;
    const opened = vi.spyOn(input, 'click');
    fireEvent.click(row('A photo or video'));
    expect(opened).toHaveBeenCalledTimes(1);
    turn(false);
    expect(fileInput()).toBe(input);
    const file = photo();
    fireEvent.change(input, { target: { files: [file] } });
    expect(guest.onToggleScreen.mock.calls).toEqual([[file]]);
    expect(screen.queryByRole('menu')).toBeNull();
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
    guest.onToggleScreen.mockResolvedValueOnce('It couldn’t be opened.');
    await draw();
    pressMore('Share');
    const slides = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;
    fireEvent.change(slides, { target: { files: [new File(['x'], 'deck.pdf', { type: 'application/pdf' })] } });
    expect((await screen.findAllByText('It couldn’t be opened.')).length).toBeGreaterThan(0);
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

describe('the line above the pictures on a phone', () => {
  type Props = Partial<ComponentProps<typeof CallStage>>;
  const row = () => screen.getByTestId('stage-line');
  const status = () => screen.getByTestId('status-bar');
  const main = () => screen.getByTestId('stage-main');
  const KEEP = 'Keep this tab open and in front.';
  let n = 0;
  const arrives = () => [{ key: 'own:camera', track: 'camera' as const, bytes: (n += 1000), acked: n }];
  const stands = () => [{ key: 'own:camera', track: 'camera' as const, bytes: (n += 1000), acked: 5 }];
  const kept = () => [{ key: 'own:camera', track: 'camera' as const, bytes: (n += 1000), acked: 0, stopped: true, deferred: true }];
  const take = { hostName: 'Maya', phase: 'recording' as const, roomRecording: true, readTrackHealth: arrives };
  const over = { hostName: 'Maya', phase: 'done' as const };
  const gone = { ...take, remotePeers: [], readTrackHealth: stands };
  const REACHED = 'Your recording reached Maya';
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  /** What holds these words for the eye, wherever it is. */
  const holders = (words: string) => screen.queryAllByText(words).filter((el) => !el.closest('.sr-only'));

  afterEach(() => void vi.useRealTimers());

  it.each<[string, Props, string, boolean]>([
    ['reaching the host', take, 'Your recording is reaching Maya', true],
    ['not reaching the host', { ...take, readTrackHealth: stands }, 'Your recording isn’t reaching Maya', true],
    ['muted by the host', { ...take, hostMuted: true }, 'Your recording is silent', true],
    ['sent later', { ...take, readTrackHealth: kept, sendLater: true }, 'Your recording is offered to Maya after the take', true],
    ['removed by the host while it still records', { ...gone, recordingError: 'You were removed.', recordingReason: 'removed' }, 'Your recording isn’t reaching Maya', true],
    ['the host is gone', { ...gone, recordingError: 'The host is gone.', recordingReason: 'host-gone' }, 'Your recording isn’t reaching Maya', true],
    ['saving', { hostName: 'Maya', phase: 'finalizing' }, 'Keep this tab open', false],
    ['over and confirmed', over, REACHED, false],
    ['over and not confirmed', { ...over, backupUnsent: true }, 'Your recording may not have reached Maya', false],
  ])('says there what a computer says in the status bar, once: %s', async (_, props, words, second) => {
    vi.useFakeTimers();
    const turn = windowThatIs(false);
    render(<CallStage {...guest} {...props} />);
    pass(20_000);
    expect(within(status()).getByText(words)).toBeInTheDocument();
    expect(screen.queryByTestId('stage-line')).toBeNull();
    expect(screen.queryByText(KEEP)).toBeNull();
    turn(true);
    pass(1000);
    expect(holders(words)).toHaveLength(1);
    expect(row()).toContainElement(holders(words)[0]!);
    expect(within(row()).queryByText(KEEP) !== null).toBe(second);
  });

  const present = { ...take, companion: true, links: { 'p-maya': { up: true, lostAt: null } } };
  it.each<[string, Props]>([
    ['a guest set as not recorded', { phase: 'in-call', roomRecording: true, notRecorded: true }],
    ['a producer', { role: 'producer', phase: 'in-call', roomRecording: true }],
    ['a Present-only device that shares nothing', { ...present, readTrackHealth: () => [] }],
    ['the host', { ...take, role: 'host', canRecord: true }],
    ['a guest before a take', { phase: 'in-call' }],
    ['a guest while a take is saved', { phase: 'finalizing' }],
    ['a guest after a take', { phase: 'done' }],
  ])('never asks %s to keep the tab in front', (_, props) => {
    vi.useFakeTimers();
    windowThatIs(true);
    render(<CallStage {...guest} {...props} />);
    pass(2000);
    expect(row()).toBeInTheDocument();
    expect(screen.queryByText(KEEP)).toBeNull();
  });

  it('asks it of a Present-only device whose share is recorded', () => {
    vi.useFakeTimers();
    windowThatIs(true);
    const shared = () => [{ key: 'own:screen:1', track: 'screen' as const, bytes: (n += 1000), acked: 0 }];
    render(<CallStage {...guest} {...present} screenSharing readTrackHealth={shared} />);
    pass(2000);
    expect(within(row()).getByText('Your screen is reaching Maya')).toBeInTheDocument();
    expect(within(row()).getByText(KEEP)).toBeInTheDocument();
  });

  it('stands over the pictures and their notices, in one red border with them, and is there before its first words', () => {
    windowThatIs(true);
    const { rerender } = render(<CallStage {...guest} />);
    const line = row();
    expect(line).toBeEmptyDOMElement();
    expect(line).toHaveAttribute('aria-live', 'polite');
    expect(line.nextElementSibling).toBe(main());
    expect(line).toHaveClass('border-transparent');
    rerender(<CallStage {...guest} {...take} />);
    expect(row()).toBe(line);
    expect(line).toHaveClass('relative', 'border-2', 'border-b-0', 'border-rec');
    // A layer of its own would hold the open list under a red notice.
    expect(line.className).not.toMatch(/(^|\s)z-/);
    expect(main()).toHaveClass('border-2', 'border-t-0', 'border-rec');
  });

  it('says a sentence of the bar or of a notice not once more', () => {
    windowThatIs(true);
    const { rerender } = render(<CallStage {...guest} {...take} phase="finalizing" />);
    const live = (words: string) => within(row()).getByText(words).closest('[aria-live]');
    expect(live('Keep this tab open')).toHaveAttribute('aria-live', 'off');
    rerender(<CallStage {...guest} {...over} />);
    expect(live(REACHED)).toHaveAttribute('aria-live', 'off');
  });

  it('keeps every picture the same through a take and across 640 px', () => {
    const turn = windowThatIs(true);
    const { rerender } = render(<CallStage {...guest} />);
    const videos = () => Array.from(document.querySelectorAll('video'));
    const before = videos();
    expect(before).toHaveLength(2);
    const same = () => {
      expect(videos()).toHaveLength(2);
      videos().forEach((v, i) => expect(v === before[i]).toBe(true));
    };
    rerender(<CallStage {...guest} {...take} />);
    same();
    rerender(<CallStage {...guest} {...take} hostMuted />);
    same();
    turn(false);
    same();
    turn(true);
    same();
    rerender(<CallStage {...guest} {...take} phase="finalizing" />);
    same();
    rerender(<CallStage {...guest} {...over} />);
    same();
  });

  it('opens the list of files there, which the keyboard scrolls, and Escape closes it', async () => {
    windowThatIs(true);
    const { container } = render(<CallStage {...guest} {...take} />);
    const list = within(row()).getByTestId('track-health') as HTMLDetailsElement;
    const line = list.querySelector('summary')!;
    fireEvent.click(line);
    expect(list.open).toBe(true);
    const files = within(row()).getByTestId('track-health-panel');
    expect(files).toHaveAttribute('tabindex', '0');
    expect(await axe(container)).toHaveNoViolations();
    act(() => files.focus());
    fireEvent.keyDown(files, { key: 'Escape' });
    expect(list.open).toBe(false);
    expect(line).toHaveFocus();
  });

  it('opens the safety copy after a take', () => {
    windowThatIs(true);
    render(<CallStage {...guest} {...over} lastTakeBackups={[guestFile()]} />);
    fireEvent.click(within(row()).getByRole('button', { name: REACHED }));
    expect(screen.getByRole('dialog', { name: 'Your safety copy' })).toBeInTheDocument();
  });

  it('is a key to a sheet on the host’s page, in a take and after it, and gets the focus back', async () => {
    windowThatIs(true);
    const own = () => [{ key: 'own:camera', track: 'camera' as const, bytes: 1 }];
    const host = { ...doneProps, remotePeers: [cara] };
    const { container, rerender } = render(<CallStage {...host} phase="recording" summary={null} readTrackHealth={own} />);
    const opens = (name: string, title: string) => {
      const line = () => within(row()).getByRole('button', { name });
      act(() => line().focus());
      fireEvent.click(line());
      const sheet = screen.getByRole('dialog', { name: title });
      expect(line()).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
      expect(line()).toHaveFocus();
    };
    opens('Tracks starting', 'Tracks');
    expect(await axe(container)).toHaveNoViolations();
    rerender(<CallStage {...host} />);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Take' })).getByRole('button', { name: 'Close' }));
    opens('Take 2 saved', 'Take');
  });

  it.each([
    ['a guest’s list', { ...guest, ...take }],
    ['the host’s button', { ...doneProps, phase: 'recording' as const, summary: null, readTrackHealth: arrives }],
  ])('keeps the focus that is on it across 640 px: %s', (_, props) => {
    const turn = windowThatIs(false);
    render(<CallStage {...props} />);
    const line = () => {
      const el = screen.getByTestId('track-health');
      return el.querySelector('summary') ?? el;
    };
    act(() => line().focus());
    for (const narrow of [true, false]) {
      turn(narrow);
      expect(line()).toHaveFocus();
    }
  });

  // On the page itself one letter switches the microphone.
  it('keeps the focus that is in the open list of files: on the line across 640 px', () => {
    const turn = windowThatIs(false);
    render(<CallStage {...guest} {...take} />);
    const line = () => screen.getByTestId('track-health').querySelector('summary')!;
    for (const narrow of [true, false]) {
      fireEvent.click(line());
      act(() => screen.getByTestId('track-health-panel').focus());
      turn(narrow);
      expect(line()).toHaveFocus();
    }
  });

  it.each([true, false])('gives the focus that is in the open list of files to Chat when the take ends (narrow: %s)', (narrow) => {
    windowThatIs(narrow);
    const { rerender } = render(<CallStage {...guest} {...take} />);
    act(() => screen.getByTestId('track-health-panel').focus());
    rerender(<CallStage {...guest} {...take} phase="finalizing" />);
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveFocus();
  });
});

describe('the preview of a chat message on a phone', () => {
  const WORDS = 'please unmute';
  const previews = () => screen.queryAllByText(WORDS, onScreen).flatMap((el) => el.closest('button') ?? []);
  const tray = () => screen.getByTestId('notice-tray');
  const seen = vi.fn();
  beforeEach(() => {
    // Newer browsers answer with a promise, which is no clean-up for an effect.
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, how) {
      seen(this, how);
      return Promise.resolve();
    };
  });
  afterEach(() => void Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'));

  const inTake = { ...guest, hostName: 'Maya', phase: 'recording' as const, roomRecording: true };
  const twoWarnings = { ...inTake, hostMuted: true, unprotectedRecording: true };
  const knock = {
    ...baseProps,
    remotePeers: [cara],
    phase: 'recording' as const,
    unprotectedRecording: true,
    onAdmit: vi.fn(),
    roomAccess: { locked: false, waitingRoom: true, passcode: false, waiting: [{ peerId: 'w-1', displayName: 'Wanda', role: 'guest' as const }] },
  };
  it.each<[string, ComponentProps<typeof CallStage>, boolean]>([
    ['nothing else', guest, false],
    ['two warnings', twoWarnings, false],
    ['a red notice', { ...twoWarnings, recordingError: 'The host is gone.', recordingReason: 'host-gone' }, false],
    ['a knock', knock, false],
    ['the note field', twoWarnings, true],
  ])('stands in the column of the notices, right over the warnings: %s', (_, props, note) => {
    windowThatIs(true);
    const { rerender } = render(<CallStage {...props} />);
    if (note) fireEvent.keyDown(window, { key: 'n' });
    expect(document.querySelector('[data-note]') !== null).toBe(note);
    rerender(<CallStage {...props} messages={[remoteMsg(WORDS, 'Maya')]} />);
    expect(previews()).toHaveLength(1);
    const box = previews()[0]!.parentElement!;
    expect(box.parentElement).toBe(tray());
    // After the free space, which has the same order. The warnings have the next one.
    expect(box).toHaveClass('order-4', 'pointer-events-auto');
    expect(box).not.toHaveClass('absolute');
    expect(tray().querySelector(':scope > .flex-1')!.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // For a column that is too low for all of them, and scrolls.
    expect(seen).toHaveBeenLastCalledWith(box, { block: 'nearest' });
    fireEvent.click(previews()[0]!);
    expect(screen.getByRole('dialog', { name: 'Chat' })).toBeInTheDocument();
    expect(previews()).toEqual([]);
  });

  it('stays where it was in a wide window and over an open sheet', () => {
    const turn = windowThatIs(false);
    const { rerender } = render(<CallStage {...twoWarnings} />);
    const place = () => {
      expect(previews()).toHaveLength(1);
      expect(tray()).not.toContainElement(previews()[0]!);
      expect(previews()[0]!.parentElement).toHaveClass('absolute', 'left-4', 'z-30');
    };
    rerender(<CallStage {...twoWarnings} messages={[remoteMsg(WORDS, 'Maya')]} />);
    place();
    expect(seen).not.toHaveBeenCalled();
    turn(true);
    expect(previews()).toHaveLength(1);
    expect(tray()).toContainElement(previews()[0]!);
    fireEvent.click(moreKey());
    place();
  });

  it('is said once, as in a wide window', () => {
    windowThatIs(true);
    const page = (messages: ReturnType<typeof remoteMsg>[]) => (
      <>
        <CallStage {...guest} messages={messages} />
        <Announcer />
      </>
    );
    const { rerender } = render(page([]));
    const said = spoken();
    rerender(page([remoteMsg(WORDS, 'Maya')]));
    expect(said()).toEqual([`To everyone: Maya: ${WORDS}`]);
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
    expect(previews()[0]!.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
  });
});

describe('a panel that opens by itself after a take on a phone', () => {
  it.each(['Leave call', 'End & save recording'])('takes the focus that was on a key of the bar, which it hides: %s', (name) => {
    windowThatIs(true);
    const recording = { ...doneProps, phase: 'recording' as const, summary: null };
    const { rerender } = render(<CallStage {...recording} />);
    act(() => screen.getByRole('button', { name }).focus());
    rerender(<CallStage {...recording} phase="finalizing" />);
    rerender(<CallStage {...doneProps} />);
    expect(screen.getByRole('dialog', { name: 'Take' })).toHaveFocus();
  });
});

describe('the note about the background on a phone', () => {
  const PHONE = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, 'hidden');
  });

  let hidden = false;
  function onDevice(agent: string) {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
    Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true });
    vi.useFakeTimers();
  }
  function awayFor10s() {
    for (const away of [true, false]) {
      act(() => {
        hidden = away;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      if (away) act(() => void vi.advanceTimersByTime(10_000));
    }
  }

  // The words go by the device, the place by the width.
  it.each([true, false])('says to keep the tab in front, without seconds, and can be sent away (narrow: %s)', async (narrow) => {
    windowThatIs(narrow);
    onDevice(PHONE);
    const { container } = render(<CallStage {...guest} phase="recording" />);
    awayFor10s();
    const note = notices('warn')[0]!;
    expect(within(note).getByText('Keep this tab in front')).toBeInTheDocument();
    expect(within(note).getByText('Your phone may stop recording while openMeet is in the background.')).toBeInTheDocument();
    expect(note).not.toHaveTextContent(/10 s|This tab was/);
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(within(note).getByRole('button', { name: 'Dismiss' }));
    expect(notices('warn')).toEqual([]);
  });

  const TITLE = 'Keep this tab in front';
  it('goes with the take, and the next take neither shows nor says it', () => {
    windowThatIs(true);
    onDevice(PHONE);
    const page = (phase: 'recording' | 'finalizing' | 'done') => (
      <>
        <CallStage {...guest} phase={phase} />
        <Announcer />
      </>
    );
    const { rerender } = render(page('recording'));
    awayFor10s();
    expect(screen.getByText(TITLE)).toBeInTheDocument();
    rerender(page('finalizing'));
    expect(screen.queryByText(TITLE)).toBeNull();
    rerender(page('done'));
    act(() => void vi.advanceTimersByTime(10_000));
    const said = spoken();
    rerender(page('recording'));
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(said().join()).not.toContain(TITLE);
  });

  it('is not for a Present-only phone that shares nothing', () => {
    windowThatIs(true);
    onDevice(PHONE);
    render(<CallStage {...guest} companion phase="recording" roomRecording readTrackHealth={() => []} />);
    awayFor10s();
    expect(notices('warn')).toEqual([]);
  });

  it('is there for a host whose phone records', () => {
    windowThatIs(true);
    onDevice(PHONE);
    render(<CallStage {...baseProps} phase="recording" />);
    awayFor10s();
    expect(screen.getByText(TITLE)).toBeInTheDocument();
  });

  it('is about the past on a computer, and stays after the take', () => {
    windowThatIs(false);
    onDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0');
    const { rerender } = render(<CallStage {...guest} phase="recording" />);
    awayFor10s();
    rerender(<CallStage {...guest} phase="done" />);
    expect(screen.getByText('This tab was in the background for 10 s')).toBeInTheDocument();
  });
});

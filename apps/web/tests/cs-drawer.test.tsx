import { StrictMode, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import type { RoomAccess } from '@/lib/room-access';
import type { PresentedSlides } from '@/lib/slides';
import { axe } from './helpers/axe';
import { baseProps, bobPeer, doneProps, fromPat, patPeer, pressMore, remoteMsg, takeLine } from './helpers/call-stage';

type Props = ComponentProps<typeof CallStage>;
const host = { ...baseProps, remotePeers: [bobPeer], onMutePeer: vi.fn() } satisfies Partial<Props>;
const access: RoomAccess = { locked: false, waitingRoom: false, passcode: false, waiting: [] };

const barKey = (name: string | RegExp) => within(screen.getByRole('toolbar', { name: 'Call controls' })).getByRole('button', { name });
const press = (name: string | RegExp) => {
  // A press focuses the key first, as it does in a browser.
  act(() => barKey(name).focus());
  fireEvent.click(barKey(name));
};
const tab = (name: string) => screen.getByRole('tab', { name });
const panel = (name: string) => screen.queryByRole('tabpanel', { name });

/** A window that is a phone's or not, with a mouse or not; the returned function changes its width. */
function windowThatIs(narrow: boolean, pointer = 'fine') {
  const query = Object.assign(new EventTarget(), { matches: narrow });
  vi.stubGlobal('matchMedia', (q: string) =>
    q === '(max-width: 639px)' ? query : { matches: q === `(pointer: ${pointer})` }
  );
  return (next: boolean) =>
    act(() => {
      query.matches = next;
      query.dispatchEvent(new Event('change'));
    });
}
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('CallStage: the panel at the right', () => {
  it('stands beside the stage, over the bar, and closes on the key of the panel it shows', async () => {
    const { container } = render(<CallStage {...host} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    press('Chat');
    expect(panel('Chat')).toBeInTheDocument();
    const bar = screen.getByRole('toolbar', { name: 'Call controls' });
    const body = screen.getByTestId('stage-column').parentElement!;
    expect(body).toContainElement(screen.getByTestId('chat-column'));
    expect(body).not.toContainElement(bar);
    expect(body.nextElementSibling).toContainElement(bar);
    // A layer of its own would hold a red notice under the bar.
    for (const el of [body, screen.getByTestId('stage-column')]) expect(el.className).not.toMatch(/(^|\s)z-/);
    expect(await axe(container)).toHaveNoViolations();
    press('Chat');
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('is in a landmark with a name, and so are the notices, in the nodes that were there', async () => {
    const { container, rerender } = render(<CallStage {...host} />);
    const pictures = [...container.querySelectorAll('video')];
    press('Chat');
    rerender(<CallStage {...host} recordingError="Recording failed: x" recordingReason="failed" />);
    const landmark = screen.getByRole('complementary', { name: 'Call panel' });
    expect(landmark).toContainElement(screen.getByRole('tablist', { name: 'Call panels' }));
    expect(landmark).toContainElement(panel('Chat'));
    expect(screen.getByRole('region', { name: 'Notices' })).toContainElement(screen.getByTestId('notice-tray'));
    expect([...container.querySelectorAll('video')]).toEqual(pictures);
    // Off in this helper's library, for tests of a part of a page.
    expect(await axe(container, { rules: { region: { enabled: true } } })).toHaveNoViolations();
  });

  it('swaps the panel on another key or tab, and offers each tab when its key is there', async () => {
    const { container, rerender } = render(<CallStage {...host} />);
    const drawer = () => screen.getByRole('tablist').parentElement!.parentElement!;
    press('Chat');
    const first = drawer();
    press('People');
    expect(panel('People')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-column')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(tab('Chat'));
    expect(panel('Chat')).toBeInTheDocument();
    expect(drawer()).toBe(first);
    const names = () => screen.getAllByRole('tab').map((t) => t.textContent);
    expect(names()).toEqual(['Chat', 'People', 'Show']);
    rerender(<CallStage {...host} phase="done" summary={doneProps.summary} />);
    expect(names()).toEqual(['Chat', 'People', 'Show', 'Take']);
    rerender(<CallStage {...host} role="guest" />);
    expect(names()).toEqual(['Chat', 'Show']);
  });

  it('says on the keys of Chat and People whether their panel is open', () => {
    render(<CallStage {...host} roomAccess={{ ...access, waiting: [{ peerId: 'w', displayName: 'Wren', role: 'guest' }] }} />);
    const state = () => [barKey('Chat'), barKey('People, 1 waiting to join')].map((k) => k.getAttribute('aria-expanded'));
    expect(state()).toEqual(['false', 'false']);
    press('People, 1 waiting to join');
    expect(state()).toEqual(['false', 'true']);
    expect(barKey('Chat')).not.toHaveAttribute('aria-haspopup');
  });

  it('takes the focus into the message field with a mouse, else to the tab', () => {
    windowThatIs(false, 'fine');
    const { unmount } = render(<CallStage {...host} />);
    press('Chat');
    expect(screen.getByLabelText('Message')).toHaveFocus();
    press('People');
    expect(tab('People')).toHaveFocus();
    unmount();
    windowThatIs(false, 'coarse');
    render(<CallStage {...host} />);
    press('Chat');
    expect(tab('Chat')).toHaveFocus();
  });

  it('takes the focus into the field from C and from the chat pop-up too', () => {
    windowThatIs(false);
    const { rerender } = render(<CallStage {...host} />);
    fireEvent.keyDown(document.body, { key: 'c' });
    expect(screen.getByLabelText('Message')).toHaveFocus();
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' });
    rerender(<CallStage {...host} messages={[remoteMsg('Hello world', 'Bob')]} />);
    fireEvent.click(screen.getByRole('button', { name: /Hello world/ }));
    expect(screen.getByLabelText('Message')).toHaveFocus();
  });

  it('keeps the focus on the tabs when C or an arrow shows Chat from the People tab', () => {
    windowThatIs(false);
    render(<CallStage {...host} />);
    press('People');
    fireEvent.keyDown(tab('People'), { key: 'c' });
    expect(tab('Chat')).toHaveFocus();
    fireEvent.keyDown(tab('Chat'), { key: 'ArrowRight' });
    fireEvent.keyDown(tab('People'), { key: 'ArrowLeft' });
    expect(tab('Chat')).toHaveFocus();
  });

  it('takes no focus later on, after the tab that is shown already was pressed', () => {
    windowThatIs(false);
    const { rerender } = render(<CallStage {...host} />);
    press('Chat');
    fireEvent.click(tab('Chat'));
    act(() => barKey('Leave call').focus());
    rerender(<CallStage {...host} lowPower />);
    expect(barKey('Leave call')).toHaveFocus();
  });

  it.each([
    ['Close panel', () => fireEvent.click(screen.getByRole('button', { name: 'Close panel' }))],
    ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
  ])('closes on %s and gives the focus to the key of the panel it showed', async (_way, close) => {
    render(<CallStage {...host} phase="done" summary={doneProps.summary} />);
    for (const [name, key] of [['Chat', () => barKey('Chat')], ['People', () => barKey('People')], ['Take', takeLine]] as const) {
      if (!panel(name)) fireEvent.click(key());
      act(() => tab(name).focus());
      close();
      expect(screen.queryByRole('tablist')).toBeNull();
      await waitFor(() => expect(key()).toHaveFocus());
    }
  });

  it('leaves the focus on what is outside the panel when C closes it, and gives one that was on a tab to the key', () => {
    render(<CallStage {...host} />);
    press('Chat');
    act(() => barKey('Leave call').focus());
    fireEvent.keyDown(barKey('Leave call'), { key: 'c' });
    expect(panel('Chat')).toBeNull();
    expect(barKey('Leave call')).toHaveFocus();
    press('Chat');
    fireEvent.keyDown(tab('Chat'), { key: 'c' });
    expect(barKey('Chat')).toHaveFocus();
  });

  it('keeps room for the message field under the tabs in a low window, where the page scrolls', () => {
    render(<CallStage {...host} />);
    const row = () => screen.getByTestId('stage-column').parentElement;
    expect(row()).not.toHaveClass('min-h-[max(15rem,35rem_-_560px)]');
    press('Chat');
    expect(row()).toHaveClass('min-h-[max(15rem,35rem_-_560px)]');
  });

  const deck = () =>
    ({
      count: 3,
      index: 0,
      show: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      stream: Object.assign(new EventTarget(), { id: 'deck' }) as unknown as MediaStream,
    }) satisfies PresentedSlides;

  it.each([
    ['the host’s tab', {}, () => screen.getByRole('tabpanel', { name: 'Tracks' }).querySelector('[tabindex="0"]')!],
    ['a guest’s list', { role: 'guest' as const }, () => screen.getByTestId('track-health-panel')],
  ])('scrolls the files with Page Up and Page Down, and turns no slides: %s', (_, who, list) => {
    const slides = deck();
    const readTrackHealth = () => [{ key: 'own:camera', track: 'camera' as const, bytes: 1 }];
    render(<CallStage {...host} {...who} phase="recording" readTrackHealth={readTrackHealth} screenSharing slides={slides} />);
    const line = screen.getByTestId('track-health');
    fireEvent.click(line.querySelector('summary') ?? line);
    for (const key of ['PageDown', 'PageUp']) {
      // True: the browser still scrolls.
      expect(fireEvent.keyDown(list(), { key })).toBe(true);
    }
    expect(slides.show).not.toHaveBeenCalled();
    fireEvent.keyDown(list(), { key: 'ArrowRight' });
    expect(slides.show).toHaveBeenCalledTimes(1);
  });

  it('does not turn the slides that this page shows with an arrow on a tab', () => {
    const slides = deck();
    render(<CallStage {...host} screenSharing slides={slides} />);
    press('People');
    fireEvent.keyDown(tab('People'), { key: 'ArrowRight' });
    fireEvent.keyDown(tab('Chat'), { key: 'ArrowRight' });
    expect(slides.show).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(slides.show).toHaveBeenCalledTimes(1);
  });

  it('stays open with the text on the stage in a wide window', () => {
    localStorage.setItem('om_prompter_abc-defg-hij', 'Hello');
    render(<CallStage {...host} />);
    pressMore('Teleprompter');
    fireEvent.click(screen.getByRole('button', { name: 'Read on stage' }));
    for (const name of ['Chat', 'People']) {
      press(name);
      expect(panel(name)).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Teleprompter' })).toBeInTheDocument();
    }
  });

  it('keeps the draft and the chosen person across a swap, and an arrow to Chat chooses a private sender too', () => {
    const props = { ...host, remotePeers: [bobPeer, patPeer] };
    const { rerender } = render(<CallStage {...props} />);
    press('Chat');
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'half' } });
    press('People');
    rerender(<CallStage {...props} messages={[fromPat]} />);
    fireEvent.keyDown(tab('People'), { key: 'ArrowLeft' });
    expect(screen.getByLabelText('To')).toHaveValue('p-pat');
    expect(screen.getByLabelText('Message Pat privately')).toHaveValue('half');
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'p-bob' } });
    press('People');
    press('Chat');
    expect(screen.getByLabelText('To')).toHaveValue('p-bob');
  });
});

describe('CallStage: the summary and the panel', () => {
  const recording = { ...doneProps, onMutePeer: vi.fn(), phase: 'recording' as const, summary: null };
  const done = { ...recording, phase: 'done' as const, summary: doneProps.summary };

  it('opens by itself when a take ends, and the focus stays where it was', () => {
    windowThatIs(false);
    const { rerender } = render(<CallStage {...recording} />);
    act(() => barKey('Leave call').focus());
    rerender(<CallStage {...done} />);
    expect(panel('Take')).toContainElement(screen.getByTestId('summary-column'));
    expect(barKey('Leave call')).toHaveFocus();
    expect(screen.getAllByRole('button', { name: /^Close/ })).toHaveLength(1);
  });

  it('takes the place of People, but not while the focus is in it', () => {
    const { rerender } = render(<CallStage {...recording} />);
    press('People');
    expect(tab('People')).toHaveFocus();
    rerender(<CallStage {...done} />);
    expect(panel('People')).toBeInTheDocument();
    expect(takeLine()).toHaveAttribute('aria-expanded', 'false');

    rerender(<CallStage {...recording} />);
    act(() => barKey('Leave call').focus());
    rerender(<CallStage {...done} />);
    expect(panel('Take')).toBeInTheDocument();
  });

  it('waits behind its line while the focus is in the People sheet of a phone', () => {
    windowThatIs(true, 'coarse');
    const { rerender } = render(<CallStage {...recording} />);
    press('People');
    expect(screen.getByRole('dialog', { name: 'People' })).toHaveFocus();
    rerender(<CallStage {...done} />);
    expect(screen.getByRole('dialog', { name: 'People' })).toBeInTheDocument();
    expect(screen.queryByTestId('summary-column')).toBeNull();
  });

  it('is there from the start when the call screen comes back to one, and leaves the focus to the stage', async () => {
    windowThatIs(false);
    const { container } = render(<CallStage {...done} />, { wrapper: StrictMode });
    expect(panel('Take')).toBeInTheDocument();
    expect(screen.getByTestId('stage-main')).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('closes when a take starts, while Chat and People stay', () => {
    const { rerender } = render(<CallStage {...done} />);
    rerender(<CallStage {...recording} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    for (const name of ['Chat', 'People']) {
      rerender(<CallStage {...done} />);
      press(name);
      rerender(<CallStage {...recording} />);
      expect(panel(name)).toBeInTheDocument();
    }
  });
});

describe('CallStage: the tab of the files while a take runs', () => {
  const read = () => [{ key: 'own:camera', track: 'camera' as const, bytes: 1 }];
  const recording = { ...doneProps, onMutePeer: vi.fn(), phase: 'recording' as const, summary: null, readTrackHealth: read };
  const done = { ...recording, phase: 'done' as const, summary: doneProps.summary };
  const line = () => screen.getByRole('button', { name: 'Tracks starting' });
  const pressLine = () => {
    act(() => line().focus());
    fireEvent.click(line());
  };

  it('opens and closes on the line in the top bar, which says so and gets the focus back', () => {
    render(<CallStage {...recording} />);
    expect(line()).toHaveAttribute('aria-expanded', 'false');
    pressLine();
    expect(panel('Tracks')).toBeInTheDocument();
    expect(tab('Tracks')).toHaveFocus();
    expect(line()).toHaveAttribute('aria-expanded', 'true');
    for (const close of [
      pressLine,
      () => fireEvent.click(screen.getByRole('button', { name: 'Close panel' })),
      () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' }),
    ]) {
      if (!panel('Tracks')) pressLine();
      close();
      expect(screen.queryByRole('tablist')).toBeNull();
      expect(line()).toHaveFocus();
    }
  });

  it('is offered to the host only, and only while the take runs', () => {
    const names = () => screen.getAllByRole('tab').map((t) => t.textContent);
    const { rerender } = render(<CallStage {...recording} />);
    press('Chat');
    expect(names()).toEqual(['Chat', 'People', 'Show', 'Tracks']);
    rerender(<CallStage {...recording} phase="finalizing" />);
    expect(names()).toEqual(['Chat', 'People', 'Show']);
    rerender(<CallStage {...done} />);
    expect(names()).toEqual(['Chat', 'People', 'Show', 'Take']);
    for (const other of [{ role: 'guest' as const }, { role: 'producer' as const }, { role: 'guest' as const, companion: true }]) {
      rerender(<CallStage {...recording} {...other} />);
      expect(names()).not.toContain('Tracks');
    }
  });

  it('leaves a guest the list behind the line', () => {
    render(<CallStage {...recording} role="guest" />);
    expect(screen.getByTestId('track-health').tagName).toBe('DETAILS');
    expect(screen.getByTestId('track-health')).toContainElement(screen.getByTestId('track-health-panel'));
  });

  it.each([
    ['in the tab', true, () => tab('Tracks')],
    ['on the line', true, line],
    ['on the line, the tab closed', false, line],
    ['on the key that ended it, the tab open', true, () => barKey('End & save recording')],
  ])('gives the focus to the pill when the take ends, and to Record after the save, never to the page: %s', (_, opened, held) => {
    const { rerender } = render(<CallStage {...recording} />);
    if (opened) pressLine();
    act(() => held().focus());
    rerender(<CallStage {...recording} phase="finalizing" />);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(barKey('Saving…')).toHaveFocus();
    rerender(<CallStage {...done} />);
    expect(panel('Take')).toBeInTheDocument();
    expect(barKey('Start recording')).toHaveFocus();
  });

  it('leaves the focus where it was when the take ends elsewhere', () => {
    const { rerender } = render(<CallStage {...recording} />);
    pressLine();
    act(() => barKey('People').focus());
    rerender(<CallStage {...recording} phase="finalizing" />);
    expect(barKey('People')).toHaveFocus();
  });

  it('does not open by itself in the next take, whether it or the summary was open', () => {
    const { rerender } = render(<CallStage {...recording} />);
    pressLine();
    rerender(<CallStage {...recording} phase="in-call" />);
    rerender(<CallStage {...recording} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    rerender(<CallStage {...done} />);
    expect(panel('Take')).toBeInTheDocument();
    rerender(<CallStage {...recording} />);
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('is a sheet on a phone, over a hidden bar and under the notices', async () => {
    windowThatIs(true, 'coarse');
    const { container } = render(<CallStage {...recording} folderName="Podcast" />);
    pressLine();
    const sheet = screen.getByRole('dialog', { name: 'Tracks' });
    expect(sheet).toHaveFocus();
    expect(within(sheet).getByText('Podcast')).toBeInTheDocument();
    expect(screen.queryByTestId('summary-column')).toBeNull();
    expect(screen.getByRole('toolbar', { name: 'Call controls', hidden: true }).parentElement).toHaveClass('hidden');
    expect(screen.getByTestId('notice-tray').parentElement).not.toHaveClass('bottom-0');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(line()).toHaveFocus();
  });
});

describe('CallStage: a panel that is no longer offered', () => {
  const alone = { ...host, remotePeers: [] };

  it('goes, and the focus that was in it goes to the Chat key, never to the page', () => {
    const { rerender } = render(<CallStage {...host} />);
    press('People');
    act(() => screen.getByRole('button', { name: 'More for Bob' }).focus());
    rerender(<CallStage {...alone} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(barKey('Chat')).toHaveFocus();
  });

  it('leaves the focus alone when it was elsewhere, or when a dialog has taken it, and takes none when it is back', () => {
    const folder = { folderName: null, onChooseFolder: vi.fn() };
    const { rerender } = render(<CallStage {...host} {...folder} />);
    press('People');
    act(() => barKey('Leave call').focus());
    rerender(<CallStage {...alone} {...folder} />);
    expect(barKey('Leave call')).toHaveFocus();
    rerender(<CallStage {...host} {...folder} />);
    expect(panel('People')).toBeInTheDocument();
    expect(barKey('Leave call')).toHaveFocus();

    act(() => tab('People').focus());
    fireEvent.click(barKey('Start recording'));
    const cancel = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    rerender(<CallStage {...alone} {...folder} />);
    expect(cancel).toHaveFocus();
  });

  it('stays while the Room has said who may join', () => {
    const { rerender } = render(<CallStage {...host} roomAccess={access} />);
    press('People');
    rerender(<CallStage {...alone} roomAccess={access} />);
    expect(panel('People')).toBeInTheDocument();
  });
});

describe('CallStage: the panels on a phone', () => {
  const sheet = (title: string) => screen.queryByRole('dialog', { name: title });

  it('is a sheet each for Chat and People, with the bar hidden and no tabs', async () => {
    windowThatIs(true, 'coarse');
    const { container } = render(<CallStage {...host} />);
    const root = () => screen.getByRole('toolbar', { name: 'Call controls', hidden: true }).parentElement!;
    for (const name of ['Chat', 'People']) {
      press(name);
      expect(sheet(name)).toHaveFocus();
      expect(within(sheet(name)!).getByRole('button', { name: 'Close' })).toBeInTheDocument();
      expect(screen.queryByRole('tablist')).toBeNull();
      expect(root()).toHaveClass('hidden');
      expect(root()).not.toHaveClass('sm:flex');
      expect(await axe(container)).toHaveNoViolations();
      fireEvent.click(within(sheet(name)!).getByRole('button', { name: 'Close' }));
      expect(root()).toHaveClass('flex');
      await waitFor(() => expect(barKey(name)).toHaveFocus());
    }
  });

  it('gives the sheet that the pop-up brings the focus, when it takes the place of another', () => {
    windowThatIs(true, 'coarse');
    const { rerender } = render(<CallStage {...host} />);
    press('People');
    rerender(<CallStage {...host} messages={[remoteMsg('Hello world', 'Bob')]} />);
    fireEvent.click(screen.getByRole('button', { name: /Hello world/ }));
    expect(sheet('People')).toBeNull();
    expect(sheet('Chat')).toHaveFocus();
  });

  it('starts the notices at the top over both sheets, and puts them in the place of the sounds', () => {
    windowThatIs(true, 'coarse');
    render(<CallStage {...host} />);
    for (const name of ['Chat', 'People']) {
      pressMore('Sounds');
      expect(sheet('Sounds')).toBeInTheDocument();
      press(name);
      expect(sheet('Sounds')).toBeNull();
      expect(screen.getByTestId('notice-tray').firstElementChild).toHaveClass('hidden');
      expect(screen.getByTestId('notice-tray').parentElement).not.toHaveClass('bottom-0');
      fireEvent.click(within(sheet(name)!).getByRole('button', { name: 'Close' }));
    }
  });

  it('puts the take in a sheet of its own, which gives the focus back to the line', async () => {
    windowThatIs(true, 'coarse');
    const { container } = render(<CallStage {...doneProps} />);
    const sheet = screen.getByRole('dialog', { name: 'Take' });
    expect(sheet).toHaveFocus();
    expect(within(sheet).getByRole('heading', { name: 'Take 2 saved · every file checked' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(takeLine()).toHaveFocus());
  });
});

describe('CallStage: a window that crosses 640 px with a panel open', () => {
  it('takes no focus into the message field, and gives a focus that was in the sheet to the selected tab', () => {
    const turn = windowThatIs(true);
    render(<CallStage {...host} />, { wrapper: StrictMode });
    for (const name of ['Chat', 'People']) {
      press(name);
      act(() => screen.getByRole('button', { name: 'Close' }).focus());
      turn(false);
      expect(tab(name)).toHaveFocus();
      turn(true);
      expect(screen.getByRole('dialog', { name })).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    }
  });

  it('leaves the focus on what is outside the panel', () => {
    const turn = windowThatIs(true);
    localStorage.setItem('om_prompter_abc-defg-hij', 'Hello');
    render(<CallStage {...host} />);
    pressMore('Teleprompter');
    fireEvent.click(screen.getByRole('button', { name: 'Read on stage' }));
    press('Chat');
    const stop = screen.getByRole('button', { name: 'Stop scrolling' });
    act(() => stop.focus());
    turn(false);
    expect(stop).toHaveFocus();
  });

  it('keeps the focus in the take’s panel when it becomes a sheet', () => {
    const turn = windowThatIs(false);
    render(<CallStage {...doneProps} />);
    act(() => tab('Take').focus());
    turn(true);
    expect(screen.getByRole('dialog', { name: 'Take' })).toHaveFocus();
  });
});

describe('CallStage: the pictures and the panel', () => {
  it('keeps every <video> the same node while panels open, swap, close, change width and open by themselves', () => {
    const turn = windowThatIs(false);
    const readTrackHealth = () => [{ key: 'own:camera', track: 'camera' as const, bytes: 1 }];
    const recording = { ...doneProps, onMutePeer: vi.fn(), phase: 'recording' as const, summary: null, readTrackHealth };
    const { container, rerender } = render(<CallStage {...recording} />);
    const videos = () => Array.from(container.querySelectorAll('video'));
    const before = videos();
    expect(before.length).toBeGreaterThan(0);
    const same = () => {
      const now = videos();
      expect(now).toHaveLength(before.length);
      now.forEach((v, i) => expect(v).toBe(before[i]));
    };
    press('Chat');
    same();
    press('People');
    same();
    fireEvent.click(tab('Chat'));
    same();
    fireEvent.click(screen.getByTestId('track-health'));
    expect(panel('Tracks')).toBeInTheDocument();
    same();
    turn(true);
    same();
    turn(false);
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    same();
    fireEvent.click(screen.getByTestId('track-health'));
    rerender(<CallStage {...recording} phase="finalizing" />);
    same();
    rerender(<CallStage {...recording} phase="done" summary={doneProps.summary} />);
    expect(panel('Take')).toBeInTheDocument();
    same();
  });

  it('keeps the segment that runs through other tabs and a closed panel', () => {
    localStorage.setItem(`om_rundown_${baseProps.slug}`, 'Hello\nNews');
    render(<CallStage {...host} phase="recording" />);
    pressMore('Rundown');
    fireEvent.click(screen.getByRole('button', { name: 'Start segment' }));
    press('Chat');
    press('People');
    press('People');
    expect(screen.queryByRole('tablist')).toBeNull();
    pressMore('Rundown');
    expect(document.querySelector('[aria-current="true"]')).toHaveTextContent('Hello');
  });
});

describe('CallStage: choosing a device closes the panel', () => {
  it.each([[true], [false]])('and the focus stays on that device’s arrow, or in its list where the bar has no arrow, also a moment later (phone: %s)', async (narrow) => {
    windowThatIs(narrow);
    render(<CallStage {...baseProps} role="guest" helpAsk="microphone" onDismissHelpAsk={vi.fn()} onSwitchMic={vi.fn()} />);
    press('Chat');
    fireEvent.click(screen.getByRole('button', { name: 'Choose microphone' }));
    expect(screen.queryByLabelText('Message')).toBeNull();
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    expect(narrow ? screen.getByRole('menuitem', { name: 'Test your mic' }) : barKey('Mic options')).toHaveFocus();
  });
});

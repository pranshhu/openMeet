import { Profiler, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { fakeBoard } from './board-fakes';
import { axe } from './helpers/axe';
import { baseProps, bobPeer, doneProps, LOGO, moreKey, moreRow, patPeer, pressMore } from './helpers/call-stage';

type Props = ComponentProps<typeof CallStage>;
const SCRIPT = 'om_prompter_abc-defg-hij';
const RUNDOWN = 'om_rundown_abc-defg-hij';
const onMark = vi.fn(() => null);
const host = { ...baseProps, onMark, remotePeers: [bobPeer], onMutePeer: vi.fn(), onSendScript: vi.fn(() => true) } satisfies Partial<Props>;
const guest = {
  ...baseProps,
  onMark,
  role: 'guest' as const,
  canRecord: false,
  remotePeers: [{ peerId: 'p-maya', name: 'Maya Chen', role: 'host' as const, stream: null }],
  hostName: 'Maya',
};
const taking = { ...host, phase: 'recording' as const };

const names = () => screen.queryAllByRole('tab').map((t) => t.textContent);
const show = () => screen.queryByRole('tabpanel', { name: 'Show' });
const tools = () => screen.queryByRole('radiogroup', { name: 'Show tools' });
const tool = (name: string) => screen.getByRole('radio', { name });
const script = () => screen.queryByLabelText<HTMLTextAreaElement>('Script');
const read = () => screen.getByRole('button', { name: 'Read on stage' });
const stageText = () => screen.queryByRole('region', { name: 'Teleprompter' });
const button = (name: string) => screen.getByRole('button', { name });
const chip = () => screen.queryByTestId('rundown-chip');
const main = () => screen.getByTestId('stage-main');
const bar = () => screen.getByRole('toolbar', { name: 'Call controls', hidden: true });
const startSegment = () => fireEvent.click(button('Start segment'));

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

beforeEach(() => {
  localStorage.clear();
  onMark.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the Show tab: who has which tools', () => {
  it('stands after People, with no key in the bar, and holds the four tools of a host', async () => {
    const { container } = render(<CallStage {...host} />);
    pressMore('Teleprompter');
    expect(names()).toEqual(['Chat', 'People', 'Show']);
    expect(show()).toContainElement(tools());
    expect(within(tools()!).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual([
      'prompter',
      'rundown',
      'sounds',
      'volume',
    ]);
    expect(script()).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(tool('Rundown'));
    // Only the chosen tool is there.
    expect(script()).toBeNull();
    expect(screen.getByLabelText('Rundown segments')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    expect(within(bar()).queryByRole('button', { name: /^Show/ })).toBeNull();
  });

  it.each([
    ['a host who cannot record', { ...host, canRecord: false }, ['Prompter', 'Sounds', 'Volume']],
    ['a guest', guest, ['Prompter', 'Sounds', 'Volume']],
    ['a producer', { ...guest, role: 'producer' as const }, ['Prompter', 'Volume']],
  ])('holds no rundown for %s, and sounds only for who is recorded', (_who, props, labels) => {
    render(<CallStage {...props} />);
    pressMore('Teleprompter');
    expect(names()).toContain('Show');
    expect(within(tools()!).getAllByRole('radio').map((r) => r.parentElement!.textContent)).toEqual(labels);
    expect(script()).toBeInTheDocument();
  });

  it('is the rundown alone for a host who joined to present only, and nothing for such a guest', () => {
    const { rerender } = render(<CallStage {...host} companion />);
    fireEvent.click(button('Show rundown'));
    expect(show()).toContainElement(screen.getByLabelText('Rundown segments'));
    expect(tools()).toBeNull();
    fireEvent.click(button('Hide rundown'));
    expect(names()).toEqual([]);
    expect(button('Show rundown')).toHaveFocus();

    rerender(<CallStage {...guest} companion />);
    fireEvent.click(button('Chat'));
    expect(names()).toEqual(['Chat']);
  });
});

describe('the Show tab: ways in', () => {
  it('shows a tool from its row or T, swaps the two, and closes on the one that is on screen, back to More', () => {
    render(<CallStage {...host} />);
    pressMore('Rundown');
    expect(moreRow('Rundown')).toHaveAttribute('aria-checked', 'true');
    expect(moreRow('Teleprompter')).toHaveAttribute('aria-checked', 'false');
    pressMore('Teleprompter');
    expect(tool('Prompter')).toBeChecked();
    fireEvent.keyDown(document.body, { key: 't' });
    expect(names()).toEqual([]);
    fireEvent.keyDown(document.body, { key: 't' });
    expect(script()).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Show' })).toHaveFocus();
    fireEvent.click(button('Close panel'));
    expect(moreKey()).toHaveFocus();
  });

  it('keeps the tool that was chosen when another tab was open', () => {
    render(<CallStage {...host} />);
    pressMore('Rundown');
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(moreRow('Rundown')).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByRole('tab', { name: 'Show' }));
    expect(tool('Rundown')).toBeChecked();
  });
});

// Making the board puts another audio track on every connection and gives the next take two channels.
describe('the Show tab: when the sound board is made', () => {
  const withBoard = (props: Partial<Props> = {}) => {
    const board = fakeBoard();
    const onOpenMediaBoard = vi.fn(() => board);
    const page = render(<CallStage {...host} onOpenMediaBoard={onOpenMediaBoard} {...props} />);
    return { board, onOpenMediaBoard, ...page };
  };
  const press = (key: string) => fireEvent.keyDown(document.body, { key });
  const MIC_ONLY = 'This take keeps your mic only. Sounds are recorded from the next take.';

  it('is not made by opening the tab or by another tool, from More, T, the tab or Show tools', () => {
    const { onOpenMediaBoard } = withBoard();
    for (const row of ['Teleprompter', 'Rundown', 'Volume']) {
      pressMore(row);
      fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
      fireEvent.click(screen.getByRole('tab', { name: 'Show' }));
    }
    press('t');
    expect(tool('Prompter')).toBeChecked();
    for (const name of ['Rundown', 'Volume', 'Prompter']) fireEvent.click(tool(name));
    press('t');
    press('t');
    expect(onOpenMediaBoard).not.toHaveBeenCalled();
  });

  it.each([
    ['its row in More', () => pressMore('Sounds')],
    ['Show tools', () => (pressMore('Volume'), fireEvent.click(tool('Sounds')))],
  ])('is made once, when Sounds is chosen with %s', async (_way, choose) => {
    const { container, onOpenMediaBoard } = withBoard();
    choose();
    expect(onOpenMediaBoard).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('group', { name: 'Ready sounds' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    for (const name of ['Volume', 'Sounds']) fireEvent.click(tool(name));
    fireEvent.click(button('Close panel'));
    pressMore('Sounds');
    expect(onOpenMediaBoard).toHaveBeenCalledTimes(1);
  });

  it('says a sound still plays after another tool and a closed drawer, and marks once for the press, without a toast', async () => {
    const { container, board } = withBoard({ phase: 'recording' });
    pressMore('Sounds');
    await act(async () => void fireEvent.click(button('Add Chime')));
    fireEvent.click(screen.getByTitle('Chime'));
    expect(screen.getByTitle('Chime')).toHaveTextContent('Playing');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(tool('Volume'));
    expect(screen.queryByTitle('Chime')).toBeNull();
    expect(board.listeners.size).toBe(0);
    fireEvent.click(tool('Sounds'));
    expect(screen.getByTitle('Chime')).toHaveTextContent('Playing');
    fireEvent.click(button('Close panel'));
    pressMore('Sounds');
    expect(screen.getByTitle('Chime')).toHaveTextContent('Playing');
    expect(board.isPlaying(board.pads[0]!.id)).toBe(true);
    expect(onMark.mock.calls).toEqual([['Chime']]);
    expect(screen.queryByText(/^Marker (at|added|not added)/)).toBeNull();
  });

  it('says a take has the microphone only when the board was made in that take, and not in the next', () => {
    const { board, onOpenMediaBoard, rerender } = withBoard({ phase: 'recording' });
    const at = (phase: Props['phase']) => rerender(<CallStage {...host} onOpenMediaBoard={onOpenMediaBoard} phase={phase} />);
    pressMore('Volume');
    fireEvent.click(tool('Sounds'));
    expect(screen.getByText(MIC_ONLY)).toBeInTheDocument();
    at('finalizing');
    expect(screen.queryByText(MIC_ONLY)).toBeNull();
    at('recording');
    fireEvent.click(tool('Volume'));
    fireEvent.click(tool('Sounds'));
    expect(screen.queryByText(MIC_ONLY)).toBeNull();
    expect(board.listeners.size).toBe(1);
  });

  it('keeps the same file input while the call is drawn again, as the system’s picker needs', () => {
    const { container, onOpenMediaBoard, rerender } = withBoard();
    pressMore('Sounds');
    const input = container.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    rerender(<CallStage {...taking} onOpenMediaBoard={onOpenMediaBoard} messages={[{ from: 'guest', text: 'Hi', ts: 1, fromName: 'Bob' }]} />);
    expect(container.querySelector('input[type="file"]')).toBe(input);
  });

  it('says that there are no sounds where no board can be made, and tells a left-out guest nothing about markers', () => {
    const page = withBoard({ onOpenMediaBoard: () => null });
    pressMore('Sounds');
    expect(screen.getByText('Sounds aren’t available in this call.')).toBeInTheDocument();
    page.unmount();

    const board = fakeBoard();
    const { rerender } = render(<CallStage {...guest} board={board} />);
    pressMore('Sounds');
    expect(screen.getByText('Each sound you play adds a marker during a take.')).toBeInTheDocument();
    rerender(<CallStage {...guest} board={board} notRecorded />);
    expect(screen.queryByText('Each sound you play adds a marker during a take.')).toBeNull();
  });
});

describe('the Show tab: reading on the stage', () => {
  const open = (props: Partial<Props> = {}) => {
    localStorage.setItem(SCRIPT, 'line\n'.repeat(200));
    const page = render(<CallStage {...host} {...props} />);
    pressMore('Teleprompter');
    fireEvent.click(read());
    return page;
  };

  it('puts the text on the stage with the focus on Stop scrolling, and passes axe', async () => {
    const { container } = open();
    expect(main()).toContainElement(stageText());
    expect(button('Stop scrolling')).toHaveFocus();
    expect(within(stageText()!).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Stop scrolling',
      'Restart',
      'Move to bottom',
      'Close',
    ]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('stays on the stage when the drawer closes, and Close brings the editor back with the focus in the panel', () => {
    open();
    fireEvent.click(button('Close panel'));
    expect(stageText()).toBeInTheDocument();
    fireEvent.click(within(stageText()!).getByRole('button', { name: 'Close' }));
    expect(stageText()).toBeNull();
    expect(script()).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Show' })).toHaveFocus();
  });

  it('gives the focus to the panel on Close when the panel was open all the time', () => {
    open();
    act(() => button('Close').focus());
    fireEvent.click(button('Close'));
    expect(screen.getByRole('tab', { name: 'Show' })).toHaveFocus();
  });

  it('goes with the script, and does not come back over somebody who types again', () => {
    open();
    act(() => script()!.focus());
    fireEvent.change(script()!, { target: { value: '' } });
    expect(stageText()).toBeNull();
    fireEvent.change(script()!, { target: { value: 'New' } });
    expect(stageText()).toBeNull();
    expect(script()).toHaveFocus();
  });

  it('starts at the first line again on another press', () => {
    open();
    const text = screen.getByTestId('prompter-text');
    text.scrollTop = 400;
    fireEvent.click(read());
    expect(screen.getByTestId('prompter-text').scrollTop).toBe(0);
    expect(button('Stop scrolling')).toHaveFocus();
  });

  it('moves between the top and the bottom as the same element, at the same line', () => {
    open();
    const box = stageText();
    const text = screen.getByTestId('prompter-text');
    text.scrollTop = 400;
    expect(box).not.toHaveClass('mt-auto');
    fireEvent.click(button('Move to bottom'));
    expect(box).toHaveClass('order-last', 'mt-auto');
    expect(stageText()).toBe(box);
    expect(screen.getByTestId('prompter-text')).toBe(text);
    expect(text.scrollTop).toBe(400);
    fireEvent.click(button('Move to top'));
    expect(stageText()).toBe(box);
    expect(box).not.toHaveClass('mt-auto');
  });

  it('is at the bottom with three people’s tiles, until somebody presses', () => {
    const ann = { ...bobPeer, peerId: 'p-ann', name: 'Ann' };
    const { rerender } = open({ remotePeers: [bobPeer, ann] });
    expect(stageText()).toHaveClass('mt-auto');
    fireEvent.click(button('Move to top'));
    expect(stageText()).not.toHaveClass('mt-auto');
    rerender(<CallStage {...host} remotePeers={[bobPeer, ann, { ...bobPeer, peerId: 'p-lee', name: 'Lee' }]} />);
    expect(stageText()).not.toHaveClass('mt-auto');
  });

  it('keeps its place when people come and go, until it is closed', () => {
    const ann = { ...bobPeer, peerId: 'p-ann', name: 'Ann' };
    const { rerender } = open();
    expect(stageText()).not.toHaveClass('mt-auto');
    rerender(<CallStage {...host} remotePeers={[bobPeer, ann]} />);
    expect(stageText()).not.toHaveClass('mt-auto');
    fireEvent.click(button('Close'));
    fireEvent.click(read());
    expect(stageText()).toHaveClass('mt-auto');
    rerender(<CallStage {...host} />);
    expect(stageText()).toHaveClass('mt-auto');
  });

  it('keeps every <video> the same node through reading, moving and a started segment', () => {
    localStorage.setItem(RUNDOWN, 'Intro\nNews');
    const { container } = open({ ...doneProps, onMark, phase: 'recording', summary: null });
    const videos = () => Array.from(container.querySelectorAll('video'));
    const before = videos();
    expect(before.length).toBeGreaterThan(0);
    const same = () => {
      expect(videos()).toHaveLength(before.length);
      videos().forEach((v, i) => expect(v).toBe(before[i]));
    };
    fireEvent.click(button('Move to bottom'));
    same();
    fireEvent.click(tool('Rundown'));
    startSegment();
    expect(chip()).toBeInTheDocument();
    same();
    fireEvent.click(within(stageText()!).getByRole('button', { name: 'Close' }));
    same();
  });
});

describe('the Show tab: what lies on the stage makes room', () => {
  const HEIGHT = 160;
  const measured = () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'stage-lines' ? 500 : this.getAttribute('aria-label') === 'Teleprompter' ? HEIGHT : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('mt-auto') ? 500 - HEIGHT - 8 : 0;
    });
  };

  it('is one column over the stage that lets presses through and starts under the alerts', () => {
    localStorage.setItem(SCRIPT, 'Hello');
    localStorage.setItem(RUNDOWN, 'Intro');
    render(<CallStage {...taking} />);
    pressMore('Rundown');
    startSegment();
    fireEvent.click(tool('Prompter'));
    fireEvent.click(read());
    const column = screen.getByTestId('stage-lines');
    expect(column.parentElement).toBe(main());
    expect(column).toHaveClass('pointer-events-none', 'absolute', 'top-[calc(var(--alerts,0px)+8px)]');
    expect(stageText()).toHaveClass('pointer-events-auto');
    // The text is first, and the chip under it.
    expect(stageText()!.compareDocumentPosition(chip()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(main().style.getPropertyValue('--alerts')).toBe('0px');
  });

  it('holds the measured height of a text at the bottom, over which the notices, the chat pop-up and the note stay', () => {
    measured();
    localStorage.setItem(SCRIPT, 'Hello');
    const { rerender } = render(<CallStage {...taking} />);
    const dock = () => main().style.getPropertyValue('--dock');
    expect(dock()).toBe('0px');
    pressMore('Teleprompter');
    fireEvent.click(read());
    expect(dock()).toBe('0px');
    fireEvent.click(button('Move to bottom'));
    expect(dock()).toBe('168px');
    expect(screen.getByTestId('notice-tray').parentElement).toHaveClass('bottom-[var(--dock,0px)]');
    fireEvent.keyDown(document.body, { key: 'n' });
    expect(screen.getByRole('dialog', { name: 'Note for this marker' })).toHaveClass('top-3', 'sm:bottom-[calc(var(--dock,0px)+1rem)]');
    rerender(<CallStage {...taking} messages={[{ from: 'guest', text: 'Hi there', ts: 1, fromName: 'Bob' }]} />);
    expect(button('To everyone: Bob Hi there').parentElement!.className).toContain('var(--dock,0px)');
    fireEvent.click(within(stageText()!).getByRole('button', { name: 'Close' }));
    expect(dock()).toBe('0px');
  });

  it('starts the note field of a phone under a text at the top, and the notices over both', () => {
    measured();
    localStorage.setItem(SCRIPT, 'Hello');
    render(<CallStage {...taking} />);
    pressMore('Teleprompter');
    fireEvent.click(read());
    expect(main().style.getPropertyValue('--over')).toBe('160px');
    fireEvent.keyDown(document.body, { key: 'n' });
    const note = screen.getByRole('dialog', { name: 'Note for this marker' });
    expect(note).toHaveClass('top-[calc(var(--alerts,0px)+var(--over,0px)+16px)]');
    expect(note).not.toHaveClass('top-3');
    expect(main().style.getPropertyValue('--note-room')).toBe('0px');
  });

  // jsdom lays nothing out, so the sizes and the observer are stubbed.
  it('makes the stage high enough for every key and two lines of the text, also when an alert comes', () => {
    const size: Record<string, number> = { keys: 90, chip: 36 };
    let top = 8;
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.contains(screen.queryByTestId('rundown-chip')) && this.parentElement?.dataset.testid === 'stage-lines') return size.chip!;
      return this.previousElementSibling === screen.queryByTestId('prompter-text') ? size.keys! : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'stage-lines' ? top : 0;
    });
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => (run(), 1));
    const watched = new Map<Element, () => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private changed: () => void) {}
        observe(el: Element) {
          watched.set(el, this.changed);
        }
        disconnect() {
          for (const [el, changed] of watched) if (changed === this.changed) watched.delete(el);
        }
      }
    );
    localStorage.setItem(SCRIPT, 'Hello');
    localStorage.setItem(RUNDOWN, 'Intro');
    render(<CallStage {...taking} />);
    const column = screen.getByTestId('stage-column');
    const body = column.parentElement!;
    const least = () => body.style.getPropertyValue('--least');
    expect(body).toHaveClass('shrink-0', 'basis-[var(--least,0px)]');
    expect(column).toHaveClass('min-h-[var(--least,0px)]');
    expect(least()).toBe('0px');
    pressMore('Teleprompter');
    fireEvent.click(read());
    const text = screen.getByTestId('prompter-text');
    expect(text).toHaveClass('min-h-[calc(2.6em+1.5rem)]');
    text.style.minHeight = '97px';
    const lines = screen.getByTestId('stage-lines');
    act(() => watched.get(lines)!());
    // From the top 8, the text 97, the keys 90, and 16 for what is round them.
    expect(least()).toBe('211px');
    top = 108;
    act(() => watched.get(lines)!());
    expect(least()).toBe('311px');
    size.keys = 140;
    act(() => watched.get(text.nextElementSibling!)!());
    expect(least()).toBe('361px');
    // The chip and the gap over it.
    fireEvent.click(tool('Rundown'));
    startSegment();
    text.style.minHeight = '97px';
    act(() => watched.get(lines)!());
    expect(least()).toBe('405px');
    fireEvent.click(within(stageText()!).getByRole('button', { name: 'Close' }));
    expect(least()).toBe('0px');
  });

  it('sets the marks of a tile below the chip while it shows', () => {
    localStorage.setItem(RUNDOWN, 'Intro');
    const marksTop = () => (document.querySelector('.theme-dark') as HTMLElement).style.getPropertyValue('--om-marks-top');
    const { rerender } = render(<CallStage {...taking} />);
    pressMore('Rundown');
    expect(marksTop()).toBe('');
    startSegment();
    expect(marksTop()).toBe('3rem');
    rerender(<CallStage {...host} />);
    expect(chip()).toBeNull();
    expect(marksTop()).toBe('');
  });

  it('keeps a place beside the chip for the room’s logo', () => {
    localStorage.setItem(RUNDOWN, 'Intro');
    const { rerender } = render(<CallStage {...taking} look={{ logo: LOGO }} />);
    pressMore('Rundown');
    startSegment();
    const before = () => chip()!.parentElement!.previousElementSibling;
    expect(before()).toHaveClass('w-24');
    rerender(<CallStage {...taking} />);
    expect(before()).toBeNull();
  });
});

describe('the Show tab on a phone', () => {
  const sheet = (title: string) => screen.queryByRole('dialog', { name: title });

  it.each([
    ['Teleprompter', 'Rundown'],
    ['Rundown', 'Teleprompter'],
    ['Sounds', 'Volume'],
    ['Volume', 'Sounds'],
  ])('is a sheet titled %s, with the bar in view and the notices above it', async (name, other) => {
    windowThatIs(true);
    const { container } = render(<CallStage {...host} />);
    pressMore(name);
    expect(sheet(name)).toHaveFocus();
    // The word gives way to the close button in large text.
    expect(screen.getByRole('heading', { name })).toHaveClass('min-w-0', 'wrap-anywhere');
    expect(bar().parentElement).toHaveClass('flex');
    expect(bar().parentElement).not.toHaveClass('hidden');
    expect(screen.getByTestId('notice-tray').parentElement).toHaveClass('bottom-[min((100dvh+var(--kb,0px))/2,100%)]');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(tool(other === 'Teleprompter' ? 'Prompter' : other));
    expect(sheet(other)).toBeInTheDocument();
    fireEvent.click(within(sheet(other)!).getByRole('button', { name: 'Close' }));
    expect(sheet(other)).toBeNull();
    expect(moreKey()).toHaveFocus();
  });

  it('closes on Read on stage, and the focus is on Stop scrolling, not on More', () => {
    windowThatIs(true);
    localStorage.setItem(SCRIPT, 'line\n'.repeat(200));
    render(<CallStage {...guest} />);
    pressMore('Teleprompter');
    act(() => read().focus());
    fireEvent.click(read());
    expect(sheet('Teleprompter')).toBeNull();
    expect(button('Stop scrolling')).toHaveFocus();

    // The same with the text on the stage already.
    pressMore('Teleprompter');
    fireEvent.click(read());
    expect(sheet('Teleprompter')).toBeNull();
    expect(button('Stop scrolling')).toHaveFocus();

    // And Close while the sheet is open gives the focus to the sheet, never to the page.
    pressMore('Teleprompter');
    const close = within(stageText()!).getByRole('button', { name: 'Close' });
    act(() => close.focus());
    fireEvent.click(close);
    expect(sheet('Teleprompter')).toHaveFocus();
  });

  it('keeps the focus in the field that somebody types in when the phone is turned', () => {
    const turn = windowThatIs(true);
    render(<CallStage {...host} />);
    pressMore('Teleprompter');
    act(() => script()!.focus());
    turn(false);
    expect(script()).toHaveFocus();
    fireEvent.click(tool('Rundown'));
    act(() => screen.getByLabelText('Rundown segments').focus());
    turn(true);
    expect(screen.getByLabelText('Rundown segments')).toHaveFocus();
  });

  it('has keys that a thumb can hit', () => {
    windowThatIs(true);
    localStorage.setItem(RUNDOWN, 'Intro');
    render(<CallStage {...taking} incomingScript="Welcome" />);
    pressMore('Teleprompter');
    for (const name of ['Use it', 'Ignore', 'Read on stage', 'Send to guests']) {
      expect(button(name).parentElement).toHaveClass('max-sm:[&_button]:min-h-[44px]');
    }
    expect(tools()!.closest('.px-4')).toHaveClass('max-sm:[&_label]:min-h-[44px]');
    fireEvent.click(tool('Rundown'));
    expect(button('Start segment').parentElement).toHaveClass('max-sm:[&_button]:min-h-[44px]');
  });

  it('shows one tool at a time, and closes on the row of the one that is on screen', () => {
    windowThatIs(true);
    render(<CallStage {...host} />);
    pressMore('Sounds');
    pressMore('Teleprompter');
    expect(sheet('Sounds')).toBeNull();
    pressMore('Sounds');
    expect(sheet('Sounds')).toBeInTheDocument();
    expect(sheet('Teleprompter')).toBeNull();
    pressMore('Sounds');
    expect(sheet('Sounds')).toBeNull();
    expect(moreKey()).toHaveFocus();
  });
});

describe('the Show tab: a take that ends', () => {
  const takeWith = (narrow: boolean) => {
    windowThatIs(narrow);
    localStorage.setItem(RUNDOWN, 'Intro\nNews');
    const page = render(<CallStage {...doneProps} phase="recording" summary={null} />);
    pressMore('Rundown');
    return page;
  };

  // The focus goes along, never to the page, where a letter switches the microphone.
  const focusInSummary = (narrow: boolean) =>
    narrow
      ? expect(screen.getByRole('dialog', { name: 'Take' })).toHaveFocus()
      : expect(screen.getByRole('tab', { name: 'Take' })).toHaveFocus();
  const places = [
    ['beside the stage', false],
    ['on a phone', true],
  ] as const;

  it.each(places)('opens the summary when Start segment had the focus and went, %s', (_where, narrow) => {
    const { rerender } = takeWith(narrow);
    act(() => button('Start segment').focus());
    rerender(<CallStage {...doneProps} />);
    focusInSummary(narrow);
  });

  it.each(places)('opens the summary also after a save that takes a while, %s', (_where, narrow) => {
    const { rerender } = takeWith(narrow);
    act(() => button('Start segment').focus());
    rerender(<CallStage {...doneProps} phase="finalizing" summary={null} />);
    rerender(<CallStage {...doneProps} />);
    expect(screen.getByTestId('summary-column')).toBeInTheDocument();
    expect(document.body).not.toHaveFocus();
  });

  it('leaves the panel open over which somebody types', () => {
    const { rerender } = takeWith(false);
    rerender(<CallStage {...doneProps} phase="finalizing" summary={null} />);
    act(() => screen.getByLabelText('Rundown segments').focus());
    rerender(<CallStage {...doneProps} />);
    expect(screen.queryByTestId('summary-column')).toBeNull();
    expect(screen.getByLabelText('Rundown segments')).toHaveFocus();
  });
});

describe('the Show tab: the host’s script and the names', () => {
  it('counts a waiting script on More while the Prompter tool is not on screen', () => {
    const { rerender } = render(<CallStage {...host} incomingScript="Welcome" />);
    expect(moreKey()).toHaveAccessibleName('More, 1 script waiting');
    pressMore('Rundown');
    expect(moreKey()).toHaveAccessibleName('More, 1 script waiting');
    fireEvent.click(tool('Prompter'));
    expect(moreKey()).toHaveAccessibleName('More');
    rerender(<CallStage {...host} />);
    expect(screen.queryByRole('group', { name: /^Script from/ })).toBeNull();
  });

  it('names the host in the offer by the first name', () => {
    render(<CallStage {...guest} incomingScript="Welcome" />);
    pressMore('Teleprompter');
    expect(screen.getByRole('group', { name: 'Script from Maya' })).toHaveTextContent('Maya sent a script, about 1 min to read.');
  });

  it('says who gets a copy: producers too, a present-only device not, and a person without a name by the role', () => {
    localStorage.setItem(SCRIPT, 'Hello');
    const { rerender } = render(
      <CallStage {...host} remotePeers={[{ ...bobPeer, name: 'Bob Smith' }, patPeer, { ...bobPeer, peerId: 'p-tv', companion: true }]} />
    );
    pressMore('Teleprompter');
    expect(screen.getByText('Bob and Pat get a copy. They can use it or ignore it.')).toBeInTheDocument();
    rerender(<CallStage {...host} remotePeers={[{ ...bobPeer, name: null }]} />);
    expect(screen.getByText('Guest gets a copy. They can use it or ignore it.')).toBeInTheDocument();
    rerender(<CallStage {...host} remotePeers={[]} />);
    expect(screen.getByText('Nobody else is here yet.')).toBeInTheDocument();
    expect(button('Send to guests')).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('the Show tab: keys and clocks', () => {
  it('leaves M, N and T alone in the script, on the select and on a slider', () => {
    localStorage.setItem(RUNDOWN, 'Intro\nNews');
    render(<CallStage {...taking} />);
    pressMore('Teleprompter');
    const typeIn = (el: HTMLElement) => {
      for (const key of ['m', 'n', 't']) expect(fireEvent.keyDown(el, { key })).toBe(true);
      expect(show()).toBeInTheDocument();
    };
    typeIn(script()!);
    typeIn(screen.getByLabelText('Text size'));
    fireEvent.click(tool('Rundown'));
    typeIn(screen.getByLabelText('Segment to start next'));
    expect(onMark).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Note for this marker' })).toBeNull();
  });

  const longText = () => {
    const text = screen.getByTestId('prompter-text');
    Object.defineProperty(text, 'scrollHeight', { value: 5000, configurable: true });
    Object.defineProperty(text, 'clientHeight', { value: 200, configurable: true });
    return text;
  };

  it('commits nothing at all for the scroll', () => {
    vi.useFakeTimers();
    localStorage.setItem(SCRIPT, 'line\n'.repeat(200));
    const commits = vi.fn();
    render(
      <Profiler id="call" onRender={commits}>
        <CallStage {...host} />
      </Profiler>
    );
    pressMore('Teleprompter');
    fireEvent.click(read());
    const text = longText();
    act(() => void vi.advanceTimersByTime(0));
    commits.mockClear();
    act(() => void vi.advanceTimersByTime(3000));
    // 40 px a second, with the part of a pixel carried over.
    expect(text.scrollTop).toBeGreaterThan(110);
    expect(text.scrollTop).toBeLessThanOrEqual(120);
    expect(commits).not.toHaveBeenCalled();
  });

  it('draws the clocks each second and the call screen not once', () => {
    vi.useFakeTimers();
    localStorage.setItem(RUNDOWN, 'Intro 0:05');
    let draws = 0;
    // CallStage asks for the last take each time it is drawn.
    const takes = new Proxy([] as Props['takes'], {
      get: (list, key, self) => {
        if (key === 'length') draws += 1;
        return Reflect.get(list, key, self) as unknown;
      },
    });
    const commits = vi.fn();
    render(
      <Profiler id="call" onRender={commits}>
        <CallStage {...taking} takes={takes} />
      </Profiler>
    );
    pressMore('Rundown');
    startSegment();
    act(() => void vi.advanceTimersByTime(0));
    expect(draws).toBeGreaterThan(0);
    draws = 0;
    commits.mockClear();
    act(() => void vi.advanceTimersByTime(8000));
    expect(chip()).toHaveTextContent('Intro · 0:03 over');
    expect(commits).toHaveBeenCalled();
    expect(draws).toBe(0);
  });
});

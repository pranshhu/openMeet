import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { ChatPanel, numberPeers, personTag, type ChatMessage } from '@/components/ChatPanel';
import { MAX_CHAT_MESSAGE_LENGTH } from '@/lib/sync-report';
import { axe } from './helpers/axe';

describe('ChatPanel', () => {
  it('renders messages and sends composer text', () => {
    const onSend = vi.fn();
    render(
      <ChatPanel
        messages={[{ from: 'guest', text: 'hi', ts: 1 }]}
        onSend={onSend}
      />
    );
    expect(screen.getByText('hi')).toBeInTheDocument();
    expect(screen.getByLabelText('Message')).toHaveAttribute('maxlength', String(MAX_CHAT_MESSAGE_LENGTH));
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'yo' } });
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(onSend).toHaveBeenCalledWith('yo');
  });

  it('shows empty state copy visible to everyone', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} />);
    expect(screen.getByText('Messages are visible to everyone in the call.')).toBeInTheDocument();
    expect(screen.queryByText(/the other participant/i)).not.toBeInTheDocument();
  });

  it('makes the list of messages a log, which holds the messages and the composer is not in', () => {
    render(
      <ChatPanel
        messages={[
          { from: 'guest', text: 'hello from B', ts: 1, fromName: 'Bob' },
          { from: 'host', text: 'hi Bob', ts: 2, self: true },
        ]}
        onSend={vi.fn()}
      />
    );
    const log = screen.getByRole('log');
    expect(log).toBe(screen.getByTestId('chat-list'));
    expect(within(log).getByText('hello from B')).toBeInTheDocument();
    expect(within(log).getByText('hi Bob')).toBeInTheDocument();
    expect(log).not.toContainElement(screen.getByLabelText('Message'));
  });

  // "To everyone:" is placed absolutely: outside the list it would make the page behind the column scroll.
  it('keeps the words only a screen reader reads inside the list that scrolls', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} />);
    expect(screen.getByTestId('chat-list')).toHaveClass('relative');
  });

  it('keeps room for a few lines in a low drawer, which scrolls instead', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} />);
    expect(screen.getByTestId('chat-list')).toHaveClass('min-h-24');
  });

  it('says who wrote each line and when: the page’s words for the person, their name, the time, then the text', () => {
    const at = (h: number, min: number) => new Date(2026, 11, 7, h, min).getTime();
    const numbers = new Map([['p-bob', 1]]);
    render(
      <ChatPanel
        messages={[
          { from: 'guest', text: 'hello from B', ts: at(9, 5), fromName: 'Bob', fromPeerId: 'p-bob' },
          { from: 'host', text: 'hi Bob', ts: at(9, 6), self: true, fromName: 'Maya' },
          { from: 'producer', text: 'without a name', ts: at(21, 7), fromPeerId: 'p-pat' },
          { from: 'host', text: 'without an id', ts: at(21, 8), fromName: 'Ana' },
        ]}
        numbers={numbers}
        onSend={vi.fn()}
      />
    );
    // The parts, each an element of its own. The hour and minutes are as this machine writes them.
    const clock = (h: number, min: number) => new Date(at(h, min)).toLocaleTimeString(undefined, { timeStyle: 'short' });
    const [bob, own, nameless, noId] = Array.from(screen.getByRole('log').children, (line) =>
      Array.from(line.querySelectorAll('*'))
        .filter((part) => !part.childElementCount)
        .map((part) => part.textContent)
    );
    expect(bob).toEqual(['To everyone: ', 'Guest 1', 'Bob', clock(9, 5), 'hello from B']);
    expect(own).toEqual(['To everyone: ', 'You', clock(9, 6), 'hi Bob']);
    expect(nameless).toEqual(['To everyone: ', 'Producer 2', clock(21, 7), 'without a name']);
    expect(noId).toEqual(['To everyone: ', 'Host', 'Ana', clock(21, 8), 'without an id']);
    expect(document.querySelector('time')?.dateTime).toBe(new Date(at(9, 5)).toISOString());
    expect(screen.getByText('Bob').tagName).toBe('BDI');
  });

  it('leaves the message box the page’s own focus ring', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} />);
    expect(screen.getByLabelText('Message').className).not.toMatch(/outline-none/);
  });

  it('wraps a long unbroken text and a long unbroken name, and fills its column instead of fixing its own width', () => {
    const long = 'x'.repeat(240);
    const name = 'n'.repeat(64);
    const { container } = render(
      <ChatPanel messages={[{ from: 'guest', text: long, ts: 1, fromName: name }]} onSend={vi.fn()} />
    );
    expect(screen.getByText(long)).toHaveClass('wrap-anywhere');
    expect(screen.getByText(name)).toHaveClass('min-w-0', 'wrap-anywhere');
    // The drawer already sizes the panel; a second fixed width overflowed it by its border.
    expect(container.firstElementChild!.className).not.toMatch(/\bw-/);
  });

  it.each(['panel', 'sheet'] as const)('leaves the title and the close button to what it is in (%s)', async (variant) => {
    const { container } = render(<ChatPanel messages={[]} onSend={vi.fn()} variant={variant} />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByRole('button', { name: /close/i })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the draft its caller keeps, reports typing to it, and clears it on a send', async () => {
    const onSend = vi.fn();
    const onDraft = vi.fn();
    const props = { messages: [], onSend, onDraft };
    const { container, rerender } = render(<ChatPanel {...props} draft="" />);
    const send = screen.getByRole('button', { name: 'Send message' });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hello' } });
    expect(onDraft.mock.calls).toEqual([['hello']]);
    // The caller has not taken it yet, so there is nothing to send.
    expect(screen.getByLabelText('Message')).toHaveValue('');
    expect(send).toBeDisabled();

    rerender(<ChatPanel {...props} draft="hello" />);
    expect(screen.getByLabelText('Message')).toHaveValue('hello');
    expect(send).toBeEnabled();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(onSend.mock.calls).toEqual([['hello']]);
    expect(onDraft).toHaveBeenLastCalledWith('');
  });

  it('keeps its own text when no caller keeps it, and empties it on a send', async () => {
    const onSend = vi.fn();
    const { container } = render(<ChatPanel messages={[]} onSend={onSend} />);
    const input = screen.getByLabelText('Message');
    fireEvent.change(input, { target: { value: 'hello' } });
    expect(input).toHaveValue('hello');
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(onSend.mock.calls).toEqual([['hello']]);
    expect(input).toHaveValue('');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('puts the focus back into Message when Send was pressed, so the next letter is not a shortcut', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} />);
    const input = screen.getByLabelText('Message');
    const send = screen.getByRole('button', { name: 'Send message' });
    fireEvent.change(input, { target: { value: 'hello' } });
    send.focus();
    fireEvent.click(send);
    expect(send).toBeDisabled();
    expect(input).toHaveFocus();
  });

  // Click Chat, then type: no second click into the box. Mouse only, so a
  // touch screen doesn't throw its keyboard over the call. The drawer reads the mark, and only for a press.
  it('marks the composer for the focus with a mouse, not on a touch screen, and takes none itself', () => {
    const original = window.matchMedia;
    try {
      window.matchMedia = vi.fn((q: string) => ({ matches: q === '(pointer: fine)' })) as unknown as typeof window.matchMedia;
      const { unmount } = render(<ChatPanel messages={[]} onSend={vi.fn()} />);
      expect(screen.getByLabelText('Message')).toHaveAttribute('data-autofocus');
      expect(document.body).toHaveFocus();
      unmount();

      window.matchMedia = vi.fn(() => ({ matches: false })) as unknown as typeof window.matchMedia;
      render(<ChatPanel messages={[]} onSend={vi.fn()} />);
      expect(screen.getByLabelText('Message')).not.toHaveAttribute('data-autofocus');
    } finally {
      window.matchMedia = original;
    }
  });

  it('keeps the composer text at 16px on phones so iOS does not zoom the call on focus', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} />);
    expect(screen.getByLabelText('Message').className).toMatch(/(^|\s)text-base(\s|$)/);
  });

  describe('auto-scroll', () => {
    // jsdom has no layout: give the list a fixed geometry to scroll within.
    function setup() {
      const msgs = [{ from: 'guest' as const, text: 'one', ts: 1 }];
      const props = { onSend: vi.fn() };
      const { rerender } = render(<ChatPanel messages={msgs} {...props} />);
      const list = screen.getByTestId('chat-list');
      Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 });
      Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 });
      return { list, add: (m: object[]) => rerender(<ChatPanel messages={[...msgs, ...(m as typeof msgs)]} {...props} />) };
    }

    it('scrolls to the newest message when one arrives', () => {
      const { list, add } = setup();
      add([{ from: 'guest', text: 'two', ts: 2 }]);
      expect(list.scrollTop).toBe(1000);
    });

    it('leaves the list alone while the user reads history, but always shows their own send', () => {
      const { list, add } = setup();
      list.scrollTop = 100;
      fireEvent.scroll(list);
      add([{ from: 'guest', text: 'two', ts: 2 }]);
      expect(list.scrollTop).toBe(100);
      add([
        { from: 'guest', text: 'two', ts: 2 },
        { from: 'host', text: 'mine', ts: 3, self: true },
      ]);
      expect(list.scrollTop).toBe(1000);
    });
  });
});

describe('ChatPanel: a line that was not handed to someone', () => {
  const own = { from: 'host' as const, text: 'hello', ts: 1, self: true };
  const show = (...messages: ChatMessage[]) =>
    render(<ChatPanel messages={messages} onSend={vi.fn()} />);

  it('says to whom a line for everyone did not get through, in the page’s own words', () => {
    show({
      ...own,
      notDeliveredTo: [
        { peerId: 'p-bob', role: 'guest' },
        { peerId: 'p-host', role: 'host' },
      ],
    });
    const note = screen.getByRole('status');
    expect(note).toHaveTextContent(/^Not delivered to Guest 1, Host\.$/);
    expect(note.className).toBe('mt-0.5 text-xs text-warn');
    expect(screen.getByText('hello').nextElementSibling).toBe(note);
  });

  it('says only "Not delivered." under a private line', () => {
    show({
      ...own,
      private: true,
      toPeerId: 'p-bob',
      toRole: 'guest',
      notDeliveredTo: [{ peerId: 'p-bob', role: 'guest' }],
    });
    expect(screen.getByRole('status')).toHaveTextContent(/^Not delivered\.$/);
  });

  it('draws no note under a line from someone else, whatever it carries', () => {
    show({ from: 'guest', text: 'hey', ts: 1, fromName: 'Bob', notDeliveredTo: [{ peerId: 'p-ann', role: 'guest' }] });
    expect(screen.getByText('hey')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  // The host removed this page, so there is nobody left to name.
  it('says only "Not delivered." under a line for everyone that names nobody', () => {
    show({ ...own, notDeliveredTo: [] });
    expect(screen.getByRole('status')).toHaveTextContent(/^Not delivered\.$/);
  });

  it('draws no note under a line with no list', () => {
    show(own);
    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('tells in the empty panel that lines go straight to each person', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} />);
    expect(screen.getByText('Messages are visible to everyone in the call.')).toBeInTheDocument();
    expect(screen.getByText('They go straight to each person, not through the server.')).toBeInTheDocument();
  });
});

describe('ChatPanel: in the sheet of a phone', () => {
  const HINT = 'Chat is saved with the recording while a take runs.';
  const people = [
    { peerId: 'p-host', name: 'Maya', role: 'host' },
    { peerId: 'p-bob', name: 'Bob', role: 'guest' },
  ];
  const props = { messages: [], recipients: people, onTo: vi.fn(), onSend: vi.fn() };

  it.each(['panel', 'sheet'] as const)('names the list of messages (%s)', (variant) => {
    render(<ChatPanel {...props} variant={variant} />);
    expect(screen.getByRole('log', { name: 'Chat messages' })).toBeInTheDocument();
  });

  it('sends what is typed to everyone or to the person chosen', () => {
    const onSend = vi.fn();
    const { rerender } = render(<ChatPanel {...props} onSend={onSend} variant="sheet" />);
    const say = (text: string) => {
      fireEvent.change(document.getElementById('chat-message')!, { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    };
    say('hello');
    // The keyboard stays as it was.
    expect(screen.getByLabelText('Message')).not.toHaveFocus();
    rerender(<ChatPanel {...props} onSend={onSend} to="p-host" variant="sheet" />);
    say('psst');
    expect(onSend.mock.calls).toEqual([['hello'], ['psst', 'p-host']]);
  });

  it.each([
    ['sheet', HINT],
    ['panel', `${HINT} Private messages aren’t saved.`],
  ] as const)('says that chat is saved only to a recorded person who writes to everyone (%s)', async (variant, says) => {
    const { container, rerender } = render(<ChatPanel {...props} variant={variant} />);
    expect(screen.getByText(/Chat is saved/).textContent).toBe(says);
    expect(await axe(container)).toHaveNoViolations();

    rerender(<ChatPanel {...props} to="p-host" variant={variant} />);
    expect(screen.queryByText(/Chat is saved/)).toBeNull();
    // Chosen and gone: nothing is sent, so nothing is saved.
    rerender(<ChatPanel {...props} to="p-left" variant={variant} />);
    expect(screen.queryByText(/Chat is saved/)).toBeNull();
    rerender(<ChatPanel {...props} notRecorded variant={variant} />);
    expect(screen.queryByText(/Chat is saved/)).toBeNull();
  });

  it.each(['panel', 'sheet'] as const)('asks for a message to everyone only while it goes to everyone (%s)', (variant) => {
    const { rerender } = render(<ChatPanel {...props} variant={variant} />);
    const field = screen.getByLabelText('Message');
    expect(field).toHaveAttribute('placeholder', 'Message everyone');
    rerender(<ChatPanel {...props} to="p-host" variant={variant} />);
    expect(field).toHaveAttribute('placeholder', 'Message Maya privately');
    rerender(<ChatPanel {...props} to="p-left" variant={variant} />);
    expect(field).toHaveAttribute('placeholder', 'Send a message');
  });

  it.each([
    ['who can read a private line', 'p-bob', ['chat-to', 'chat-to-note', 'chat-to-everyone', 'chat-message'], /^Only Guest 1 \(Bob\) can read this\. It isn’t saved with the recording\.$/],
    ['why nothing can be sent', 'p-left', ['chat-to', 'chat-to-note', 'chat-message'], /^That person left the call or reconnected\. Choose who to send to\.$/],
  ])('keeps To, the line that says %s and the message box together at the end of the sheet', async (_what, to, holds, says) => {
    const { container } = render(<ChatPanel {...props} to={to} variant="sheet" />);
    expect(document.getElementById('chat-to-note')).toHaveTextContent(says);
    const block = screen.getByTestId('chat-form');
    expect(block).toHaveClass('sticky', 'bottom-0');
    const parts = block.querySelectorAll('[id]');
    expect(Array.from(parts, (el) => el.id)).toEqual(holds);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['sheet', 'the keyboard'],
    ['panel', 'the chip of a person chosen'],
  ] as const)('keeps the newest message in view when the list gets shorter, unless the reader went back (%s, by %s)', (variant, _by) => {
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    try {
      render(<ChatPanel {...props} messages={[{ from: 'guest', text: 'one', ts: 1 }]} variant={variant} />);
      const list = screen.getByTestId('chat-list');
      Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 });
      Object.defineProperty(list, 'clientHeight', { configurable: true, value: 50 });
      resized();
      expect(list.scrollTop).toBe(1000);
      list.scrollTop = 100;
      fireEvent.scroll(list);
      resized();
      expect(list.scrollTop).toBe(100);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves the focus with the sheet, also in a narrow window with a mouse', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    try {
      render(<ChatPanel {...props} variant="sheet" />);
      expect(screen.getByLabelText('Message')).not.toHaveFocus();
      expect(screen.getByLabelText('Message')).not.toHaveAttribute('data-autofocus');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('numberPeers', () => {
  it('numbers people in the order they are listed, not the order one writes first', () => {
    const numbers = new Map<string, number>();
    numberPeers(
      [
        { peerId: 'sam', role: 'guest' },
        { peerId: 'screen', role: 'guest', companion: true },
        { peerId: 'lee', role: 'guest' },
      ],
      numbers
    );
    expect(personTag('lee', 'guest', numbers)).toBe('Guest 2');
    expect(personTag('sam', 'guest', numbers)).toBe('Guest 1');
    expect(numbers.has('screen')).toBe(false);
  });
});

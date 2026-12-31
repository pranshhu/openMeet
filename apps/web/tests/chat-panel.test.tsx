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
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('hi')).toBeInTheDocument();
    expect(screen.getByLabelText('Message')).toHaveAttribute('maxlength', String(MAX_CHAT_MESSAGE_LENGTH));
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'yo' } });
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(onSend).toHaveBeenCalledWith('yo');
  });

  it('shows empty state copy visible to everyone', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={vi.fn()} />);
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
        onClose={vi.fn()}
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
    render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId('chat-list')).toHaveClass('relative');
    expect(screen.getByTestId('chat-list')).not.toHaveClass('min-h-12');
  });

  it('labels a message from peer with their name and own message as You', () => {
    render(
      <ChatPanel
        messages={[
          { from: 'guest', text: 'hello from B', ts: 1, fromName: 'Bob' },
          { from: 'host', text: 'hi Bob', ts: 2, self: true },
          { from: 'guest', text: 'message without name', ts: 3 },
        ]}
        onSend={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.getByText('Guest')).toBeInTheDocument();
  });

  it('shows a focus ring around the message box, since the input drops its own outline', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByLabelText('Message').parentElement?.className).toMatch(/focus-within:ring/);
  });

  it('wraps long unbroken text inside the bubble and fills its column instead of fixing its own width', () => {
    const long = 'x'.repeat(240);
    const { container } = render(
      <ChatPanel messages={[{ from: 'guest', text: long, ts: 1 }]} onSend={vi.fn()} onClose={vi.fn()} />
    );
    expect(screen.getByText(long).className).toMatch(/\bwrap-anywhere\b/);
    // The desktop column already sizes the panel; a second fixed width overflowed it by its border.
    expect(container.querySelector('aside')?.className).not.toMatch(/sm:w-/);
  });

  it('is a labelled region that closes on Escape', () => {
    const onClose = vi.fn();
    render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={onClose} />);
    const panel = screen.getByRole('complementary', { name: 'In-call messages' });
    expect(screen.getByRole('heading', { name: 'In-call messages' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(panel).toBeInTheDocument();
  });

  it.each([
    ['while a composition is open', { isComposing: true }],
    ['on the key that ends one in Safari', { isComposing: false, keyCode: 229 }],
  ])('stays open on Escape %s', async (_when, init) => {
    const onClose = vi.fn();
    const { container } = render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape', ...init });
    expect(onClose).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the draft its caller keeps, reports typing to it, and clears it on a send', async () => {
    const onSend = vi.fn();
    const onDraft = vi.fn();
    const props = { messages: [], onSend, onClose: vi.fn(), onDraft };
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
    const { container } = render(<ChatPanel messages={[]} onSend={onSend} onClose={vi.fn()} />);
    const input = screen.getByLabelText('Message');
    fireEvent.change(input, { target: { value: 'hello' } });
    expect(input).toHaveValue('hello');
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(onSend.mock.calls).toEqual([['hello']]);
    expect(input).toHaveValue('');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('puts the focus back into Message when Send was pressed, so the next letter is not a shortcut', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={vi.fn()} />);
    const input = screen.getByLabelText('Message');
    const send = screen.getByRole('button', { name: 'Send message' });
    fireEvent.change(input, { target: { value: 'hello' } });
    send.focus();
    fireEvent.click(send);
    expect(send).toBeDisabled();
    expect(input).toHaveFocus();
  });

  // Click Chat, then type: no second click into the box. Mouse only, so a
  // touch screen doesn't throw its keyboard over the call.
  it('focuses the composer on open with a mouse, not on a touch screen', () => {
    const original = window.matchMedia;
    try {
      window.matchMedia = vi.fn((q: string) => ({ matches: q === '(pointer: fine)' })) as unknown as typeof window.matchMedia;
      const { unmount } = render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={vi.fn()} />);
      expect(document.activeElement).toBe(screen.getByLabelText('Message'));
      unmount();

      window.matchMedia = vi.fn(() => ({ matches: false })) as unknown as typeof window.matchMedia;
      render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={vi.fn()} />);
      expect(document.activeElement).not.toBe(screen.getByLabelText('Message'));
    } finally {
      window.matchMedia = original;
    }
  });

  it('keeps the composer text at 16px on phones so iOS does not zoom the call on focus', () => {
    render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByLabelText('Message').className).toMatch(/(^|\s)text-base(\s|$)/);
  });

  describe('auto-scroll', () => {
    // jsdom has no layout: give the list a fixed geometry to scroll within.
    function setup() {
      const msgs = [{ from: 'guest' as const, text: 'one', ts: 1 }];
      const props = { onSend: vi.fn(), onClose: vi.fn() };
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
    render(<ChatPanel messages={messages} onSend={vi.fn()} onClose={vi.fn()} />);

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
    expect(note.className).toBe('mt-0.5 text-xs text-[#fdd663]');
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
    render(<ChatPanel messages={[]} onSend={vi.fn()} onClose={vi.fn()} />);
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
  const props = { messages: [], recipients: people, onTo: vi.fn(), onSend: vi.fn(), onClose: vi.fn() };

  it('leaves the title, the close button and Escape to the sheet', async () => {
    const onClose = vi.fn();
    const { container } = render(<ChatPanel {...props} onClose={onClose} variant="sheet" />);
    expect(screen.queryByRole('heading', { name: 'In-call messages' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close chat' })).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('names the list, and sends what is typed to everyone or to the person chosen', () => {
    const onSend = vi.fn();
    const { rerender } = render(<ChatPanel {...props} onSend={onSend} variant="sheet" />);
    expect(screen.getByRole('log', { name: 'Chat messages' })).toBeInTheDocument();
    const say = (text: string) => {
      fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    };
    say('hello');
    // The keyboard stays as it was.
    expect(screen.getByLabelText('Message')).not.toHaveFocus();
    rerender(<ChatPanel {...props} onSend={onSend} to="p-host" variant="sheet" />);
    say('psst');
    expect(onSend.mock.calls).toEqual([['hello'], ['psst', 'p-host']]);
  });

  it('says that chat is saved only to a recorded person who writes to everyone', async () => {
    const { container, rerender } = render(<ChatPanel {...props} variant="sheet" />);
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<ChatPanel {...props} to="p-host" variant="sheet" />);
    expect(screen.queryByText(HINT)).toBeNull();
    // Chosen and gone: nothing is sent, so nothing is saved.
    rerender(<ChatPanel {...props} to="p-left" variant="sheet" />);
    expect(screen.queryByText(HINT)).toBeNull();
    rerender(<ChatPanel {...props} notRecorded variant="sheet" />);
    expect(screen.queryByText(HINT)).toBeNull();
    rerender(<ChatPanel {...props} />);
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('asks for a message to everyone only while it goes to everyone', () => {
    const { rerender } = render(<ChatPanel {...props} variant="sheet" />);
    const field = screen.getByLabelText('Message');
    expect(field).toHaveAttribute('placeholder', 'Message everyone');
    rerender(<ChatPanel {...props} to="p-host" variant="sheet" />);
    expect(field).toHaveAttribute('placeholder', 'Send a message');
    rerender(<ChatPanel {...props} />);
    expect(screen.getByLabelText('Message')).toHaveAttribute('placeholder', 'Send a message');
  });

  it.each([
    ['who gets a private line', 'p-bob', /^Only Guest 1 \(Bob\) gets it\. It is left out of the recorded chat\.$/],
    ['why nothing can be sent', 'p-left', /^That person left the call or reconnected\. Choose who to send to\.$/],
  ])('keeps To, the line that says %s and the message box together at the end of the sheet', async (_what, to, says) => {
    const { container } = render(<ChatPanel {...props} to={to} variant="sheet" />);
    expect(document.getElementById('chat-to-note')).toHaveTextContent(says);
    const block = screen.getByTestId('chat-form');
    expect(block).toHaveClass('sticky', 'bottom-0');
    const parts = block.querySelectorAll('#chat-to, #chat-to-note, [aria-label="Message"]');
    expect(Array.from(parts, (el) => el.id || el.getAttribute('aria-label'))).toEqual(['chat-to', 'chat-to-note', 'Message']);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps the newest message in view when the keyboard makes the list shorter, unless the reader went back', () => {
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
      render(<ChatPanel {...props} messages={[{ from: 'guest', text: 'one', ts: 1 }]} variant="sheet" />);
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

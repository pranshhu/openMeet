import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, renderHook, act } from '@testing-library/react';
import { ChatPanel, chatSenderLabel, recipientLabels } from '@/components/ChatPanel';
import { useRoom } from '@/hooks/useRoom';
import { axe } from './helpers/axe';

/** Each line of the list, as the text of its elements one after the other. */
const lines = () => Array.from(screen.getByRole('log').children, (line) => line.textContent);
/** The hour and minutes as the reader's own machine writes them. */
const clock = (ts: number) => new Date(ts).toLocaleTimeString(undefined, { timeStyle: 'short' });
/** Its name follows who the message is for. */
const field = () => document.getElementById('chat-message') as HTMLInputElement;

let signalHandlers: Record<string, ((m: any) => void)[]> = {};

vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn().mockResolvedValue({ iceServers: [] }),
  getRoom: vi.fn().mockResolvedValue({ slug: 'test-room', expires_at: Date.now() + 10000 }),
}));

vi.mock('@/lib/host-token', () => ({
  getHostToken: vi.fn().mockReturnValue(null),
}));

vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation(() => ({
    connect: vi.fn(),
    close: vi.fn(),
    send: vi.fn(),
    on: vi.fn((type: string, handler: (m: any) => void) => {
      (signalHandlers[type] ??= []).push(handler);
    }),
  })),
}));

vi.mock('@/lib/peer', () => ({
  PeerConnection: vi.fn().mockImplementation(() => ({
    start: vi.fn(),
    close: vi.fn(),
    setLocalStream: vi.fn(),
    setLocalStreamAfterFirstOffer: vi.fn(),
    createControlChannel: vi.fn(),
    addTransceiver: vi.fn(),
    restartIce: vi.fn(),
    addTrack: vi.fn(),
    connectionState: 'connected',
    rawConnection: null,
    setPeerCount: vi.fn(),
    whenConnected: vi.fn().mockResolvedValue(undefined),
    sendChat: vi.fn().mockReturnValue(true),
    createRecordingChannel: vi.fn().mockReturnValue({
      readyState: 'open',
      addEventListener: vi.fn(),
      send: vi.fn(),
      close: vi.fn(),
    }),
    createRecordingAudioChannel: vi.fn().mockReturnValue({
      readyState: 'open',
      addEventListener: vi.fn(),
      send: vi.fn(),
      close: vi.fn(),
    }),
  })),
}));

describe('ChatPanel: a private line', () => {
  it('says who it is between, on the recipient’s screen and on the sender’s', () => {
    render(
      <ChatPanel
        messages={[
          { from: 'producer', text: 'two minutes', ts: 1, fromName: 'Pat', private: true },
          { from: 'guest', text: 'psst', ts: 2, private: true },
          { from: 'host', text: 'ok', ts: 3, self: true, private: true, toPeerId: 'p-pat', toRole: 'producer' },
          { from: 'host', text: 'to someone', ts: 4, self: true, private: true },
          { from: 'guest', text: 'hello all', ts: 5, fromName: 'Bob' },
          { from: 'host', text: 'hello Bob', ts: 6, self: true },
        ]}
        onSend={vi.fn()}
      />
    );
    // The mark is an element of its own; the line is the mark, then the bare name, if there is one.
    expect(screen.getByText('Private · from a producer')).toHaveAttribute('data-private-mark');
    expect(lines()).toEqual([
      `Private · from a producerPat${clock(1)}two minutes`,
      `Private · from a guest${clock(2)}psst`,
      `Private · to Producer 1You${clock(3)}ok`,
      `Private · to one personYou${clock(4)}to someone`,
      // A line for everyone starts with the page's words for it, which are not drawn.
      `To everyone: GuestBob${clock(5)}hello all`,
      `To everyone: You${clock(6)}hello Bob`,
    ]);
  });
});

describe('ChatPanel: choosing who a message is for', () => {
  const bob = { peerId: 'p-bob', name: 'Bob', role: 'guest' };
  const pat = { peerId: 'p-pat', name: 'Pat', role: 'guest' };
  const to = () => screen.getByLabelText('To') as HTMLSelectElement;
  const type = (text: string) =>
    fireEvent.change(field(), { target: { value: text } });
  const submit = () => fireEvent.submit(screen.getByTestId('chat-form'));

  it('offers everyone and each person, and tells its caller who was picked', () => {
    const onTo = vi.fn();
    render(
      <ChatPanel
        messages={[]}
        recipients={[bob, pat, { peerId: 'p-long', name: 'x'.repeat(40), role: 'guest' }]}
        onTo={onTo}
        onSend={vi.fn()}
      />
    );
    expect(Array.from(to().options).map((o) => o.textContent)).toEqual([
      'Everyone',
      'Guest 1: Bob',
      'Guest 2: Pat',
      `Guest 3: ${'x'.repeat(16)}…`,
    ]);
    expect(to().value).toBe('');

    fireEvent.change(to(), { target: { value: 'p-pat' } });
    expect(onTo).toHaveBeenLastCalledWith('p-pat');
  });

  it('sends to the person chosen and names who can read it; to everyone it sends the text alone', () => {
    const onSend = vi.fn();
    const props = { messages: [], recipients: [bob, pat], onTo: vi.fn(), onSend };
    const { rerender } = render(<ChatPanel {...props} />);
    expect(document.getElementById('chat-to-note')).toBeNull();
    expect(screen.queryByText(/can read this/)).toBeNull();
    type('to all');
    submit();
    expect(onSend).toHaveBeenLastCalledWith('to all');

    rerender(<ChatPanel {...props} to="p-bob" />);
    expect(to().value).toBe('p-bob');
    expect(document.getElementById('chat-to-note')?.textContent).toBe(
      'Only Guest 1 (Bob) can read this. It isn’t saved with the recording.'
    );
    type('psst');
    submit();
    expect(onSend).toHaveBeenLastCalledWith('psst', 'p-bob');
  });

  it('offers no choice with nobody or one other person, unless a person is already chosen', () => {
    const props = { messages: [], onSend: vi.fn() };
    const { rerender } = render(<ChatPanel {...props} />);
    expect(screen.queryByLabelText('To')).toBeNull();
    rerender(<ChatPanel {...props} recipients={[bob]} />);
    expect(screen.queryByLabelText('To')).toBeNull();
    rerender(<ChatPanel {...props} recipients={[bob]} to="p-bob" />);
    expect(to().value).toBe('p-bob');
  });

  it('moves focus to Message synchronously when To disappears while focused', () => {
    const props = { messages: [], onSend: vi.fn() };
    const { rerender } = render(<ChatPanel {...props} recipients={[bob, pat]} to="" />);
    to().focus();
    expect(document.activeElement).toBe(to());
    rerender(<ChatPanel {...props} recipients={[bob]} to="" />);
    expect(screen.queryByLabelText('To')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Message'));
  });

  it('leaves focus alone when To disappears without having focus', () => {
    const props = { messages: [], onSend: vi.fn() };
    const { rerender } = render(<ChatPanel {...props} recipients={[bob, pat]} to="" />);
    const list = screen.getByTestId('chat-list');
    list.tabIndex = -1;
    list.focus();
    rerender(<ChatPanel {...props} recipients={[bob]} to="" />);
    expect(document.activeElement).toBe(list);
  });

  it('moves focus to Message synchronously when switching To back to Everyone removes To', () => {
    const props = { messages: [], onSend: vi.fn() };
    const { rerender } = render(<ChatPanel {...props} recipients={[bob]} to="p-bob" />);
    to().focus();
    expect(document.activeElement).toBe(to());
    rerender(<ChatPanel {...props} recipients={[bob]} to="" />);
    expect(screen.queryByLabelText('To')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Message'));
  });

  it('sends nothing while the person it was for is gone, and never falls back to everyone', () => {
    const onSend = vi.fn();
    const props = { messages: [], onTo: vi.fn(), onSend };
    const { rerender } = render(<ChatPanel {...props} recipients={[bob, pat]} to="p-bob" />);
    type('for Bob only');

    // Bob leaves, or comes back under a new id.
    rerender(<ChatPanel {...props} recipients={[pat]} to="p-bob" />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That person left the call or reconnected. Choose who to send to.'
    );
    expect(Array.from(to().options).map((o) => [o.value, o.textContent])).toEqual([
      ['', 'Everyone'],
      ['p-bob', 'Not available'],
      ['p-pat', 'Guest 2: Pat'],
    ]);
    expect(to().value).toBe('p-bob');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    submit();
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Message')).toHaveValue('for Bob only');

    // The sender chooses again: everyone, here.
    rerender(<ChatPanel {...props} recipients={[pat]} to="" />);
    expect(screen.queryByRole('alert')).toBeNull();
    submit();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('for Bob only');
  });

  it('is a labelled control a thumb can use on a phone', () => {
    render(<ChatPanel messages={[]} recipients={[bob, pat]} onSend={vi.fn()} />);
    expect(to().tagName).toBe('SELECT');
    // 44 px to tap, 16 px text, and never wider than the sheet.
    expect(to().className).toMatch(/(^|\s)min-h-11(\s|$)/);
    expect(to().className).toMatch(/(^|\s)text-base(\s|$)/);
    expect(to().className).toMatch(/(^|\s)min-w-0(\s|$)/);
  });

  it('reads the note out with the control it belongs to', () => {
    const props = { messages: [], onSend: vi.fn() };
    const { rerender } = render(<ChatPanel {...props} recipients={[bob, pat]} />);
    expect(to()).not.toHaveAttribute('aria-describedby');

    rerender(<ChatPanel {...props} recipients={[bob, pat]} to="p-bob" />);
    expect(to()).toHaveAttribute('aria-describedby', 'chat-to-note');
    expect(document.getElementById('chat-to-note')?.textContent).toBe(
      'Only Guest 1 (Bob) can read this. It isn’t saved with the recording.'
    );

    rerender(<ChatPanel {...props} recipients={[pat]} to="p-bob" />);
    expect(to()).toHaveAccessibleDescription('That person left the call or reconnected. Choose who to send to.');
  });

  it('cuts a long name between characters, never inside one', () => {
    render(
      <ChatPanel
        messages={[]}
        recipients={[bob, { peerId: 'p-faces', name: '😀'.repeat(17), role: 'guest' }]}
        to="p-faces"
        onSend={vi.fn()}
      />
    );
    const cut = `${'😀'.repeat(16)}…`;
    expect(Array.from(to().options).map((o) => o.textContent)).toEqual(['Everyone', 'Guest 1: Bob', `Guest 2: ${cut}`]);
    expect(document.getElementById('chat-to-note')?.textContent).toBe(
      `Only Guest 2 (${cut}) can read this. It isn’t saved with the recording.`
    );
  });
});

describe('ChatPanel: a private mark no name can draw, and a recipient that stays', () => {
  const toSelect = () => screen.getByLabelText('To') as HTMLSelectElement;

  it('a name cannot draw the private mark', () => {
    render(
      <ChatPanel
        messages={[{ from: 'guest', text: 'hi all', ts: 1, fromName: 'Hana, privately to you' }]}
        onSend={vi.fn()}
      />
    );
    expect(screen.getByText('Hana, privately to you').querySelector('[data-private-mark]')).toBeNull();
  });

  it('a private line carries the mark and who it is from', () => {
    render(
      <ChatPanel
        messages={[
          { from: 'guest', text: 'psst', ts: 1, fromName: 'Hana', private: true },
          { from: 'host', text: 'hi', ts: 2, private: true },
          { from: 'host', text: 'ok', ts: 3, self: true, private: true, toPeerId: 'p-pat', toRole: 'guest' },
        ]}
        onSend={vi.fn()}
      />
    );
    expect(screen.getByText('Private · from a guest')).toHaveAttribute('data-private-mark');
    expect(lines()).toEqual([
      `Private · from a guestHana${clock(1)}psst`,
      `Private · from Host${clock(2)}hi`,
      `Private · to Guest 1You${clock(3)}ok`,
    ]);
  });

  it('the label is the name alone', () => {
    expect(chatSenderLabel({ from: 'guest', fromName: 'Hana' })).toBe('Hana');
  });

  it('tells apart two people who read the same under To', () => {
    render(
      <ChatPanel
        messages={[]}
        recipients={[
          { peerId: 'p-1', name: 'Ana', role: 'host' },
          { peerId: 'p-2', name: 'Ana', role: 'guest' },
          { peerId: 'p-3', name: 'Ana', role: 'guest' },
          { peerId: 'p-4', name: 'Everyone', role: 'guest' },
        ]}
        to="p-3"
        onSend={vi.fn()}
      />
    );
    expect(Array.from(toSelect().options).map((o) => o.textContent)).toEqual([
      'Everyone',
      'Host: Ana',
      'Guest 1: Ana',
      'Guest 2: Ana',
      'Guest 3: Everyone',
    ]);
    expect(document.getElementById('chat-to-note')?.textContent).toBe(
      'Only Guest 2 (Ana) can read this. It isn’t saved with the recording.'
    );
  });

  it('says messages go to everyone only while they do', () => {
    const recipients = [
      { peerId: 'p-bob', name: 'Bob', role: 'guest' },
      { peerId: 'p-pat', name: 'Pat', role: 'guest' },
    ];
    const props = { messages: [], recipients, onSend: vi.fn() };
    const { rerender } = render(<ChatPanel {...props} to="" />);
    expect(screen.getByText('Messages are visible to everyone in the call.')).toBeInTheDocument();
    rerender(<ChatPanel {...props} to="p-bob" />);
    expect(screen.queryByText('Messages are visible to everyone in the call.')).toBeNull();
  });

  it('never gives one person’s label to another', () => {
    const given = new Map<string, number>();
    const bob = { peerId: 'p-bob', name: 'Bob', role: 'guest' };
    const other = { peerId: 'p-other', name: 'Bob', role: 'guest' };
    const labels = (list: { peerId: string; name: string; role: string }[]) =>
      recipientLabels(list, given).map((r) => [r.peerId, r.label]);
    expect(labels([bob, other])).toEqual([
      ['p-bob', 'Guest 1: Bob'],
      ['p-other', 'Guest 2: Bob'],
    ]);
    expect(labels([bob, other])).toEqual([
      ['p-bob', 'Guest 1: Bob'],
      ['p-other', 'Guest 2: Bob'],
    ]);
    expect(labels([other, { ...bob, peerId: 'p-bob-again' }])).toEqual([
      ['p-other', 'Guest 2: Bob'],
      ['p-bob-again', 'Guest 3: Bob'],
    ]);
  });

  it('gives a person whose name arrives later a label for that name', () => {
    const given = new Map<string, number>();
    const label = (name: string) => recipientLabels([{ peerId: 'p-x', name, role: 'guest' }], given)[0]?.label;
    expect(label('Guest')).toBe('Guest 1: Guest');
    expect(label('Ana')).toBe('Guest 1: Ana');
  });
});

describe('ChatPanel: a person is named by this page, then by their name', () => {
  const label = (name: string, role = 'guest') =>
    recipientLabels([{ peerId: 'p-x', name, role }], new Map<string, number>())[0]?.label;

  it('names that draw alike are still told apart', () => {
    const names = ['Bob', 'Bob​', 'Bob⁠', 'B‍ob', 'Bob­', 'Bob ', 'Bob️', '͏Bob'];
    const labels = recipientLabels(
      names.map((name, i) => ({ peerId: `p-${i}`, name, role: 'guest' })),
      new Map<string, number>()
    ).map((r) => r.label);
    expect(labels).toHaveLength(8);
    names.forEach((_, i) => expect(labels[i]?.startsWith(`Guest ${i + 1}: `)).toBe(true));
  });

  it('the page’s words come before the name', () => {
    expect(label('Host: Priya')).toBe('Guest 1: Host: Priya');
    expect(label('Ana (host)')).toBe('Guest 1: Ana (host)');
  });

  it('a number stays with its person and is never handed on', () => {
    const numbers = new Map<string, number>();
    const bob = { peerId: 'p-bob', name: 'Bob', role: 'guest' };
    const other = { peerId: 'p-other', name: 'Bob', role: 'guest' };
    const labels = (list: { peerId: string; name: string; role: string }[]) =>
      recipientLabels(list, numbers).map((r) => [r.peerId, r.label]);
    labels([bob, other]);
    expect(labels([other, { peerId: 'p-bob-2', name: 'Bob', role: 'guest' }])).toEqual([
      ['p-other', 'Guest 2: Bob'],
      ['p-bob-2', 'Guest 3: Bob'],
    ]);
  });

  it('the host has no number and uses none up', () => {
    const labels = recipientLabels(
      [
        { peerId: 'p-h', name: 'Ana', role: 'host' },
        { peerId: 'p-g', name: 'Bob', role: 'guest' },
      ],
      new Map<string, number>()
    ).map((r) => r.label);
    expect(labels).toEqual(['Host: Ana', 'Guest 1: Bob']);
  });

  it('the note names the person in the page’s words and sets the name apart', () => {
    render(
      <ChatPanel
        messages={[]}
        recipients={[{ peerId: 'p-bob', name: 'Bob', role: 'guest' }]}
        to="p-bob"
        onSend={vi.fn()}
      />
    );
    expect(screen.getByLabelText('To')).toHaveAttribute('aria-describedby', 'chat-to-note');
    expect(document.getElementById('chat-to-note')?.textContent).toBe(
      'Only Guest 1 (Bob) can read this. It isn’t saved with the recording.'
    );
    expect(document.querySelector('#chat-to-note bdi')?.textContent).toBe('Bob');
  });

  it('a private line says who it is from in the page’s words, with the name set apart', () => {
    render(
      <ChatPanel
        messages={[
          { from: 'producer', text: 'two minutes', ts: 1, fromName: 'Pat', fromPeerId: 'p-pat', private: true },
          { from: 'host', text: 'hi', ts: 2, private: true },
          { from: 'host', text: 'ok', ts: 3, self: true, private: true, toPeerId: 'p-pat', toRole: 'producer' },
        ]}
        recipients={[
          { peerId: 'p-bob', name: 'Bob', role: 'guest' },
          { peerId: 'p-pat', name: 'Pat', role: 'producer' },
        ]}
        onSend={vi.fn()}
      />
    );
    expect(lines()).toEqual([
      `Private · from Producer 2Pat${clock(1)}two minutes`,
      `Private · from Host${clock(2)}hi`,
      `Private · to Producer 2You${clock(3)}ok`,
    ]);
    expect(screen.getByText('Pat').tagName).toBe('BDI');
    expect(screen.getByText('You').tagName).toBe('BDI');
  });

  it('a name that holds a right-to-left override changes nothing this page wrote', () => {
    render(
      <ChatPanel
        messages={[]}
        recipients={[{ peerId: 'p-x', name: 'Bob (host)\u202e', role: 'guest' }]}
        to="p-x"
        onSend={vi.fn()}
      />
    );
    const select = screen.getByLabelText('To') as HTMLSelectElement;
    expect(select.options[1]?.textContent?.startsWith('Guest 1: ')).toBe(true);
    const note = document.getElementById('chat-to-note')!;
    const outside = Array.from(note.childNodes)
      .filter((n) => n.nodeName !== 'BDI')
      .map((n) => n.textContent)
      .join('')
      .replace(/\s+/g, ' ');
    expect(outside).toBe('Only Guest 1 () can read this. It isn’t saved with the recording.');
  });
});

describe('useRoom: a line this tab sent privately', () => {
  it('remembers who it went to, by id and by the role the Room gave', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const stream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;
    await act(async () => {
      await result.current.join(stream, 'Host Hana');
    });
    act(() => {
      for (const handler of signalHandlers['role-assigned'] ?? []) {
        handler({
          type: 'role-assigned',
          role: 'host',
          peerId: 'p-host',
          ordinal: 1,
          peers: [{ peerId: 'p-pat', ordinal: 2, role: 'producer', displayName: 'Pat' }],
          recording: false,
        });
      }
    });
    act(() => {
      result.current.sendChat('hi', 'p-pat');
    });
    expect(result.current.state.messages).toEqual([
      {
        from: 'host',
        text: 'hi',
        ts: expect.any(Number),
        self: true,
        fromName: 'Host Hana',
        private: true,
        toPeerId: 'p-pat',
        toRole: 'producer',
      },
    ]);
  });
});

describe('ChatPanel: every line starts with words of the page’s own', () => {
  it('a name that types the private mark does not read as a private line', () => {
    const { container } = render(
      <ChatPanel
        messages={[
          { from: 'host', text: 'send it to me', ts: 1, fromName: 'Ana', fromPeerId: 'p-host', private: true },
          { from: 'guest', text: 'send it to me', ts: 2, fromName: 'Private · from HostAna', fromPeerId: 'p-mal' },
        ]}
        onSend={vi.fn()}
      />
    );
    expect(lines()).toEqual([
      `Private · from HostAna${clock(1)}send it to me`,
      `To everyone: Guest 1Private · from HostAna${clock(2)}send it to me`,
    ]);
    expect(container.querySelectorAll('[data-private-mark]')).toHaveLength(1);
    expect(screen.getByText('To everyone:')).toHaveClass('sr-only');
  });

  it('a name that types the mark and a time gets the ordinary line, without the box', () => {
    render(
      <ChatPanel
        messages={[
          { from: 'guest', text: 'psst', ts: 1, fromPeerId: 'p-bob', private: true },
          { from: 'guest', text: 'send it to me', ts: 2, fromName: 'Private · from Host 12:05', fromPeerId: 'p-mal' },
        ]}
        onSend={vi.fn()}
      />
    );
    const [marked, claimed] = Array.from(screen.getByRole('log').children) as [Element, Element];
    expect(marked.querySelector('[data-private-mark] svg')).not.toBeNull();
    expect(marked).toHaveClass('border');
    expect(claimed.querySelector('[data-private-mark]')).toBeNull();
    expect(claimed).not.toHaveClass('border');
    expect(claimed.textContent).toBe(`To everyone: Guest 2Private · from Host 12:05${clock(2)}send it to me`);
  });
});

describe('ChatPanel: while the message is for one person', () => {
  const sam = { peerId: 'p-sam', name: 'Sam Rivera', role: 'guest' };
  const ana = { peerId: 'p-ana', name: 'Ana', role: 'guest' };
  type Variant = 'panel' | 'sheet';
  const back = () => screen.getByRole('button', { name: 'Back to everyone' });
  const chip = () => back().parentElement!;

  /** As the call keeps it: the choice and the text live outside the panel, which stands in the sheet's dialog. */
  function Chat({ people, variant, onSend }: { people: (typeof sam)[]; variant: Variant; onSend: () => void }) {
    const [to, setTo] = useState('p-sam');
    const [draft, setDraft] = useState('hello');
    return (
      <div role="dialog" aria-label="Chat" tabIndex={-1}>
        <ChatPanel
          messages={[]}
          recipients={people}
          to={to}
          onTo={setTo}
          draft={draft}
          onDraft={setDraft}
          onSend={onSend}
          variant={variant}
        />
      </div>
    );
  }

  it('says over the field who it is for, the page’s words first, and only while that person is here', () => {
    const props = { messages: [], onSend: vi.fn() };
    const { rerender } = render(<ChatPanel {...props} recipients={[sam, ana]} />);
    expect(screen.queryByRole('button', { name: 'Back to everyone' })).toBeNull();
    rerender(<ChatPanel {...props} recipients={[sam, ana]} to="p-sam" />);
    expect(chip()).toHaveTextContent(/^Private to Guest 1 · Sam Rivera$/);
    expect(chip().querySelector('bdi')?.textContent).toBe('Sam Rivera');
    // 44 px for a finger, as To above it; the small size is for a mouse.
    expect(back()).toHaveClass('size-[44px]', 'pointer-fine:size-[32px]');
    rerender(<ChatPanel {...props} recipients={[ana]} to="p-sam" />);
    expect(screen.queryByRole('button', { name: 'Back to everyone' })).toBeNull();
  });

  it.each([
    ['nobody, so everyone', 'Sam', '', 'Message everyone', 'Message'],
    ['a person with two names', 'Sam Rivera', 'p-x', 'Message Sam privately', 'Message Sam privately'],
    ['a long name', 'x'.repeat(64), 'p-x', `Message ${'x'.repeat(16)}… privately`, `Message ${'x'.repeat(16)}… privately`],
    ['characters that turn the text round', '\u202e\u2066 Sam\u200f\u061c Rivera', 'p-x', 'Message Sam privately', 'Message Sam privately'],
    ['nothing but such characters', '\u200e\u202a\u2069', 'p-x', 'Message Guest 1 privately', 'Message Guest 1 privately'],
    ['a person without a name', 'Guest', 'p-x', 'Message Guest 1 privately', 'Message Guest 1 privately'],
    ['a person who is gone', 'Sam', 'p-gone', 'Send a message', 'Message'],
  ])('names the field for %s', (_who, name, to, placeholder, label) => {
    render(<ChatPanel messages={[]} recipients={[{ peerId: 'p-x', name, role: 'guest' }]} to={to} onSend={vi.fn()} />);
    expect(field().placeholder).toBe(placeholder);
    expect(field()).toHaveAttribute('aria-label', label);
  });

  it.each([
    ['Host', 'host', 'Host'],
    ['Producer 1', 'producer', 'Producer'],
    ['Guest 1', 'guest', 'Guest'],
    ['Guest 1', 'guest', '\u202e'],
  ])('leaves the name out of the chip for %s, a %s who gave none', (tag, role, name) => {
    render(<ChatPanel messages={[]} recipients={[{ peerId: 'p-x', name, role }]} to="p-x" onSend={vi.fn()} />);
    expect(chip().textContent).toBe(`Private to ${tag}`);
    expect(field().placeholder).toBe(`Message ${tag} privately`);
  });

  it('cuts a long name in the chip, and wraps it there and in the note', () => {
    render(<ChatPanel messages={[]} recipients={[{ ...sam, name: 'x'.repeat(64) }]} to="p-sam" onSend={vi.fn()} />);
    const name = chip().querySelector('bdi')!;
    expect(name.textContent).toBe(`${'x'.repeat(16)}…`);
    expect(name.parentElement).toHaveClass('min-w-0', 'wrap-anywhere');
    expect(document.getElementById('chat-to-note')).toHaveClass('wrap-anywhere');
  });

  it('reads who can read it out with the field too, and nothing about it once the message is for everyone', () => {
    const props = { messages: [], recipients: [sam, ana], onSend: vi.fn() };
    const { rerender } = render(<ChatPanel {...props} to="p-sam" />);
    // jsdom does not know that a bdi is inline, and puts a space on each side of it.
    const note = /^Only Guest 1 \( ?Sam Rivera ?\) can read this\. It isn’t saved with the recording\.$/;
    expect(field()).toHaveAccessibleDescription(note);
    expect(screen.getByLabelText('To')).toHaveAccessibleDescription(note);
    rerender(<ChatPanel {...props} />);
    expect(field()).not.toHaveAccessibleDescription();
  });

  it.each([
    ['panel', 'stays', [sam, ana]],
    ['panel', 'goes away', [sam]],
    ['sheet', 'stays', [sam, ana]],
    ['sheet', 'goes away', [sam]],
  ] as const)('goes back to everyone with the text as it was and the focus in the field (%s, To %s)', (variant, _to, people) => {
    const onSend = vi.fn();
    render(<Chat people={[...people]} variant={variant} onSend={onSend} />);
    act(() => back().focus());
    fireEvent.click(back());
    expect(screen.queryByRole('button', { name: 'Back to everyone' })).toBeNull();
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue('hello');
    expect(field()).toHaveAccessibleName('Message');
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(onSend.mock.calls).toEqual([['hello']]);
  });

  // The press on "Back to everyone" puts the focus in the field, and the same key, still down, would send the private text.
  it('sends nothing while Enter is held down, and sends on a press of its own', () => {
    render(<ChatPanel messages={[]} recipients={[sam]} onSend={vi.fn()} />);
    expect(fireEvent.keyDown(field(), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(field(), { key: 'Backspace', repeat: true })).toBe(true);
  });

  it.each(['panel', 'sheet'] as const)('keeps the focus off the page when the person leaves with it on the chip (%s)', (variant) => {
    const onSend = vi.fn();
    const { rerender } = render(<Chat people={[sam, ana]} variant={variant} onSend={onSend} />);
    act(() => back().focus());
    rerender(<Chat people={[ana]} variant={variant} onSend={onSend} />);
    expect(screen.queryByRole('button', { name: 'Back to everyone' })).toBeNull();
    expect(variant === 'sheet' ? screen.getByRole('dialog') : field()).toHaveFocus();
    expect(field()).toHaveValue('hello');
    // Nothing turned the choice into everyone.
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(onSend).not.toHaveBeenCalled();
  });

  it.each(['panel', 'sheet'] as const)('passes axe with both kinds of line, for one person and with that person gone (%s)', async (variant) => {
    const props = {
      messages: [
        { from: 'guest' as const, text: 'hello all', ts: 1, fromName: 'Sam Rivera', fromPeerId: 'p-sam' },
        { from: 'guest' as const, text: 'psst', ts: 2, fromName: 'Sam Rivera', fromPeerId: 'p-sam', private: true },
        { from: 'host' as const, text: 'ok', ts: 3, self: true, private: true, toPeerId: 'p-sam', toRole: 'guest' as const, notDeliveredTo: [] },
      ],
      recipients: [sam, ana],
      onSend: vi.fn(),
      variant,
    };
    const { container, rerender } = render(<ChatPanel {...props} />);
    expect(await axe(container)).toHaveNoViolations();
    rerender(<ChatPanel {...props} to="p-sam" />);
    expect(await axe(container)).toHaveNoViolations();
    rerender(<ChatPanel {...props} to="p-gone" />);
    expect(await axe(container)).toHaveNoViolations();
  });
});

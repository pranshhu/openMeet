import { StrictMode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { fakeBoard } from './board-fakes';
import { axe } from './helpers/axe';
import { baseProps, doneProps, bobPeer, patPeer, fromPat, pressMore } from './helpers/call-stage';
import { notice, notices } from './helpers/notices';

/** The Sounds tool, with a board or without one. */
const sounds = () => screen.queryByText(/^Sounds (mix into your video|aren’t available)/);

describe('CallStage layout', () => {
  it('returns focus to the Chat button when chat is closed with Escape', async () => {
    render(<CallStage {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' });
    expect(screen.queryByTestId('chat-column')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Chat' })).toHaveFocus());
  });

  // Below `sm` the chat column is `absolute inset-0`: it fills whichever box is its
  // positioned ancestor. That box must not be the one holding the Recording
  // pill, or opening chat hides the only on-screen sign of the recording.
  it('keeps the Recording pill outside the box the chat column fills in a narrow window', () => {
    render(<CallStage {...baseProps} role="guest" roomRecording />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    const columnBox = screen.getByTestId('chat-column').parentElement!.closest('.relative')!;
    expect(columnBox.contains(screen.getByText('Recording'))).toBe(false);
  });

  it('keeps the control bar out of the stage column and out of the drawer, so chat never moves it', () => {
    render(<CallStage {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));

    const stageColumn = screen.getByTestId('stage-column');
    const chatColumn = screen.getByTestId('chat-column');
    const leaveButton = screen.getByLabelText('Leave call');

    expect(stageColumn.contains(leaveButton)).toBe(false);
    expect(chatColumn.contains(leaveButton)).toBe(false);
    expect(stageColumn.contains(chatColumn)).toBe(false);
  });
});

describe('CallStage: a message typed and not sent', () => {
  it('is still there when chat is closed and opened again, until it is sent', async () => {
    const onSendChat = vi.fn();
    const { container } = render(<CallStage {...baseProps} onSendChat={onSendChat} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hello' } });
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' });
    expect(screen.queryByTestId('chat-column')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByLabelText('Message')).toHaveValue('hello');
    expect(onSendChat).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(onSendChat.mock.calls).toEqual([['hello']]);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByLabelText('Message')).toHaveValue('');
  });
});

describe('CallStage: chat on a phone', () => {
  function windowThatIs(narrow: boolean, pointer = 'coarse') {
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
  const sheet = () => screen.getByRole('dialog', { name: 'Chat' });

  it('is one sheet beside the status bar, and closing it returns focus to the Chat button', async () => {
    windowThatIs(true);
    const { container } = render(<CallStage {...baseProps} role="guest" roomRecording />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(sheet()).toHaveFocus();
    expect(screen.getAllByLabelText('Message')).toHaveLength(1);
    expect(sheet()).toContainElement(screen.getByLabelText('Message'));
    expect(screen.queryByTestId('chat-column')).toBeNull();
    // The box the sheet is placed in, so the badge stays in view above it.
    expect(sheet().parentElement!.closest('.relative')).not.toContainElement(screen.getByTestId('status-bar'));
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Chat' })).toHaveFocus());
  });

  it('draws the recording notice at the top and over the sheet, and an ordinary notice over it too', () => {
    windowThatIs(true);
    const { rerender } = render(<CallStage {...baseProps} role="guest" roomRecording />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    const layer = (el: HTMLElement) => Number(/(?:^|\s)z-(\d+)/.exec(el.className)?.[1]);
    expect(notice('toast')).toHaveTextContent(/^Recording started\./);
    expect(layer(notice('toast'))).toBeGreaterThan(layer(sheet()));
    // The gap that pushes the notices down to the bar is gone.
    expect(screen.getByTestId('notice-tray').firstElementChild).toHaveClass('hidden');

    rerender(<CallStage {...baseProps} role="guest" lowPower />);
    const ordinary = notices('toast').find((n) => n.textContent?.startsWith('Low-power mode is on'))!;
    expect(layer(ordinary)).toBe(30);
    expect(layer(ordinary)).toBeGreaterThan(layer(sheet()));
  });

  it('says that chat is saved, but not to a person set as not recorded', () => {
    windowThatIs(true);
    const hint = 'Chat is saved with the recording while a take runs.';
    const { rerender } = render(<CallStage {...baseProps} role="guest" />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(within(sheet()).getByText(hint)).toBeInTheDocument();
    rerender(<CallStage {...baseProps} role="guest" notRecorded />);
    expect(screen.queryByText(hint)).toBeNull();
  });

  it('keeps a message typed and not sent when the sheet closes and when the phone is turned', () => {
    const turn = windowThatIs(true);
    render(<CallStage {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hello' } });
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(within(sheet()).getByLabelText('Message')).toHaveValue('hello');

    turn(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(screen.getByTestId('chat-column')).getByLabelText('Message')).toHaveValue('hello');
    turn(true);
    expect(within(sheet()).getByLabelText('Message')).toHaveValue('hello');
  });

  it.each([
    ['on its side', true],
    ['upright', false],
  ])('keeps the focus in the message field when the phone is turned %s while typing', (_way, narrow) => {
    const turn = windowThatIs(narrow);
    const onToggleMic = vi.fn();
    // Strict, as the app is in development: there the sheet's effect runs twice as it opens.
    render(<CallStage {...baseProps} onToggleMic={onToggleMic} />, { wrapper: StrictMode });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    act(() => screen.getByLabelText('Message').focus());

    turn(!narrow);
    // The bar is back in a wide window: a letter that is not typed in a field is its shortcut.
    fireEvent.keyDown(document.activeElement!, { key: 'a' });
    expect(onToggleMic).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Message')).toHaveFocus();
  });

  it.each([
    ['wider', 'fine', true],
    ['wider', 'coarse', true],
    ['narrower', 'fine', false],
    ['narrower', 'coarse', false],
  ])('keeps the focus in the script when the window turns %s, with a %s pointer', (_way, pointer, narrow) => {
    const turn = windowThatIs(narrow, pointer);
    const onSendChat = vi.fn();
    render(<CallStage {...baseProps} onSendChat={onSendChat} />, { wrapper: StrictMode });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'not sent yet' } });
    fireEvent.keyDown(document.body, { key: 't' });
    const script = () => screen.getByLabelText<HTMLTextAreaElement>('Script');
    act(() => script().focus());

    turn(!narrow);
    // What Enter does in a field: it submits the form the field is in.
    const { form } = document.activeElement as HTMLInputElement;
    if (form) fireEvent.submit(form);
    expect(onSendChat).not.toHaveBeenCalled();
    expect(script()).toHaveFocus();
  });

  it.each([
    ['wider', 'fine', true],
    ['wider', 'coarse', true],
    ['narrower', 'fine', false],
    ['narrower', 'coarse', false],
  ])('keeps the focus on To when the window turns %s, with a %s pointer', (_way, pointer, narrow) => {
    const turn = windowThatIs(narrow, pointer);
    const onToggleMic = vi.fn();
    render(<CallStage {...baseProps} remotePeers={[bobPeer, patPeer]} onToggleMic={onToggleMic} />, { wrapper: StrictMode });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    act(() => screen.getByLabelText('To').focus());

    turn(!narrow);
    fireEvent.keyDown(document.activeElement!, { key: 'a' });
    expect(onToggleMic).not.toHaveBeenCalled();
    expect(screen.getByLabelText('To')).toHaveFocus();
  });

  it('moves focus to the sheet when To disappears on a phone', () => {
    windowThatIs(true);
    const { rerender } = render(<CallStage {...baseProps} remotePeers={[bobPeer, patPeer]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    act(() => screen.getByLabelText('To').focus());
    rerender(<CallStage {...baseProps} remotePeers={[bobPeer]} />);
    expect(screen.queryByLabelText('To')).toBeNull();
    expect(sheet()).toHaveFocus();
    expect(screen.getByLabelText('Message')).not.toHaveFocus();
  });

  it('keeps a and v from toggling mic or camera when To disappears in a wide window', () => {
    windowThatIs(false);
    const onToggleMic = vi.fn();
    const onToggleCam = vi.fn();
    const props = { ...baseProps, onToggleMic, onToggleCam };
    const { rerender } = render(<CallStage {...props} remotePeers={[bobPeer, patPeer]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    act(() => screen.getByLabelText('To').focus());
    rerender(<CallStage {...props} remotePeers={[bobPeer]} />);
    expect(screen.queryByLabelText('To')).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: 'a' });
    fireEvent.keyDown(document.activeElement!, { key: 'v' });
    expect(onToggleMic).not.toHaveBeenCalled();
    expect(onToggleCam).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Message')).toHaveFocus();
  });

  it('keeps the text on the stage when a wide window with chat open turns narrow, and gives the sheet the focus', () => {
    const turn = windowThatIs(false);
    localStorage.setItem('om_prompter_abc-defg-hij', 'Hello');
    render(<CallStage {...baseProps} />, { wrapper: StrictMode });
    pressMore('Teleprompter');
    fireEvent.click(screen.getByRole('button', { name: 'Read on stage' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    act(() => screen.getByRole('button', { name: 'Close panel' }).focus());

    turn(true);
    expect(screen.getByRole('region', { name: 'Teleprompter' })).toBeInTheDocument();
    expect(sheet()).toHaveFocus();
  });

  it('gives the focus to the sheet, not the message field, when the phone is turned and nobody types', () => {
    const turn = windowThatIs(true);
    render(<CallStage {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    turn(false);
    expect(screen.getByLabelText('Message')).not.toHaveFocus();
    turn(true);
    expect(sheet()).toHaveFocus();
  });

  it('takes the place of the sounds when chat opens, and keeps the text on the stage, on a phone and in a wide window', () => {
    for (const narrow of [true, false]) {
      windowThatIs(narrow);
      localStorage.setItem('om_prompter_abc-defg-hij', 'Hello');
      const { unmount } = render(<CallStage {...baseProps} />);
      pressMore('Teleprompter');
      fireEvent.click(screen.getByRole('button', { name: 'Read on stage' }));
      pressMore('Sounds');
      expect(sounds()).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
      expect(sounds()).toBeNull();
      expect(screen.getByRole('region', { name: 'Teleprompter' })).toBeInTheDocument();
      unmount();
    }
  });

  it('gives the place of the sounds to the summary when a take ends', () => {
    for (const narrow of [true, false]) {
      windowThatIs(narrow);
      const { rerender, unmount } = render(<CallStage {...doneProps} phase="recording" />);
      pressMore('Sounds');
      expect(sounds()).toBeInTheDocument();
      act(() => (document.activeElement as HTMLElement).blur());
      rerender(<CallStage {...doneProps} />);
      expect(screen.getByTestId('summary-column')).toBeInTheDocument();
      expect(sounds()).toBeNull();
      unmount();
    }
  });

  it('stays the column where the browser cannot say that the width changed', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    render(<CallStage {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByTestId('chat-column')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('CallStage: the M key and a dialog', () => {
  it('marks nothing while a dialog is open, and marks once it is closed', async () => {
    const onMark = vi.fn();
    const { container } = render(<CallStage {...baseProps} phase="recording" onMark={onMark} />);
    const dialog = document.body.appendChild(document.createElement('dialog'));
    dialog.setAttribute('open', '');
    try {
      fireEvent.keyDown(document.body, { key: 'm' });
      expect(onMark).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
    fireEvent.keyDown(document.body, { key: 'm' });
    expect(onMark).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('marks once when M is held down', () => {
    const onMark = vi.fn();
    render(<CallStage {...baseProps} phase="recording" onMark={onMark} />);
    fireEvent.keyDown(document.body, { key: 'm' });
    fireEvent.keyDown(document.body, { key: 'm', repeat: true });
    fireEvent.keyDown(document.body, { key: 'M', repeat: true });
    expect(onMark).toHaveBeenCalledTimes(1);
  });
});

describe('CallStage chat unread indicator', () => {
  const msg = (text: string) => ({ from: 'guest' as const, text, ts: 1 });

  it('counts messages that arrive while chat is closed and clears on open', () => {
    const { rerender } = render(<CallStage {...baseProps} />);
    expect(screen.getByRole('button', { name: 'Chat' })).toBeInTheDocument();

    rerender(<CallStage {...baseProps} messages={[msg('a'), msg('b')]} />);
    const button = screen.getByLabelText('Chat, 2 unread');
    expect(button.querySelector('[data-testid="badge"]')).not.toBeNull();

    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'Chat' }).querySelector('[data-testid="badge"]')).toBeNull();

    // Seen while open, so closing doesn't bring them back; only new ones count.
    rerender(<CallStage {...baseProps} messages={[msg('a'), msg('b'), msg('c')]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByRole('button', { name: 'Chat' })).toBeInTheDocument();
    rerender(<CallStage {...baseProps} messages={[msg('a'), msg('b'), msg('c'), msg('d')]} />);
    expect(screen.getByLabelText('Chat, 1 unread')).toBeInTheDocument();
  });
});

describe('CallStage after a take', () => {
  // The summary replaced the whole stage while the call carried on, so the
  // host couldn't see the guest between takes, or tell that they had left.
  it('shows the summary beside the stage, not instead of it, and closes back to the call', async () => {
    render(<CallStage {...doneProps} />);
    expect(screen.getByTestId('stage-main')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByTestId('summary-column')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByTestId('summary-column')).toBeNull();
    expect(screen.getByTestId('stage-main')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Summary, show session summary' })).toHaveFocus());

    fireEvent.click(screen.getByRole('button', { name: 'Summary, show session summary' }));
    expect(screen.getByTestId('summary-column')).toBeInTheDocument();
  });

  it('hands focus back to the People key when its panel closes, also while someone waits to join', async () => {
    const { container } = render(
      <CallStage
        {...baseProps}
        remotePeers={[bobPeer]}
        onMutePeer={vi.fn()}
        roomAccess={{
          locked: false,
          waitingRoom: true,
          passcode: false,
          waiting: [{ peerId: 'w-1', displayName: 'Wren', role: 'guest' }],
        }}
      />
    );
    const people = screen.getByRole('button', { name: 'People, 1 waiting to join' });
    expect(within(people).getByTestId('badge')).toHaveTextContent('1');
    fireEvent.click(people);
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'People, 1 waiting to join' })).toHaveFocus());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('never shows chat and the summary side by side', () => {
    render(<CallStage {...doneProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByTestId('chat-column')).toBeInTheDocument();
    expect(screen.queryByTestId('summary-column')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Summary, show session summary' }));
    expect(screen.getByTestId('summary-column')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-column')).toBeNull();
  });

  // Someone may be typing when the take ends, and the summary would take the place of chat.
  it('leaves chat and its draft open when the take ends, with the summary a click away', () => {
    const { rerender } = render(<CallStage {...doneProps} phase="recording" summary={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'one more thing' } });
    rerender(<CallStage {...doneProps} />);
    expect(screen.getByLabelText('Message')).toHaveValue('one more thing');
    expect(screen.queryByTestId('summary-column')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Summary, show session summary' }));
    expect(screen.getByTestId('summary-column')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-column')).toBeNull();
  });

  it('opens the summary when the take ends with chat closed', () => {
    const { rerender } = render(<CallStage {...doneProps} phase="recording" summary={null} />);
    rerender(<CallStage {...doneProps} />);
    expect(screen.getByTestId('summary-column')).toBeInTheDocument();
  });
});

describe('CallStage media board', () => {
  // Only the take running when the board is made misses its sounds.
  it('says the sounds miss this take only when the board is made mid-take', () => {
    const board = fakeBoard();
    const { rerender } = render(<CallStage {...baseProps} onOpenMediaBoard={() => board} phase="recording" />);
    pressMore('Sounds');
    expect(screen.getByText(/This take keeps your mic only/)).toBeInTheDocument();

    rerender(<CallStage {...baseProps} phase="finalizing" />);
    expect(screen.queryByText(/This take keeps your mic only/)).toBeNull();
    rerender(<CallStage {...baseProps} phase="recording" />);
    expect(sounds()).toBeInTheDocument();
    expect(screen.queryByText(/This take keeps your mic only/)).toBeNull();
  });

  it('says nothing about it when made between takes', () => {
    render(<CallStage {...baseProps} onOpenMediaBoard={() => fakeBoard()} phase="in-call" />);
    pressMore('Sounds');
    expect(sounds()).toBeInTheDocument();
    expect(screen.queryByText(/This take keeps your mic only/)).toBeNull();
  });
});

describe('CallStage: a chat message for one person', () => {
  const bob = { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' as const };
  const pat = { peerId: 'p-pat', name: 'Pat', stream: null, role: 'producer' as const };
  const nameless = { peerId: 'p-anon', name: null, stream: null, role: 'host' as const };
  const secondScreen = { peerId: 'p-screen', name: 'Bob', stream: null, role: 'guest' as const, companion: true };
  const fromPat = {
    from: 'producer' as const,
    text: 'two minutes',
    ts: 1,
    fromName: 'Pat',
    fromPeerId: 'p-pat',
    private: true,
  };
  const toAll = { from: 'guest' as const, text: 'hello all', ts: 2, fromName: 'Bob', fromPeerId: 'p-bob' };
  const to = () => screen.getByLabelText('To') as HTMLSelectElement;
  const say = (text: string) => {
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
    fireEvent.submit(screen.getByTestId('chat-form'));
  };

  it('lists the people in the call under To and hands the choice to the room', () => {
    const onSendChat = vi.fn();
    render(<CallStage {...baseProps} remotePeers={[bob, pat, nameless, secondScreen]} onSendChat={onSendChat} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));

    // A present-only device is someone's second screen, not a person to write to.
    expect(Array.from(to().options).map((o) => [o.value, o.textContent])).toEqual([
      ['', 'Everyone'],
      ['p-bob', 'Guest 1: Bob'],
      ['p-pat', 'Producer 2: Pat'],
      ['p-anon', 'Host: Host'],
    ]);

    fireEvent.change(to(), { target: { value: 'p-pat' } });
    expect(to().value).toBe('p-pat');
    say('two minutes');
    expect(onSendChat).toHaveBeenLastCalledWith('two minutes', 'p-pat');
  });

  it('keeps the person chosen while chat is closed, also when a message for everyone arrives meanwhile', () => {
    const onSendChat = vi.fn();
    const props = { ...baseProps, remotePeers: [bob, pat], onSendChat };
    const { rerender } = render(<CallStage {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(to(), { target: { value: 'p-pat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.queryByTestId('chat-column')).toBeNull();

    rerender(<CallStage {...props} messages={[toAll]} />);
    fireEvent.click(screen.getByLabelText('Chat, 1 unread'));
    expect(to().value).toBe('p-pat');
    say('wrap up');
    expect(onSendChat).toHaveBeenLastCalledWith('wrap up', 'p-pat');
  });

  it('opens chat addressed to the sender of a private message that arrived while it was closed', () => {
    const props = { ...baseProps, remotePeers: [bob, pat] };
    const { rerender } = render(<CallStage {...props} />);
    rerender(<CallStage {...props} messages={[fromPat]} />);

    // From the pop-up: the commonest way to answer.
    fireEvent.click(screen.getByRole('button', { name: /Private · from Producer 2\s*Pat/ }));
    expect(to().value).toBe('p-pat');
    expect(document.getElementById('chat-to-note')?.textContent).toBe(
      'Only Producer 2 (Pat) gets it. It is left out of the recorded chat.'
    );
  });

  it('does the same from the Chat button, once: a choice made after reading it is left alone', () => {
    const props = { ...baseProps, remotePeers: [bob, pat] };
    const { rerender } = render(<CallStage {...props} />);
    rerender(<CallStage {...props} messages={[fromPat]} />);
    fireEvent.click(screen.getByLabelText('Chat, 1 unread'));
    expect(to().value).toBe('p-pat');

    fireEvent.change(to(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(to().value).toBe('');
  });

  const goneNote = 'That person left the call or reconnected. Choose who to send to.';

  it('keeps the person chosen after a message is sent to them', () => {
    const onSendChat = vi.fn();
    render(<CallStage {...baseProps} remotePeers={[bob, pat]} onSendChat={onSendChat} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(to(), { target: { value: 'p-pat' } });
    say('one');
    expect(to().value).toBe('p-pat');
    say('two');
    expect(onSendChat.mock.calls).toEqual([
      ['one', 'p-pat'],
      ['two', 'p-pat'],
    ]);
  });

  it('keeps the person chosen when chat is closed from the panel, by its button or by Escape', () => {
    render(<CallStage {...baseProps} remotePeers={[bob, pat]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(to(), { target: { value: 'p-pat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByTestId('chat-column')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(to().value).toBe('p-pat');

    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' });
    expect(screen.queryByTestId('chat-column')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(to().value).toBe('p-pat');
  });

  it('sends nothing once the person chosen has left, and never turns the choice into everyone', () => {
    const onSendChat = vi.fn();
    const props = { ...baseProps, onSendChat };
    const { rerender } = render(<CallStage {...props} remotePeers={[bob, pat, nameless]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(to(), { target: { value: 'p-pat' } });

    // Pat leaves, or comes back under a new id.
    rerender(<CallStage {...props} remotePeers={[bob, nameless]} />);
    expect(to().value).toBe('p-pat');
    expect(screen.getByText(goneNote)).toBeInTheDocument();
    say('for Pat only');
    expect(onSendChat).not.toHaveBeenCalled();

    // Closed and opened again, it is still held back.
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(to().value).toBe('p-pat');
    say('for Pat only');
    expect(onSendChat).not.toHaveBeenCalled();
  });

  it('holds back a message typed for a person who left while chat was closed', async () => {
    const onSendChat = vi.fn();
    const props = { ...baseProps, onSendChat };
    const { container, rerender } = render(<CallStage {...props} remotePeers={[bob, pat, nameless]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(to(), { target: { value: 'p-pat' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'for Pat only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    rerender(<CallStage {...props} remotePeers={[bob, nameless]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByLabelText('Message')).toHaveValue('for Pat only');
    expect(to().selectedOptions[0]?.textContent).toBe('Not available');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(onSendChat).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('addresses the sender of an unread private message when a message for everyone arrived after it', () => {
    const onSendChat = vi.fn();
    const props = { ...baseProps, remotePeers: [bob, pat], onSendChat };
    const { rerender } = render(<CallStage {...props} />);
    rerender(<CallStage {...props} messages={[fromPat]} />);
    rerender(<CallStage {...props} messages={[fromPat, toAll]} />);

    fireEvent.click(screen.getByLabelText('Chat, 2 unread'));
    expect(to().value).toBe('p-pat');
    say('on it');
    expect(onSendChat).toHaveBeenLastCalledWith('on it', 'p-pat');
  });
});

describe('CallStage: a private mark no name can draw, and a recipient that stays', () => {
  const secondScreen = { peerId: 'p-screen', name: 'Bob', stream: null, role: 'guest' as const, companion: true };
  const to = () => screen.getByLabelText('To') as HTMLSelectElement;
  const say = (text: string) => {
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
    fireEvent.submit(screen.getByTestId('chat-form'));
  };

  it('keeps the person you chose when someone else writes privately', () => {
    const onSendChat = vi.fn();
    const props = { ...baseProps, remotePeers: [bobPeer, patPeer], onSendChat };
    const { rerender } = render(<CallStage {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(to(), { target: { value: 'p-bob' } });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));

    rerender(<CallStage {...props} messages={[fromPat]} />);
    fireEvent.click(screen.getByLabelText('Chat, 1 unread'));
    expect(to().value).toBe('p-bob');
    say('on it');
    expect(onSendChat).toHaveBeenLastCalledWith('on it', 'p-bob');
  });

  it('keeps a chosen person who has left as the choice when someone else writes privately, and sends nothing', () => {
    const onSendChat = vi.fn();
    const props = { ...baseProps, remotePeers: [bobPeer, patPeer], onSendChat };
    const { rerender } = render(<CallStage {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(to(), { target: { value: 'p-bob' } });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));

    rerender(<CallStage {...props} remotePeers={[patPeer]} messages={[fromPat]} />);
    fireEvent.click(screen.getByLabelText('Chat, 1 unread'));
    expect(to().selectedOptions[0]?.textContent).toBe('Not available');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That person left the call or reconnected. Choose who to send to.'
    );
    say('on it');
    expect(onSendChat).not.toHaveBeenCalled();
  });

  it('does not address a sender who has left, or a present-only device', () => {
    const onSendChat = vi.fn();
    const props = { ...baseProps, remotePeers: [bobPeer, patPeer, secondScreen], onSendChat };
    const fromSomeoneGone = { ...fromPat, fromPeerId: 'p-left' };
    const fromSecondScreen = { ...fromPat, fromPeerId: 'p-screen' };
    const { rerender } = render(<CallStage {...props} />);
    rerender(<CallStage {...props} messages={[fromSomeoneGone]} />);
    fireEvent.click(screen.getByLabelText('Chat, 1 unread'));
    expect(to().value).toBe('');
    say('hello');
    expect(onSendChat).toHaveBeenLastCalledWith('hello');

    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    rerender(<CallStage {...props} messages={[fromSomeoneGone, fromSecondScreen]} />);
    fireEvent.click(screen.getByLabelText('Chat, 1 unread'));
    expect(to().value).toBe('');
  });

  it('answers the newest of several people who wrote privately', () => {
    const fromBob = { from: 'guest' as const, text: 'psst', ts: 3, fromName: 'Bob', fromPeerId: 'p-bob', private: true };
    const props = { ...baseProps, remotePeers: [bobPeer, patPeer] };
    const { rerender } = render(<CallStage {...props} />);
    rerender(<CallStage {...props} messages={[fromPat, fromBob]} />);
    fireEvent.click(screen.getByLabelText('Chat, 2 unread'));
    expect(to().value).toBe('p-bob');
  });

  it('lists a person whose role the Room did not give as a guest under To', () => {
    const dee = { peerId: 'p-dee', name: 'Dee', stream: null, role: undefined };
    render(<CallStage {...baseProps} remotePeers={[bobPeer, dee]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(Array.from(to().options).map((o) => o.textContent)).toEqual(['Everyone', 'Guest 1: Bob', 'Guest 2: Dee']);
  });

  it('keeps a label with its person when someone who reads the same reconnects', () => {
    const other = { peerId: 'p-other', name: 'Bob', stream: null, role: 'guest' as const };
    const bobAgain = { ...bobPeer, peerId: 'p-bob-again' };
    const options = () => Array.from(to().options).map((o) => o.textContent);
    const { rerender } = render(<CallStage {...baseProps} remotePeers={[bobPeer, other]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(options()).toEqual(['Everyone', 'Guest 1: Bob', 'Guest 2: Bob']);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));

    rerender(<CallStage {...baseProps} remotePeers={[other, bobAgain]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(options()).toEqual(['Everyone', 'Guest 2: Bob', 'Guest 3: Bob']);
  });
});

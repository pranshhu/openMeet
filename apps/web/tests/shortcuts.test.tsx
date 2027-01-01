import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { CallStage } from '@/components/CallStage';
import { ControlButton } from '@/components/ControlButton';
import { Shortcuts } from '@/components/Shortcuts';
import { Dialog } from '@/components/ui/Dialog';
import { setSingleKeys, singleKeysOn } from '@/hooks/use-single-keys';
import { spoken } from './helpers/announce';
import { axe } from './helpers/axe';
import { moreKey, moreRow, pressMore } from './helpers/call-stage';

const callProps = {
  role: 'host' as const,
  phase: 'in-call' as const,
  localStream: null,
  remoteStream: null,
  remotePeers: [],
  remoteScreenStream: null,
  localScreenStream: null,
  localName: 'Alice',
  hostName: null,
  peerName: 'Bob',
  screenSharing: false,
  canRecord: true,
  roomRecording: false,
  recordBlocked: false,
  messages: [],
  peerPresence: null,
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

/** One key press, on the page itself unless a field is given. False when the press was taken. */
const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, ...init });

describe('Shortcuts', () => {
  it('presses the button that carries the letter, for the bare letter only', () => {
    const onClick = vi.fn();
    render(
      <>
        <Shortcuts role="host" recording={false} />
        <ControlButton icon="mic" label="Mic, turn off microphone" shortcut="A" onClick={onClick} />
      </>
    );
    // Taken, so the letter is not typed into whatever the button opens.
    expect(press('a')).toBe(false);
    press('A'); // Caps Lock
    expect(onClick).toHaveBeenCalledTimes(2);

    press('a', { repeat: true });
    press('a', { ctrlKey: true });
    press('a', { metaKey: true });
    press('a', { altKey: true, keyCode: 65 });
    press('A', { shiftKey: true });
    // A letter no button carries is left to the browser.
    expect(press('x')).toBe(true);
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('takes letters only, so no key can break the lookup', () => {
    const onClick = vi.fn();
    render(
      <>
        <Shortcuts role="host" recording={false} />
        <ControlButton icon="mic" label="One" shortcut="1" onClick={onClick} />
      </>
    );
    press('1');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('does nothing while the person types in a field', () => {
    const onClick = vi.fn();
    render(
      <>
        <Shortcuts role="host" recording={false} />
        <ControlButton icon="mic" label="Mic, turn off microphone" shortcut="A" onClick={onClick} />
        <input aria-label="Message" />
        <textarea aria-label="Script" />
        <select aria-label="Device">
          <option>Built-in</option>
        </select>
        <div aria-label="Note" contentEditable suppressContentEditableWarning>
          note
        </div>
      </>
    );
    for (const field of ['Message', 'Script', 'Device', 'Note']) {
      press('a', {}, screen.getByLabelText(field));
      press('?', { shiftKey: true }, screen.getByLabelText(field));
    }
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.queryByText('Microphone on or off')).toBeNull();
  });

  it('cannot press a button that is disabled', () => {
    const onClick = vi.fn();
    render(
      <>
        <Shortcuts role="host" recording={false} />
        <ControlButton icon="record" label="Start recording" shortcut="A" disabled onClick={onClick} />
      </>
    );
    press('a');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('cannot press a button that is not shown', () => {
    const onClick = vi.fn();
    render(
      <>
        <Shortcuts role="host" recording={false} />
        <ControlButton icon="mic" label="Mic, turn off microphone" shortcut="A" onClick={onClick} />
      </>
    );
    // jsdom has no layout, so the browser's answer is given here: a narrow
    // window hides the control bar while chat or the summary is open.
    screen.getByRole('button', { name: 'Mic, turn off microphone' }).checkVisibility = () => false;
    // Not taken either: nothing was pressed, so the key is left to the browser.
    expect(press('a')).toBe(true);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('lists the keys in a modal dialog behind its button and the ? key, and Escape puts it away', async () => {
    const { container } = render(<Shortcuts role="host" recording={false} />);
    const button = screen.getByRole('button', { name: 'Keyboard shortcuts' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(dialog).toHaveAttribute('open');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    // The button's wrapper is hidden below sm; under it the open modal would be unseen over an inert page.
    expect(dialog.closest('.hidden')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();

    press('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
    press('?', { shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveAttribute('open');
    press('?', { shiftKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  it('for the host, lists the call’s keys and the host’s in two columns, 640 px wide', async () => {
    const { container } = render(<Shortcuts role="host" recording={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(dialog.style.width).toBe('640px');
    const call = within(dialog).getByRole('heading', { name: 'In the call' }).parentElement!;
    const host = within(dialog).getByRole('heading', { name: 'For the host' }).parentElement!;
    expect(call.parentElement).toBe(host.parentElement);
    const rows = (column: HTMLElement) =>
      [...column.querySelectorAll('dd')].map((dd) => [dd.previousElementSibling!.textContent, dd.textContent]);
    expect(rows(call)).toEqual([
      ['A', 'Microphone on or off'],
      ['V', 'Camera on or off'],
      ['C', 'Chat'],
      ['T', 'Teleprompter'],
      ['', 'Previous or next slide'],
      ['?', 'This list'],
    ]);
    expect(rows(host)).toEqual([
      ['Alt+R', 'Record'],
      ['Alt+S', 'End & save'],
      ['M', 'Marker'],
      ['N', 'Marker with a note'],
    ]);
    expect(within(call).getByRole('img', { name: 'Left arrow' })).toBeInTheDocument();
    expect(within(call).getByRole('img', { name: 'Right arrow' })).toBeInTheDocument();
    expect(within(host).getByText('M and N work during a take.')).toBeInTheDocument();
    expect(within(host).getByText('Alt+R and Alt+S stay on when single-key shortcuts are off.')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Keys do nothing while you type in a field. On a Mac, Alt is the Option key.')
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('for everyone else, one column with the two marker keys, 480 px wide', async () => {
    for (const role of ['guest', 'producer', null] as const) {
      const { container, unmount } = render(<Shortcuts role={role} recording={false} />);
      fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
      const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
      expect(dialog.style.width).toBe('480px');
      expect(within(dialog).queryByRole('heading', { name: 'For the host' })).toBeNull();
      expect(within(dialog).getAllByRole('heading', { level: 2 })).toHaveLength(1);
      const call = within(dialog).getByRole('heading', { name: 'In the call' }).parentElement!;
      expect([...call.querySelectorAll('dd')].map((dd) => [dd.previousElementSibling!.textContent, dd.textContent])).toEqual([
        ['A', 'Microphone on or off'],
        ['V', 'Camera on or off'],
        ['C', 'Chat'],
        ['T', 'Teleprompter'],
        ['M', 'Mark this moment, while recording'],
        ['N', 'Mark with a note, while recording'],
        ['', 'Previous or next slide'],
        ['?', 'This list'],
      ]);
      expect(within(call).getByText('The arrow keys keep working when single-key shortcuts are off.')).toBeInTheDocument();
      expect(within(dialog).getByText('Keys do nothing while you type in a field.')).toBeInTheDocument();
      expect(within(dialog).queryByText(/Alt\+R/)).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
      unmount();
    }
  });

  it('with the list open, A, V, C, T, Alt+R and Alt+S press nothing, and ? closes it', async () => {
    const onClick = vi.fn();
    const { container } = render(
      <>
        <Shortcuts role="host" recording={false} />
        {['A', 'V', 'C', 'T', 'Alt+R', 'Alt+S'].map((key) => (
          <button key={key} type="button" aria-keyshortcuts={key} onClick={onClick}>
            {key}
          </button>
        ))}
      </>
    );
    press('?', { shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    for (const key of ['a', 'v', 'c', 't']) expect(press(key)).toBe(true);
    expect(press('r', { altKey: true, keyCode: 82 })).toBe(true);
    expect(press('s', { altKey: true, keyCode: 83 })).toBe(true);
    expect(onClick).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();

    press('?', { shiftKey: true });
    expect(document.querySelector('dialog[open]')).toBeNull();
    press('a');
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('closes for ? with the keyboard on its own switch, which is not a field to type in', () => {
    render(<Shortcuts role="host" recording={false} />);
    press('?', { shiftKey: true });
    press('?', { shiftKey: true }, screen.getByRole('switch', { name: 'Single-key shortcuts' }));
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  it('opens nothing over another open dialog, from the key or the button', () => {
    render(
      <>
        <Shortcuts role="host" recording={false} />
        <Dialog title="Delete this backup?" onClose={vi.fn()}>
          <p>It can’t be recovered.</p>
        </Dialog>
      </>
    );
    press('?', { shiftKey: true });
    expect(screen.queryByText('Microphone on or off')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts', hidden: true }));
    expect(screen.queryByText('Microphone on or off')).toBeNull();
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(1);
  });

  it('closes the list when recording turns true', () => {
    const { rerender } = render(<Shortcuts role="guest" recording={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    expect(document.querySelector('dialog[open]')).not.toBeNull();
    rerender(<Shortcuts role="guest" recording />);
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    rerender(<Shortcuts role="guest" recording />);
    expect(document.querySelector('dialog[open]')).not.toBeNull();
  });

  it('does not open the list for a held ?, or for ? with Ctrl or Cmd', () => {
    render(<Shortcuts role="host" recording={false} />);
    press('?', { shiftKey: true, repeat: true });
    press('?', { shiftKey: true, ctrlKey: true });
    press('?', { shiftKey: true, metaKey: true });
    expect(screen.queryByText('Microphone on or off')).toBeNull();
    press('?', { shiftKey: true });
    expect(screen.getByText('Microphone on or off')).toBeInTheDocument();
  });

  it('presses nothing while a dialog is open, a single key or a chord', async () => {
    const onMic = vi.fn();
    const onRecord = vi.fn();
    const { container } = render(
      <>
        <Shortcuts role="host" recording={false} />
        <ControlButton icon="mic" label="Mic, turn off microphone" shortcut="A" onClick={onMic} />
        <button type="button" aria-keyshortcuts="Alt+R" onClick={onRecord}>
          Start recording
        </button>
        <Dialog title="Delete this backup?" onClose={vi.fn()}>
          <button type="button" data-autofocus>
            Cancel
          </button>
        </Dialog>
      </>
    );
    // Left to the browser, which hands it to the dialog.
    expect(press('a')).toBe(true);
    expect(press('r', { altKey: true, keyCode: 82 })).toBe(true);
    expect(onMic).not.toHaveBeenCalled();
    expect(onRecord).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Shortcuts: opened by its caller, with actions of its own', () => {
  const bar = (children?: React.ReactNode) => (
    <div role="toolbar" aria-label="Call controls">
      {children}
    </div>
  );

  it('draws no button of its own once it is given open, and ? asks its caller for the other state', async () => {
    const onOpenChange = vi.fn();
    const { container, rerender } = render(
      <Shortcuts role="host" recording={false} open={false} onOpenChange={onOpenChange} />
    );
    expect(screen.queryByRole('button', { name: 'Keyboard shortcuts' })).toBeNull();
    press('?', { shiftKey: true });
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(<Shortcuts role="host" recording={false} open onOpenChange={onOpenChange} />);
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveAttribute('open');
    expect(await axe(container)).toHaveNoViolations();
    press('?', { shiftKey: true });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(onOpenChange).toHaveBeenCalledTimes(2);
  });

  it('runs the action of a letter no button carries, and takes the key', () => {
    const t = vi.fn();
    render(<Shortcuts role="host" recording={false} actions={{ T: t }} />);
    // No toolbar in the page counts as one that shows.
    expect(press('t')).toBe(false);
    expect(t).toHaveBeenCalledTimes(1);
    press('t', { repeat: true });
    press('t', { ctrlKey: true });
    press('t', { metaKey: true });
    press('T', { shiftKey: true });
    expect(press('t', { altKey: true, keyCode: 84 })).toBe(true);
    expect(press('x')).toBe(true);
    expect(t).toHaveBeenCalledTimes(1);
  });

  it('presses a visible button before an action for the same letter, and runs the action when the button is hidden', () => {
    const t = vi.fn();
    const onClick = vi.fn();
    render(
      <>
        <Shortcuts role="host" recording={false} actions={{ T: t }} />
        {bar(<ControlButton icon="subject" label="Teleprompter" shortcut="T" onClick={onClick} />)}
      </>
    );
    press('t');
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(t).not.toHaveBeenCalled();

    screen.getByRole('button', { name: 'Teleprompter' }).checkVisibility = () => false;
    press('t');
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(t).toHaveBeenCalledTimes(1);
  });

  it('runs no action while the toolbar is hidden, in a field, with the single keys off, or under a dialog', () => {
    const t = vi.fn();
    const page = (dialog: boolean) => (
      <>
        <Shortcuts role="host" recording={false} actions={{ T: t }} />
        {bar()}
        <input aria-label="Message" />
        {dialog && (
          <Dialog title="Delete this backup?" onClose={vi.fn()}>
            <p>It can’t be recovered.</p>
          </Dialog>
        )}
      </>
    );
    const { rerender } = render(page(false));
    const toolbar = screen.getByRole('toolbar');
    toolbar.checkVisibility = () => false;
    expect(press('t')).toBe(true);
    toolbar.checkVisibility = () => true;

    press('t', {}, screen.getByLabelText('Message'));

    act(() => setSingleKeys(false));
    expect(press('t')).toBe(true);
    act(() => setSingleKeys(true));
    localStorage.removeItem('om_single_keys');

    rerender(page(true));
    expect(press('t')).toBe(true);
    expect(t).not.toHaveBeenCalled();

    rerender(page(false));
    press('t');
    expect(t).toHaveBeenCalledTimes(1);
  });

  it('uses the props of the moment without listening again', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const keydowns = () => add.mock.calls.filter(([type]) => type === 'keydown').length;
    try {
      const first = vi.fn();
      const second = vi.fn();
      const onOpenChange = vi.fn();
      const { rerender } = render(
        <Shortcuts role="host" recording={false} open={false} onOpenChange={vi.fn()} actions={{ T: first }} />
      );
      const before = keydowns();
      rerender(
        <Shortcuts role="host" recording={false} open={false} onOpenChange={onOpenChange} actions={{ T: second }} />
      );
      press('t');
      press('?', { shiftKey: true });
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(true);
      rerender(<Shortcuts role="host" recording={false} open={false} onOpenChange={onOpenChange} />);
      press('t');
      expect(second).toHaveBeenCalledTimes(1);
      expect(keydowns()).toBe(before);
    } finally {
      add.mockRestore();
    }
  });
});

describe('CallStage: shortcut keys', () => {
  const prompter = () => screen.queryByLabelText('Script');

  it('A and V press the microphone and camera buttons', () => {
    const onToggleMic = vi.fn();
    const onToggleCam = vi.fn();
    render(<CallStage {...callProps} onToggleMic={onToggleMic} onToggleCam={onToggleCam} />);

    press('a');
    expect(onToggleMic).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: 'Muted, turn on microphone' })).toBeInTheDocument();
    press('a');
    expect(onToggleMic).toHaveBeenLastCalledWith(true);

    press('v');
    expect(onToggleCam).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: 'Camera off, turn on camera' })).toBeInTheDocument();
  });

  it('C opens and closes chat, and T shows and hides the teleprompter', () => {
    render(<CallStage {...callProps} />);
    press('c');
    expect(screen.getByTestId('chat-column')).toBeInTheDocument();
    press('c');
    expect(screen.queryByTestId('chat-column')).toBeNull();

    expect(press('t')).toBe(false);
    expect(prompter()).toBeInTheDocument();
    press('t');
    expect(prompter()).toBeNull();
  });

  it('T does nothing while chat hides the control bar', () => {
    render(<CallStage {...callProps} />);
    // jsdom has no layout: this is a narrow window with chat open.
    screen.getByRole('toolbar').checkVisibility = () => false;
    expect(press('t')).toBe(true);
    expect(prompter()).toBeNull();
  });

  it('a t typed in the open More menu goes to the row it starts, and toggles nothing', () => {
    render(<CallStage {...callProps} />);
    expect(moreRow('Teleprompter')).not.toHaveAttribute('aria-keyshortcuts');
    moreRow('Sounds').focus();
    press('t', {}, document.activeElement!);
    expect(document.activeElement).toBe(moreRow('Teleprompter'));
    expect(prompter()).toBeNull();
  });

  it('leaves the chat field and the teleprompter script alone', () => {
    const onToggleMic = vi.fn();
    render(<CallStage {...callProps} onToggleMic={onToggleMic} />);
    for (const [open, field] of [['c', 'Message'], ['t', 'Script']] as const) {
      press(open);
      for (const key of ['a', 'c', 't']) press(key, {}, screen.getByLabelText(field));
      expect(screen.getByLabelText(field)).toBeInTheDocument();
    }
    expect(onToggleMic).not.toHaveBeenCalled();
  });

  it('names each key in its button’s tooltip and leaves the accessible name as it was', () => {
    render(<CallStage {...callProps} />);
    for (const [name, key] of [
      ['Mic, turn off microphone', 'A'],
      ['Camera, turn off camera', 'V'],
      ['Chat', 'C'],
    ] as const) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAttribute('aria-keyshortcuts', key);
      expect(button).toHaveAttribute('title', `${name} (${key})`);
    }
    const leave = screen.getByRole('button', { name: 'Leave call' });
    expect(leave).toHaveAttribute('title', 'Leave call');
    expect(leave).not.toHaveAttribute('aria-keyshortcuts');
  });

  it('gives no microphone or camera key to a producer or a present-only device', () => {
    const onToggleMic = vi.fn();
    const onToggleCam = vi.fn();
    const { unmount } = render(
      <CallStage {...callProps} role="producer" canRecord={false} onToggleMic={onToggleMic} onToggleCam={onToggleCam} />
    );
    expect(press('a')).toBe(true);
    press('v');
    unmount();
    render(<CallStage {...callProps} companion onToggleMic={onToggleMic} onToggleCam={onToggleCam} />);
    press('a');
    press('v');
    press('t');
    expect(onToggleMic).not.toHaveBeenCalled();
    expect(onToggleCam).not.toHaveBeenCalled();
    expect(prompter()).toBeNull();
  });

  it('opens the list from the More menu and with ?, and has no button for it in the status bar', async () => {
    const { container } = render(<CallStage {...callProps} />);
    expect(screen.queryByRole('button', { name: 'Keyboard shortcuts' })).toBeNull();
    // A press gives the key the focus, which fireEvent does not.
    moreKey().focus();
    pressMore('Keyboard shortcuts');
    const list = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(list).getByRole('heading', { name: 'For the host' })).toBeInTheDocument();
    // Outside the status bar, which reads out whatever changes in it.
    expect(list.closest('[aria-live]')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(within(list).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(moreKey()).toHaveFocus();

    press('?', { shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    press('?', { shiftKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe('on a Present-only device', () => {
    const present = { ...callProps, role: 'guest' as const, canRecord: false, companion: true };
    const button = () => screen.queryByRole('button', { name: 'Keyboard shortcuts' });
    afterEach(() => act(() => setSingleKeys(true)));

    it('keeps the ? button last in the status bar, which opens the list and turns the single keys back on', async () => {
      setSingleKeys(false);
      const { container } = render(<CallStage {...present} />);
      expect(screen.getByTestId('status-bar').lastElementChild!.lastElementChild!.contains(button())).toBe(true);
      press('?', { shiftKey: true });
      expect(screen.queryByRole('dialog')).toBeNull();

      fireEvent.click(button()!);
      const list = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
      // The status bar reads out whatever changes in it, and the list is not news.
      expect(within(list).getByText('This list').closest('[aria-live]')).toHaveAttribute('aria-live', 'off');
      expect(await axe(container)).toHaveNoViolations();
      fireEvent.click(within(list).getByRole('switch', { name: 'Single-key shortcuts' }));
      fireEvent.click(within(list).getByRole('button', { name: 'Close' }));
      press('?', { shiftKey: true });
      expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    });

    it('lists the keys that work there, and no key for a microphone, a camera or the teleprompter', () => {
      const onMark = vi.fn(() => ({ atMs: 0, label: '', from: 'guest' as const }));
      render(<CallStage {...present} phase="recording" roomRecording onMark={onMark} />);
      // What the keys do: C, M and N are taken, A, V and T are left to the browser.
      for (const key of ['a', 'v', 't']) expect(press(key)).toBe(true);
      expect(press('c')).toBe(false);
      expect(screen.getByTestId('chat-column')).toBeInTheDocument();
      press('c');
      press('m');
      expect(onMark).toHaveBeenCalledTimes(1);
      expect(press('n')).toBe(false);
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Note for this marker' }), { key: 'Escape' });

      press('?', { shiftKey: true });
      const list = within(screen.getByRole('dialog', { name: 'Keyboard shortcuts' }));
      expect(list.getAllByRole('definition').map((dd) => [dd.previousElementSibling!.textContent, dd.textContent])).toEqual([
        ['C', 'Chat'],
        ['M', 'Mark this moment, while recording'],
        ['N', 'Mark with a note, while recording'],
        ['', 'Previous or next slide'],
        ['?', 'This list'],
      ]);
      const toggle = list.getByRole('switch', { name: 'Single-key shortcuts' });
      expect(toggle).toHaveAccessibleDescription(/^C, M, N and \? work on their own\./);
      fireEvent.click(toggle);
      expect(toggle).toHaveAccessibleDescription(/Turn them on if you want C, M, N and \? to work\.$/);
    });

    it('lists the host’s own keys beside them for a host', () => {
      render(<CallStage {...present} role="host" canRecord />);
      press('?', { shiftKey: true });
      expect(screen.getAllByRole('definition').map((dd) => dd.textContent)).toEqual([
        'Chat',
        'Previous or next slide',
        'This list',
        'Record',
        'End & save',
        'Marker',
        'Marker with a note',
      ]);
    });

    it('closes the list when a count begins', () => {
      const { rerender } = render(<CallStage {...present} />);
      fireEvent.click(button()!);
      expect(document.querySelector('dialog[open]')).not.toBeNull();
      rerender(<CallStage {...present} countdownEndsAt={Date.now() + 3000} />);
      expect(document.querySelector('dialog[open]')).toBeNull();
    });
  });

  it.each([
    ['host', { role: 'host' as const }],
    ['guest', { role: 'guest' as const, canRecord: false }],
    ['producer', { role: 'producer' as const, canRecord: false }],
    ['Present-only device', { role: 'guest' as const, canRecord: false, companion: true }],
  ])('opens one list for one press of ? for a %s', (_, who) => {
    render(<CallStage {...callProps} {...who} />);
    press('?', { shiftKey: true });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it.each([
    ['a count begins', { countdownEndsAt: Date.now() + 3000 }],
    ['the room starts recording', { roomRecording: true }],
    ['its own take starts', { phase: 'recording' as const }],
  ])('closes the list when %s, and leaves it closed', (_, started) => {
    const guest = { ...callProps, role: 'guest' as const, canRecord: false };
    const { rerender } = render(<CallStage {...guest} />);
    press('?', { shiftKey: true });
    expect(document.querySelector('dialog[open]')).not.toBeNull();
    rerender(<CallStage {...guest} {...started} />);
    expect(document.querySelector('dialog[open]')).toBeNull();
    rerender(<CallStage {...guest} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  describe.each([
    ['a guest', {}],
    ['a Present-only device', { companion: true }],
  ])('a list opened during the count, for %s', (_, who) => {
    const guest = { ...callProps, role: 'guest' as const, canRecord: false, ...who };
    const openInTheCount = () => {
      const view = render(<CallStage {...guest} countdownEndsAt={Date.now() + 3000} />);
      press('?', { shiftKey: true });
      expect(document.querySelector('dialog[open]')).not.toBeNull();
      return view;
    };

    it('closes when the take starts, and can be opened again during it', () => {
      const { rerender } = openInTheCount();
      rerender(<CallStage {...guest} roomRecording countdownEndsAt={null} />);
      expect(document.querySelector('dialog[open]')).toBeNull();
      press('?', { shiftKey: true });
      expect(document.querySelector('dialog[open]')).not.toBeNull();
    });

    it('stays when the count ends without a take', () => {
      const { rerender } = openInTheCount();
      rerender(<CallStage {...guest} countdownEndsAt={null} />);
      expect(document.querySelector('dialog[open]')).not.toBeNull();
    });

    it('closes when roomRecordingSeq increments while roomRecording stays true', () => {
      const { rerender } = render(<CallStage {...guest} roomRecording roomRecordingSeq={0} />);
      press('?', { shiftKey: true });
      expect(document.querySelector('dialog[open]')).not.toBeNull();

      rerender(<CallStage {...guest} roomRecording roomRecordingSeq={0} />);
      expect(document.querySelector('dialog[open]')).not.toBeNull();

      rerender(<CallStage {...guest} roomRecording roomRecordingSeq={1} />);
      expect(document.querySelector('dialog[open]')).toBeNull();
    });
  });

  it('still drops one marker for M, not two', () => {
    const onMark = vi.fn();
    render(<CallStage {...callProps} phase="recording" onMark={onMark} />);
    press('m');
    expect(onMark).toHaveBeenCalledTimes(1);
  });
});

describe('CallStage: Alt+R starts a take and Alt+S ends it', () => {
  /** Alt with one letter, as a keyboard that types the letter itself sends it. */
  const alt = (letter: 'r' | 's', init: KeyboardEventInit = {}, target: Element = document.body) =>
    press(
      letter,
      { code: `Key${letter.toUpperCase()}`, keyCode: letter.toUpperCase().charCodeAt(0), altKey: true, ...init },
      target
    );

  it('Alt+R presses Record for the host, and Alt+S presses End & save once the take runs', () => {
    const onRecord = vi.fn();
    const onEnd = vi.fn();
    const { rerender } = render(<CallStage {...callProps} onRecord={onRecord} onEnd={onEnd} />);
    expect(screen.getByRole('button', { name: 'Start recording' })).toHaveAttribute(
      'title',
      'Start recording (Alt+R)'
    );
    // No take runs: nothing carries Alt+S, so it is left to the browser.
    expect(alt('s')).toBe(true);
    // Taken, so the browser does nothing else with the chord.
    expect(alt('r')).toBe(false);
    expect(onRecord).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();

    rerender(<CallStage {...callProps} phase="recording" roomRecording onRecord={onRecord} onEnd={onEnd} />);
    // The key that starts a take can never end it.
    alt('r');
    expect(onEnd).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'End & save recording' })).toHaveAttribute(
      'title',
      'End & save recording (Alt+S)'
    );
    expect(alt('s')).toBe(false);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onRecord).toHaveBeenCalledTimes(1);
  });

  it('reads the letter from the key code when Option has turned it into a symbol', () => {
    const onRecord = vi.fn();
    const onEnd = vi.fn();
    const { rerender } = render(<CallStage {...callProps} onRecord={onRecord} onEnd={onEnd} />);
    press('®', { code: 'KeyR', keyCode: 82, altKey: true });
    expect(onRecord).toHaveBeenCalledTimes(1);

    rerender(<CallStage {...callProps} phase="recording" roomRecording onRecord={onRecord} onEnd={onEnd} />);
    press('ß', { code: 'KeyS', keyCode: 83, altKey: true });
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('is those chords alone: a bare letter, Shift, Ctrl, Cmd and a held chord press nothing', () => {
    const onRecord = vi.fn();
    const onEnd = vi.fn();
    const others = (letter: 'r' | 's') => {
      const code = `Key${letter.toUpperCase()}`;
      press(letter, { code });
      press(letter.toUpperCase(), { code, shiftKey: true });
      alt(letter, { shiftKey: true });
      alt(letter, { ctrlKey: true });
      alt(letter, { metaKey: true });
      alt(letter, { repeat: true });
    };
    const { rerender } = render(<CallStage {...callProps} onRecord={onRecord} onEnd={onEnd} />);
    others('r');
    rerender(<CallStage {...callProps} phase="recording" roomRecording onRecord={onRecord} onEnd={onEnd} />);
    others('s');
    expect(onRecord).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('cannot start a take while Record is greyed out, or from a field', () => {
    const onRecord = vi.fn();
    const { rerender } = render(
      <CallStage {...callProps} onRecord={onRecord} countdownEndsAt={Date.now() + 3000} />
    );
    alt('r');
    rerender(<CallStage {...callProps} onRecord={onRecord} recoveryBusy />);
    alt('r');
    rerender(<CallStage {...callProps} onRecord={onRecord} />);
    press('c');
    alt('r', {}, screen.getByLabelText('Message'));
    expect(onRecord).not.toHaveBeenCalled();
  });

  it('Alt+R presses nothing and says nothing in the second after a save', () => {
    vi.useFakeTimers();
    try {
      const onRecord = vi.fn();
      const onNewTake = vi.fn();
      const draw = (phase: 'finalizing' | 'done') => (
        <>
          <CallStage {...callProps} phase={phase} onRecord={onRecord} onNewTake={onNewTake} />
          <Announcer />
        </>
      );
      const { rerender } = render(draw('finalizing'));
      rerender(draw('done'));
      const polite = spoken();
      const urgent = spoken('assertive');
      alt('r');
      act(() => {
        vi.advanceTimersByTime(999);
      });
      expect(onRecord).not.toHaveBeenCalled();
      expect(onNewTake).not.toHaveBeenCalled();
      expect([...polite(), ...urgent()]).toEqual([]);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      alt('r');
      expect(onRecord).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing for a guest, and nothing while the take is being saved', () => {
    const onRecord = vi.fn();
    const onEnd = vi.fn();
    const { rerender } = render(
      <CallStage {...callProps} role="guest" canRecord={false} onRecord={onRecord} onEnd={onEnd} />
    );
    // Not taken: with no button to press, the chord is left to the browser.
    expect(alt('r')).toBe(true);
    rerender(
      <CallStage
        {...callProps}
        role="guest"
        canRecord={false}
        phase="recording"
        roomRecording
        onRecord={onRecord}
        onEnd={onEnd}
      />
    );
    alt('r');
    alt('s');
    rerender(<CallStage {...callProps} phase="finalizing" onRecord={onRecord} onEnd={onEnd} />);
    alt('r');
    alt('s');
    expect(onRecord).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('finds a chord by the letter the keyboard has on the key, not by the key’s place', () => {
    const onRecord = vi.fn();
    const onEnd = vi.fn();
    const { rerender } = render(<CallStage {...callProps} onRecord={onRecord} onEnd={onEnd} />);
    // Colemak has R on the key QWERTY calls S; on a Mac, Option types a symbol there.
    press('r', { code: 'KeyS', keyCode: 82, altKey: true });
    press('®', { code: 'KeyS', keyCode: 82, altKey: true });
    // A keyboard without Latin letters: the browser reports the letter of the key's place.
    press('к', { code: 'KeyR', keyCode: 82, altKey: true });
    expect(onRecord).toHaveBeenCalledTimes(3);

    rerender(<CallStage {...callProps} phase="recording" roomRecording onRecord={onRecord} onEnd={onEnd} />);
    // The key that starts a take never ends one, wherever the layout puts it.
    press('r', { code: 'KeyS', keyCode: 82, altKey: true });
    press('®', { code: 'KeyS', keyCode: 82, altKey: true });
    expect(onEnd).not.toHaveBeenCalled();
    // Colemak's S, on the key QWERTY calls D.
    press('ß', { code: 'KeyD', keyCode: 83, altKey: true });
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onRecord).toHaveBeenCalledTimes(3);
  });

  it('does not take a function key for a letter', () => {
    const onRecord = vi.fn();
    const onEnd = vi.fn();
    const { rerender } = render(<CallStage {...callProps} onRecord={onRecord} onEnd={onEnd} />);
    // F3 has key code 114, a lower-case r, and F4 has 115, a lower-case s.
    press('F3', { code: 'F3', keyCode: 114, altKey: true });
    press('r', { code: 'KeyR', keyCode: 82, altKey: true });
    expect(onRecord).toHaveBeenCalledTimes(1);
    rerender(<CallStage {...callProps} phase="recording" roomRecording onRecord={onRecord} onEnd={onEnd} />);
    press('F4', { code: 'F4', keyCode: 115, altKey: true });
    expect(onRecord).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('does not open the list for Alt with ?', () => {
    render(<Shortcuts role="host" recording={false} />);
    press('?', { shiftKey: true, altKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Shortcuts: the switch for the single keys', () => {
  const off = () =>
    act(() => {
      setSingleKeys(false);
    });
  const on = () =>
    act(() => {
      setSingleKeys(true);
    });

  afterEach(() => {
    // What is still on screen shows the choice, so the reset is an update.
    on();
    localStorage.removeItem('om_single_keys');
  });

  it('switched off, no single key presses a button or opens the list, and none is taken', () => {
    const onClick = vi.fn();
    render(
      <>
        <Shortcuts role="host" recording={false} />
        {/* A plain button, so the rule under test is the listener's own. */}
        <button type="button" aria-keyshortcuts="A" onClick={onClick}>
          Microphone
        </button>
      </>
    );
    off();
    // true: not cancelled, so the letter is left to the browser.
    expect(press('a')).toBe(true);
    press('A');
    press('?', { shiftKey: true });
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.queryByText('Microphone on or off')).toBeNull();

    // In force for the very next key, both ways: nothing is mounted again.
    on();
    expect(press('a')).toBe(false);
    expect(onClick).toHaveBeenCalledTimes(1);
    press('?', { shiftKey: true });
    expect(screen.getByText('Microphone on or off')).toBeInTheDocument();
  });

  it('switched off, Alt+R and Alt+S still press their buttons', () => {
    const onRecord = vi.fn();
    const onEnd = vi.fn();
    off();
    const { rerender } = render(<CallStage {...callProps} onRecord={onRecord} onEnd={onEnd} />);
    expect(press('r', { code: 'KeyR', keyCode: 82, altKey: true })).toBe(false);
    expect(onRecord).toHaveBeenCalledTimes(1);
    rerender(<CallStage {...callProps} phase="recording" roomRecording onRecord={onRecord} onEnd={onEnd} />);
    press('s', { code: 'KeyS', keyCode: 83, altKey: true });
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('switched off, A, V, C, T, M and N do nothing in a take, and their buttons still work', () => {
    const onToggleMic = vi.fn();
    const onToggleCam = vi.fn();
    const onMark = vi.fn(() => ({ atMs: 1_000, label: '', from: 'host' as const }));
    off();
    render(
      <CallStage
        {...callProps}
        phase="recording"
        roomRecording
        onToggleMic={onToggleMic}
        onToggleCam={onToggleCam}
        onMark={onMark}
      />
    );
    const note = () => screen.queryByRole('textbox', { name: 'Note for this marker' });
    for (const key of ['a', 'v', 'c', 't', 'm', 'M', 'N']) press(key);
    // true: not cancelled, so the letter is left to the browser.
    expect(press('n')).toBe(true);
    expect(onToggleMic).not.toHaveBeenCalled();
    expect(onToggleCam).not.toHaveBeenCalled();
    expect(onMark).not.toHaveBeenCalled();
    expect(screen.queryByTestId('chat-column')).toBeNull();
    expect(screen.queryByLabelText('Script')).toBeNull();
    expect(note()).toBeNull();

    // Only the keys are off.
    fireEvent.click(screen.getByRole('button', { name: /^Marker, mark this moment/ }));
    expect(onMark).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(note()).not.toBeNull();
    fireEvent.keyDown(note()!, { key: 'Escape' });
    expect(note()).toBeNull();

    // Switched on in the middle of the take, M and N work for the very next key.
    on();
    press('m');
    expect(onMark).toHaveBeenCalledTimes(2);
    expect(press('n')).toBe(false);
    expect(note()).not.toBeNull();
  });

  it('offers the switch in the list, and its hint follows it, for the host and everyone else', async () => {
    const ON = 'A, V, C, T, M, N and ? work on their own. Turn this off if you use voice control or dictation.';
    const OFF = 'Single-key shortcuts are off. Turn them on if you want A, V, C, T, M, N and ? to work.';
    for (const role of ['host', 'guest'] as const) {
      const { container, unmount } = render(<Shortcuts role={role} recording={false} />);
      fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
      const toggle = screen.getByRole('switch', { name: 'Single-key shortcuts' });
      expect(toggle).toBeChecked();
      expect(toggle).toHaveAccessibleDescription(ON);

      fireEvent.click(toggle);
      expect(toggle).not.toBeChecked();
      expect(singleKeysOn()).toBe(false);
      expect(localStorage.getItem('om_single_keys')).toBe('0');
      expect(toggle).toHaveAccessibleDescription(OFF);
      expect(screen.queryByText(ON)).toBeNull();
      expect(screen.getByText('Microphone on or off')).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();

      fireEvent.click(toggle);
      expect(toggle).toBeChecked();
      expect(singleKeysOn()).toBe(true);
      expect(toggle).toHaveAccessibleDescription(ON);
      unmount();
    }
  });

  it('switched off, the list still opens from its button and Escape puts it away', () => {
    off();
    render(<Shortcuts role="host" recording={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    expect(screen.getByRole('switch', { name: 'Single-key shortcuts' })).not.toBeChecked();
    press('Escape');
    expect(screen.queryByText('Microphone on or off')).toBeNull();
  });

  it('switched off, no button names a single key, and the two chords keep theirs', () => {
    off();
    const { rerender } = render(<CallStage {...callProps} />);
    for (const name of ['Mic, turn off microphone', 'Camera, turn off camera', 'Chat']) {
      const button = screen.getByRole('button', { name });
      expect(button).not.toHaveAttribute('aria-keyshortcuts');
      expect(button).toHaveAttribute('title', name);
    }
    expect(within(moreRow('Keyboard shortcuts')).queryByText('?')).toBeNull();
    const record = screen.getByRole('button', { name: 'Start recording' });
    expect(record).toHaveAttribute('aria-keyshortcuts', 'Alt+R');
    expect(record).toHaveAttribute('title', 'Start recording (Alt+R)');

    rerender(<CallStage {...callProps} phase="recording" roomRecording markerCount={2} />);
    expect(screen.getByRole('button', { name: 'End & save recording' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Alt+S'
    );
    // The whole name is matched: it holds no key.
    expect(screen.getByRole('button', { name: 'Marker, mark this moment — 2 so far' })).toBeInTheDocument();

    // Switched on, each button names its key again without being mounted again.
    on();
    const mic = screen.getByRole('button', { name: 'Mic, turn off microphone' });
    expect(mic).toHaveAttribute('aria-keyshortcuts', 'A');
    expect(mic).toHaveAttribute('title', 'Mic, turn off microphone (A)');
    expect(screen.getByRole('button', { name: 'Marker, mark this moment (M) — 2 so far' })).toBeInTheDocument();
  });

  it('a button follows the switch by itself: switched on again, its key is named and presses it', () => {
    const onClick = vi.fn();
    off();
    // Beside the list, under nothing that shows the choice: only the button's
    // own reading of it can draw the button again.
    render(
      <>
        <Shortcuts role="host" recording={false} />
        <ControlButton icon="mic" label="Mic, turn off microphone" shortcut="A" onClick={onClick} />
      </>
    );
    const button = screen.getByRole('button', { name: 'Mic, turn off microphone' });
    expect(button).not.toHaveAttribute('aria-keyshortcuts');
    press('a');
    expect(onClick).not.toHaveBeenCalled();

    on();
    expect(button).toHaveAttribute('aria-keyshortcuts', 'A');
    expect(button).toHaveAttribute('title', 'Mic, turn off microphone (A)');
    press('a');
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('switched off, closing the note field still hands focus back to the Marker key', async () => {
    off();
    const onMark = vi.fn(() => ({ atMs: 1_000, label: '', from: 'host' as const }));
    render(<CallStage {...callProps} phase="recording" roomRecording onMark={onMark} />);
    const button = screen.getByRole('button', { name: 'Marker, mark this moment' });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Note for this marker' }), { key: 'Escape' });
    await waitFor(() => expect(button).toHaveFocus());
  });

  it('switched off, the button’s tooltip names no key', () => {
    off();
    render(<Shortcuts role="host" recording={false} />);
    const button = screen.getByRole('button', { name: 'Keyboard shortcuts' });
    expect(button).toHaveAttribute('title', 'Keyboard shortcuts');
    on();
    expect(button).toHaveAttribute('title', 'Keyboard shortcuts (?)');
  });
});

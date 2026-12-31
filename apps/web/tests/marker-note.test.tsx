import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { Announcer } from '@/components/Announcer';
import { NOTICE_MS } from '@/components/RecordingNotice';
import { setSingleKeys } from '@/hooks/use-single-keys';
import { MAX_MARKER_LABEL_LENGTH, type ChapterMarker } from '@/lib/sync-report';
import { spoken, laterTick } from './helpers/announce';
import { axe } from './helpers/axe';
import { moreKey, moreRow, openMore, pressMore } from './helpers/call-stage';
import { notices } from './helpers/notices';

// 12:31 into the take, wherever the press falls.
const onMark = vi.fn((label: string, _at?: number): ChapterMarker | null => ({ atMs: 751_000, label, from: 'host' }));
const onNoteMarker = vi.fn();

// A take is running on this tab: the only time the marker controls are shown.
const props = {
  role: 'host' as const,
  phase: 'recording' as const,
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
  onMark,
  onNoteMarker,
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

const guest = { ...props, role: 'guest' as const, canRecord: false };
const key = (k: string) => fireEvent.keyDown(document.body, { key: k });
const markerKey = () => screen.getByRole('button', { name: /^Marker, mark this moment/ });
const field = () => screen.queryByRole('textbox', { name: 'Note for this marker' });
const band = () => screen.getByRole('dialog', { name: 'Note for this marker' });
const type = (note: string) => fireEvent.change(field()!, { target: { value: note } });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
/** The marker toasts, as what they say and the buttons they have. */
const toasts = () =>
  notices('toast')
    .filter((n) => n.textContent!.startsWith('Marker'))
    .map((n) => [n.textContent!, within(n).queryAllByRole('button').length]);
const addNote = () => fireEvent.click(screen.getByRole('button', { name: 'Add note' }));

beforeEach(() => {
  onMark.mockClear();
  onNoteMarker.mockClear();
});

describe('CallStage: a press of Marker says that it landed', () => {
  it.each([
    ['the Marker key', () => fireEvent.click(markerKey())],
    ['M', () => void key('m')],
  ])('shows the host the time of the marker, with Add note, after %s', async (_what, press) => {
    const { container } = render(
      <>
        <CallStage {...props} />
        <Announcer />
      </>
    );
    const said = spoken();
    press();
    expect(onMark.mock.calls).toEqual([['']]);
    expect(toasts()).toEqual([['Marker at 12:31Add note', 1]]);
    expect(screen.getByText('12:31')).toHaveClass('font-mono');
    expect(said()).toEqual(['Marker at 12:31']);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says each press again, and fades after the time a toast has', async () => {
    vi.useFakeTimers();
    try {
      render(
        <>
          <CallStage {...guest} />
          <Announcer />
        </>
      );
      const said = spoken();
      key('m');
      await laterTick();
      act(() => void vi.advanceTimersByTime(NOTICE_MS - 1000));
      key('m');
      await laterTick();
      expect(said().map((t) => t.trim())).toEqual(['Marker added', 'Marker added']);
      act(() => void vi.advanceTimersByTime(NOTICE_MS - 1000));
      expect(toasts()).toEqual([['Marker added', 0]]);
      act(() => void vi.advanceTimersByTime(1000));
      expect(toasts()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['the host', props],
    ['a guest', guest],
  ])('tells %s of a press that is not in the take, and offers no note for it', (_who, who) => {
    onMark.mockReturnValueOnce(null);
    render(<CallStage {...who} />);
    key('m');
    expect(toasts()).toEqual([['Marker not added: the host can’t be reached.', 0]]);
  });

  it('stays quiet for a segment of the rundown, which shows its own place', () => {
    localStorage.setItem('om_rundown_abc-defg-hij', 'Intro');
    render(<CallStage {...props} />);
    pressMore('Rundown');
    fireEvent.click(screen.getByRole('button', { name: 'Start segment' }));
    expect(onMark).toHaveBeenCalledWith('Intro');
    expect(toasts()).toEqual([]);
  });

  it('goes with the take, and does not come back with the next one', () => {
    const { rerender } = render(<CallStage {...props} />);
    key('m');
    rerender(<CallStage {...props} phase="finalizing" />);
    expect(toasts()).toEqual([]);
    rerender(<CallStage {...props} />);
    expect(toasts()).toEqual([]);
  });

  it('adds its key listener once for a take, however often the page renders', () => {
    const { rerender } = render(<CallStage {...props} />);
    const add = vi.spyOn(window, 'addEventListener');
    try {
      rerender(<CallStage {...props} onMark={vi.fn(() => null)} markerCount={3} />);
      expect(add.mock.calls.filter(([type]) => type === 'keydown')).toEqual([]);
    } finally {
      add.mockRestore();
    }
  });
});

describe('CallStage: a note on the marker just made', () => {
  it('opens for that marker, saves onto it and adds no other, and says the note back', async () => {
    const { container } = render(<CallStage {...props} />);
    key('m');
    const marker = onMark.mock.results[0]!.value;
    addNote();
    // The field says the time itself, and a second press of Add note would empty it.
    expect(toasts()).toEqual([]);
    expect(field()).toHaveFocus();
    expect(field()).toHaveAttribute('placeholder', 'What’s happening here?');
    expect(field()).toHaveAttribute('maxlength', String(MAX_MARKER_LABEL_LENGTH));
    expect(band()).toHaveTextContent(/^Marker at 12:31/);
    expect(await axe(container)).toHaveNoViolations();

    type('  great answer  ');
    save();
    expect(onNoteMarker.mock.calls).toEqual([[marker, 'great answer']]);
    expect(onMark).toHaveBeenCalledTimes(1);
    expect(field()).toBeNull();
    expect(toasts()).toEqual([['Marker at 12:31great answer', 0]]);
    await waitFor(() => expect(markerKey()).toHaveFocus());
  });

  it('keeps the marker it was opened for while the toast goes, and starts empty for another', () => {
    render(<CallStage {...props} />);
    key('m');
    addNote();
    type('about the first');
    onMark.mockReturnValueOnce({ atMs: 3_661_000, label: '', from: 'host' });
    fireEvent.click(markerKey());
    expect(band()).toHaveTextContent(/^Marker at 12:31/);
    expect(field()).toHaveValue('about the first');
    addNote();
    expect(band()).toHaveTextContent(/^Marker at 1:01:01/);
    expect(field()).toHaveValue('');
    type('about the second');
    save();
    expect(onNoteMarker.mock.calls).toEqual([[onMark.mock.results[1]!.value, 'about the second']]);
  });
});

describe('CallStage: a marker with a typed note', () => {
  it('adds the marker only on Save, at the moment the field opened, and shows the note', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      render(<CallStage {...props} takeStartedAt={249_000} />);
      key('n');
      expect(band()).toHaveTextContent(/^Marker at 12:31/);
      now.mockReturnValue(1_008_000);
      type('great answer');
      expect(onMark).not.toHaveBeenCalled();
      fireEvent.submit(field()!.closest('form')!);
      expect(onMark.mock.calls).toEqual([['great answer', 1_000_000]]);
      expect(onNoteMarker).not.toHaveBeenCalled();
      expect(toasts()).toEqual([['Marker at 12:31great answer', 0]]);
    } finally {
      now.mockRestore();
    }
  });

  it('adds nothing for an empty note, on Escape or from the close button, and opens empty again', () => {
    render(<CallStage {...props} />);
    key('n');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
    type('   ');
    fireEvent.submit(field()!.closest('form')!);
    expect(field()).not.toBeNull();

    type('half a thought');
    fireEvent.keyDown(field()!, { key: 'Escape' });
    expect(field()).toBeNull();

    key('n');
    expect(field()).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Close note' })).toHaveAttribute('title', 'Close note');
    fireEvent.click(screen.getByRole('button', { name: 'Close note' }));
    expect(field()).toBeNull();
    expect(onMark).not.toHaveBeenCalled();
    expect(toasts()).toEqual([]);
  });

  it('stays open on Escape while a composition is open, and closes on a plain Escape', () => {
    render(<CallStage {...props} />);
    key('n');
    fireEvent.keyDown(field()!, { key: 'Escape', isComposing: true });
    expect(field()).not.toBeNull();
    // Safari's key that ends a composition.
    fireEvent.keyDown(field()!, { key: 'Escape', isComposing: false, keyCode: 229 });
    expect(field()).not.toBeNull();
    fireEvent.keyDown(field()!, { key: 'Escape' });
    expect(field()).toBeNull();
  });

  it('opens on N only once no dialog is open', async () => {
    const { container } = render(<CallStage {...props} />);
    const dialog = document.body.appendChild(document.createElement('dialog'));
    dialog.setAttribute('open', '');
    try {
      key('n');
      expect(field()).toBeNull();
    } finally {
      dialog.remove();
    }
    key('n');
    expect(field()).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('opens on N without typing the letter, and not with a modifier or while typing in chat', () => {
    render(<CallStage {...props} />);
    // false: the key was cancelled, so it is not typed into the field it opens.
    expect(key('n')).toBe(false);
    expect(field()).toHaveFocus();
    fireEvent.keyDown(field()!, { key: 'Escape' });

    fireEvent.keyDown(document.body, { key: 'n', ctrlKey: true });
    expect(field()).toBeNull();

    fireEvent.click(screen.getByLabelText('Chat'));
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'n' });
    expect(field()).toBeNull();
  });

  it('keeps what is typed when N is pressed again outside the field', () => {
    render(<CallStage {...props} />);
    key('n');
    type('half a thought');
    key('n');
    expect(field()).toHaveValue('half a thought');
  });

  it('lets m and n be typed into the note without a marker or a cancelled key', () => {
    render(<CallStage {...props} />);
    key('n');
    fireEvent.keyDown(field()!, { key: 'm' });
    expect(onMark).not.toHaveBeenCalled();
    // true: not cancelled, so the letter reaches the field.
    expect(fireEvent.keyDown(field()!, { key: 'n' })).toBe(true);
  });

  it('closes with the take and starts the next take closed', () => {
    const { rerender } = render(<CallStage {...props} />);
    key('n');
    rerender(<CallStage {...props} phase="finalizing" />);
    expect(field()).toBeNull();
    rerender(<CallStage {...props} phase="recording" />);
    expect(field()).toBeNull();
    expect(onMark).not.toHaveBeenCalled();
  });

  it('offers nothing outside a take', () => {
    render(<CallStage {...props} phase="in-call" />);
    expect(screen.queryByRole('button', { name: /^Mark/ })).toBeNull();
    key('n');
    expect(field()).toBeNull();
  });
});

describe('CallStage: a recorded guest marks from More', () => {
  it('has no Marker key, and two rows that mark at once and with a note, without a time', async () => {
    const { container } = render(<CallStage {...guest} takeStartedAt={249_000} />);
    expect(screen.queryByRole('button', { name: /^Mark/ })).toBeNull();
    openMore();
    expect(await axe(container)).toHaveNoViolations();
    pressMore('Mark this moment');
    expect(onMark.mock.calls).toEqual([['']]);
    expect(toasts()).toEqual([['Marker added', 0]]);
    expect(moreKey()).toHaveFocus();

    pressMore('Mark with a note');
    expect(field()).toHaveFocus();
    expect(band()).toHaveTextContent(/^New marker/);
    type('cut this');
    save();
    expect(onMark).toHaveBeenLastCalledWith('cut this', expect.any(Number));
    expect(toasts()).toEqual([['Marker addedcut this', 0]]);
    await waitFor(() => expect(moreKey()).toHaveFocus());
  });

  it('names the keys in the rows only while they work', () => {
    render(<CallStage {...guest} />);
    expect(within(moreRow('Mark this moment')).getByText('M')).toHaveAttribute('aria-hidden', 'true');
    expect(within(moreRow('Mark with a note')).getByText('N')).toHaveAttribute('aria-hidden', 'true');
    act(() => setSingleKeys(false));
    expect(within(moreRow('Mark this moment')).queryByText('M')).toBeNull();
    expect(within(moreRow('Mark with a note')).queryByText('N')).toBeNull();
    act(() => setSingleKeys(true));
  });

  it.each([
    ['the host', props],
    ['a guest whose own recording does not run', { ...guest, phase: 'in-call' as const, roomRecording: true }],
    ['a producer', { ...guest, role: 'producer' as const, phase: 'in-call' as const, roomRecording: true }],
  ])('has no such rows for %s', (_who, who) => {
    render(<CallStage {...who} />);
    openMore();
    expect(screen.queryByRole('menuitem', { name: /^Mark/ })).toBeNull();
  });

  it('keeps the Marker key on a Present-only device, which has no More', async () => {
    render(<CallStage {...guest} companion />);
    fireEvent.click(markerKey());
    expect(toasts()).toEqual([['Marker added', 0]]);
    key('n');
    fireEvent.keyDown(field()!, { key: 'Escape' });
    await waitFor(() => expect(markerKey()).toHaveFocus());
  });
});

describe('CallStage: the keys while typing elsewhere, and where the field sits', () => {
  it('ignores N and M typed into the teleprompter script or into editable text', () => {
    render(<CallStage {...props} />);
    pressMore('Teleprompter');
    const script = screen.getByLabelText('Script');
    expect(script.tagName).toBe('TEXTAREA');
    const editable = document.body.appendChild(document.createElement('div'));
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    try {
      for (const el of [script, editable]) {
        // true: not cancelled, so the letter reaches what is being typed in.
        expect(fireEvent.keyDown(el, { key: 'n' })).toBe(true);
        fireEvent.keyDown(el, { key: 'm' });
      }
      expect(field()).toBeNull();
      expect(onMark).not.toHaveBeenCalled();
    } finally {
      editable.remove();
    }
  });

  it('ignores N and M typed on a list, which takes the letter to choose an option', () => {
    render(<CallStage {...props} />);
    const list = document.body.appendChild(document.createElement('select'));
    try {
      // true: not cancelled, so the letter reaches the list.
      expect(fireEvent.keyDown(list, { key: 'n' })).toBe(true);
      expect(fireEvent.keyDown(list, { key: 'm' })).toBe(true);
      expect(field()).toBeNull();
      expect(onMark).not.toHaveBeenCalled();
    } finally {
      list.remove();
    }
  });

  it('opens on a capital N, and not with the Meta or Alt key held', () => {
    render(<CallStage {...props} />);
    fireEvent.keyDown(document.body, { key: 'n', metaKey: true });
    fireEvent.keyDown(document.body, { key: 'n', altKey: true });
    expect(field()).toBeNull();
    key('N');
    expect(field()).toHaveFocus();
  });

  // jsdom lays nothing out, so the classes stand for the places.
  it('sits at the top on a phone and at the bottom from sm, where the notices keep clear of it, and leaves a phone with the bar', () => {
    const phone = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => phone);
    render(<CallStage {...guest} roomRecording />);
    key('n');
    expect(band()).toHaveClass('top-3', 'sm:top-auto', 'sm:bottom-[calc(var(--dock,0px)+1rem)]', 'flex', 'pointer-events-none');
    expect(field()!.closest('form')).toHaveClass('pointer-events-auto');
    // After it in the page, which a peer has to be, and drawn over it.
    const tray = screen.getByTestId('notice-tray').parentElement!;
    expect(tray).toContainElement(screen.getByText(/^Recording started\. /));
    expect(band().compareDocumentPosition(tray) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(band()).toHaveClass('peer');
    expect(band()).toHaveAttribute('data-note');
    expect(tray).toHaveClass('max-sm:peer-data-note:top-[var(--note-room,4rem)]', 'sm:peer-data-note:bottom-[calc(var(--dock,0px)+4.5rem)]');

    // Beside the drawer it stays: the bar is there too.
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(band()).toHaveClass('flex');
    act(() => {
      phone.matches = true;
      phone.dispatchEvent(new Event('change'));
    });
    expect(band()).toHaveClass('hidden');
    expect(band()).not.toHaveClass('flex', 'sm:flex');
    vi.unstubAllGlobals();
  });
});

describe('CallStage: the note field while chat is open', () => {
  function windowThatIs(narrow: boolean) {
    const query = Object.assign(new EventTarget(), { matches: narrow });
    vi.stubGlobal('matchMedia', (q: string) => (q === '(max-width: 639px)' ? query : { matches: false }));
  }
  afterEach(() => vi.unstubAllGlobals());
  const openChat = () => fireEvent.click(screen.getByLabelText('Chat'));
  const sheet = () => screen.queryByRole('dialog', { name: 'Chat' });

  it.each([
    ['Add note', () => addNote()],
    ['N', () => void key('n')],
  ])('closes the chat sheet of a phone for %s, and is on screen when it takes the focus', (_how, open) => {
    windowThatIs(true);
    render(<CallStage {...props} />);
    key('m');
    openChat();
    expect(sheet()).toHaveFocus();
    // A browser gives no focus to a field that is not displayed, and jsdom does.
    const hiddenAtFocus: boolean[] = [];
    const onFocus = (e: FocusEvent) => {
      const at = (e.target as HTMLElement).closest('[data-note]');
      if (at) hiddenAtFocus.push(at.classList.contains('hidden'));
    };
    document.addEventListener('focusin', onFocus);
    try {
      open();
    } finally {
      document.removeEventListener('focusin', onFocus);
    }
    expect(sheet()).toBeNull();
    expect(band()).not.toHaveClass('hidden');
    expect(field()).toHaveFocus();
    expect(hiddenAtFocus[0]).toBe(false);
  });

  it('comes back with what was typed when N is pressed on the sheet that was opened over it', () => {
    windowThatIs(true);
    render(<CallStage {...props} />);
    key('n');
    type('half a thought');
    openChat();
    expect(band()).toHaveClass('hidden');
    expect(sheet()).toHaveFocus();
    key('n');
    expect(sheet()).toBeNull();
    expect(band()).not.toHaveClass('hidden');
    expect(field()).toHaveValue('half a thought');
    expect(field()).toHaveFocus();
  });

  it('leaves the chat column of a wide page open', () => {
    windowThatIs(false);
    render(<CallStage {...props} />);
    key('m');
    openChat();
    addNote();
    expect(screen.getByTestId('chat-column')).toBeInTheDocument();
    expect(field()).toHaveFocus();
  });
});

import { StrictMode, type ComponentProps } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';
import { RoomView } from '@/components/RoomView';
import { PeoplePanel } from '@/components/PeoplePanel';
import { CallStage } from '@/components/CallStage';
import { Announcer } from '@/components/Announcer';
import { parseViewLink } from '@/lib/view-link';
import type { RemotePeer } from '@/hooks/useRoom';
import type { HelpAsk, WaitingPerson } from '@openmeet/protocol';
import { NBSP, laterTick, liveRegion, onScreen, spoken } from './helpers/announce';
import { axe } from './helpers/axe';
import { baseProps, bobPeer, fromPat, moreKey, patPeer, pressMore } from './helpers/call-stage';
import { notice } from './helpers/notices';

/**
 * The host's controls over the other people in the call, and what the person
 * on the other end sees. RoomView is drawn with the hook replaced by a fixed
 * state, so the path from the hook to the buttons is what is tested.
 */

let state: Record<string, unknown>;
let hook: Record<string, unknown>;

vi.mock('@/hooks/useRoom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useRoom')>()),
  useRoom: () => ({ state, join: vi.fn(), leave: vi.fn(), setMic: vi.fn(), setCam: vi.fn(), ...hook }),
}));

const mic = (micOn: boolean) => ({ micOn, camOn: true, screenSharing: false });
const bo: RemotePeer = { peerId: 'p-bo', name: 'Bo', stream: null, role: 'guest', presence: mic(true) };

beforeEach(() => {
  hook = {};
  state = {
    phase: 'in-call',
    role: 'host',
    companion: false,
    localStream: null,
    localName: 'Ana',
    remoteStream: null,
    remotePeers: [bo],
    remoteScreenStream: null,
    localScreenStream: null,
    screenSharing: false,
    peerRecording: false,
    capabilities: {},
    finalizingGuests: [],
    messages: [],
    markers: [],
    takes: [],
    summary: null,
    recordingError: null,
    connectionWarning: null,
    links: {},
    syncReportUrl: null,
    chaptersUrl: null,
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
    drained: true,
    sidecarFiles: null,
  };
});

describe('the host mutes a person', () => {
  it('opens People from the control bar and hands the mute to the room', () => {
    hook.mutePeer = vi.fn();
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByRole('tabpanel', { name: 'People' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'People' }));
    choose('Bo', 'Mute');
    expect(hook.mutePeer).toHaveBeenCalledTimes(1);
    expect(hook.mutePeer).toHaveBeenCalledWith('p-bo');

    fireEvent.click(screen.getByRole('button', { name: 'People' }));
    expect(screen.queryByRole('tabpanel', { name: 'People' })).toBeNull();
  });

  it('is offered to the host only, and only while someone else is in the call', () => {
    hook.mutePeer = vi.fn();
    Object.assign(state, { role: 'guest' });
    const { unmount } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByRole('button', { name: 'People' })).toBeNull();
    unmount();

    Object.assign(state, { role: 'host', remotePeers: [] });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByRole('button', { name: 'People' })).toBeNull();
  });

  it('shares its place with the sounds: the one pressed last is on screen', () => {
    hook.mutePeer = vi.fn();
    hook.openMediaBoard = vi.fn(() => null);
    render(<RoomView slug="abc-defg-hij" />);

    pressMore('Sounds');
    expect(screen.getByRole('radio', { name: 'Sounds' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'People' }));
    expect(screen.getByRole('tabpanel', { name: 'People' })).toBeInTheDocument();
    expect(screen.queryByRole('tabpanel', { name: 'Show' })).toBeNull();

    pressMore('Sounds');
    expect(screen.getByRole('radio', { name: 'Sounds' })).toBeChecked();
    expect(screen.queryByRole('tabpanel', { name: 'People' })).toBeNull();
  });
});

describe('the People panel in the call', () => {
  it('is closed by its own close button, which hands focus back to People', async () => {
    hook.mutePeer = vi.fn();
    render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: 'People' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByRole('tabpanel', { name: 'People' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'People' })).toHaveFocus());
  });
});

describe('a person the host muted', () => {
  it('sees the microphone off and is told, and their own button turns it back on', async () => {
    const audio = { kind: 'audio', enabled: true };
    // An EventTarget: the tile that draws it listens on the stream.
    const stream = Object.assign(new EventTarget(), {
      getAudioTracks: () => [audio],
      getVideoTracks: () => [],
    }) as unknown as MediaStream;
    hook.setMic = vi.fn();
    Object.assign(state, { role: 'guest', localStream: stream, hostMuted: false });
    const { container, rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('button', { name: 'Mic, turn off microphone' })).toBeInTheDocument();
    expect(screen.queryByText(/muted your microphone/)).toBeNull();

    state = { ...state, hostMuted: true };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(notice('warn').textContent).toBe('The host muted your microphoneUnmute when you want to speak.UnmuteDismiss');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Muted, turn on microphone' }));
    expect(hook.setMic).toHaveBeenCalledWith(true);
  });

  it('is told during their own capture that the recording has no sound', () => {
    Object.assign(state, { role: 'guest', phase: 'recording', peerRecording: true, hostMuted: true });
    render(<RoomView slug="abc-defg-hij" />);
    expect(notice('warn')).toHaveTextContent('The host muted your microphoneYour recording is silent until you unmute.');
    expect(screen.queryByText(/when you want to speak/)).toBeNull();
  });
});

type PanelProps = ComponentProps<typeof PeoplePanel>;

const ana: RemotePeer = { peerId: 'p-ana', name: 'Ana Lee', stream: null, role: 'guest', presence: mic(true) };
const cy: RemotePeer = { peerId: 'p-cy', name: 'Cy', stream: null, role: 'producer' };
const di: RemotePeer = { peerId: 'p-di', name: 'Di', stream: null, role: 'guest', companion: true };
const everyone = [ana, { ...bo, presence: mic(false) }, cy, di, { peerId: 'p-new', name: null, stream: null, role: 'guest' as const }];

/** The panel alone, as the call draws it, with what the page says aloud beside it. */
function draw(over: Partial<PanelProps> = {}) {
  const actions = { onMessage: vi.fn(), onMute: vi.fn(), onAsk: vi.fn(() => true), onRemove: vi.fn() };
  const numbers = new Map<string, number>();
  const page = (more: Partial<PanelProps> = {}) => (
    <>
      <PeoplePanel
        self={{ name: 'Maya Chen', micOn: true, camOn: true, recorded: true }}
        people={everyone}
        numbers={numbers}
        recording={false}
        actions={actions}
        {...over}
        {...more}
      />
      <Announcer />
    </>
  );
  const { container, rerender } = render(page());
  return { container, actions, update: (more: Partial<PanelProps>) => rerender(page(more)) };
}

const button = (name: string) => screen.getByRole('button', { name });
// A press focuses what it lands on first, as it does in a browser.
const pressOn = (el: HTMLElement) => {
  act(() => el.focus());
  fireEvent.click(el);
};
const press = (name: string) => pressOn(button(name));
/** The names of the groups: what a screen reader hears of each row. */
const rows = () => screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));
const row = (start: string) =>
  screen.getAllByRole('group').find((g) => g.getAttribute('aria-label')?.startsWith(start))!;
const open = (name: string) => {
  press(`More for ${name}`);
  return screen.getByRole('menu', { name: `Actions for ${name}` });
};
const item = (name: string | RegExp) => screen.getByRole('menuitem', { name });
const choose = (person: string, name: string | RegExp) => {
  open(person);
  pressOn(item(name));
};
/** The open question and what Cancel, which has the focus, is described by. jsdom puts a space after the name, no browser does. */
const question = (title: string) => screen.queryByRole('group', { name: (name) => name.replace(' ?', '?') === title })!;
const asked = () => {
  expect(button('Cancel')).toHaveFocus();
  const ids = button('Cancel').getAttribute('aria-describedby')!.split(' ');
  return ids.map((id) => document.getElementById(id)!.textContent).join(' ');
};
const words = () => screen.getAllByRole('menuitem').map((i) => i.textContent);
/** The line under the list, whose name is an element of its own. */
const line = (text: string) => screen.queryByText((_, el) => el?.tagName === 'P' && el.textContent === text, onScreen);
const REMOVE = 'Remove from call';

describe('PeoplePanel: who is in the call', () => {
  it('names each row with the person, their role and number, their devices and whether they are recorded', () => {
    draw({ capabilities: { 'p-old': { mp4: false } }, people: [
      ana,
      { ...bo, presence: mic(false) },
      cy,
      di,
      { ...di, peerId: 'p-tab', name: 'Maya’s tablet', notRecorded: true },
      { peerId: 'p-new', name: null, stream: null, role: 'guest' },
      { ...ana, peerId: 'p-mic', name: 'Max', audioOnly: true },
      { ...ana, peerId: 'p-off', name: 'Not', notRecorded: true },
      { ...ana, peerId: 'p-old', name: 'Old', presence: { ...mic(true), camOn: false } },
    ] });
    expect(rows()).toEqual([
      'Maya Chen (you), Host: microphone on, camera on, recorded in takes',
      'Ana Lee, Guest 1: microphone on, camera on, recorded in takes',
      'Bo, Guest 2: microphone off, camera on, recorded in takes',
      'Cy, Producer 3: no microphone, no camera, not recorded',
      'Di, Present only: no microphone, no camera, screen recorded in takes',
      'Maya’s tablet, Present only: no microphone, no camera, not recorded',
      'Guest, Guest 4: microphone on, camera on, recorded in takes',
      'Max, Guest 5: microphone on, no camera, recorded in takes',
      'Not, Guest 6: microphone on, camera on, not recorded',
      'Old, Guest 7: microphone on, camera off, not recorded',
    ]);
    expect(row('Ana Lee')).toHaveTextContent(/^ALAna LeeGuest 1Recorded in takesMore for Ana Lee$/);
    expect(row('Cy')).toHaveTextContent(/^CCyProducer 3Not recordedMore for Cy$/);
    expect(row('Di')).toHaveTextContent(/^DDiPresent onlyScreen recorded in takesMore for Di$/);
  });

  it('counts the people and not the second devices, and takes the number of a person from the shared numbers', () => {
    draw({ numbers: new Map([['p-ana', 7]]) });
    // You, Ana, Bo, Cy and the guest without a name.
    expect(screen.getByRole('heading', { name: 'In the call · 5' })).toBeInTheDocument();
    expect(rows()[1]).toMatch(/^Ana Lee, Guest 7:/);
  });

  it('says "Not recorded" of everyone where this page can record nobody', () => {
    const self = { name: 'Maya Chen', micOn: true, camOn: true, recorded: false };
    const { actions, update } = draw({ self, recording: true });
    expect(rows().filter((name) => !name!.endsWith(', not recorded'))).toEqual([]);
    open('Ana Lee');
    expect(item('Mute')).not.toHaveAccessibleDescription();
    pressOn(item('Mute'));
    expect(actions.onMute.mock.calls).toEqual([['p-ana']]);
    // With no row of your own this page knows nothing about it.
    update({ self: null });
    expect(rows()[0]).toMatch(/^Ana Lee.*, recorded in takes$/);
  });

  it('puts your own row first, with no button, and calls you "You" without a name', () => {
    const { update } = draw({ self: { name: 'Maya Chen', micOn: false, camOn: false, recorded: false } });
    expect(rows()[0]).toBe('Maya Chen (you), Host: microphone off, camera off, not recorded');
    expect(within(row('Maya Chen')).queryByRole('button')).toBeNull();
    update({ self: { name: '', micOn: true, camOn: true, recorded: true } });
    expect(rows()[0]).toBe('You, Host: microphone on, camera on, recorded in takes');
    update({ self: null });
    expect(rows()[0]).toMatch(/^Ana Lee/);
  });

  it('is a list to read when it is given no actions: no buttons, and nobody is said to be recorded', () => {
    draw({ actions: undefined, people: [...everyone, { ...ana, peerId: 'p-off', name: 'Not', notRecorded: true }] });
    expect(rows()).toEqual([
      'Maya Chen (you), Host: microphone on, camera on',
      'Ana Lee, Guest 1: microphone on, camera on',
      'Bo, Guest 2: microphone off, camera on',
      'Cy, Producer 3: no microphone, no camera, not recorded',
      'Di, Present only: no microphone, no camera',
      'Guest, Guest 4: microphone on, camera on',
      'Not, Guest 5: microphone on, camera on, not recorded',
    ]);
    expect(screen.queryByText(/recorded in takes/i)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps a name apart from what the page says, whatever the name is', () => {
    const name = 'Host · Recorded in takes';
    draw({ people: [{ ...ana, name, notRecorded: true }] });
    const own = within(row(name));
    expect(own.getByText(name).tagName).toBe('BDI');
    expect(own.getByText('Guest 1')).toBeInTheDocument();
    expect(own.getByText('Not recorded')).toBeInTheDocument();
    expect(own.queryByText('Recorded in takes')).toBeNull();
  });

  it('leaves its name, its close button and the focus to what it is in, and draws what it is given last', () => {
    draw({ children: <p>Room access here</p> });
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByRole('button', { name: /close/i })).toBeNull();
    expect(document.body).toHaveFocus();
    const last = screen.getByText('Room access here');
    expect(screen.getAllByRole('list').at(-1)!.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('PeoplePanel: the menu of a person', () => {
  it('offers a guest all seven rows in their order, and the others what they have', () => {
    draw({ people: [ana, { ...ana, peerId: 'p-mic', name: 'Max', audioOnly: true }, cy, di] });
    open('Ana Lee');
    expect(words()).toEqual([
      'Message privately',
      'MuteSilences their recording during a take',
      'Ask to switch microphone',
      'Ask to switch camera',
      'Ask to restart connection',
      'Copy view linkfor OBS',
      'Remove from call',
    ]);
    open('Max');
    expect(words()).not.toContain('Ask to switch camera');
    expect(words()).toHaveLength(6);
    open('Cy');
    expect(words()).toEqual(['Message privately', 'Ask to restart connection', 'Remove from call']);
    open('Di');
    expect(words()).toEqual(['Ask to restart connection', 'Remove from call']);
  });

  it('says that Mute silences a recording only of a person who is recorded', () => {
    draw({ people: [{ ...ana, notRecorded: true }] });
    open('Ana Lee');
    expect(item('Mute')).not.toHaveAccessibleDescription();
  });

  it('mutes at once while no take runs, the person of that row', () => {
    const { actions } = draw();
    choose('Guest', 'Mute');
    expect(actions.onMute.mock.calls).toEqual([['p-new']]);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('asks nothing of a person who is muted already', () => {
    const { actions } = draw();
    open('Bo');
    expect(item('Mute')).toHaveAttribute('aria-disabled', 'true');
    expect(item('Mute')).toHaveAccessibleDescription('Already muted');
    fireEvent.click(item('Mute'));
    expect(actions.onMute).not.toHaveBeenCalled();
  });

  it('hands a private message to the person of that row', () => {
    const { actions } = draw();
    choose('Cy', 'Message privately');
    expect(actions.onMessage.mock.calls).toEqual([['p-cy']]);
  });

  it('is one at a time, closes on its own button and on a press outside its row, also on the bar', () => {
    draw();
    render(
      <div data-picker-container="">
        <button type="button">On the bar</button>
      </div>
    );
    open('Ana Lee');
    expect(button('More for Ana Lee')).toHaveAttribute('aria-expanded', 'true');
    open('Cy');
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    press('More for Cy');
    expect(screen.queryByRole('menu')).toBeNull();
    open('Cy');
    press('On the bar');
    expect(screen.queryByRole('menu')).toBeNull();
    open('Cy');
    fireEvent.click(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // A shortcut presses a key of the bar and moves no focus: on the page itself, one letter switches the microphone.
  it('gives the focus back to its button when a shortcut on the bar closes it', () => {
    draw();
    render(
      <div data-picker-container="">
        <button type="button">On the bar</button>
      </div>
    );
    open('Ana Lee');
    act(() => item('Mute').focus());
    act(() => button('On the bar').click());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button('More for Ana Lee')).toHaveFocus();
  });

  it('is scrolled into view as it opens, and so is a question', () => {
    const shown: string[] = [];
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, how) {
      expect(how).toEqual({ block: 'nearest' });
      shown.push(this.textContent!);
    };
    try {
      draw();
      choose('Di', REMOVE);
      expect(shown).toEqual([
        expect.stringMatching(/^Ask to restart connection/),
        expect.stringMatching(/^Remove Di\?/),
      ]);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });
});

describe('PeoplePanel: the two questions', () => {
  const ENDS = 'Their recording here ends now, and their tab can’t rejoin this call.';
  const TAB_ONLY = 'Their tab can’t rejoin this call.';
  const SILENT = 'Their recording is silent until they unmute.';
  const after = (a: HTMLElement, b: HTMLElement) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;

  it('asks before it removes, with the focus on Cancel, and calls once, with that person, on the second press', () => {
    const { actions } = draw();
    choose('Di', REMOVE);
    expect(actions.onRemove).not.toHaveBeenCalled();
    const box = question('Remove Di?');
    const cancel = within(box).getByRole('button', { name: 'Cancel' });
    expect(asked()).toBe(`Remove Di? ${TAB_ONLY}`);
    expect(box.querySelector('[role="alert"], [role="status"], [aria-live]')).toBeNull();
    expect(after(button('Remove Di from the call'), cancel)).toBeTruthy();

    fireEvent.click(cancel);
    expect(question('Remove Di?')).toBeNull();
    expect(button('More for Di')).toHaveFocus();
    expect(actions.onRemove).not.toHaveBeenCalled();

    choose('Di', REMOVE);
    press('Remove Di from the call');
    expect(actions.onRemove.mock.calls).toEqual([['p-di']]);
    expect(question('Remove Di?')).toBeNull();
  });

  // A producer is in no file, nor is a guest who is set as not recorded; a second device only with what it shares.
  it('says that a recording ends here only of a person whose recording runs', () => {
    const shares = { ...di, peerId: 'p-sh', name: 'Shares', presence: { ...mic(false), screenSharing: true } };
    const { update } = draw({
      recording: true,
      capabilities: { 'p-old': { mp4: false }, 'p-ana': { mp4: true } },
      people: [ana, cy, di, shares, { ...ana, peerId: 'p-off', name: 'Off', notRecorded: true }, { ...ana, peerId: 'p-old', name: 'Old' }],
    });
    for (const [name, text] of [['Ana Lee', ENDS], ['Cy', TAB_ONLY], ['Di', TAB_ONLY], ['Shares', ENDS], ['Off', TAB_ONLY], ['Old', TAB_ONLY]] as const) {
      choose(name, REMOVE);
      expect(asked()).toBe(`Remove ${name}? ${text}`);
    }
    choose('Ana Lee', REMOVE);
    update({ recording: false });
    expect(asked()).toBe(`Remove Ana Lee? ${TAB_ONLY}`);
  });

  it('asks before it mutes a person whose recording runs, and calls once on the second press', () => {
    const { actions } = draw({ recording: true });
    choose('Ana Lee', 'Mute');
    expect(actions.onMute).not.toHaveBeenCalled();
    const cancel = within(question('Mute Ana Lee?')).getByRole('button', { name: 'Cancel' });
    expect(asked()).toBe(`Mute Ana Lee? ${SILENT}`);
    expect(after(button('Mute Ana Lee'), cancel)).toBeTruthy();

    press('Mute Ana Lee');
    expect(actions.onMute.mock.calls).toEqual([['p-ana']]);
    expect(question('Mute Ana Lee?')).toBeNull();
    expect(button('More for Ana Lee')).toHaveFocus();
  });

  // The question opens over the place of the menu, so the second press of a double-click can land on its first button.
  it('is not answered by the second press of a double-click', () => {
    const { actions } = draw({ recording: true });
    choose('Cy', REMOVE);
    act(() => button('Remove Cy from the call').focus());
    fireEvent.click(button('Remove Cy from the call'), { detail: 2 });
    expect(button('Cancel')).toHaveFocus();
    choose('Ana Lee', 'Mute');
    fireEvent.click(button('Mute Ana Lee'), { detail: 2 });
    expect(question('Mute Ana Lee?')).toBeInTheDocument();
    expect(actions.onRemove).not.toHaveBeenCalled();
    expect(actions.onMute).not.toHaveBeenCalled();
  });

  it.each([
    ['is set as not recorded', { people: [{ ...ana, notRecorded: true }] }],
    ['has a browser that makes no MP4', { people: [ana], capabilities: { 'p-ana': { mp4: false } } }],
  ])('mutes at once in a take a person who %s', (_who, over) => {
    const { actions } = draw({ recording: true, ...over });
    choose('Ana Lee', 'Mute');
    expect(actions.onMute.mock.calls).toEqual([['p-ana']]);
  });

  it('takes the Mute question away when the take ends, gives its focus back, and does not ask again in the next', () => {
    const { actions, update } = draw({ recording: true });
    choose('Ana Lee', 'Mute');
    update({ recording: false });
    expect(question('Mute Ana Lee?')).toBeNull();
    expect(button('More for Ana Lee')).toHaveFocus();
    update({ recording: true });
    expect(question('Mute Ana Lee?')).toBeNull();
    expect(actions.onMute).not.toHaveBeenCalled();
  });

  it('takes the Mute question away when the person turns their own microphone off, and does not ask again', () => {
    const { update } = draw({ recording: true });
    choose('Ana Lee', 'Mute');
    update({ recording: true, people: [{ ...ana, presence: mic(false) }] });
    expect(question('Mute Ana Lee?')).toBeNull();
    expect(button('More for Ana Lee')).toHaveFocus();
    update({ recording: true });
    expect(question('Mute Ana Lee?')).toBeNull();
    // Removing somebody has nothing to do with their microphone.
    choose('Ana Lee', REMOVE);
    update({ recording: true, people: [{ ...ana, presence: mic(false) }] });
    expect(question('Remove Ana Lee?')).toBeInTheDocument();
  });

  it('leaves the focus alone when the question that goes does not hold it', () => {
    const { update } = draw({ recording: true });
    choose('Ana Lee', 'Mute');
    act(() => button('More for Bo').focus());
    update({ recording: false });
    expect(button('More for Bo')).toHaveFocus();
  });

  it('keeps the focus on Cancel where React runs every effect twice', () => {
    render(
      <StrictMode>
        <PeoplePanel self={null} people={[ana]} numbers={new Map()} recording={false} actions={{ onMessage: vi.fn(), onMute: vi.fn(), onAsk: vi.fn(() => true), onRemove: vi.fn() }} />
      </StrictMode>
    );
    choose('Ana Lee', REMOVE);
    expect(button('Cancel')).toHaveFocus();
  });

  it('writes the name in an element of its own, where a long one breaks', () => {
    draw();
    choose('Ana Lee', REMOVE);
    const name = within(question('Remove Ana Lee?')).getByText('Ana Lee');
    expect(name.tagName).toBe('BDI');
    expect(name.closest('.wrap-anywhere')).not.toBeNull();
  });
});

describe('PeoplePanel: what the host asks a person', () => {
  it('sends the ask of the row that was pressed, says so, and gives the focus back to its button', () => {
    for (const [name, code] of [
      ['Ask to switch microphone', 'microphone'],
      ['Ask to switch camera', 'camera'],
      ['Ask to restart connection', 'reconnect'],
    ] as const) {
      const { actions } = draw({ people: [cy, ana] });
      open('Ana Lee');
      act(() => item(name).focus());
      fireEvent.click(item(name));
      expect(actions.onAsk.mock.calls).toEqual([['p-ana', code]]);
      expect(line('Asked Ana Lee. They answer on their own screen.')).not.toHaveAttribute('role');
      expect(liveRegion().textContent).toBe('Asked Ana Lee. They answer on their own screen.');
      expect(liveRegion('assertive')).toBeEmptyDOMElement();
      expect(button('More for Ana Lee')).toHaveFocus();
      cleanup();
    }
  });

  it('takes the line away after 8 s: it says what happened, not what is true now', () => {
    vi.useFakeTimers();
    try {
      draw();
      choose('Cy', 'Ask to restart connection');
      act(() => void vi.advanceTimersByTime(7_000));
      expect(line('Asked Cy. They answer on their own screen.')).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(2_000));
      expect(line('Asked Cy. They answer on their own screen.')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so, assertively, when the ask did not go out, and keeps only the line of the latest ask', () => {
    const { actions } = draw();
    actions.onAsk.mockReturnValueOnce(false);
    choose('Ana Lee', 'Ask to restart connection');
    expect(line('Could not ask Ana Lee. Try again.')).toBeInTheDocument();
    expect(liveRegion('assertive').textContent).toBe('Could not ask Ana Lee. Try again.');
    expect(liveRegion()).toBeEmptyDOMElement();
    choose('Di', 'Ask to restart connection');
    expect(line('Could not ask Ana Lee. Try again.')).toBeNull();
    expect(line('Asked Di. They answer on their own screen.')).toBeInTheDocument();
  });

  it('says an ask to the same person again, with the no-break space that makes it differ', async () => {
    draw();
    for (let i = 0; i < 2; i++) {
      await laterTick();
      choose('Cy', 'Ask to restart connection');
    }
    expect(liveRegion().textContent).toBe(`Asked Cy. They answer on their own screen.${NBSP}`);
  });
});

describe('PeoplePanel: the host copies a guest’s view link', () => {
  const LINK = /^Copy view link/;
  const copyLink = async (name: string) => {
    choose(name, LINK);
    await laterTick();
  };
  const clipboard = (writeText: (text: string) => Promise<void>) =>
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
    window.history.pushState({}, '', '/');
  });

  it('copies the plain link of that guest and says so', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    clipboard(writeText);
    window.history.pushState({}, '', '/r/xyz-abcd-pqr/?producer=1');
    draw();
    await copyLink('Ana Lee');
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/r/xyz-abcd-pqr/?view=guest&name=Ana%20Lee`);
    expect(line('View link for Ana Lee copied.')).not.toHaveAttribute('role');
    expect(liveRegion().textContent).toBe('View link for Ana Lee copied.');
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
  });

  it('copies an address the view page reads back as the same guest, whatever the name holds', async () => {
    const writeText = vi.fn((_: string) => Promise.resolve());
    clipboard(writeText);
    const name = 'Ana & Zoë 田中=1?#';
    draw({ people: [{ ...ana, name }] });
    await copyLink(name);
    expect(parseViewLink(new URL(writeText.mock.calls[0]![0]).search)).toEqual({ kind: 'guest', name });
    expect(line(`View link for ${name} copied.`)).toBeInTheDocument();
  });

  it('is not offered for a producer, a Present-only device, a host or a guest with no name', () => {
    draw({ people: [cy, di, { peerId: 'p-hal', name: 'Hal', stream: null, role: 'host' }, { ...ana, name: null }, { ...ana, peerId: 'p-sp', name: '   ' }] });
    for (const more of screen.getAllByRole('button', { name: /^More for/ })) {
      fireEvent.click(more);
      expect(screen.getByRole('menu')).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: LINK })).toBeNull();
    }
  });

  it.each([
    ['is refused', () => clipboard(() => Promise.reject(new Error('denied')))],
    ['is not there', () => {}],
  ])('says so when the clipboard %s', async (_how, setUp) => {
    setUp();
    draw();
    await copyLink('Ana Lee');
    expect(line('Couldn’t copy the view link for Ana Lee.')).toBeInTheDocument();
    expect(liveRegion('assertive').textContent).toBe('Couldn’t copy the view link for Ana Lee.');
    expect(liveRegion()).toBeEmptyDOMElement();
  });
});

describe('PeoplePanel: who waits at the door', () => {
  const wanda: WaitingPerson = { peerId: 'w-1', displayName: 'Ana Ortiz', role: 'guest' };

  it('lists everyone who waits, first, and answers with the id of that row', () => {
    const onAdmit = vi.fn();
    const five = [wanda, ...['a', 'b', 'c', 'd'].map((id) => ({ ...wanda, peerId: id, displayName: `W${id}` }))];
    const { update } = draw({ waiting: five, onAdmit });
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Waiting · 5', 'In the call · 5']);
    const items = within(screen.getByRole('list', { name: 'Waiting · 5' })).getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent(/^AOAna Ortiz wants to joinLet inRefuse$/);
    press('Let in Ana Ortiz');
    press('Refuse Wd');
    expect(onAdmit.mock.calls).toEqual([['w-1', true], ['d', false]]);
    update({ waiting: [] });
    expect(screen.queryByText(/^Waiting/)).toBeNull();
  });

  // The next person moves up under the pointer.
  it('does not answer the next person with the second press of a double-click', () => {
    const onAdmit = vi.fn();
    draw({ waiting: [wanda], onAdmit });
    for (const name of ['Let in Ana Ortiz', 'Refuse Ana Ortiz']) fireEvent.click(button(name), { detail: 2 });
    expect(onAdmit).not.toHaveBeenCalled();
    fireEvent.click(button('Let in Ana Ortiz'), { detail: 1 });
    expect(onAdmit.mock.calls).toEqual([['w-1', true]]);
  });

  it('names a producer and a Present-only device as the notice at the door does', () => {
    draw({
      waiting: [{ ...wanda, role: 'producer' }, { ...wanda, peerId: 'w-2', displayName: 'Cam', companion: true }, { ...wanda, peerId: 'w-3', displayName: '' }],
      onAdmit: vi.fn(),
    });
    for (const name of ['Ana Ortiz (Producer)', 'Cam · Present only', 'Guest']) {
      const own = within(button(`Refuse ${name}`).closest('li')!);
      expect(own.getByText(name).tagName).toBe('BDI');
    }
  });
});

describe('the People panel in the call: the focus and the actions', () => {
  const wanda: WaitingPerson = { peerId: 'w-1', displayName: 'Wanda', role: 'guest' };
  const access = (...waiting: WaitingPerson[]) => ({ locked: false, waitingRoom: true, passcode: false, waiting });
  const calls = { onMutePeer: vi.fn(), onRemovePeer: vi.fn(), onAdmit: vi.fn(), onAskPeer: vi.fn(() => true) };
  const inCall = { ...baseProps, ...calls, remotePeers: [bobPeer, patPeer], roomAccess: access() };
  const bar = () => within(screen.getByRole('toolbar', { name: 'Call controls', hidden: true }));
  const openPeople = () => {
    const key = bar().getByRole('button', { name: /^People/, hidden: true });
    act(() => key.focus());
    fireEvent.click(key);
  };
  const phoneWindow = (narrow: boolean) => {
    const query = Object.assign(new EventTarget(), { matches: narrow });
    vi.stubGlobal('matchMedia', (q: string) => (q === '(max-width: 639px)' ? query : { matches: q === '(pointer: fine)' }));
  };

  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  describe.each([
    ['drawer', false, () => screen.getByRole('tab', { name: 'People' })],
    ['sheet', true, () => screen.getByRole('dialog', { name: 'People' })],
  ] as const)('in the %s', (_where, narrow, home) => {
    beforeEach(() => phoneWindow(narrow));

    it('goes to the panel after Remove, and back to the button after Cancel', () => {
      render(<CallStage {...inCall} />);
      openPeople();
      choose('Bob', REMOVE);
      press('Cancel');
      expect(button('More for Bob')).toHaveFocus();
      choose('Bob', REMOVE);
      press('Remove Bob from the call');
      expect(calls.onRemovePeer.mock.calls).toEqual([['p-bob']]);
      expect(home()).toHaveFocus();
    });

    it.each(['Let in Wanda', 'Refuse Wanda'])('goes to the panel after %s', (name) => {
      render(<CallStage {...inCall} roomAccess={access(wanda)} />);
      openPeople();
      act(() => button(name).focus());
      press(name);
      expect(calls.onAdmit.mock.calls).toEqual([['w-1', name.startsWith('Let')]]);
      expect(home()).toHaveFocus();
    });

    it('goes to the panel when the person leaves, from their button, their menu and their question', () => {
      const { rerender } = render(<CallStage {...inCall} />);
      openPeople();
      for (const hold of [
        () => act(() => button('More for Bob').focus()),
        () => (open('Bob'), act(() => item('Mute').focus())),
        () => choose('Bob', REMOVE),
      ]) {
        hold();
        expect(row('Bob').closest('li')).toContainElement(document.activeElement as HTMLElement);
        rerender(<CallStage {...inCall} remotePeers={[patPeer]} />);
        expect(home()).toHaveFocus();
        rerender(<CallStage {...inCall} />);
      }
    });

    it('goes to the panel when a person stops waiting, and stays where it is when it was elsewhere', () => {
      const { rerender } = render(<CallStage {...inCall} roomAccess={access(wanda)} />);
      openPeople();
      act(() => button('Refuse Wanda').focus());
      rerender(<CallStage {...inCall} />);
      expect(home()).toHaveFocus();
      rerender(<CallStage {...inCall} roomAccess={access(wanda)} />);
      act(() => button('More for Pat').focus());
      rerender(<CallStage {...inCall} remotePeers={[patPeer]} />);
      expect(button('More for Pat')).toHaveFocus();
    });

    it('stays on the button of the row after Mute in a take, and when the take ends in the question', () => {
      const { rerender } = render(<CallStage {...inCall} phase="recording" roomRecording />);
      openPeople();
      choose('Bob', 'Mute');
      expect(calls.onMutePeer).not.toHaveBeenCalled();
      press('Mute Bob');
      expect(calls.onMutePeer.mock.calls).toEqual([['p-bob']]);
      expect(button('More for Bob')).toHaveFocus();
      choose('Bob', 'Mute');
      expect(button('Cancel')).toHaveFocus();
      rerender(<CallStage {...inCall} />);
      expect(button('More for Bob')).toHaveFocus();
    });

    it('closes the menu on the first Escape and the panel on the second', () => {
      render(<CallStage {...inCall} />);
      openPeople();
      open('Bob');
      act(() => item('Mute').focus());
      fireEvent.keyDown(item('Mute'), { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(button('More for Bob')).toHaveFocus();
      fireEvent.keyDown(button('More for Bob'), { key: 'Escape' });
      expect(screen.queryByRole('button', { name: 'More for Bob' })).toBeNull();
    });

    it('has nothing for axe to find: the list, a menu, both questions and somebody who waits', async () => {
      const { container } = render(<CallStage {...inCall} phase="recording" roomRecording roomAccess={access(wanda)} />);
      openPeople();
      expect(await axe(container)).toHaveNoViolations();
      open('Bob');
      expect(await axe(container)).toHaveNoViolations();
      fireEvent.click(item('Mute'));
      expect(await axe(container)).toHaveNoViolations();
      choose('Bob', REMOVE);
      expect(await axe(container)).toHaveNoViolations();
    }, 20_000);
  });

  it('opens Chat on the person who was chosen, also with a private message of somebody else not read', () => {
    phoneWindow(false);
    const { rerender } = render(<CallStage {...inCall} />);
    openPeople();
    rerender(<CallStage {...inCall} messages={[fromPat]} />);
    choose('Bob', 'Message privately');
    expect(screen.getByRole('tabpanel', { name: 'Chat' })).toBeInTheDocument();
    expect(screen.getByLabelText('To')).toHaveValue('p-bob');
    expect(screen.getByText(/^Private to Guest/)).toBeInTheDocument();
    expect(screen.getByLabelText('Message Bob privately')).toHaveFocus();
  });

  it('gives the sheet of Chat the focus on a phone', () => {
    phoneWindow(true);
    render(<CallStage {...inCall} />);
    openPeople();
    choose('Pat', 'Message privately');
    expect(screen.getByRole('dialog', { name: 'Chat' })).toHaveFocus();
    expect(screen.getByLabelText('To')).toHaveValue('p-pat');
  });

  it('gives a person the number they have under To in chat', () => {
    render(<CallStage {...inCall} />);
    openPeople();
    expect(rows().slice(1).map((name) => name!.split(':')[0])).toEqual(['Bob, Guest 1', 'Pat, Producer 2']);
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(within(screen.getByLabelText('To')).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Everyone', 'Guest 1: Bob', 'Producer 2: Pat',
    ]);
  });

  it('says in your own row what your keys say, and "camera off" when you joined without one', () => {
    const stream = Object.assign(new EventTarget(), {
      getAudioTracks: () => [{ kind: 'audio', enabled: true }],
      getVideoTracks: () => [],
    }) as unknown as MediaStream;
    render(<CallStage {...inCall} localStream={stream} canRecord={false} />);
    openPeople();
    expect(rows()[0]).toBe('Alice (you), Host: microphone on, camera off, not recorded');
    fireEvent.click(bar().getByRole('button', { name: /turn off microphone/ }));
    expect(rows()[0]).toMatch(/microphone off/);
  });

  it('counts an interrupted take that can be resumed as running', () => {
    render(<CallStage {...inCall} resumeOffer={{ take: 1, canResume: true }} />);
    openPeople();
    choose('Bob', 'Mute');
    expect(calls.onMutePeer).not.toHaveBeenCalled();
    expect(question('Mute Bob?')).toBeInTheDocument();
  });

  it('has one menu open at a time, the bar’s and a person’s', () => {
    render(<CallStage {...inCall} />);
    openPeople();
    open('Bob');
    fireEvent.click(moreKey());
    expect(screen.getAllByRole('menu').map((m) => m.getAttribute('aria-label'))).not.toContain('Actions for Bob');
    open('Bob');
    expect(screen.getAllByRole('menu')).toHaveLength(1);
  });

  it('says a knock once and draws it once: in the list while People is shown, else as the notice', () => {
    const heardKnocks = new Set<string>();
    const page = (...waiting: WaitingPerson[]) => (
      <>
        <CallStage {...inCall} roomAccess={access(...waiting)} heardKnocks={heardKnocks} />
        <Announcer />
      </>
    );
    const { rerender } = render(page());
    const said = spoken();
    openPeople();
    rerender(page(wanda));
    expect(screen.getAllByRole('button', { name: 'Let in Wanda' })).toHaveLength(1);
    expect(screen.getByRole('tabpanel', { name: 'People' })).toContainElement(button('Let in Wanda'));
    expect(screen.queryByText(/more waiting/)).toBeNull();
    openPeople();
    expect(notice('knock')).toContainElement(button('Let in Wanda'));
    expect(said()).toEqual(['Wanda wants to join']);
  });
});

describe('the person asked to restart their connection', () => {
  const title = 'The host asks you to restart your connection';
  const question = `${title} The call drops for a few seconds.`;

  beforeEach(() => {
    Object.assign(state, { role: 'guest', helpAsk: 'reconnect' });
  });

  const page = () => (
    <>
      <RoomView slug="abc-defg-hij" />
      <Announcer />
    </>
  );

  it('reads the question, restarts only on Restart, and drops it on Not now', async () => {
    hook.restartConnection = vi.fn();
    hook.dismissHelpAsk = vi.fn();
    const { container } = render(page());
    expect(await axe(container)).toHaveNoViolations();

    const box = screen.getByText(title, onScreen).closest('[data-picker-container]')!;
    expect(box).not.toHaveAttribute('role');
    expect(screen.getByTestId('notice-tray').contains(box)).toBe(true);
    expect(within(box as HTMLElement).queryByRole('button', { name: 'Dismiss' })).toBeNull();
    expect(liveRegion().textContent).toBe(question);
    expect(liveRegion('assertive')).not.toHaveTextContent(question);
    expect(screen.queryByText(/Your recording goes on/)).toBeNull();
    expect(hook.restartConnection).not.toHaveBeenCalled();
    // The stage had it from the start: the question takes none.
    expect(screen.getByTestId('stage-main')).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(hook.dismissHelpAsk).toHaveBeenCalledTimes(1);
    expect(hook.restartConnection).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(hook.restartConnection).toHaveBeenCalledTimes(1);
  });

  it('puts Restart before Not now', () => {
    render(<RoomView slug="abc-defg-hij" />);
    const restart = screen.getByRole('button', { name: 'Restart' });
    const notNow = screen.getByRole('button', { name: 'Not now' });
    expect(restart.compareDocumentPosition(notNow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says during a take that the recording goes on', () => {
    Object.assign(state, { phase: 'recording' });
    render(page());
    expect(screen.getByText('The call drops for a few seconds. Your recording goes on.', onScreen)).toBeInTheDocument();
    expect(liveRegion().textContent).toBe(`${question} Your recording goes on.`);
  });

  it('says the sentence again when a take starts while the question is on screen', async () => {
    const { rerender } = render(page());
    expect(liveRegion().textContent).toBe(question);
    await laterTick();

    Object.assign(state, { phase: 'recording' });
    rerender(page());
    expect(liveRegion().textContent).toBe(`${question} Your recording goes on.`);
  });

  it('says the question again when the host asks again after Not now', async () => {
    const { rerender } = render(page());
    expect(liveRegion().textContent).toBe(question);
    await laterTick();

    Object.assign(state, { helpAsk: null });
    rerender(page());
    expect(screen.queryByText(title, onScreen)).toBeNull();
    Object.assign(state, { helpAsk: 'reconnect' });
    rerender(page());
    expect(liveRegion().textContent).toBe(`${question}${NBSP}`);
  });

  it('is not drawn while the take is being finished, nor when nothing was asked, and says nothing', () => {
    Object.assign(state, { phase: 'finalizing' });
    const { unmount } = render(page());
    expect(screen.queryByText(title, onScreen)).toBeNull();
    expect(liveRegion()).toBeEmptyDOMElement();
    unmount();

    Object.assign(state, { phase: 'in-call', helpAsk: null });
    render(page());
    expect(screen.queryByText(title, onScreen)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull();
    expect(liveRegion()).toBeEmptyDOMElement();
  });
});

describe('the person asked to switch microphone or camera', () => {
  const callStageProps = {
    role: 'guest' as const,
    phase: 'in-call' as const,
    localStream: null,
    remoteStream: null,
    remotePeers: [],
    remoteScreenStream: null,
    localScreenStream: null,
    localName: 'Ana',
    peerName: 'Bo',
    hostName: null,
    screenSharing: false,
    canRecord: false,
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
  const device = (deviceId: string, kind: MediaDeviceKind, label: string) =>
    ({ deviceId, kind, label, groupId: deviceId, toJSON: () => ({}) }) as MediaDeviceInfo;

  beforeEach(() => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue([
          device('mic-1', 'audioinput', 'Desk Mic'),
          device('mic-2', 'audioinput', 'USB Mic'),
          device('cam-1', 'videoinput', 'Built-in Camera'),
          device('cam-2', 'videoinput', 'Webcam'),
        ]),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const draw = (ask: HelpAsk, extra: Record<string, unknown> = {}) => {
    const onDismissHelpAsk = vi.fn();
    const onSwitchMic = vi.fn().mockResolvedValue(undefined);
    const onSwitchCamera = vi.fn().mockResolvedValue(undefined);
    render(
      <>
        <CallStage
          {...callStageProps}
          helpAsk={ask}
          onDismissHelpAsk={onDismissHelpAsk}
          onSwitchMic={onSwitchMic}
          onSwitchCamera={onSwitchCamera}
          {...extra}
        />
        <Announcer />
      </>
    );
    return { onDismissHelpAsk, onSwitchMic, onSwitchCamera };
  };

  it.each([
    ['microphone', 'Choose microphone', 'Mic options', 'Desk Mic', 'USB Mic'],
    ['camera', 'Choose camera', 'Camera options', 'Built-in Camera', 'Webcam'],
  ] as const)(
    'reads the %s question, opens only its own list on Choose, and switches only on a press in it',
    async (ask, choose, arrow, first, second) => {
      const { onDismissHelpAsk, onSwitchMic, onSwitchCamera } = draw(ask);
      await act(async () => {});

      expect(screen.getByText(`The host asks you to switch ${ask}`, onScreen)).toBeInTheDocument();
      expect(liveRegion().textContent).toBe(`The host asks you to switch ${ask} Pick the one you want to use.`);
      const choice = screen.getByRole('button', { name: choose });
      const notNow = screen.getByRole('button', { name: 'Not now' });
      expect(choice.compareDocumentPosition(notNow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByRole('menu')).toBeNull();

      fireEvent.click(choice);
      expect(onDismissHelpAsk).toHaveBeenCalledTimes(1);
      expect(screen.getAllByRole('menu')).toHaveLength(1);
      expect(screen.getByRole('button', { name: arrow })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('menuitemradio', { name: first })).toBeInTheDocument();
      expect(screen.getByRole('menuitemradio', { name: second })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: arrow })).toHaveFocus();
      expect(onSwitchMic).not.toHaveBeenCalled();
      expect(onSwitchCamera).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('menuitemradio', { name: second }));
      const [switched, other] = ask === 'microphone' ? [onSwitchMic, onSwitchCamera] : [onSwitchCamera, onSwitchMic];
      expect(switched).toHaveBeenCalledTimes(1);
      expect(switched).toHaveBeenCalledWith(ask === 'microphone' ? 'mic-2' : 'cam-2');
      expect(other).not.toHaveBeenCalled();
    }
  );

  it('keeps the list open when another list was open and the click lands outside the control bar', async () => {
    draw('camera');
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Mic options' }));
    expect(screen.getByRole('menuitemradio', { name: 'Desk Mic' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Choose camera' }));
    expect(screen.getByRole('menuitemradio', { name: 'Webcam' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio', { name: 'Desk Mic' })).toBeNull();
  });

  it.each(['Share options', 'Choose who is recorded'])(
    'closes the list that %s opened when it opens its own',
    async (opener) => {
      draw('microphone', {
        role: 'host',
        canRecord: true,
        remoteStream: new EventTarget() as unknown as MediaStream,
        remotePeers: [{ peerId: 'p-bo', name: 'Bo', stream: null, role: 'guest' }],
        onSetPeerRecorded: vi.fn(),
      });
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: opener }));
      expect(screen.getAllByRole('menu')).toHaveLength(1);

      fireEvent.click(screen.getByRole('button', { name: 'Choose microphone' }));
      const menus = screen.getAllByRole('menu');
      expect(menus).toHaveLength(1);
      expect(within(menus[0]!).getByRole('menuitemradio', { name: 'Desk Mic' })).toBeInTheDocument();
    }
  );

  it('opens the list in the control bar even when chat had covered it on a phone', async () => {
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    draw('microphone');
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /chat/i }));
    expect(screen.getByRole('toolbar', { name: 'Call controls' }).closest('.hidden')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Choose microphone' }));
    // A guest's bar on a phone has no arrow for the microphone, so its list has the focus.
    const first = screen.getByRole('menuitemradio', { name: 'Desk Mic' });
    expect(first).toHaveFocus();
    expect(first.closest('.hidden')).toBeNull();
  });

  it('opens no list on Not now', async () => {
    const { onDismissHelpAsk } = draw('microphone');
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onDismissHelpAsk).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

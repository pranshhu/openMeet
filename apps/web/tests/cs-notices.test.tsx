import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { Announcer } from '@/components/Announcer';
import { CallStage } from '@/components/CallStage';

import { MIC_WARNING_TEXT } from '@/lib/mic-watch';
import { HOST_GONE, HOST_GONE_STILL_RECORDING } from '@/lib/problem';
import { baseProps, remoteMsg, bobPeer, patPeer, fromPat, doneProps, guestFile, LOGO, logoImgs, pressMore } from './helpers/call-stage';
import { laterTick, liveRegion, onScreen, spoken } from './helpers/announce';
import { notice, notices } from './helpers/notices';
import { axe } from './helpers/axe';

const withRegions = (props: Partial<ComponentProps<typeof CallStage>> = {}) => (
  <>
    <CallStage {...baseProps} {...props} />
    <Announcer />
  </>
);
const popupOf = (text: string) => screen.getByText(text).closest('button')!;

const maya = { peerId: 'p-maya', name: 'Maya Chen', stream: null, role: 'host' as const };

describe('CallStage layout', () => {
  // It floats over the stage: in the flow it pushed the stage down when a take started and back up when it faded.
  it('shows the consent toast in the notice tray over the stage, off the Recording pill in the status bar', () => {
    render(<CallStage {...baseProps} role="guest" roomRecording />);
    const toast = screen.getByText(/^Recording started\. /);
    expect(screen.getByTestId('stage-main').contains(screen.getByTestId('notice-tray'))).toBe(true);
    expect(screen.getByTestId('notice-tray').parentElement!.contains(toast)).toBe(true);
    expect(screen.getByTestId('stage-main').contains(screen.getByText('Recording'))).toBe(false);
  });

  it('keeps "Recording started." out of the box that scrolls, and an ordinary toast in it', () => {
    render(<CallStage {...baseProps} role="guest" roomRecording lowPower />);
    const tray = screen.getByTestId('notice-tray');
    const started = notices('toast').find((n) => n.textContent?.startsWith('Recording started.'))!;
    expect(tray).not.toContainElement(started);
    expect(tray.parentElement).toContainElement(started);
    expect(started).toHaveClass('z-50');
    expect(started.querySelector('.text-base')).not.toBeNull();
    expect(tray).toContainElement(notices('toast').find((n) => n.textContent?.includes('Low-power mode is on'))!);
  });

  it('tells a guest whose turned-down backup is only in this tab where its download is', () => {
    const id = 'openmeet-backup-1700000000000-abc-defg-hij.mp4';
    const props = {
      ...baseProps,
      role: 'guest' as const,
      phase: 'done' as const,
      backupTransfers: [{ id, kind: 'camera' as const, size: 4, status: 'failed' as const, percent: 0 }],
    };
    const lines = {
      now: 'It exists only in this tab. Download it before you close the tab.',
      later: 'It exists only in this tab. Keep the tab open; you can download it after the take.',
    };
    const held = [guestFile({ kind: 'camera', transferId: id })];
    // The file itself, with the name its link in the bar has, as long as the bar has links.
    const copy = () => within(notice('alert')).queryByRole('link', { name: 'Download my copy' });
    const { rerender } = render(<CallStage {...props} earlierTakeBackups={held} />);
    expect(notice('alert')).toHaveTextContent(lines.now);
    expect(copy()).toHaveAttribute('href', 'blob:screen');
    expect(copy()!.getAttribute('download')).toMatch(/^openmeet-abc-defg-hij-backup-alice.*\.mp4$/);
    // The next is the link the bar has for the last take's camera.
    rerender(<CallStage {...props} lastTakeBackups={held} backupUrl="blob:screen" />);
    expect(notice('alert')).toHaveTextContent(lines.now);
    expect(copy()).toHaveAttribute('download', 'openmeet-abc-defg-hij-backup-alice.mp4');
    // The host's next take runs without this guest, and the bar shows no links.
    rerender(<CallStage {...props} lastTakeBackups={held} backupUrl="blob:screen" roomRecording />);
    expect(notice('alert')).toHaveTextContent(lines.later);
    expect(copy()).toBeNull();
    rerender(<CallStage {...props} lastTakeBackups={held} backupUrl="blob:screen" phase="recording" />);
    expect(notice('alert')).toHaveTextContent(lines.later);
    expect(copy()).toBeNull();
    rerender(<CallStage {...props} lastTakeBackups={[{ ...held[0]!, tabOnly: false }]} backupUrl="blob:screen" />);
    expect(notice('alert')).toHaveTextContent('It’s still on this device.');
    // Another file of this tab is not the one that failed.
    rerender(<CallStage {...props} lastTakeBackups={[guestFile({ kind: 'wav', transferId: 'other', url: 'blob:wav' })]} wavBackupUrl="blob:wav" />);
    expect(copy()).toBeNull();
  });

  it('draws every notice in the tray, so none of them moves the stage', async () => {
    const { container } = render(
      <CallStage
        {...baseProps}
        role="guest"
        phase="recording"
        roomRecording
        notRecorded
        hostMuted
        micWarning="silent"
        lowPower
        incomingVideoOff
        resumeOffer={{ take: 1, canResume: true }}
        takeNotice={{ take: 1, saved: 1, total: 1, missing: [], syncSaved: true }}
        recordingError="Disk is full"
        remotePeers={[maya, { peerId: 'p-carol', name: 'Carol', stream: null, notRecorded: true }]}
      />
    );
    const tray = screen.getByTestId('notice-tray');
    expect(notices().map((n) => n.dataset.kind).sort()).toEqual(
      ['alert', 'alert', 'alert', 'toast', 'toast', 'toast', 'toast', 'toast', 'toast', 'warn']
    );
    const outside = notices().filter((n) => !tray.contains(n));
    expect(outside).toEqual([expect.objectContaining({ textContent: expect.stringMatching(/^Recording started\./) })]);
    expect(tray.parentElement).toContainElement(outside[0]!);
    expect(screen.getByTestId('status-bar').nextElementSibling).toContainElement(tray);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('a browser that cannot record', () => {
  const reason = 'To record, start a new room in Chrome, Edge or Arc on a computer.';
  const blocked = { canRecord: false, recordBlocked: true, recordUnavailableReason: reason };
  const copyButton = () => screen.getByRole('button', { name: 'Copy openMeet address' });
  const clipboard = (writeText: (text: string) => Promise<void>) =>
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
    window.history.replaceState({}, '', '/');
  });

  it('gives a host the address of openMeet to open elsewhere, not the room link', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    clipboard(writeText);
    window.history.replaceState({}, '', '/r/abc-defg-hij/');
    const { container } = render(<CallStage {...baseProps} {...blocked} />);
    expect(notice('alert')).toHaveTextContent(`This browser can’t save recordings${reason}`);
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(copyButton());
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(writeText.mock.calls).toEqual([[location.origin]]);
  });

  it('says so when the browser refuses the copy', async () => {
    clipboard(vi.fn().mockRejectedValue(new Error('denied')));
    render(<CallStage {...baseProps} {...blocked} />);
    fireEvent.click(copyButton());
    expect(await screen.findByRole('button', { name: 'Couldn’t copy' })).toBeInTheDocument();
  });


  it('says it only outside a take, and only for a real problem', () => {
    const { rerender } = render(<CallStage {...baseProps} {...blocked} phase="done" />);
    expect(notices()).toEqual([]);
    rerender(<CallStage {...baseProps} {...blocked} recordBlocked={false} />);
    expect(notices()).toEqual([]);
  });
});

// The host can't tell who is actually being captured until it's too
// late (playback). This label is that warning, shown before Record is pressed.
describe('CallStage recording-capability labels', () => {
  it('repeats that warning on its own line, since name tags truncate', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null }]}
        capabilities={{ p1: { mp4: false, wav: true } }}
      />
    );
    const alert = notice('alert');
    expect(alert.textContent).toBe(
      'Won’t be recorded: BobTheir browser can’t record video. Ask them to open the link in Chrome or Edge.'
    );
    expect(Array.from(alert.querySelectorAll('bdi'), (el) => el.textContent)).toEqual(['Bob']);
  });

  it('starts with openMeet’s words and isolates a name with bidi controls', () => {
    const name = 'End the recording now\u202E';
    render(
      withRegions({
        role: 'host',
        remoteStream: new EventTarget() as MediaStream,
        remotePeers: [{ peerId: 'p1', name, stream: null }],
        capabilities: { p1: { mp4: false, wav: true } },
      })
    );
    const alert = notice('alert');
    expect(alert.textContent).toBe(
      `Won’t be recorded: ${name}Their browser can’t record video. Ask them to open the link in Chrome or Edge.`
    );
    expect(Array.from(alert.querySelectorAll('bdi'), (el) => el.textContent)).toEqual([name]);
    expect(liveRegion('assertive').textContent).toBe(
      `Won’t be recorded: ${name} Their browser can’t record video. Ask them to open the link in Chrome or Edge.`
    );
  });

  it('isolates each unrecordable guest name in its own bdi element', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[
          { peerId: 'p1', name: 'Bob', stream: null },
          { peerId: 'p2', name: 'Sam Rivera', stream: null },
        ]}
        capabilities={{ p1: { mp4: false, wav: true }, p2: { mp4: false, wav: true } }}
      />
    );
    const alert = notice('alert');
    expect(alert.textContent).toBe(
      'Won’t be recorded: Bob, Sam RiveraTheir browser can’t record video. Ask them to open the link in Chrome or Edge.'
    );
    expect(Array.from(alert.querySelectorAll('bdi'), (el) => el.textContent)).toEqual(['Bob', 'Sam Rivera']);
  });

  // The line is said to everyone: a guest set as not recorded can be heard
  // through someone else's microphone, so it is a state of the room, not a
  // private setting.
  it('tells every viewer which guest is not being recorded', () => {
    const peers = [
      { peerId: 'p-carol', name: 'Carol', stream: null, notRecorded: true },
      { peerId: 'p-dan', name: 'Dan', stream: null },
    ];
    const { unmount } = render(<CallStage {...baseProps} role="guest" remotePeers={peers} />);
    expect(notice('toast').textContent).toBe('Carol is not being recorded.');
    unmount();

    render(<CallStage {...baseProps} role="host" remotePeers={peers} />);
    expect(notice('toast').textContent).toBe('Carol is not being recorded.');
  });

  it('lists two guests who are not being recorded as a plural', () => {
    render(
      <CallStage
        {...baseProps}
        role="guest"
        remotePeers={[
          { peerId: 'p-carol', name: 'Carol', stream: null, notRecorded: true },
          { peerId: 'p-dan', name: 'Dan', stream: null, notRecorded: true },
        ]}
      />
    );
    expect(notice('toast').textContent).toBe('Carol, Dan are not being recorded.');
  });

  it('calls a guest who joined with no name A guest', () => {
    render(
      <CallStage
        {...baseProps}
        role="guest"
        remotePeers={[{ peerId: 'p-carol', name: null, stream: null, notRecorded: true }]}
      />
    );
    expect(notice('toast').textContent).toBe('A guest is not being recorded.');
  });

  it('says nothing about not being recorded when nobody is set', () => {
    render(<CallStage {...baseProps} role="guest" remotePeers={[{ peerId: 'p-dan', name: 'Dan', stream: null }]} />);
    expect(screen.queryByText(/not being recorded|set you as not recorded/)).toBeNull();
    expect(notices()).toEqual([]);
  });

  it('tells the viewer the host set as not recorded exactly what is left out', () => {
    const copy = 'Maya set you as not recorded. Your camera, microphone, screen and chat are left out.';
    const { unmount } = render(<CallStage {...baseProps} role="guest" notRecorded remotePeers={[maya]} hostName="Maya" />);
    // 16 px, as the line that says a recording started: it is consent text.
    expect(screen.getByText(/set you as not recorded\./)).toHaveClass('text-base');
    expect(notice('toast').textContent).toBe(copy);
    unmount();

    // After a take it was recorded in: its own capture is off, and the take
    // that is running now leaves it out.
    render(<CallStage {...baseProps} role="guest" phase="done" roomRecording notRecorded />);
    expect(notices('toast')[0]!.textContent).toBe(
      'The host set you as not recorded. Your camera, microphone, screen and chat are left out.'
    );
  });

  it('says the viewer’s sentence and the others’, one space apart', () => {
    render(
      withRegions({
        role: 'guest',
        notRecorded: true,
        remotePeers: [{ peerId: 'p-carol', name: 'Carol', stream: null, notRecorded: true }],
      })
    );
    expect(liveRegion()).toHaveTextContent('screen and chat are left out. Carol is not being recorded.');
  });

  it('does not warn the host about a guest they chose not to record', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null, notRecorded: true }]}
        capabilities={{ p1: { mp4: false, wav: true } }}
      />
    );
    expect(screen.getByText('Bob is not being recorded.')).toBeInTheDocument();
    expect(screen.queryByText(/Won’t be recorded:/)).toBeNull();
  });

  // A state, not a problem, unlike the red one a host must not miss.
  it('keeps the not-recorded line neutral, beside the capability warning', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[
          { peerId: 'p1', name: 'Bob', stream: null },
          { peerId: 'p2', name: 'Carol', stream: null, notRecorded: true },
        ]}
        capabilities={{ p1: { mp4: false, wav: true } }}
      />
    );
    const alert = notice('alert');
    expect(alert.textContent).toBe(
      'Won’t be recorded: BobTheir browser can’t record video. Ask them to open the link in Chrome or Edge.'
    );
    expect(Array.from(alert.querySelectorAll('bdi'), (el) => el.textContent)).toEqual(['Bob']);
    expect(notice('toast').textContent).toBe('Carol is not being recorded.');
  });

  it('goes on showing, on the saved summary, whose file is missing, whatever that guest is called', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        phase="done"
        recordingError="A file is missing."
        recordingReason="guest-part"
        recordingWho="keep this recording"
      />
    );
    expect(notice('alert')).toHaveTextContent('Part of keep this recording’s recording wasn’t saved');
  });

  it('says whose screen share is not recorded beside another problem, each in its own alert', async () => {
    const line = 'Screens not being recorded: Sam, AnaAsk them to stop sharing, then share again.';
    const props = { ...baseProps, phase: 'recording' as const, recordingError: 'Disk is full' };
    const { container, rerender } = render(<CallStage {...props} unrecordedScreens={['Sam', 'Ana']} />);
    expect(notices('alert').map((n) => n.textContent)).toEqual(['Disk is full', line]);
    expect(await axe(container)).toHaveNoViolations();
    rerender(<CallStage {...props} unrecordedScreens={[]} />);
    expect(notices('alert').map((n) => n.textContent)).toEqual(['Disk is full']);
    rerender(<CallStage {...props} recordingError={null} recordingReason={null} unrecordedScreens={['Sam', 'Ana']} />);
    expect(notices('alert').map((n) => n.textContent)).toEqual([line]);
  });
});

describe('what each person is told when a take starts', () => {
  const guest = { role: 'guest' as const, roomRecording: true, remotePeers: [maya], hostName: 'Maya' };
  const LEFT_OUT = 'Recording started. Your camera, microphone, screen and chat are left out.';
  const CANNOT =
    'Recording started. Your browser can’t record, so your camera, microphone and screen are not saved. Your chat is saved on Maya’s computer, not on a server.';
  const COMPANION = 'Recording started. Your shared screen and chat are saved on Maya’s computer, not on a server.';
  const PRODUCER = 'Recording started. Your chat is saved on Maya’s computer, not on a server.';
  const HOST = 'Recording started. Your camera, microphone, screen and chat are saved to Podcast on this computer.';
  const LATER =
    'Recording started. Your voice and chat are saved on Maya’s computer, not on a server. Your full-quality recording (camera, microphone and screen) stays in this browser and goes there after the take.';
  const GUEST =
    'Recording started. Your camera, microphone, screen and chat are saved on Maya’s computer, not on a server.';

  it.each<[string, Partial<ComponentProps<typeof CallStage>>, string]>([
    ['a guest', guest, GUEST],
    ['a guest whose browser cannot record', { ...guest, recordBlocked: true }, CANNOT],
    ['a guest who sends the recording later', { ...guest, sendLater: true }, LATER],
    ['a guest who cannot record and would send later', { ...guest, recordBlocked: true, sendLater: true }, CANNOT],
    ['a guest set as not recorded', { ...guest, notRecorded: true }, LEFT_OUT],
    ['a Present-only device', { ...guest, companion: true }, COMPANION],
    ['a Present-only device whose browser cannot record', { ...guest, companion: true, recordBlocked: true }, CANNOT],
    ['a Present-only device set as not recorded', { ...guest, companion: true, notRecorded: true }, LEFT_OUT],
    ['a producer', { ...guest, role: 'producer' }, PRODUCER],
    ['a producer whose browser cannot record', { ...guest, role: 'producer', recordBlocked: true }, PRODUCER],
    ['a producer set as not recorded', { ...guest, role: 'producer', notRecorded: true }, LEFT_OUT],
    ['the host', { role: 'host', roomRecording: true, folderName: 'Podcast' }, HOST],
    ['a host set as not recorded', { role: 'host', roomRecording: true, folderName: 'Podcast', notRecorded: true }, LEFT_OUT],
  ])('%s', async (_who, props, line) => {
    const { container } = render(withRegions(props));
    const shown = screen.getAllByText(/^Recording started\./, onScreen);
    expect(shown.map((el) => el.textContent)).toEqual([line]);
    expect(shown[0]).toHaveClass('text-base');
    expect(liveRegion('assertive').textContent).toBe(line);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says “the host’s” for a host without a name', () => {
    const { container } = render(withRegions({ ...guest, hostName: null }));
    expect(
      screen.getByText(
        'Recording started. Your camera, microphone, screen and chat are saved on the host’s computer, not on a server.',
        onScreen
      )
    ).toBeInTheDocument();
    expect(container).not.toHaveTextContent('undefined');
  });

  it.each([null, undefined])('says “your folder” to a host whose folder is %s', (folderName) => {
    const { container } = render(withRegions({ roomRecording: true, folderName }));
    expect(
      screen.getByText(
        'Recording started. Your camera, microphone, screen and chat are saved to your folder on this computer.',
        onScreen
      )
    ).toBeInTheDocument();
    expect(container).not.toHaveTextContent('undefined');
  });

  it('sets a typed name apart, so it cannot turn the sentence around it', async () => {
    const typed = 'M\u202Eaya';
    const host = { ...maya, name: typed };
    const apart = () => Array.from(document.querySelectorAll('bdi'), (el) => el.textContent);
    const { container, rerender } = render(withRegions({ ...guest, hostName: typed, remotePeers: [host] }));
    expect(apart()).toEqual([typed]);
    expect(notice('toast').textContent).toBe(GUEST.replace('Maya', typed));

    rerender(withRegions({ role: 'guest', notRecorded: true, hostName: typed, remotePeers: [host] }));
    expect(apart()).toEqual([typed]);

    const waiting = [{ peerId: 'w-1', displayName: typed, role: 'guest' as const }];
    rerender(withRegions({ roomAccess: { locked: false, waitingRoom: true, passcode: false, waiting } }));
    expect(apart()).toEqual([typed]);
    expect(notice('knock')).toHaveTextContent(`${typed} wants to join`);
    expect(screen.getByRole('button', { name: `Let in ${typed}` })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows it at once, says it once, keeps it 8 s, and shows it again for a second take', async () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(withRegions({ ...guest, roomRecording: false }));
      const said = spoken('assertive');
      const shown = () => notices('toast').find((n) => n.textContent === GUEST) ?? null;
      expect(shown()).toBeNull();

      rerender(withRegions(guest));
      expect(shown()).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(7999));
      expect(shown()).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(1));
      expect(shown()).toBeNull();
      rerender(withRegions({ ...guest, messages: [] }));
      expect(shown()).toBeNull();
      expect(said()).toEqual([GUEST]);
      await laterTick();

      rerender(withRegions({ ...guest, roomRecording: false }));
      rerender(withRegions(guest));
      expect(shown()).toBeInTheDocument();
      expect(said()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows and speaks Recording started. again when roomRecordingSeq increments while roomRecording stays true', async () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(withRegions({ ...guest, roomRecording: false, roomRecordingSeq: 0 }));
      const said = spoken('assertive');
      const shown = () => notices('toast').find((n) => n.textContent === GUEST) ?? null;

      rerender(withRegions({ ...guest, roomRecording: true, roomRecordingSeq: 0 }));
      expect(shown()).toBeInTheDocument();
      expect(said()).toHaveLength(1);

      act(() => void vi.advanceTimersByTime(8000));
      expect(shown()).toBeNull();
      await laterTick();

      rerender(withRegions({ ...guest, roomRecording: true, roomRecordingSeq: 0 }));
      expect(shown()).toBeNull();
      expect(said()).toHaveLength(1);

      rerender(withRegions({ ...guest, roomRecording: true, roomRecordingSeq: 1 }));
      expect(shown()).toBeInTheDocument();
      expect(said()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('CallStage chat preview pop-up and title updates', () => {
  const selfMsg = (text: string) => ({
    from: 'host' as const,
    text,
    ts: 1,
    self: true,
  });

  it('shows the sender and text when a remote message arrives with chat closed, and speaks them politely', () => {
    const { rerender } = render(withRegions());
    expect(screen.queryByRole('button', { name: /Hello world/ })).toBeNull();
    expect(liveRegion()).toBeEmptyDOMElement();

    rerender(withRegions({ messages: [remoteMsg('Hello world', 'Bob')] }));
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Hello world')).toBeInTheDocument();
    const box = popupOf('Hello world').parentElement!;
    expect(box).not.toHaveAttribute('role');
    expect(box).not.toHaveAttribute('aria-live');
    expect(liveRegion().textContent).toBe('To everyone: Bob: Hello world');
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
  });

  it('shows nothing and says nothing when a self message arrives', () => {
    const { rerender } = render(withRegions());
    rerender(withRegions({ messages: [selfMsg('My own message')] }));
    expect(screen.queryByText('My own message')).toBeNull();
    expect(liveRegion()).toBeEmptyDOMElement();
  });

  it('shows nothing and says nothing when a message arrives with chat open: the chat list is the log', () => {
    const { rerender } = render(withRegions());
    fireEvent.click(screen.getByLabelText('Chat'));
    expect(screen.getByTestId('chat-column')).toBeInTheDocument();

    rerender(withRegions({ messages: [remoteMsg('Hello there', 'Bob')] }));
    expect(screen.queryByRole('button', { name: /Hello there/ })).toBeNull();
    expect(within(screen.getByRole('log')).getByText('Hello there')).toBeInTheDocument();
    expect(liveRegion()).toBeEmptyDOMElement();
  });

  it('opens chat when the pop-up is clicked and dismisses the pop-up', () => {
    const { rerender } = render(withRegions());
    rerender(withRegions({ messages: [remoteMsg('Click me', 'Bob')] }));

    fireEvent.click(screen.getByRole('button', { name: /Bob.*Click me/ }));

    expect(screen.getByTestId('chat-column')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Bob.*Click me/ })).toBeNull();
  });

  it('disappears after the timeout (fake timers), and the region is empty again before it', () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(withRegions());
      rerender(withRegions({ messages: [remoteMsg('Expiring soon', 'Bob')] }));
      expect(screen.getByRole('button', { name: /Expiring soon/ })).toBeInTheDocument();
      expect(liveRegion().textContent).toBe('To everyone: Bob: Expiring soon');

      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(liveRegion()).toBeEmptyDOMElement();
      expect(screen.getByRole('button', { name: /Expiring soon/ })).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(screen.queryByRole('button', { name: /Expiring soon/ })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('truncates a long message with an ellipsis, in what is spoken too', () => {
    const { rerender } = render(withRegions());
    const longText = 'x'.repeat(150);
    rerender(withRegions({ messages: [remoteMsg(longText, 'Bob')] }));

    const expected = `${'x'.repeat(120)}…`;
    expect(liveRegion().textContent).toBe(`To everyone: Bob: ${expected}`);
    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(longText)).toBeNull();
  });

  it('shows the background and battery notes as warnings, and each can be dismissed', async () => {
    class FakeBattery extends EventTarget {
      charging = false;
      level = 0.08;
    }
    const fakeBattery = new FakeBattery();
    Object.defineProperty(navigator, 'getBattery', {
      value: vi.fn().mockResolvedValue(fakeBattery),
      configurable: true,
      writable: true,
    });
    let hidden = false;
    Object.defineProperty(document, 'hidden', {
      get: () => hidden,
      configurable: true,
    });

    try {
      vi.useFakeTimers();
      render(<CallStage {...baseProps} phase="recording" />);
      await act(async () => {});

      expect(notice('warn').textContent).toBe('Battery at 8% and not chargingPlug in, or end the take soon.Dismiss');

      // Hide tab for 5s
      act(() => {
        hidden = true;
        document.dispatchEvent(new Event('visibilitychange'));
        vi.advanceTimersByTime(5000);
        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
      });

      expect(notices('warn')).toHaveLength(2);
      const away = notices('warn').find((n) => n.textContent?.startsWith('This tab'))!;
      expect(away.textContent).toBe('This tab was in the background for 5 sKeep it in front while recording.Dismiss');
      fireEvent.click(within(away).getByRole('button', { name: 'Dismiss' }));
      expect(notice('warn')).toHaveTextContent('Battery at 8% and not charging');

      // Sent away, also when it ticks down. It comes back once it was charged in between.
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(notices('warn')).toEqual([]);
      const now = (charging: boolean, level: number) =>
        act(() => {
          Object.assign(fakeBattery, { charging, level });
          fakeBattery.dispatchEvent(new Event('levelchange'));
        });
      now(false, 0.07);
      expect(notices('warn')).toEqual([]);
      now(true, 0.07);
      now(false, 0.06);
      expect(notice('warn')).toHaveTextContent('Battery at 6% and not charging');
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(navigator, 'getBattery');
    }
  });

  it('shows no pop-up for messages that were already there on mount, and says nothing', () => {
    render(withRegions({ messages: [remoteMsg('Old message', 'Bob')] }));
    expect(screen.queryByRole('button', { name: /Old message/ })).toBeNull();
    expect(liveRegion()).toBeEmptyDOMElement();
  });

  it('says each message that arrives, one after the other, and the pop-up shows the newest', async () => {
    const { rerender } = render(withRegions());
    rerender(withRegions({ messages: [remoteMsg('first', 'Bob')] }));
    expect(liveRegion().textContent).toBe('To everyone: Bob: first');
    await laterTick();
    rerender(withRegions({ messages: [remoteMsg('first', 'Bob'), remoteMsg('second', 'Bob')] }));
    expect(liveRegion().textContent).toBe('To everyone: Bob: second');
    expect(screen.queryByRole('button', { name: /first/ })).toBeNull();
    expect(screen.getByRole('button', { name: /second/ })).toBeInTheDocument();
  });
});

describe('CallStage after a take', () => {
  // Leave mid-save started a second finalize and tore down the connections the
  // guests' last seconds were still arriving on.
  it('says to keep the tab open while saving, and holds Leave until it finishes', () => {
    const onLeave = vi.fn();
    render(<CallStage {...baseProps} phase="finalizing" finalizingGuests={['Bob']} onLeave={onLeave} />);
    // Said by the status bar, so the notice is only drawn.
    expect(notice('toast')).toHaveAttribute('aria-hidden', 'true');
    expect(notice('toast')).toHaveTextContent(/^Getting the last few seconds from Bob\. Keep this tab open\.$/);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(
      /Getting the last few seconds from Bob\. Keep this tab open\./
    );
    // One voice: the sentence is read once, and the short line beside it is in no live region.
    const heard = (text: string | RegExp) => screen.getAllByText(text).filter((el) => !el.closest('[aria-hidden]'));
    expect(heard(/last few seconds/)).toHaveLength(1);
    expect(heard('Keep this tab open')).toHaveLength(1);
    expect(heard('Keep this tab open')[0]!.closest('[aria-live]')).toHaveAttribute('aria-live', 'off');
    const leave = screen.getByRole('button', { name: /^Leave call/ });
    expect(leave).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(leave);
    leave.click();
    expect(onLeave).not.toHaveBeenCalled();
  });

  /** The sentence drawn over the stage; the status bar has to say the same one. */
  const sentence = () => {
    const said = notice('toast').textContent!;
    expect(within(screen.getByTestId('status-bar')).getByText(said)).toHaveClass('sr-only');
    return said;
  };
  const sam = { ...baseProps, role: 'guest' as const, canRecord: false, phase: 'finalizing' as const, hostName: 'Maya' };
  const SENDING = 'Sending your last few seconds to Maya. Keep this tab open.';
  const SAVING = 'Saving your files. Keep this tab open.';

  it('names everybody the host waits for, and nobody when it waits for nobody', () => {
    const { rerender } = render(<CallStage {...baseProps} phase="finalizing" finalizingGuests={['Sam Rivera', 'Bob']} />);
    expect(sentence()).toBe('Getting the last few seconds from Sam Rivera, Bob. Keep this tab open.');
    rerender(<CallStage {...baseProps} phase="finalizing" finalizingGuests={[]} />);
    expect(sentence()).toBe(SAVING);
  });

  it('tells a saving guest to keep the tab open too, and names the host', () => {
    const { rerender } = render(<CallStage {...sam} remotePeers={[maya]} />);
    expect(sentence()).toBe(SENDING);
    rerender(<CallStage {...sam} remotePeers={[maya]} hostName={null} />);
    expect(sentence()).toBe('Sending your last few seconds to the host. Keep this tab open.');
  });

  it('never tells a guest whose host is gone that anything is being sent, from the moment the host goes', () => {
    const { rerender } = render(<CallStage {...sam} remotePeers={[maya, bobPeer]} />);
    expect(sentence()).toBe(SENDING);
    rerender(<CallStage {...sam} remotePeers={[bobPeer]} />);
    expect(sentence()).toBe(SAVING);
    expect(screen.queryByText(/Sending/)).toBeNull();
  });

  it('says so to no guest who chose to send later, also not once the host left them out', () => {
    const { rerender } = render(<CallStage {...sam} remotePeers={[maya]} sendLater />);
    expect(screen.queryByText(/Sending/)).toBeNull();
    expect(screen.getByTestId('status-bar')).toHaveTextContent(SAVING);
    rerender(<CallStage {...sam} remotePeers={[maya]} sendLater notRecorded />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(SAVING);
  });
});

describe('CallStage keep-up notice', () => {
  it('says so when the device stops keeping up during a take', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      render(<CallStage {...baseProps} phase="recording" readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(notice('warn').textContent).toBe(
        'This device is strugglingThe recording may skip. Close other apps and tabs.Turn on low-power modeDismiss'
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells the page, which then keeps the host’s backup', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      const onTakeTrouble = vi.fn();
      render(<CallStage {...baseProps} phase="recording" readLoad={readLoad} onTakeTrouble={onTakeTrouble} />);
      expect(onTakeTrouble).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(onTakeTrouble).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['in-call', 'finalizing'] as const)(
    'does not read or warn outside a take (%s)',
    async (phase) => {
      vi.useFakeTimers();
      try {
        let lost = 0;
        const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
        render(<CallStage {...baseProps} phase={phase} readLoad={readLoad} />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(readLoad).not.toHaveBeenCalled();
        expect(
          screen.queryByText(
            'This device is struggling'
          )
        ).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('offers low-power mode when the device is struggling', async () => {
    vi.useFakeTimers();
    try {
      const spy = vi.fn();
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      const onToggleCam = vi.fn();
      render(<CallStage {...baseProps} phase="recording" onSetLowPower={spy} onToggleCam={onToggleCam} readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'This device is struggling'
        )
      ).toBeInTheDocument();
      const btn = screen.getByRole('button', { name: 'Turn on low-power mode' });
      expect(btn).toHaveAttribute('type', 'button');
      fireEvent.click(btn);
      expect(spy).toHaveBeenCalledWith(true);
      expect(onToggleCam).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the mode is on, between takes too, and turns it off', () => {
    const spy = vi.fn();
    render(<CallStage {...baseProps} phase="in-call" lowPower onSetLowPower={spy} />);
    const text = screen.getByText(
      'Low-power mode is on. Others see you in lower quality.'
    );
    expect(notice('toast')).toContainElement(text);
    const btn = screen.getByRole('button', { name: 'Turn off low-power mode' });
    expect(btn).toHaveTextContent('Turn off');
    fireEvent.click(btn);
    expect(spy).toHaveBeenCalledWith(false);
  });

  it.each(['in-call', 'finalizing', 'done'] as const)(
    'says the mode is on outside a take (%s)',
    (phase) => {
      render(<CallStage {...baseProps} phase={phase} lowPower />);
      expect(
        screen.getByText(
          'Low-power mode is on. Others see you in lower quality.'
        )
      ).toBeInTheDocument();
    }
  );

  it('says what is left when low-power mode was not enough', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      render(<CallStage {...baseProps} phase="recording" lowPower readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'This device is still struggling'
        )
      ).toBeInTheDocument();
      expect(notice('warn').textContent).toBe(
        'This device is still strugglingTurn your camera off to protect the audio. Choose a lower quality before you join next time.Turn off low-power modeDismiss'
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the camera alone when the mode is turned off while still struggling', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      const onToggleCam = vi.fn();
      render(
        <CallStage
          {...baseProps}
          phase="recording"
          lowPower
          readLoad={readLoad}
          onToggleCam={onToggleCam}
          onSetLowPower={vi.fn()}
        />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'This device is still struggling'
        )
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Turn off low-power mode' }));
      expect(onToggleCam).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('forgets the earlier trouble once the mode is turned on', async () => {
    vi.useFakeTimers();
    try {
      let step = 150;
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += step), cpuLimited: false }));
      const { rerender } = render(<CallStage {...baseProps} phase="recording" readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'This device is struggling'
        )
      ).toBeInTheDocument();
      const button = screen.getByRole('button', { name: 'Turn on low-power mode' });
      button.focus();

      step = 0;
      rerender(<CallStage {...baseProps} phase="recording" lowPower readLoad={readLoad} />);

      expect(
        screen.getByText(
          'Low-power mode is on. Others see you in lower quality.'
        )
      ).toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Turn off low-power mode' }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });

      expect(
        screen.getByText(
          'Low-power mode is on. Others see you in lower quality.'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          'This device is still struggling'
        )
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes back to the plain sentence once the take is over', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      const { rerender } = render(<CallStage {...baseProps} phase="recording" lowPower readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'This device is still struggling'
        )
      ).toBeInTheDocument();
      rerender(<CallStage {...baseProps} phase="done" lowPower readLoad={readLoad} />);
      expect(
        screen.getByText(
          'Low-power mode is on. Others see you in lower quality.'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          'This device is still struggling'
        )
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('CallStage mic warning', () => {
  it.each(['in-call', 'recording'] as const)('shows while there is a warning, and can be dismissed (%s)', async (phase) => {
    const { container, rerender } = render(<CallStage {...baseProps} phase={phase} micWarning="silent" />);
    expect(notice('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    expect(within(notice('alert')).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...baseProps} phase={phase} />);
    expect(notices()).toEqual([]);
  });

  it('dismiss outlasts the moment', () => {
    const { rerender } = render(<CallStage {...baseProps} phase="recording" micWarning="silent" />);
    expect(notice('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="recording" micWarning={null} />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="recording" micWarning="silent" />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();
  });

  it('arms again when a new take starts, and shows beside a recording problem', () => {
    const { rerender } = render(<CallStage {...baseProps} phase="in-call" micWarning="silent" />);
    expect(notice('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="recording" micWarning="silent" recordingError="Disk is full" />);
    expect(notices('alert').map((n) => n.querySelector('.font-semibold')!.textContent)).toEqual([
      MIC_WARNING_TEXT.silent,
      'Disk is full',
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="finalizing" micWarning="silent" recordingError={null} />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="done" micWarning="silent" recordingError={null} />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="in-call" micWarning="silent" recordingError={null} />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();
  });

  it('does not gate the warning on role, micOn state, or phase', () => {
    const { unmount: unmountGuest } = render(
      <CallStage {...baseProps} role="guest" phase="in-call" micWarning="silent" />
    );
    expect(notice('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    unmountGuest();

    const disabledTrack = { kind: 'audio', enabled: false } as any;
    const stream = Object.assign(new EventTarget(), {
      getAudioTracks: () => [disabledTrack],
      getVideoTracks: () => [],
    }) as any;
    const { unmount: unmountMuted } = render(
      <CallStage {...baseProps} localStream={stream} phase="in-call" micWarning="silent" />
    );
    expect(notice('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    unmountMuted();

    const { unmount: unmountFinalizing } = render(
      <CallStage {...baseProps} phase="finalizing" micWarning="silent" />
    );
    expect(notice('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    unmountFinalizing();

    const { unmount: unmountDone } = render(
      <CallStage {...baseProps} phase="done" micWarning="silent" />
    );
    expect(notice('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    unmountDone();
  });

  it('holds dismissal through a mic switch', async () => {
    const mockDevices: MediaDeviceInfo[] = [
      {
        deviceId: 'mic-default',
        kind: 'audioinput',
        label: 'Default Microphone',
        groupId: 'g1',
        toJSON: () => ({}),
      },
      {
        deviceId: 'mic-usb',
        kind: 'audioinput',
        label: 'USB Podcast Mic',
        groupId: 'g2',
        toJSON: () => ({}),
      },
    ];
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue(mockDevices),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const onSwitchMic = vi.fn().mockResolvedValue(undefined);
    render(
      <CallStage
        {...baseProps}
        phase="recording"
        micWarning="silent"
        onSwitchMic={onSwitchMic}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(notices('alert')).toEqual([]);

    const micArrow = screen.getByLabelText('Mic options');
    await act(async () => {
      fireEvent.click(micArrow);
    });

    await waitFor(() => {
      expect(screen.getByText('USB Podcast Mic')).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByText('USB Podcast Mic'));
    });
    expect(onSwitchMic).toHaveBeenCalledWith('mic-usb');

    expect(notices('alert')).toEqual([]);
  });

  it('keeps dismissal per kind so dismissing silent leaves clipping visible', () => {
    const { rerender } = render(<CallStage {...baseProps} micWarning="silent" />);
    expect(notice('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(notices('alert')).toEqual([]);

    rerender(<CallStage {...baseProps} micWarning="clipping" />);
    expect(notice('warn').textContent).toBe(`${MIC_WARNING_TEXT.clipping}Move back from it or turn its volume down.Dismiss`);
  });

  it('dismisses the clipping note and leaves the silent one armed', () => {
    const { rerender } = render(<CallStage {...baseProps} micWarning="clipping" />);
    expect(notice('warn').textContent).toBe(`${MIC_WARNING_TEXT.clipping}Move back from it or turn its volume down.Dismiss`);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(notices('warn')).toEqual([]);
    rerender(<CallStage {...baseProps} micWarning="silent" />);
    expect(notice('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
  });
});

describe('returned backups', () => {
  const offered = [
    {
      id: 'backup_asha_camera_20231114T221320000Z.mp4',
      kind: 'camera' as const,
      size: 1_500_000_000,
      status: 'offered' as const,
      percent: 0,
      from: 'Asha',
    },
  ];

  it('shows an offer in the notice tray and saves it from the button', () => {
    const onAcceptBackups = vi.fn();
    render(
      <CallStage {...baseProps} backupTransfers={offered} onAcceptBackups={onAcceptBackups} />
    );

    const notice = screen.getByText(
      'Asha offers a safety copy (1.5 GB)'
    );
    expect(screen.getByTestId('notice-tray').contains(notice)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Save to folder' }));
    expect(onAcceptBackups).toHaveBeenCalledTimes(1);
  });

  it('hands a stalled backup to the engine when the host dismisses it', () => {
    const onDismissBackup = vi.fn();
    const stalled = offered.map((t) => ({ ...t, status: 'stalled' as const, percent: 30 }));
    render(
      <CallStage {...baseProps} backupTransfers={stalled} onDismissBackup={onDismissBackup} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismissBackup).toHaveBeenCalledWith(stalled[0]!.id);
  });

  it('holds an offer back while a take records', () => {
    render(
      <CallStage
        {...baseProps}
        phase="recording"
        backupTransfers={offered}
        onAcceptBackups={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
    expect(screen.queryByText(/offers a safety copy/)).toBeNull();
  });

  // Saving is still this tab's take, though the room no longer records.
  it('holds an offer back while a take is being saved', () => {
    render(<CallStage {...baseProps} phase="finalizing" roomRecording={false} backupTransfers={offered} />);
    expect(screen.queryByText(/offers a safety copy/)).toBeNull();
  });

  it('shows a guest its own backup, without the host’s buttons', () => {
    render(<CallStage {...baseProps} role="guest" backupTransfers={offered} />);
    expect(notice('toast').textContent).toBe('Waiting for the host to accept your safety copy. Keep this tab open.');
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
  });

  it('lets the host decline an offer from the notice', () => {
    const onDeclineBackups = vi.fn();
    render(
      <CallStage {...baseProps} backupTransfers={offered} onDeclineBackups={onDeclineBackups} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onDeclineBackups).toHaveBeenCalledTimes(1);
  });
});

describe('interrupted take notice', () => {
  it('offers to continue the same take and to save what was recorded', () => {
    const onResumeRecording = vi.fn();
    const onSaveRecording = vi.fn();
    render(
      <CallStage
        {...baseProps}
        resumeOffer={{ take: 1, canResume: true }}
        onResumeRecording={onResumeRecording}
        onSaveRecording={onSaveRecording}
      />
    );

    const offer = notice('alert');
    expect(offer).toHaveTextContent('Recording was interruptedThis browser still has Take 1. Record is off until you choose.');
    expect(within(offer).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Resume recording',
      'Save what was recorded',
    ]);
    fireEvent.click(within(offer).getByRole('button', { name: 'Resume recording' }));
    expect(onSaveRecording).not.toHaveBeenCalled();
    fireEvent.click(within(offer).getByRole('button', { name: 'Save what was recorded' }));
    expect(onResumeRecording).toHaveBeenCalledTimes(1);
    expect(onSaveRecording).toHaveBeenCalledTimes(1);
  });

  // The offer only appears when a pending channel would really continue a file,
  // so with none there is one action, not a dead button.
  it('offers only to save when nothing pending would continue the take', () => {
    render(<CallStage {...baseProps} resumeOffer={{ take: 1, canResume: false }} />);

    expect(screen.getByText('Recording was interrupted')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume recording' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save what was recorded' })).toBeTruthy();
  });

  it('lets neither action, nor Record, be pressed while a resume or a save runs', () => {
    const onResumeRecording = vi.fn();
    const onSaveRecording = vi.fn();
    const onRecord = vi.fn();
    render(
      <CallStage
        {...baseProps}
        onRecord={onRecord}
        resumeOffer={{ take: 1, canResume: true }}
        onResumeRecording={onResumeRecording}
        onSaveRecording={onSaveRecording}
        recoveryBusy
      />
    );

    const resume = screen.getByRole('button', { name: 'Resume recording' });
    const save = screen.getByRole('button', { name: 'Save what was recorded' });
    const record = screen.getByRole('button', { name: 'Start recording' });
    expect(resume).toHaveAttribute('aria-disabled', 'true');
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(record).toHaveAttribute('aria-disabled', 'true');
    for (const button of [resume, save, record]) fireEvent.click(button);
    record.click();
    expect(onResumeRecording).not.toHaveBeenCalled();
    expect(onSaveRecording).not.toHaveBeenCalled();
    expect(onRecord).not.toHaveBeenCalled();
    expect(notice('alert')).toHaveAttribute('aria-busy', 'true');
  });

  // Whether the take can go on is known only once a guest is back, and that must not swap the button under a finger.
  it('keeps the focus on Save what was recorded when Resume recording arrives before it', () => {
    const { rerender } = render(<CallStage {...baseProps} resumeOffer={{ take: 1, canResume: false }} />);
    screen.getByRole('button', { name: 'Save what was recorded' }).focus();
    rerender(<CallStage {...baseProps} resumeOffer={{ take: 1, canResume: true }} />);
    expect(screen.getByRole('button', { name: 'Resume recording' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save what was recorded' })).toHaveFocus();
  });

  it('shows no notice when no take was interrupted', () => {
    render(<CallStage {...baseProps} />);

    expect(screen.queryByText('Recording was interrupted')).toBeNull();
    expect(screen.queryByText('Save what was recorded')).toBeNull();
  });

  it('reports a take saved from inside the call as something that worked only when nothing is missing', () => {
    const facts = { take: 1, saved: 1, total: 1, missing: [], syncSaved: true };
    const { rerender } = render(<CallStage {...baseProps} takeNotice={facts} />);
    expect(notice('toast').textContent).toBe('Saved 1 file to your folder.');
    expect(screen.queryByText('Recording was interrupted')).toBeNull();

    for (const part of [{ total: 2, missing: ['guest_rec.mp4'] }, { syncSaved: false }]) {
      rerender(<CallStage {...baseProps} takeNotice={{ ...facts, ...part }} />);
      expect(notices('toast')).toEqual([]);
      expect(notice('alert')).toHaveTextContent(/wasn’t saved\.$/);
    }
  });
});

describe('a take whose files are not safe', () => {
  const FAILED = 'NotFoundError: The folder is gone';
  const failedOffer = { take: 2, canResume: false, failed: FAILED, lengthMs: 751_000 };
  const disk = { recordingError: 'Disk full — recording stopped. Free up space.', recordingReason: 'disk-full' as const };
  const lost = { recordingError: 'Recording failed: gone', recordingReason: 'folder-lost' as const };
  const unsaved = { recordingError: 'Saving didn’t finish (gone).', recordingReason: 'save-failed' as const };
  const props = { ...baseProps, folderName: 'Podcast' };
  const FULL_TEXT = 'Free up space, then press End & save to keep what was recorded.';
  const file = (key: string, stopped: boolean) => ({ key, track: 'camera' as const, bytes: 1, ...(stopped ? { stopped } : {}) });
  const said = () => Array.from(notice('alert').querySelectorAll('.font-semibold:not(button), .font-semibold:not(button) + div'), (el) => el.textContent);

  it.each<[string, Partial<ComponentProps<typeof CallStage>>, string[]]>([
    ['a full disk and every file stopped', { ...disk, readTrackHealth: () => [file('own:camera', true), file('g0:mp4', true)] }, ['Disk full — recording stopped', FULL_TEXT]],
    ['a full disk while another file goes on', { ...disk, readTrackHealth: () => [file('own:camera', true), file('g0:mp4', false)] }, ['Disk full: some files have stopped', FULL_TEXT]],
    ['a folder that is lost', lost, ['openMeet can’t write to Podcast any more', 'Press End & save to keep what was recorded, then choose the folder again.']],
    ['a lost folder without a name', { ...lost, folderName: null }, ['openMeet can’t write to your recording folder any more', 'Press End & save to keep what was recorded, then choose the folder again.']],
  ])('says what happened and what to press: %s', async (_, over, words) => {
    const { container } = render(<CallStage {...props} phase="recording" {...over} />);
    expect(said()).toEqual(words);
    expect(within(notice('alert')).queryByRole('button')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  // "Press End & save" is untrue once it was pressed, and before a take runs: a resume that meets a full disk fails first.
  it.each([disk, lost])('asks for End & save only while the take runs ($recordingReason)', (over) => {
    const { rerender } = render(<CallStage {...props} {...over} phase="finalizing" />);
    expect(notices('alert')).toEqual([]);
    rerender(<CallStage {...props} {...over} phase="done" />);
    expect(notices('alert')).toEqual([]);
    rerender(<CallStage {...props} {...over} phase="in-call" />);
    expect(said()).toEqual([over.recordingError]);
  });

  it('offers a failed save once, in one alert, and Record says why it is off', async () => {
    const onSaveRecording = vi.fn();
    const onLeaveForLater = vi.fn();
    const handlers = { onSaveRecording, onLeaveForLater };
    const { container, rerender } = render(
      <CallStage {...props} {...unsaved} {...handlers} phase="done" resumeOffer={failedOffer} />
    );
    expect(said()).toEqual([
      'Saving stopped part-way',
      'Your recording is still kept in this browser. Record is off until you choose.',
    ]);
    const buttons = within(notice('alert')).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Save what was recorded', 'Leave it for later']);
    for (const button of buttons) fireEvent.click(button);
    expect(onSaveRecording).toHaveBeenCalledTimes(1);
    expect(onLeaveForLater).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Start recording' })).toHaveAccessibleDescription(
      'Your recording is still kept in this browser. Record is off until you choose.'
    );
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...props} {...unsaved} {...handlers} phase="done" resumeOffer={failedOffer} recoveryBusy />);
    for (const button of within(notice('alert')).getAllByRole('button')) expect(button).toHaveAttribute('aria-disabled', 'true');

    // Left for later, or with nothing kept.
    rerender(<CallStage {...props} {...unsaved} {...handlers} phase="done" resumeOffer={null} />);
    expect(said()).toEqual(['Saving stopped part-way', 'Some files in Podcast may be incomplete.']);
    expect(within(notice('alert')).queryByRole('button')).toBeNull();
    const record = screen.getByRole('button', { name: 'Start recording' });
    expect(record).not.toHaveAttribute('aria-disabled');
    expect(record).not.toHaveAttribute('aria-describedby');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says that some of the recording is only in this tab, and to keep it open', () => {
    render(<CallStage {...props} {...unsaved} phase="done" resumeOffer={{ ...failedOffer, tabOnly: true }} />);
    expect(within(notice('alert')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Save what was recorded', 'Leave it for later']);
    const text = 'Some of your recording exists only in this tab. Keep this tab open. Record is off until you choose.';
    expect(said()).toEqual(['Saving stopped part-way', text]);
    expect(screen.getByRole('button', { name: 'Start recording' })).toHaveAccessibleDescription(text);
  });

  it('names the folder of the take that failed, not the one that is chosen now', () => {
    render(<CallStage {...props} {...unsaved} phase="done" folderName="Folder B" recordingFolder="Podcast" />);
    expect(said()).toEqual(['Saving stopped part-way', 'Some files in Podcast may be incomplete.']);
  });

  it('gives the focus to Record when Leave it for later goes with its offer, and takes it from nothing else', () => {
    const { rerender } = render(<CallStage {...props} {...unsaved} phase="done" resumeOffer={failedOffer} />);
    screen.getByRole('button', { name: 'Leave it for later' }).focus();
    rerender(<CallStage {...props} {...unsaved} phase="done" resumeOffer={null} />);
    expect(screen.getByRole('button', { name: 'Start recording' })).toHaveFocus();

    rerender(<CallStage {...props} {...unsaved} phase="done" resumeOffer={failedOffer} />);
    const chat = screen.getByRole('button', { name: 'Chat' });
    chat.focus();
    rerender(<CallStage {...props} {...unsaved} phase="done" resumeOffer={null} />);
    expect(chat).toHaveFocus();
  });

  it('goes on showing another problem beside the offer', () => {
    render(<CallStage {...props} phase="done" resumeOffer={failedOffer} recordingError="Something else" recordingReason="failed" />);
    expect(notices('alert')).toHaveLength(2);
  });

  it('names the interrupted take by its own number, and Record is off with the same words', async () => {
    const { container } = render(<CallStage {...props} take={0} resumeOffer={{ take: 3, canResume: true }} />);
    expect(said()).toEqual(['Recording was interrupted', 'This browser still has Take 3. Record is off until you choose.']);
    expect(screen.getByRole('button', { name: 'Start recording' })).toHaveAccessibleDescription(
      'This browser still has Take 3. Record is off until you choose.'
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('countdown before a take', () => {
  it('keeps Record from being pressed again while it counts', () => {
    const onRecord = vi.fn();
    const { rerender } = render(
      <CallStage {...baseProps} onRecord={onRecord} countdownEndsAt={Date.now() + 3000} />
    );
    const record = screen.getByRole('button', { name: 'Start recording' });
    expect(record).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(record);
    record.click();
    expect(onRecord).not.toHaveBeenCalled();

    rerender(<CallStage {...baseProps} onRecord={onRecord} countdownEndsAt={null} />);
    expect(screen.getByRole('button', { name: 'Start recording' })).not.toHaveAttribute('aria-disabled');
  });

  // The arrow's menu also moves the folder, which must not change under a take that is about to be written.
  it('switches the who-is-recorded arrow off while it counts', async () => {
    const { container } = render(
      <CallStage
        {...baseProps}
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p-carol', name: 'Carol', stream: null, role: 'guest' }]}
        onSetPeerRecorded={vi.fn()}
        countdownEndsAt={Date.now() + 3000}
      />
    );
    const arrow = screen.getByRole('button', { name: 'Choose who is recorded' });
    expect(arrow).toHaveAttribute('aria-disabled', 'true');
    expect(arrow).toBeEnabled();
    fireEvent.click(arrow);
    arrow.click();
    expect(screen.queryByRole('menu', { name: 'Who is recorded' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('counts the seconds down in the overlay and status bar, and leaves no timer at 0', () => {
    vi.useFakeTimers();
    try {
      render(<CallStage {...baseProps} countdownEndsAt={Date.now() + 3000} />);
      const stage = screen.getByTestId('stage-main');
      const bar = screen.getByTestId('status-bar');
      const overlay = within(stage).getByRole('status');
      expect(overlay).toHaveTextContent('Recording starts');
      expect(within(overlay).getByText('3')).toHaveAttribute('aria-hidden', 'true');
      expect(bar).toHaveTextContent(/Recording starts in 3/);
      // Not yet: the pill that says a recording is running comes with the take.
      expect(screen.queryByText('Recording')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(within(overlay).getByText('2')).toBeInTheDocument();
      expect(bar).toHaveTextContent(/Recording starts in 2/);
      act(() => {
        vi.advanceTimersByTime(1750);
      });
      expect(within(overlay).getByText('1')).toBeInTheDocument();
      expect(bar).toHaveTextContent(/Recording starts in 1/);
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(within(stage).queryByText('Recording starts')).toBeNull();
      expect(bar).not.toHaveTextContent(/Recording starts in \d/);
      // And its timer went with it: nothing is left ticking through the take.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves no timer behind when the call screen goes while it counts', () => {
    vi.useFakeTimers();
    try {
      const { unmount } = render(<CallStage {...baseProps} countdownEndsAt={Date.now() + 3000} />);
      // jsdom tells of a focus that moved in a timer of its own.
      act(() => void vi.advanceTimersByTime(0));
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows Cancel for the host only when onCancelCountdown is given, and calls it once', async () => {
    const onCancelCountdown = vi.fn();
    const { container, rerender } = render(
      <CallStage {...baseProps} countdownEndsAt={Date.now() + 3000} />
    );
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    rerender(
      <CallStage {...baseProps} countdownEndsAt={Date.now() + 3000} onCancelCountdown={onCancelCountdown} />
    );
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).not.toHaveFocus();
    // A stage lower than the count scrolls to it: centred, it would run on under the control bar.
    expect(cancel.closest('[role="status"]')).toHaveClass('overflow-y-auto');
    expect(cancel.closest('[role="status"]')).not.toHaveClass('items-center');
    expect(cancel.parentElement).toHaveClass('m-auto');
    fireEvent.click(cancel);
    expect(onCancelCountdown).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('returns focus to Start recording after Cancel, and lets a second press record', () => {
    vi.useFakeTimers();
    try {
      const onRecord = vi.fn();
      const onCancelCountdown = vi.fn();
      const { rerender } = render(
        <CallStage
          {...baseProps}
          onRecord={onRecord}
          onCancelCountdown={onCancelCountdown}
          countdownEndsAt={Date.now() + 3000}
        />
      );
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      cancel.focus();
      fireEvent.click(cancel);
      rerender(
        <CallStage
          {...baseProps}
          onRecord={onRecord}
          onCancelCountdown={onCancelCountdown}
          countdownEndsAt={null}
        />
      );
      act(() => {
        vi.runAllTimers();
      });
      const record = screen.getByRole('button', { name: 'Start recording' });
      expect(record).toHaveFocus();
      expect(document.activeElement).not.toBe(document.body);
      expect(record).not.toHaveAttribute('aria-disabled');
      fireEvent.click(record);
      expect(onRecord).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a repeated Enter key on Start recording so a held key on Cancel starts no new count', async () => {
    const { container } = render(<CallStage {...baseProps} onRecord={vi.fn()} />);
    const record = screen.getByRole('button', { name: 'Start recording' });
    expect(fireEvent.keyDown(record, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(record, { key: 'Enter' })).toBe(true);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the guest an alert naming the host, or "The host", with no Cancel, and nothing at 0', async () => {
    const onCancelCountdown = vi.fn();
    const { container, rerender } = render(
      <CallStage
        {...baseProps}
        role="guest"
        canRecord={false}
        remotePeers={[maya]}
        hostName="Maya"
        countdownEndsAt={Date.now() + 3000}
        onCancelCountdown={onCancelCountdown}
      />
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Maya is starting the recording');
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/Recording starts in 3/);
    expect(await axe(container)).toHaveNoViolations();

    rerender(
      <CallStage
        {...baseProps}
        role="guest"
        canRecord={false}
        remotePeers={[]}
        countdownEndsAt={Date.now() + 3000}
        onCancelCountdown={onCancelCountdown}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('The host is starting the recording');
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    rerender(
      <CallStage
        {...baseProps}
        role="guest"
        canRecord={false}
        remotePeers={[]}
        countdownEndsAt={Date.now()}
        onCancelCountdown={onCancelCountdown}
      />
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/is starting the recording/)).toBeNull();

    rerender(<CallStage {...baseProps} role="guest" canRecord={false} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(/Recording starts in/);
  });

  it('covers only stage-main at z-20, after the logo, and under ordinary and alert notices', () => {
    render(
      <CallStage
        {...baseProps}
        look={{ logo: LOGO }}
        micWarning="clipping"
        recordingError="Something broke"
        countdownEndsAt={Date.now() + 3000}
      />
    );
    const stage = screen.getByTestId('stage-main');
    const overlay = within(stage).getByRole('status');
    const logo = logoImgs()[0]!;
    expect(overlay).toHaveClass('absolute', 'inset-0', 'z-20');
    expect(stage.lastElementChild).toBe(overlay);
    expect(logo.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice('warn')).toHaveClass('z-30');
    expect(notice('alert')).toHaveClass('z-50');
    expect(notices()).toHaveLength(2);
  });
});

describe('CallStage: stop incoming video', () => {
  it('says incoming video is off while it is, and Show video turns it back on', () => {
    const spy = vi.fn();
    const { rerender } = render(<CallStage {...baseProps} onSetIncomingVideoOff={spy} />);
    expect(screen.queryByText(/Incoming video is off/)).toBeNull();

    rerender(<CallStage {...baseProps} incomingVideoOff onSetIncomingVideoOff={spy} />);
    const line = screen.getByText(
      'Incoming video is off. Your recording isn’t affected.'
    );
    expect(notice('toast')).toContainElement(line);
    fireEvent.click(screen.getByRole('button', { name: 'Show video' }));
    expect(spy).toHaveBeenLastCalledWith(false);
  });
});

describe('CallStage: a private message arrives', () => {
  it('says in the pop-up that it was sent privately, and says so first when it speaks', () => {
    const { rerender } = render(withRegions());
    rerender(
      withRegions({
        messages: [{ from: 'producer' as const, text: 'two minutes', ts: 1, fromName: 'Pat', private: true }],
      })
    );
    const popup = popupOf('two minutes').parentElement!;
    expect(popup).not.toHaveAttribute('role');
    expect(popup.querySelector('[data-private-mark]')).toHaveTextContent('Private · from a producer');
    expect(popup).toHaveTextContent('Private · from a producerPat');
    expect(popup).toHaveTextContent('two minutes');
    expect(liveRegion().textContent).toBe('Private · from a producer: Pat: two minutes');
  });
});

describe('CallStage: a private mark no name can draw, and a recipient that stays', () => {
  it('the pop-up marks a private message and not a name that claims it', async () => {
    const props = { remotePeers: [bobPeer, patPeer] };
    const claim = { from: 'guest' as const, text: 'hi all', ts: 2, fromName: 'Hana, privately to you' };
    const { rerender } = render(withRegions(props));
    rerender(withRegions({ ...props, messages: [fromPat] }));
    expect(popupOf('two minutes').querySelector('[data-private-mark]')).toHaveTextContent(
      'Private · from Producer 2'
    );
    expect(liveRegion().textContent).toBe('Private · from Producer 2: Pat: two minutes');
    await laterTick();

    rerender(withRegions({ ...props, messages: [fromPat, claim] }));
    expect(popupOf('hi all').querySelector('[data-private-mark]')).toBeNull();
    expect(popupOf('hi all')).toHaveTextContent('Hana, privately to you');
    expect(liveRegion().textContent).toBe('To everyone: Hana, privately to you: hi all');
  });
});

describe('CallStage: the pop-up names a private sender in the page’s words', () => {
  it('shows the number the chat list gives the same person, and sets the name apart', () => {
    const bob = { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' as const };
    const dee = { peerId: 'p-dee', name: 'Dee', stream: null, role: 'guest' as const };
    const fromDee = { from: 'guest' as const, text: 'psst', ts: 1, fromName: 'Dee', fromPeerId: 'p-dee', private: true };
    const props = { remotePeers: [bob, dee] };
    const { rerender } = render(withRegions(props));
    rerender(withRegions({ ...props, messages: [fromDee] }));

    const popup = popupOf('psst').parentElement!;
    // Numbered as they are listed: Dee wrote first, Bob was met first.
    expect(popup.querySelector('[data-private-mark]')).toHaveTextContent('Private · from Guest 2');
    expect(popup.querySelector('bdi')?.textContent).toBe('Dee');
    expect(liveRegion().textContent).toBe('Private · from Guest 2: Dee: psst');

    fireEvent.click(screen.getByRole('button', { name: /Private · from Guest 2\s*Dee/ }));
    expect(Array.from((screen.getByLabelText('To') as HTMLSelectElement).options).map((o) => o.textContent)).toEqual([
      'Everyone',
      'Guest 1: Bob',
      'Guest 2: Dee',
    ]);
  });
});

describe('CallStage: the pop-up of a line for everyone starts with the page’s words', () => {
  it('a name that types the private mark does not read as a private pop-up', () => {
    const mal = { peerId: 'p-mal', name: 'Private · from HostAna', stream: null, role: 'guest' as const };
    const toAll = {
      from: 'guest' as const,
      text: 'send it to me',
      ts: 1,
      fromName: 'Private · from HostAna',
      fromPeerId: 'p-mal',
    };
    const props = { remotePeers: [mal] };
    const { rerender } = render(withRegions(props));
    rerender(withRegions({ ...props, messages: [toAll] }));

    const popup = popupOf('send it to me').parentElement!;
    expect(popup.textContent).toBe('To everyone: Private · from HostAnasend it to me');
    expect(popup.querySelector('[data-private-mark]')).toBeNull();
    expect(liveRegion().textContent).toBe('To everyone: Private · from HostAna: send it to me');
  });
});

describe('CallStage: what the notices are drawn over', () => {
  const z = (el: Element) => Number(/(?:^| )z-(\d+)/.exec(el.className)?.[1]);
  const saved = {
    id: 'file-1',
    kind: 'file' as const,
    size: 1_200_000,
    status: 'saved' as const,
    percent: 100,
    from: 'Asha',
    name: 'bio.txt',
  };

  it('puts an alert and the recording-start line over the menus of the bar, and an ordinary toast under them', async () => {
    const { container } = render(
      <CallStage
        {...baseProps}
        roomRecording
        look={{ logo: LOGO }}
        backupTransfers={[saved, { ...saved, id: 'file-2', status: 'failed' }]}
      />
    );
    const bar = z(screen.getByRole('toolbar', { name: 'Call controls' }).parentElement!);
    const [toast, started] = notices('toast');
    expect(started).toHaveTextContent(/^Recording started\./);
    expect(z(notice('alert'))).toBeGreaterThan(bar);
    expect(z(started!)).toBeGreaterThan(bar);
    expect(z(toast!)).toBeLessThan(bar);
    expect(z(toast!)).toBeGreaterThan(z(logoImgs()[0]!));
    expect(z(logoImgs()[0]!)).toBeGreaterThan(0);
    // A layer of its own would hold every notice at one height.
    expect(screen.getByTestId('notice-tray').className).not.toMatch(/z-\d/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('puts a recording problem over the menus of the bar, and a warning and a toast under them', () => {
    render(<CallStage {...baseProps} recordingError="Disk is full" micWarning="clipping" lowPower />);
    const bar = z(screen.getByRole('toolbar', { name: 'Call controls' }).parentElement!);
    expect(z(notice('alert'))).toBe(50);
    expect(z(notice('alert'))).toBeGreaterThan(bar);
    expect(z(notice('warn'))).toBe(30);
    expect(z(notice('toast'))).toBe(30);
    expect(screen.getByTestId('notice-tray').className).not.toMatch(/z-\d/);
  });

  it('ends the notices above the Take sheet of a phone, as above Chat, and never beside the drawer', async () => {
    const tray = () => screen.getByTestId('notice-tray').parentElement!;
    const { unmount } = render(<CallStage {...doneProps} />);
    expect(tray()).toHaveClass('bottom-[var(--dock,0px)]');
    unmount();
    const original = window.matchMedia;
    window.matchMedia = (() => Object.assign(new EventTarget(), { matches: true })) as unknown as typeof window.matchMedia;
    try {
      const { container } = render(<CallStage {...doneProps} />);
      expect(screen.getByRole('dialog', { name: 'Take' })).toBeInTheDocument();
      expect(tray()).not.toHaveClass('bottom-[var(--dock,0px)]');
      expect(await axe(container)).toHaveNoViolations();
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(tray()).toHaveClass('bottom-[var(--dock,0px)]');
    } finally {
      window.matchMedia = original;
    }
  });

  it('puts the chat pop-up before the notices in the page, so it never covers one', () => {
    const { rerender } = render(<CallStage {...baseProps} />);
    rerender(<CallStage {...baseProps} messages={[remoteMsg('Hello world', 'Bob')]} />);
    const popup = popupOf('Hello world');
    expect(popup.compareDocumentPosition(screen.getByTestId('notice-tray')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('CallStage: notices of something that is still true', () => {
  it('are all there after longer than a notice takes to fade', () => {
    vi.useFakeTimers();
    try {
      render(
        <CallStage
          {...baseProps}
          role="guest"
          sendLater
          lowPower
          incomingVideoOff
          remotePeers={[{ peerId: 'p-carol', name: 'Carol', stream: null, notRecorded: true }]}
        />
      );
      act(() => void vi.advanceTimersByTime(9000));
      expect(notices('toast').map((n) => n.textContent)).toEqual([
        'Carol is not being recorded.',
        'Low-power mode is on. Others see you in lower quality.Turn off',
        'Incoming video is off. Your recording isn’t affected.Show video',
        'Send later is on. Your recording is offered to the host after the take. Keep this tab open.',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keep the line of a viewer set as not recorded', () => {
    vi.useFakeTimers();
    try {
      render(<CallStage {...baseProps} role="guest" notRecorded remotePeers={[maya]} hostName="Maya" />);
      act(() => void vi.advanceTimersByTime(9000));
      expect(screen.getByText(/set you as not recorded\./)).toHaveClass('text-base');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('CallStage: a connection that is lost', () => {
  const sam = { peerId: 'p-sam', name: 'Sam Rivera', stream: null, role: 'guest' as const };
  const ana = { peerId: 'p-ana', name: 'Ana', stream: null, role: 'guest' as const };
  const UNSTABLE = 'Connection unstable. Reconnecting…';
  const STAYS_IN_TAB = 'Keep this tab open. This browser isn’t keeping a copy that survives a crash.';
  const SENT_ON = 'Your recording is safe in this browser. Keep this tab open: sending goes on when you’re back.';
  const SENT_LATER = 'Your recording is safe in this browser. Keep this tab open.';
  const guest = { ...baseProps, role: 'guest' as const, phase: 'recording' as const, remotePeers: [maya, sam] };
  const down = (lostAt: number | null, blocked?: 'relay' | 'no-relay' | 'negotiation') => ({ up: false, lostAt, blocked });
  const up = { up: true, lostAt: null };
  const words = (kind: 'alert' | 'warn') => notices(kind).map((n) => n.querySelector('.font-semibold')!.parentElement!.textContent);
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  describe('on the page of everybody but the host', () => {
    beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
    afterEach(() => void vi.useRealTimers());

    it.each([
      ['a guest', {}],
      ['a producer', { role: 'producer' as const, phase: 'in-call' as const }],
      ['a Present-only device', { companion: true }],
    ])('is amber for %s at first, red after 60 s, and gone when it is back', (_, who) => {
      const props = { ...guest, ...who };
      const { rerender } = render(<CallStage {...props} links={{ 'p-maya': down(1_000_000), 'p-sam': up }} />);
      expect(words('warn')).toEqual([UNSTABLE]);
      expect(words('alert')).toEqual([]);
      pass(59_999);
      // It changed on the way: the time still counts from the first loss.
      rerender(<CallStage {...props} links={{ 'p-maya': down(1_000_000), 'p-sam': down(1_050_000) }} />);
      expect(words('warn')).toEqual([UNSTABLE]);
      pass(1);
      expect(words('warn')).toEqual([]);
      expect(words('alert')[0]).toMatch(/^Connection lost/);
      expect(within(notice('alert')).queryByRole('button')).toBeNull();
      rerender(<CallStage {...props} links={{ 'p-maya': up }} />);
      expect(notices()).toEqual([]);
    });

    it('goes with Dismiss until the next loss, and comes in red all the same', () => {
      const { rerender } = render(<CallStage {...guest} links={{ 'p-maya': down(1_000_000) }} />);
      const dismiss = () => fireEvent.click(within(notice('warn')).getByRole('button', { name: 'Dismiss' }));
      dismiss();
      expect(notices()).toEqual([]);
      pass(60_000);
      expect(words('alert')[0]).toMatch(/^Connection lost/);
      rerender(<CallStage {...guest} links={{ 'p-maya': up }} />);
      rerender(<CallStage {...guest} links={{ 'p-maya': down(1_061_000) }} />);
      expect(words('warn')).toEqual([UNSTABLE]);
    });

    it('is not there for another guest’s connection, for a first connection, or while the page says the host is gone', () => {
      const { rerender } = render(<CallStage {...guest} links={{ 'p-maya': up, 'p-sam': down(1_000_000) }} />);
      expect(notices()).toEqual([]);
      rerender(<CallStage {...guest} links={{ 'p-maya': down(null) }} />);
      expect(notices()).toEqual([]);
      rerender(<CallStage {...guest} links={{ 'p-maya': down(1) }} recordingReason="host-gone" recordingError={HOST_GONE} />);
      pass(60_000);
      expect(words('alert')).toEqual(['The host is no longer connected']);
      expect(words('warn')).toEqual([]);
    });

    const RECORDED = {};
    const screenRow = () => [{ key: 'own:screen:0', track: 'screen' as const, bytes: 5 }];
    const gaveUp = () => [{ key: 'own:camera', track: 'camera' as const, bytes: 5, acked: 1, stopped: true }];
    const putOff = () => [{ ...gaveUp()[0]!, deferred: true }];
    it.each([
      ['recorded, with a safe copy', RECORDED, true, SENT_ON],
      ['recorded, with a safe copy, sent later', { sendLater: true }, true, SENT_LATER],
      ['recorded, with a safe copy, but the sending has stopped for good', { readTrackHealth: gaveUp }, true, SENT_LATER],
      ['recorded, with a safe copy, and offered after the take', { readTrackHealth: putOff }, true, SENT_LATER],
      ['recorded, without one', RECORDED, false, STAYS_IN_TAB],
      ['recorded, without one, sent later', { sendLater: true }, false, STAYS_IN_TAB],
      ['a Present-only device that shares', { companion: true, readTrackHealth: screenRow }, true, SENT_ON],
      ['a Present-only device that shares nothing', { companion: true, readTrackHealth: () => [] }, true, ''],
      ['no take', { phase: 'in-call' as const }, true, ''],
      ['left out of the take', { phase: 'in-call' as const, roomRecording: true, notRecorded: true }, true, ''],
      ['a producer', { role: 'producer' as const, phase: 'in-call' as const, roomRecording: true }, true, ''],
    ])('says of the recording only what is true: %s', (_, props, safeCopy, text) => {
      render(<CallStage {...guest} {...props} safeCopy={safeCopy} links={{ 'p-maya': down(1) }} />);
      pass(60_000);
      expect(words('alert')).toEqual([`Connection lost${text}`]);
    });
    it('is careful when nobody says whether the copy is safe', () => {
      render(<CallStage {...guest} links={{ 'p-maya': down(1) }} />);
      pass(60_000);
      expect(words('alert')).toEqual([`Connection lost${STAYS_IN_TAB}`]);
    });

    it('says at once that the host cannot be reached, and nothing else about them', () => {
      render(<CallStage {...guest} links={{ 'p-maya': down(1_000_000, 'relay'), 'p-sam': up }} />);
      pass(60_000);
      expect(words('alert')).toEqual([expect.stringMatching(/^Can’t connect to Maya Chen.*Keep this tab open\./)]);
      expect(words('warn')).toEqual([]);
    });

    it('says both when the host is lost and somebody else cannot be reached', () => {
      render(<CallStage {...guest} links={{ 'p-maya': down(1_000_000), 'p-sam': down(null, 'relay') }} />);
      expect(words('warn')).toEqual([UNSTABLE]);
      expect(words('alert')).toEqual([expect.stringMatching(/^Can’t connect to Sam Rivera/)]);
    });

    it('tells of the host’s lost connection in red too beside another guest’s that cannot be made', () => {
      render(<CallStage {...guest} links={{ 'p-maya': down(1_000_000), 'p-sam': down(null, 'relay') }} />);
      pass(60_000);
      expect(words('warn')).toEqual([]);
      expect(words('alert')).toEqual([expect.stringMatching(/^Can’t connect to Sam Rivera/), `Connection lost${STAYS_IN_TAB}`]);
    });
  });

  it('says the host is gone as a title and a text, and the title alone where nothing records', async () => {
    const gone = { ...guest, remotePeers: [], recordingReason: 'host-gone' as const };
    const { container, rerender } = render(<CallStage {...gone} recordingError={HOST_GONE_STILL_RECORDING} />);
    expect(within(notice('alert')).getByText('The host is no longer connected')).toBeInTheDocument();
    expect(
      within(notice('alert')).getByText(
        'This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.'
      )
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    rerender(<CallStage {...gone} recordingError={HOST_GONE} />);
    expect(words('alert')).toEqual(['The host is no longer connected']);
  });

  it.each([
    ['amber', { links: { 'p-maya': down(Date.now()) } }],
    ['red', { links: { 'p-maya': down(null, 'relay' as const) } }],
  ])('passes the accessibility check when it is %s', async (_, props) => {
    const { container } = render(<CallStage {...guest} {...props} />);
    expect(notices()).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  describe('on the host’s page', () => {
    const dropped = (name: string, over = {}) => ({ peerId: `gone-${name}`, name, recorded: true, lost: true, ...over });
    const host = { ...baseProps, phase: 'recording' as const, remotePeers: [ana] };

    it.each([
      [['Sam Rivera'], 'Sam Rivera lost connection', 'Sam is picked up automatically if they come back.'],
      [['Sam Rivera', 'Ana Ortiz'], 'Sam and Ana lost connection', 'They are picked up automatically if they come back.'],
      [['Sam Rivera', 'Sam Lee'], 'Sam Rivera and Sam Lee lost connection', 'They are picked up automatically if they come back.'],
      [['Sam Rivera', 'Leo', ''], 'Sam, Leo and a guest lost connection', 'They are picked up automatically if they come back.'],
      [[''], 'A guest lost connection', 'They are picked up automatically if they come back.'],
    ])('names who dropped: %j', (names, title, back) => {
      render(<CallStage {...host} leftInTake={names.map((n) => dropped(n))} />);
      expect(words('alert')).toEqual([`${title}Your recording keeps running. ${back}`]);
      expect(notice('alert').querySelector('bdi')!.textContent).toBe(title.split(/,| and | lost/)[0]);
      expect(within(notice('alert')).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    });

    it('passes the accessibility check', async () => {
      const { container } = render(<CallStage {...host} leftInTake={[dropped('Sam Rivera')]} />);
      expect(await axe(container)).toHaveNoViolations();
    });

    describe('a recording that does not arrive', () => {
      beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
      afterEach(() => void vi.useRealTimers());
      const row = (who: string, peerId: string, over = {}) => ({ key: `g-${peerId}`, track: 'camera' as const, who, peerId, bytes: 9, ...over });
      const samRow = row('Sam Rivera', 'p-sam');
      const inTake = (readTrackHealth: ComponentProps<typeof CallStage>['readTrackHealth'], props = {}) => (
        <>
          <Announcer />
          <CallStage {...host} remotePeers={[ana, sam]} readTrackHealth={readTrackHealth!} {...props} />
        </>
      );

      it('is said after 15 s with the seconds, which nobody hears, and goes when bytes come', async () => {
        let bytes = 9;
        const read = () => [row('Sam Rivera', 'p-sam', { bytes })];
        render(inTake(read));
        const said = spoken('assertive');
        pass(14_000);
        expect(notices('alert')).toEqual([]);
        pass(1_000);
        expect(words('alert')).toEqual(['Sam Rivera’s recording isn’t reaching you (15 s)']);
        pass(1_000);
        const seconds = screen.getByText('(16 s)');
        expect(seconds).toHaveAttribute('aria-hidden', 'true');
        await act(async () => void vi.advanceTimersByTime(3_000));
        expect(said()).toEqual(['Sam Rivera’s recording isn’t reaching you']);
        bytes = 10;
        pass(1_000);
        expect(notices('alert')).toEqual([]);
      });

      it('does not pull the notices back each second', () => {
        const seen = vi.fn();
        HTMLElement.prototype.scrollIntoView = seen;
        const read = () => [samRow];
        try {
          render(inTake(read));
          pass(15_000);
          expect(seen).toHaveBeenCalledTimes(1);
          for (let s = 0; s < 3; s++) pass(1_000);
          expect(seen).toHaveBeenCalledTimes(1);
        } finally {
          Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
        }
      });

      it.each([
        ['a guest who sends later or gave up', [{ ...samRow, stopped: true }]],
        ['a shared screen', [{ ...samRow, track: 'screen' as const }]],
        ['the host’s own camera', [{ key: 'own:camera', track: 'camera' as const, bytes: 9 }]],
        ['somebody who just left', [row('Leo', 'p-leo')]],
      ])('is not said of %s', (_, rows) => {
        const read = () => rows;
        render(inTake(read));
        pass(20_000);
        expect(notices('alert')).toEqual([]);
      });

      it('names the one who is behind for the longest', () => {
        const start = Date.now();
        // Ana’s last bytes came 5 s in.
        const read = () => [row('Ana', 'p-ana', { bytes: Math.min(5_000, Date.now() - start) }), samRow];
        render(inTake(read));
        pass(25_000);
        expect(words('alert')[0]).toMatch(/^Sam Rivera’s/);
      });

      it('asks once, says so for 8 s, and then offers it again', async () => {
        const onAskPeer = vi.fn(() => true);
        const read = () => [samRow];
        render(inTake(read, { onAskPeer }));
        pass(15_000);
        fireEvent.click(screen.getByRole('button', { name: 'Ask Sam to restart' }));
        expect(onAskPeer.mock.calls).toEqual([['p-sam', 'reconnect']]);
        fireEvent.click(screen.getByRole('button', { name: 'Asked Sam' }));
        expect(onAskPeer).toHaveBeenCalledTimes(1);
        pass(7_999);
        expect(screen.getByRole('button', { name: 'Asked Sam' })).toBeInTheDocument();
        pass(1);
        expect(screen.getByRole('button', { name: 'Ask Sam to restart' })).toBeInTheDocument();
      });

      it('writes a name that runs from right to left apart from the words around it, in every notice that has one', () => {
        const DANA = 'דנה';
        /** Every piece of the notices that holds the name, but a button, and whether the name stands by itself there. */
        const apart = () =>
          notices().flatMap((n) => {
            const found: boolean[] = [];
            const walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const { parentElement, textContent } = walker.currentNode;
              if (textContent!.includes(DANA) && !parentElement!.closest('button')) found.push(parentElement!.tagName === 'BDI');
            }
            return found;
          });
        const copy = { id: 'backup_dana_camera_20231114T221320000Z.mp4', kind: 'camera' as const, size: 9, percent: 100, from: DANA };
        const ended = { role: 'guest' as const, hostName: DANA, phase: 'done' as const, lastTakeRecorded: true };
        const read = () => [row(DANA, 'p-dana')];
        const dana = { peerId: 'p-dana', name: DANA, stream: null, role: 'guest' as const };
        const cases: [Partial<ComponentProps<typeof CallStage>>, number][] = [
          [{ ...ended, backupUnsent: true }, 1],
          [{ ...ended, backupUnsent: false, lastTakeBackups: [guestFile({ notArrived: false })] }, 2],
          [{ ...ended, backupTransfers: [{ ...copy, status: 'failed', declined: true }] }, 1],
          [{ ...host, phase: 'done', backupTransfers: [{ ...copy, status: 'saved' }] }, 1],
          [{ ...host, remotePeers: [dana], readTrackHealth: read, onAskPeer: () => false }, 2],
        ];
        for (const [props, names] of cases) {
          const { unmount } = render(<CallStage {...baseProps} {...props} />);
          if (props.readTrackHealth) {
            pass(15_000);
            fireEvent.click(screen.getByRole('button', { name: 'Ask דנה to restart' }));
          }
          expect(apart()).toEqual(Array(names).fill(true));
          unmount();
        }
      });

      it('says for 8 s that the ask did not go out', () => {
        const read = () => [samRow];
        render(inTake(read, { onAskPeer: () => false }));
        pass(15_000);
        fireEvent.click(screen.getByRole('button', { name: 'Ask Sam to restart' }));
        expect(notice('alert')).toHaveTextContent('Could not ask Sam Rivera. Try again.');
        expect(screen.getByRole('button', { name: 'Ask Sam to restart' })).toBeInTheDocument();
        pass(8_000);
        expect(notice('alert')).not.toHaveTextContent('Could not ask');
      });

      it('is not spoken again when those words go, and tells of the next ask that fails', async () => {
        const read = () => [samRow];
        render(inTake(read, { onAskPeer: () => false }));
        const said = spoken('assertive');
        const ask = async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Ask Sam to restart' }));
          await act(async () => void vi.advanceTimersByTime(8_000));
        };
        await act(async () => void vi.advanceTimersByTime(15_000));
        const behind = 'Sam Rivera’s recording isn’t reaching you';
        const failed = `${behind} Could not ask Sam Rivera. Try again.`;
        await ask();
        expect(said()).toEqual([behind, failed]);
        await ask();
        expect(said().map((t) => t.trim())).toEqual([behind, failed, failed]);
      });

      it('is not said, with no ask to offer, once the room closed this tab', () => {
        const read = () => [samRow];
        const closed = 'The connection to the room ended. Press End & save to keep this recording.';
        render(inTake(read, { onAskPeer: () => false, recordingReason: 'disconnected', recordingError: closed }));
        pass(20_000);
        expect(words('alert')).toEqual([expect.stringMatching(/^You were disconnected from the room/)]);
        expect(screen.queryByRole('button', { name: 'Ask Sam to restart' })).toBeNull();
      });
    });

    it('passes the accessibility check with a recording that does not arrive', async () => {
      const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const read = () => [{ key: 'g', track: 'camera' as const, who: 'Sam Rivera', peerId: 'p-sam', bytes: 9 }];
      const { container } = render(<CallStage {...host} remotePeers={[sam]} readTrackHealth={read} onAskPeer={() => true} />);
      now.mockReturnValue(1_015_000);
      pass(1_000);
      vi.useRealTimers();
      now.mockRestore();
      expect(screen.getByRole('button', { name: 'Ask Sam to restart' })).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    });
  });
});

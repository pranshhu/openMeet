import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { WaitingPerson } from '@openmeet/protocol';
import { Announcer } from '@/components/Announcer';
import { CallStage } from '@/components/CallStage';
import { InviteOptions, InvitePopover } from '@/components/Invite';
import { inviteMessage } from '@/lib/calendar-invite';
import type { RoomAccess as Access } from '@/lib/room-access';
import { laterTick, liveRegion, spoken } from './helpers/announce';
import { axe } from './helpers/axe';
import { baseProps, bobPeer, doneProps } from './helpers/call-stage';

/** What the host reads about inviting, and the key in the call's top bar that opens it. */

const wanda: WaitingPerson = { peerId: 'w-1', displayName: 'Wanda', role: 'guest' };
const access = (over: Partial<Access> = {}): Access => ({
  locked: false,
  waitingRoom: false,
  passcode: false,
  waiting: [],
  ...over,
});
const LINK = `${location.origin}/r/xyz-abcd-pqr/`;
const APPEAR = 'They appear here as soon as they join.';

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const inviteKey = () => button('Invite');
const popover = () => screen.queryByRole('dialog', { name: 'Invite guests' });
/** A press as a mouse makes it: the browser moves the focus to what is pressed first. */
const press = (el: HTMLElement) => {
  act(() => el.focus());
  fireEvent.click(el);
};

let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
beforeEach(() => {
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  // The host's own page can have the key that makes somebody the host in its address.
  window.history.pushState({}, '', '/r/xyz-abcd-pqr/?host=secret&producer=1');
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  window.history.pushState({}, '', '/');
});

describe('InviteOptions', () => {
  it.each([
    ['the Room has not said it yet', null, APPEAR],
    ['anyone can join', access(), APPEAR],
    ['guests are asked for', access({ waitingRoom: true }), `${APPEAR} Guests wait until you let them in.`],
    ['the room is locked', access({ locked: true, waitingRoom: true }), 'The room is locked. Nobody new can join.'],
  ])('says who appears while %s', (_when, a, words) => {
    render(<InviteOptions access={a} onAccess={vi.fn()} />);
    expect(screen.getByText(/appear here|Nobody new can/).textContent).toBe(words);
  });

  it('shows the plain address, and copies it, the message and the link, never the page’s own query', async () => {
    render(
      <>
        <InviteOptions access={null} />
        <Announcer />
      </>
    );
    const said = spoken();
    expect(screen.getByText(`${location.host}/r/xyz-abcd-pqr/`)).toHaveClass('font-mono');

    for (const [name, text, done] of [
      ['Copy room link', LINK, 'Link copied'],
      ['Copy invite message', inviteMessage(LINK), 'Message copied'],
      ['Copy link only', LINK, 'Link copied'],
    ] as const) {
      const key = button(name);
      await act(async () => void fireEvent.click(key));
      expect(writeText).toHaveBeenLastCalledWith(text);
      expect(key).toHaveTextContent(done);
      await laterTick();
    }
    // Said once each; the no-break space tells the second "Link copied" from the first.
    expect(said().map((s) => s.trim())).toEqual(['Link copied', 'Message copied', 'Link copied']);
    expect(writeText.mock.calls.flat().join()).not.toMatch(/secret|producer/);
  });

  it('says what to do when the browser refuses a copy', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<InviteOptions access={null} />);
    const key = button('Copy invite message');
    await act(async () => void fireEvent.click(key));
    expect(key).toHaveTextContent('Couldn’t copy');
    expect(screen.getByText('Use the address bar.')).toBeInTheDocument();
  });

  it('lets the words of the message button wrap at large text, also in the popover', () => {
    render(<InviteOptions access={null} />);
    expect(button('Copy invite message').parentElement).toHaveClass(
      '@max-[12rem]:[&_button]:px-2', '@max-[12rem]:[&_button]:whitespace-normal', '@max-[12rem]:[&_svg]:hidden'
    );
  });

  it('has "Who can join" only once the Room has said it, and marks what the Room said', () => {
    const onAccess = vi.fn();
    const { rerender } = render(<InviteOptions access={null} onAccess={onAccess} />);
    expect(screen.queryByText('Who can join')).toBeNull();
    rerender(<InviteOptions access={access()} />);
    expect(screen.queryByText('Who can join')).toBeNull();

    rerender(<InviteOptions access={access()} onAccess={onAccess} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Nobody new' }));
    expect(onAccess.mock.calls).toEqual([[{ locked: true }]]);
    expect(screen.getByRole('radio', { name: 'Anyone with the link' })).toBeChecked();
    rerender(<InviteOptions access={access({ locked: true })} onAccess={onAccess} />);
    expect(screen.getByRole('radio', { name: 'Nobody new' })).toBeChecked();
  });

  it('ends with the other ways to join and how long the room stays', () => {
    const { container } = render(<InviteOptions access={access()} onAccess={vi.fn()} />);
    const rows = [...container.querySelectorAll('summary')].map((s) => s.textContent);
    expect(rows).toEqual(['Who can joinAnyone with the link', 'Advanced', 'More ways to join']);
    expect(button(/^Invite someone to watch/)).toBeInTheDocument();
    expect(button('Copy check link')).toBeInTheDocument();
    expect(container.firstElementChild!.lastElementChild).toHaveTextContent(
      /^This room stays open for 30 days after someone last joined\.$/
    );
  });
});

describe('InvitePopover', () => {
  const page = (a: Access | null = access(), onAccess = vi.fn()) => (
    <>
      <InvitePopover access={a} onAccess={onAccess} />
      <button type="button">Elsewhere</button>
    </>
  );

  it('opens a dialog that is not modal, takes the focus, and leaves nothing for axe to find with its rows open', async () => {
    const { container } = render(page());
    expect(inviteKey()).toHaveAttribute('aria-haspopup', 'dialog');
    expect(inviteKey()).toHaveAttribute('aria-expanded', 'false');
    expect(popover()).toBeNull();

    press(inviteKey());
    expect(inviteKey()).toHaveAttribute('aria-expanded', 'true');
    expect(popover()).toHaveFocus();
    expect(popover()).not.toHaveAttribute('aria-modal');
    expect(inviteKey().compareDocumentPosition(popover()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const row of container.querySelectorAll('details')) row.open = true;
    expect(await axe(container)).toHaveNoViolations();
  });

  it('closes on a second press of its key and on Escape in it or on the key, with the focus on the key', () => {
    render(page());
    press(inviteKey());
    act(() => button('Copy link only').focus());
    fireEvent.click(inviteKey());
    expect(popover()).toBeNull();
    expect(inviteKey()).toHaveFocus();

    press(inviteKey());
    act(() => button('Copy link only').focus());
    fireEvent.keyDown(button('Copy link only'), { key: 'Escape' });
    expect(popover()).toBeNull();
    expect(inviteKey()).toHaveFocus();

    press(inviteKey());
    act(() => inviteKey().focus());
    fireEvent.keyDown(inviteKey(), { key: 'Escape' });
    expect(popover()).toBeNull();
    expect(inviteKey()).toHaveFocus();
  });

  it('leaves other keys, an Escape somewhere else and one that ends a composed word alone', () => {
    render(page());
    press(inviteKey());
    fireEvent.keyDown(popover()!, { key: 'Tab' });
    fireEvent.keyDown(button('Elsewhere'), { key: 'Escape' });
    fireEvent.keyDown(popover()!, { key: 'Escape', isComposing: true });
    // Safari's only sign.
    fireEvent.keyDown(popover()!, { key: 'Escape', keyCode: 229 });
    expect(popover()).toBeInTheDocument();
  });

  it('closes on a press outside and leaves the focus on what was pressed', () => {
    render(page());
    press(inviteKey());
    fireEvent.click(button('Copy link only'));
    expect(popover()).toBeInTheDocument();
    press(button('Elsewhere'));
    expect(popover()).toBeNull();
    expect(button('Elsewhere')).toHaveFocus();
  });

  // The focus would fall on the page, where one letter switches the microphone.
  it('gives its focus to its key when a shortcut presses something outside', () => {
    render(page());
    press(inviteKey());
    act(() => button('Elsewhere').click());
    expect(popover()).toBeNull();
    expect(inviteKey()).toHaveFocus();
  });

  it('stays open when a button leaves it by its own press', () => {
    const onAccess = vi.fn();
    const { rerender } = render(page(access({ waitingRoom: true, waiting: [wanda] }), onAccess));
    press(inviteKey());
    for (const answer of ['Cancel', 'Let in']) {
      press(screen.getByRole('radio', { name: 'Anyone with the link' }));
      press(within(screen.getByRole('group', { name: 'Let everyone in?' })).getByRole('button', { name: answer }));
      expect(screen.queryByRole('group', { name: 'Let everyone in?' })).toBeNull();
      expect(popover()).toBeInTheDocument();
    }
    expect(onAccess.mock.calls).toEqual([[{ locked: false, waitingRoom: false }]]);

    rerender(page(access({ passcode: true }), onAccess));
    press(button('Remove passcode'));
    rerender(page(access(), onAccess));
    expect(screen.queryByRole('button', { name: 'Remove passcode' })).toBeNull();
    expect(popover()).toBeInTheDocument();
  });

  describe('where it hangs', () => {
    let bottom = 56;
    let resized = () => {};
    const bar = document.createElement('div');
    beforeEach(() => {
      bottom = 56;
      bar.getBoundingClientRect = () => ({ bottom }) as DOMRect;
      Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get: () => bar });
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(cb: () => void) {
            resized = cb;
          }
          observe(el: Element) {
            expect(el).toBe(bar);
          }
          disconnect() {
            resized = () => {};
          }
        }
      );
      vi.stubGlobal('innerHeight', 900);
    });
    afterEach(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'offsetParent');
      vi.unstubAllGlobals();
    });

    it('hangs from the left end of the bar, 400 px wide at most, over the stage', () => {
      render(page());
      press(inviteKey());
      expect(popover()).toHaveClass(
        'absolute', 'left-4', 'top-full', 'min-[53.8125rem]:left-14', 'z-[60]',
        'w-[400px]', 'max-w-[calc(100vw-2rem)]', 'overflow-y-auto'
      );
    });

    it('is never higher than the window less the bar, measured again when the bar wraps or the window changes, and at least 160 px', () => {
      render(page());
      press(inviteKey());
      const high = () => popover()!.style.maxHeight;
      expect(high()).toBe('828px');
      bottom = 156;
      resized();
      expect(high()).toBe('728px');
      vi.stubGlobal('innerHeight', 600);
      fireEvent(window, new Event('resize'));
      expect(high()).toBe('428px');
      vi.stubGlobal('innerHeight', 225);
      fireEvent(window, new Event('resize'));
      expect(high()).toBe('160px');
    });
  });
});

describe('the Invite key in the call', () => {
  const host = { ...baseProps, roomAccess: access(), onRoomAccess: vi.fn(), remotePeers: [bobPeer] };
  const bar = () => screen.getByTestId('status-bar');

  it.each(['in-call', 'recording', 'finalizing', 'done'] as const)('is in the bar for a host, phase %s', (phase) => {
    render(<CallStage {...host} {...(phase === 'done' ? doneProps : {})} phase={phase} />);
    expect(bar()).toContainElement(inviteKey());
    // 44 px to touch at every width, and the negative margin keeps the bar as high as it is.
    expect(inviteKey().parentElement).toHaveClass('-my-2', '[&>button]:min-h-11', 'pointer-fine:[&>button]:min-h-8');
  });

  it.each(['guest', 'producer'] as const)('is not there for a %s', (role) => {
    render(<CallStage {...host} role={role} canRecord={false} />);
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
  });

  it('goes with its open popover while a take is counted down, and comes back closed', () => {
    const { rerender } = render(<CallStage {...host} />);
    press(inviteKey());
    rerender(<CallStage {...host} countdownEndsAt={Date.now() + 3000} />);
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
    expect(popover()).toBeNull();
    // On the page itself one letter would switch the microphone.
    expect(screen.getByTestId('stage-main')).toHaveFocus();
    rerender(<CallStage {...host} phase="recording" />);
    expect(inviteKey()).toHaveAttribute('aria-expanded', 'false');
  });

  it('hands what the host chooses to the room, and says a copy once although the bar is a live region', async () => {
    render(
      <>
        <CallStage {...host} />
        <Announcer />
      </>
    );
    const said = spoken();
    press(inviteKey());
    expect(popover()!.closest('[aria-live]')).toHaveAttribute('aria-live', 'off');
    await act(async () => void fireEvent.click(button('Copy invite message')));
    expect(said()).toEqual(['Message copied']);
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
    fireEvent.click(within(popover()!).getByRole('radio', { name: 'Ask me first' }));
    expect(host.onRoomAccess.mock.calls).toEqual([[{ locked: false, waitingRoom: true }]]);
  });

  it('keeps an open panel on Escape in the popover, and the popover on Escape in the panel', () => {
    render(<CallStage {...host} onMutePeer={vi.fn()} />);
    press(button('People'));
    press(inviteKey());
    fireEvent.keyDown(popover()!, { key: 'Escape' });
    expect(popover()).toBeNull();
    const tab = screen.getByRole('tab', { name: 'People' });

    press(inviteKey());
    fireEvent.keyDown(tab, { key: 'Escape' });
    expect(screen.queryByRole('tab')).toBeNull();
    expect(popover()).toBeInTheDocument();
  });

  it('leaves every picture as it is, before, during and after', () => {
    const stream = Object.assign(new EventTarget(), {
      id: 's',
      getTracks: () => [],
      getAudioTracks: () => [],
      getVideoTracks: () => [],
    }) as unknown as MediaStream;
    const { container } = render(
      <CallStage {...host} phase="recording" localStream={stream} remoteStream={stream} remotePeers={[{ ...bobPeer, stream }]} />
    );
    const videos = () => [...container.querySelectorAll('video')];
    const before = videos();
    expect(before.length).toBeGreaterThan(1);
    press(inviteKey());
    expect(videos()).toEqual(before);
    videos().forEach((v, i) => expect(v).toBe(before[i]));
    fireEvent.click(inviteKey());
    videos().forEach((v, i) => expect(v).toBe(before[i]));
    expect(videos()).toHaveLength(before.length);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { WaitingPerson } from '@openmeet/protocol';
import { joinRule, RoomAccess, type AccessChange } from '@/components/RoomAccess';
import type { RoomAccess as Access } from '@/lib/room-access';
import { axe } from './helpers/axe';

/**
 * The host's one row for who may join: the list of three choices, the question before everyone at the
 * door is let in, and the passcode switch. The Room is the test: it answers by drawing with a new `access`.
 */

const wanda: WaitingPerson = { peerId: 'w-1', displayName: 'Wanda', role: 'guest' };
const access = (over: Partial<Access> = {}): Access => ({
  locked: false,
  waitingRoom: false,
  passcode: false,
  waiting: [],
  ...over,
});
const ANYONE = access();
const ASK = access({ waitingRoom: true });
const NOBODY = access({ locked: true });
const WAITED = access({ waitingRoom: true, waiting: [wanda] });

const UNSET = 'Guests are asked for it once you press Set passcode.';

/** Draws the row beside a chat field, and `says` draws it again with the Room's next answer. */
function show(first: Access, title?: string) {
  const onChange = vi.fn<(change: AccessChange) => void>();
  const page = (a: Access) => (
    <div className="theme-dark">
      <RoomAccess access={a} onChange={onChange} title={title} />
      <input aria-label="Chat" />
    </div>
  );
  const { rerender, container } = render(page(first));
  return { onChange, container, says: (a: Access) => rerender(page(a)) };
}

const radio = (name: string) => screen.getByRole('radio', { name });
const marked = () =>
  screen
    .getAllByRole('radio')
    .filter((r) => (r as HTMLInputElement).checked)
    .map((r) => (r.closest('label') as HTMLElement).textContent);
const question = () => screen.queryByRole('group', { name: 'Let everyone in?' });
const button = (name: string) => screen.getByRole('button', { name });
const theSwitch = () => screen.getByRole('switch', { name: 'Ask guests for a passcode' });
const row = (title: string) =>
  [...document.querySelectorAll('details')].find((d) =>
    d.querySelector('summary')!.textContent!.startsWith(title)
  )!;

/** A mouse or an arrow key: the browser moves the focus to the control, then presses it. */
function press(el: HTMLElement) {
  el.focus();
  fireEvent.click(el);
}

describe('joinRule', () => {
  it('reads the lock first, then the waiting room', () => {
    expect(joinRule(ANYONE)).toBe('anyone');
    expect(joinRule(ASK)).toBe('ask');
    expect(joinRule(NOBODY)).toBe('nobody');
    expect(joinRule(access({ locked: true, waitingRoom: true }))).toBe('nobody');
  });
});

describe('the Room access row', () => {
  it('is closed and says the current choice under its title', () => {
    const { says } = show(ANYONE);
    expect(row('Room access').open).toBe(false);
    const summary = row('Room access').querySelector('summary')!;
    expect(summary).toHaveTextContent('Room accessAnyone with the link');
    says(ASK);
    expect(summary).toHaveTextContent('Room accessAsk me first');
    says(NOBODY);
    expect(summary).toHaveTextContent('Room accessNobody new');
  });

  it('takes another title, and then does not say it twice', () => {
    show(ANYONE, 'Who can join');
    expect(screen.getAllByText('Who can join')).toHaveLength(1);
    expect(row('Who can join').querySelector('summary')).toHaveTextContent('Who can join');
    expect(screen.getByRole('radiogroup', { name: 'Who can join' })).toBeInTheDocument();
  });

  it('shows "Who can join" over the list without a title', () => {
    show(ANYONE);
    expect(screen.getByText('Who can join')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Who can join' })).toBeInTheDocument();
  });

  it('keeps two of them on one page apart', () => {
    show(ANYONE);
    show(NOBODY);
    expect(marked()).toHaveLength(2);
    expect(new Set(screen.getAllByRole('radio').map((r) => (r as HTMLInputElement).name)).size).toBe(2);
  });
});

describe('who can join', () => {
  it('describes each choice', () => {
    const { says } = show(ANYONE);
    expect(radio('Anyone with the link')).toHaveAccessibleDescription('Joins straight away.');
    expect(radio('Ask me first')).toHaveAccessibleDescription('Guests wait until you let them in.');
    expect(radio('Nobody new')).toHaveAccessibleDescription(
      'The room is locked. People already here can reconnect.'
    );
    says(access({ passcode: true }));
    expect(radio('Anyone with the link')).toHaveAccessibleDescription('Joins after typing the passcode.');
    says(WAITED);
    expect(radio('Anyone with the link')).toHaveAccessibleDescription(
      'Joins straight away. Everyone waiting comes in now.'
    );
    says({ ...WAITED, passcode: true });
    expect(radio('Anyone with the link')).toHaveAccessibleDescription(
      'Joins after typing the passcode. Everyone waiting comes in now.'
    );
  });

  it.each([
    ['Anyone with the link', NOBODY, 'Nobody new', { locked: false, waitingRoom: false }, ANYONE],
    ['Anyone with the link', ASK, 'Ask me first', { locked: false, waitingRoom: false }, ANYONE],
    ['Ask me first', ANYONE, 'Anyone with the link', { locked: false, waitingRoom: true }, ASK],
    ['Nobody new', ASK, 'Ask me first', { locked: true }, access({ locked: true, waitingRoom: true })],
  ])('%s sends its one message, and the mark waits for the Room', (name, before, was, message, after) => {
    const { onChange, says } = show(before);
    press(radio(name));
    expect(onChange.mock.calls).toEqual([[message]]);
    expect(question()).toBeNull();
    expect(marked()).toEqual([expect.stringMatching(was)]);
    says(after);
    expect(marked()).toEqual([expect.stringMatching(name)]);
    expect(radio(name)).toHaveFocus();
  });

  it('gives the focus to the mark the Room moved, but only out of the list', () => {
    const { says } = show(ANYONE);
    press(radio('Ask me first'));
    says(NOBODY);
    expect(radio('Nobody new')).toHaveFocus();
    screen.getByLabelText('Chat').focus();
    says(ANYONE);
    expect(screen.getByLabelText('Chat')).toHaveFocus();
  });
});

describe('the question before everyone at the door is let in', () => {
  it.each([
    ['Ask me first', WAITED],
    ['Nobody new', { ...WAITED, locked: true }],
  ])('is asked from "%s", sends nothing and focuses Cancel', (was, before) => {
    const { onChange } = show(before);
    press(radio('Anyone with the link'));
    expect(onChange).not.toHaveBeenCalled();
    expect(within(question()!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Let in', 'Cancel']);
    expect(button('Cancel')).toHaveFocus();
    expect(marked()).toEqual([expect.stringMatching(was)]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();

    // A second press on the same choice asks the same again.
    press(radio('Anyone with the link'));
    expect(onChange).not.toHaveBeenCalled();
    expect(button('Cancel')).toHaveFocus();
  });

  it('Let in sends the message once, and the focus goes to the mark and moves with it', () => {
    const { onChange, says } = show(WAITED);
    press(radio('Anyone with the link'));
    press(button('Let in'));
    expect(onChange.mock.calls).toEqual([[{ locked: false, waitingRoom: false }]]);
    expect(question()).toBeNull();
    expect(radio('Ask me first')).toHaveFocus();
    says(ANYONE);
    expect(radio('Anyone with the link')).toHaveFocus();
  });

  it('Cancel sends nothing and gives the focus to the mark', () => {
    const { onChange } = show(WAITED);
    press(radio('Anyone with the link'));
    press(button('Cancel'));
    expect(onChange).not.toHaveBeenCalled();
    expect(question()).toBeNull();
    expect(radio('Ask me first')).toHaveFocus();
  });

  it('goes when nobody waits any more, and stays gone', () => {
    const { onChange, says } = show(WAITED);
    press(radio('Anyone with the link'));
    says(ASK);
    expect(question()).toBeNull();
    expect(radio('Ask me first')).toHaveFocus();
    says(WAITED);
    expect(question()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('leaves the focus alone when it goes while the host types in chat', () => {
    const { says } = show(WAITED);
    press(radio('Anyone with the link'));
    screen.getByLabelText('Chat').focus();
    says(ASK);
    expect(question()).toBeNull();
    expect(screen.getByLabelText('Chat')).toHaveFocus();
  });

  it('is closed by another choice, which sends its own message', () => {
    const { onChange } = show(WAITED);
    press(radio('Anyone with the link'));
    press(radio('Nobody new'));
    expect(onChange.mock.calls).toEqual([[{ locked: true }]]);
    expect(question()).toBeNull();
    expect(radio('Nobody new')).toHaveFocus();
  });
});

describe('the passcode switch', () => {
  it('is in a closed Advanced row, which says when a passcode is on', () => {
    const { says } = show(ANYONE);
    expect(row('Advanced').open).toBe(false);
    expect(row('Advanced').querySelector('summary')!.textContent).toBe('Advanced');
    expect(theSwitch()).not.toBeChecked();
    expect(screen.queryByLabelText('Passcode')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set passcode' })).toBeNull();
    says(access({ passcode: true }));
    expect(row('Advanced').querySelector('summary')).toHaveTextContent('AdvancedPasscode on');
    expect(theSwitch()).toBeChecked();
  });

  it('says that nobody is asked yet while it is on and no passcode is set', () => {
    const { onChange } = show(ANYONE);
    press(theSwitch());
    expect(theSwitch()).toBeChecked();
    expect(theSwitch()).toHaveAccessibleDescription(UNSET);
    fireEvent.change(screen.getByLabelText('Passcode'), { target: { value: 'tuesday7' } });
    expect(theSwitch()).toHaveAccessibleDescription(UNSET);
    expect(row('Advanced').querySelector('summary')!.textContent).toBe('Advanced');

    press(theSwitch());
    expect(theSwitch()).not.toBeChecked();
    expect(screen.queryByText(UNSET)).toBeNull();
    expect(screen.queryByLabelText('Passcode')).toBeNull();
    press(theSwitch());
    expect(screen.getByLabelText('Passcode')).toHaveValue('');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows what is typed until Hide', () => {
    show(ANYONE);
    press(theSwitch());
    expect(screen.getByLabelText('Passcode')).toHaveAttribute('type', 'text');
    press(button('Hide passcode'));
    expect(screen.getByLabelText('Passcode')).toHaveAttribute('type', 'password');
    expect(button('Show passcode')).toHaveTextContent('Show');
  });

  it('sends what was typed on Enter as on the button, not under six characters and not while a word is composed', () => {
    const { onChange } = show(ANYONE);
    press(theSwitch());
    const field = screen.getByLabelText('Passcode');
    fireEvent.change(field, { target: { value: 'abcde' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.change(field, { target: { value: ' abc 7 ' } });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(field, { key: 'a' });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange.mock.calls).toEqual([[{ passcode: ' abc 7 ' }]]);
  });

  it.each([
    ['Set passcode', () => button('Set passcode')],
    ['the field', () => screen.getByLabelText('Passcode')],
  ])('gets the focus when %s goes, and is off once the passcode is removed', (_, from) => {
    const { says } = show(ANYONE);
    press(theSwitch());
    fireEvent.change(screen.getByLabelText('Passcode'), { target: { value: 'tuesday7' } });
    from().focus();
    says(access({ passcode: true }));
    expect(theSwitch()).toHaveFocus();
    expect(theSwitch()).toBeChecked();
    expect(theSwitch()).not.toHaveAccessibleDescription();

    button('Remove passcode').focus();
    says(ANYONE);
    expect(theSwitch()).toHaveFocus();
    expect(theSwitch()).not.toBeChecked();
    press(theSwitch());
    expect(screen.getByLabelText('Passcode')).toHaveValue('');
  });

  it('leaves the focus alone when the passcode is set while the host types in chat', () => {
    const { says } = show(ANYONE);
    press(theSwitch());
    screen.getByLabelText('Chat').focus();
    says(access({ passcode: true }));
    expect(screen.getByLabelText('Chat')).toHaveFocus();
  });

  it('turned off while a passcode is set asks the Room to remove it, and stays on until it did', () => {
    const { onChange, says } = show(access({ passcode: true }));
    press(theSwitch());
    expect(onChange.mock.calls).toEqual([[{ passcode: null }]]);
    expect(theSwitch()).toBeChecked();
    says(ANYONE);
    expect(theSwitch()).not.toBeChecked();
  });
});

describe('Room access, open, has no axe violations', () => {
  it.each([
    ['with the question', WAITED, () => press(radio('Anyone with the link'))],
    ['with the switch on and nothing typed', ANYONE, () => press(theSwitch())],
    ['with a passcode set', access({ passcode: true }), () => {}],
  ])('%s', async (_, first, act) => {
    const { container } = show(first);
    for (const d of container.querySelectorAll('details')) d.open = true;
    act();
    expect(await axe(container)).toHaveNoViolations();
  });
});

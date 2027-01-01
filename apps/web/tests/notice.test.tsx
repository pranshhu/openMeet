import { useLayoutEffect, type ComponentProps, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { Icon } from '@/components/Icon';
import { Notice, type NoticeAction, type NoticeKind } from '@/components/ui/Notice';
import { NoticeTray } from '@/components/ui/NoticeTray';
import { laterTick, liveRegion, onScreen, spoken } from './helpers/announce';
import { axe } from './helpers/axe';

const page = (children: ReactNode) => (
  <>
    <Announcer />
    {children}
  </>
);
const notice = (props: Partial<ComponentProps<typeof Notice>> = {}) => page(<Notice kind="toast" title="Saved" {...props} />);
const action = (label: string, over: Partial<NoticeAction> = {}): NoticeAction => ({ label, onClick: vi.fn(), ...over });
const boxOf = (text: string) => screen.getByText(text, onScreen).closest('[data-kind]')!;

describe('an action with an address', () => {
  it('is a link to the file, as large on a phone as a button, and still runs its press', async () => {
    const onClick = vi.fn();
    const { container } = render(
      notice({ kind: 'alert', actions: [action('Download', { href: 'blob:x', download: 'copy.mp4', onClick }), action('Dismiss')] })
    );
    const link = screen.getByRole('link', { name: 'Download' });
    expect([link.getAttribute('href'), link.getAttribute('download')]).toEqual(['blob:x', 'copy.mp4']);
    expect(boxOf('Saved')).toHaveClass('max-sm:[&_a]:min-h-11');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(link);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('Notice speaks', () => {
  it('its title and text once when it appears, not on a re-render, and again when the words change', async () => {
    const { rerender } = render(page(null));
    const said = spoken();
    rerender(notice({ text: 'One file.' }));
    rerender(notice({ text: 'One file.' }));
    expect(said()).toEqual(['Saved One file.']);

    await laterTick();
    rerender(notice({ text: 'Two files.' }));
    expect(said()).toEqual(['Saved One file.', 'Saved Two files.']);
    expect(boxOf('Saved')).not.toHaveAttribute('role');
    expect(boxOf('Saved')).not.toHaveAttribute('aria-live');
  });

  it('nothing when only the beginning of its last words is left, and all of them when they are back', async () => {
    const { rerender } = render(notice({ title: 'Sam is behind', text: 'Try again.' }));
    const said = spoken();
    await laterTick();
    rerender(notice({ title: 'Sam is behind' }));
    expect(said()).toEqual([]);
    rerender(notice({ title: 'Sam is behind', text: 'Try again.' }));
    expect(said()).toEqual(['Sam is behind Try again.\u00a0']);
    await laterTick();
    // Another word, not the beginning of the same ones.
    rerender(notice({ title: 'Sam is' }));
    rerender(notice({ title: 'Samantha' }));
    await laterTick();
    rerender(notice({ title: 'Sam' }));
    expect(said().slice(1)).toEqual(['Samantha', 'Sam']);
  });

  it('nothing on a percentage tick', () => {
    const at = (pct: number) =>
      notice({
        title: (
          <>
            Sending <span aria-hidden="true">{pct}%</span> to Maya
          </>
        ),
      });
    const { rerender } = render(page(null));
    const said = spoken();
    rerender(at(40));
    rerender(at(41));
    expect(said()).toEqual(['Sending to Maya']);
    expect(screen.getByText('41%')).toBeInTheDocument();
  });

  it('nothing with speak={false} or hidden, and hides a hidden one from a screen reader', () => {
    render(
      page(
        <>
          <Notice kind="alert" title="Knock" speak={false} />
          <Notice kind="toast" title="Saving" hidden />
        </>
      )
    );
    expect(liveRegion()).toBeEmptyDOMElement();
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
    expect(boxOf('Saving')).toHaveAttribute('aria-hidden', 'true');
    expect(boxOf('Knock')).not.toHaveAttribute('aria-hidden');
  });

  it.each<[NoticeKind, 'polite' | 'assertive']>([
    ['alert', 'assertive'],
    ['warn', 'polite'],
    ['toast', 'polite'],
    ['knock', 'polite'],
    ['offer', 'polite'],
  ])('a %s: %s unless it is told otherwise', (kind, politeness) => {
    const other = politeness === 'polite' ? 'assertive' : 'polite';
    const { unmount } = render(notice({ kind }));
    expect(liveRegion(politeness).textContent).toBe('Saved');
    expect(liveRegion(other)).toBeEmptyDOMElement();
    unmount();

    render(notice({ kind, speak: other }));
    expect(liveRegion(other).textContent).toBe('Saved');
    expect(liveRegion(politeness)).toBeEmptyDOMElement();
  });

  it.each<[NoticeKind, 'polite' | 'assertive']>([
    ['offer', 'polite'],
    ['alert', 'assertive'],
  ])('both of two that appear in one update: %s, %s', (kind, politeness) => {
    render(
      page(
        <>
          <Notice kind={kind} title="A backup." />
          <Notice kind={kind} title="A file." />
        </>
      )
    );
    expect(liveRegion(politeness).textContent).toBe('A backup. A file.');
  });
});

describe('Notice draws', () => {
  it('a Dismiss button only where nothing else sends it away', () => {
    const dismiss = () => screen.queryByRole('button', { name: 'Dismiss' });
    const onDismiss = vi.fn();
    const { rerender } = render(notice({ kind: 'warn', onDismiss }));
    fireEvent.click(dismiss()!);
    expect(onDismiss).toHaveBeenCalledTimes(1);

    rerender(notice({ onDismiss, actions: [action('Stop')] }));
    expect(dismiss()).not.toBeNull();

    rerender(notice({ kind: 'warn' }));
    expect(dismiss()).toBeNull();
    rerender(notice({ kind: 'alert', onDismiss }));
    expect(dismiss()).toBeNull();
    rerender(notice({ kind: 'warn', onDismiss, actions: [action('Choose'), action('Not now')] }));
    expect(dismiss()).toBeNull();
    rerender(notice({ onDismiss, fadeMs: 8000 }));
    expect(dismiss()).toBeNull();
  });

  it('its actions by their label, or by a longer name, and a disabled one that answers no press', () => {
    const letIn = action('Let in', { name: 'Let in Wanda' });
    const refuse = action('Refuse', { disabled: true });
    render(notice({ kind: 'knock', actions: [letIn, refuse] }));
    const first = screen.getByRole('button', { name: 'Let in Wanda' });
    expect(first).toHaveTextContent(/^Let in$/);
    fireEvent.click(first);
    expect(letIn.onClick).toHaveBeenCalledTimes(1);

    const second = screen.getByRole('button', { name: 'Refuse' });
    expect(second).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(second);
    expect(refuse.onClick).not.toHaveBeenCalled();
  });

  it('an avatar in place of the icon', () => {
    const { rerender } = render(notice({ kind: 'warn' }));
    expect(boxOf('Saved').querySelector('svg')).not.toBeNull();
    rerender(notice({ kind: 'knock', avatar: 'Ana Ortiz' }));
    expect(boxOf('Saved')).toHaveTextContent(/^AOSaved$/);
    expect(boxOf('Saved').querySelector('svg')).toBeNull();
  });

  it('a spinner in place of the icon while something waits, still for a person who wants less motion', async () => {
    const { container } = render(notice({ waiting: true }));
    const drawn = boxOf('Saved').querySelectorAll('[aria-hidden="true"]');
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toHaveClass('animate-spin', 'motion-reduce:animate-none');
    expect(boxOf('Saved').querySelector('svg')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('a knock with the first action filled and the second plain', () => {
    render(notice({ kind: 'knock', actions: [action('Let in'), action('Refuse')] }));
    expect(screen.getByRole('button', { name: 'Let in' })).toHaveClass('bg-primary');
    expect(screen.getByRole('button', { name: 'Refuse' })).toHaveClass('bg-transparent');
  });

  it('never wider than its place, whatever the text size', () => {
    render(notice());
    expect(boxOf('Saved')).toHaveClass('min-w-[min(100%,17.5rem)]');
  });

  it('a check for something that worked, and no icon on another toast', () => {
    const { container } = render(<Icon name="check_circle" />);
    const check = container.querySelector('path')!.getAttribute('d');
    const { rerender } = render(notice({ tone: 'ok' }));
    expect(boxOf('Saved').querySelector('svg path')).toHaveAttribute('d', check);
    rerender(notice());
    expect(boxOf('Saved').querySelector('svg')).toBeNull();
  });

  it('busy, and part of the device menus, for the code that reads those', () => {
    const { rerender } = render(notice({ busy: true, pickerContainer: true }));
    expect(boxOf('Saved')).toHaveAttribute('aria-busy', 'true');
    expect(boxOf('Saved')).toHaveAttribute('data-picker-container');
    rerender(notice());
    expect(boxOf('Saved')).not.toHaveAttribute('aria-busy');
    expect(boxOf('Saved')).not.toHaveAttribute('data-picker-container');
  });

  it('its buttons 44 px high and wide on a phone, the × too', () => {
    const { container } = render(<Notice kind="warn" title="A warning." actions={[{ label: 'Do it', onClick: () => {} }]} onDismiss={() => {}} />);
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(container.firstElementChild).toHaveClass('max-sm:[&_button]:min-h-11', 'max-sm:[&_button]:min-w-11');
  });

  // jsdom lays nothing out. The row of the × does not wrap; what is in the box beside it does.
  it.each(['warn', 'toast'] as const)('the × of a %s at the end of the first line, and the other button below the words where it must', (kind) => {
    render(notice({ kind, tone: 'ok', actions: [action('Unmute')], onDismiss: vi.fn() }));
    const close = screen.getByRole('button', { name: 'Dismiss' });
    const row = boxOf('Saved');
    expect(close.parentElement).toBe(row);
    expect(row).not.toHaveClass('flex-wrap');
    // In px: with text at 200 % a × of 88 px would leave the words too little of a phone.
    expect(row).toHaveClass('flex', '[&>button]:self-start', '[&>button]:min-w-[44px]!');
    const rest = close.previousElementSibling!;
    expect(rest).toHaveClass('flex', 'flex-1', 'min-w-0', 'flex-wrap');
    expect(rest).toContainElement(screen.getByRole('button', { name: 'Unmute' }));
    expect(rest).toContainElement(screen.getByText('Saved', onScreen));
    expect(row.lastElementChild).toBe(close);
  });

  it('long words in a block of their own that scrolls, so its buttons stay in view', () => {
    render(notice({ kind: 'warn', actions: [action('Do it')], onDismiss: vi.fn() }));
    const words = screen.getByText('Saved', onScreen).parentElement!;
    expect(words).toHaveClass('max-h-48', 'overflow-y-auto');
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(words).not.toContainElement(button);
  });

  it('takes at most two actions', () => {
    const three = [action('One'), action('Two'), action('Three')] as const;
    // @ts-expect-error a third action is refused by the type
    const refused = <Notice kind="warn" title="Too many" actions={three} />;
    expect(refused).toBeTruthy();
  });

  it('passes axe in every kind', async () => {
    const { container } = render(
      page(
        <NoticeTray covered={false}>
          <Notice kind="alert" title="Not saved" text="Send it again." actions={[action('Dismiss')]} />
          <Notice kind="knock" title="Ana Ortiz wants to join" avatar="Ana Ortiz" actions={[action('Let in'), action('Refuse')]} />
          <Notice kind="offer" title="A file" actions={[action('Save to folder'), action('Not now')]} />
          <Notice kind="warn" title="Stopped" onDismiss={vi.fn()} />
          <Notice kind="toast" tone="ok" title="Saved" onDismiss={vi.fn()} />
        </NoticeTray>
      )
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Notice fades', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it('after fadeMs, whatever is drawn again meanwhile', () => {
    const onDismiss = vi.fn();
    const { rerender } = render(notice({ fadeMs: 8000, onDismiss }));
    wait(5000);
    rerender(notice({ fadeMs: 8000, onDismiss: () => onDismiss() }));
    wait(2999);
    expect(onDismiss).not.toHaveBeenCalled();
    wait(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('not while it is hovered', () => {
    const onDismiss = vi.fn();
    render(notice({ fadeMs: 8000, onDismiss }));
    fireEvent.pointerEnter(boxOf('Saved'));
    wait(60_000);
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.pointerLeave(boxOf('Saved'));
    wait(8000);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('not while something in it holds the focus', () => {
    const onDismiss = vi.fn();
    render(notice({ fadeMs: 8000, onDismiss, actions: [action('Undo')] }));
    const undo = screen.getByRole('button', { name: 'Undo' });
    act(() => undo.focus());
    wait(60_000);
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => undo.blur());
    wait(8000);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('never without fadeMs', () => {
    const onDismiss = vi.fn();
    render(notice({ onDismiss }));
    wait(60_000);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe('NoticeTray', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lets a press through to the stage, except on a notice', () => {
    render(
      <NoticeTray covered={false}>
        <Notice kind="toast" title="Saved" />
      </NoticeTray>
    );
    expect(screen.getByTestId('notice-tray')).toHaveClass('pointer-events-none');
    expect(boxOf('Saved')).toHaveClass('pointer-events-auto');
  });

  it('scrolls its notices, except the last one, which nothing clips', () => {
    render(
      <NoticeTray covered={false} last={<Notice kind="toast" title="Started" />}>
        <Notice kind="toast" title="Saved" />
      </NoticeTray>
    );
    const tray = screen.getByTestId('notice-tray');
    const outer = tray.parentElement!;
    expect(tray).toHaveClass('overflow-y-auto', 'overscroll-contain', 'pointer-events-none');
    // Without it the hidden word in Dismiss leaves the box and makes the page scroll.
    expect(tray).toHaveClass('relative');
    expect(tray.className).not.toMatch(/\bz-/);
    expect(outer.className).not.toMatch(/\b(overflow|z)-/);
    expect(tray).toContainElement(screen.getByText('Saved', onScreen));
    expect(tray).not.toContainElement(screen.getByText('Started', onScreen));
    expect(outer).toContainElement(screen.getByText('Started', onScreen));
  });

  // jsdom lays nothing out, so the sizes are stubbed.
  it('stays as high as its red alerts need, over the bar but not over what covers a phone', () => {
    let height = 86;
    const watched = new Map<Element, () => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private changed: () => void) {}
        observe(el: Element) {
          watched.set(el, this.changed);
        }
        disconnect() {
          for (const [el, changed] of watched) if (changed === this.changed) watched.delete(el);
        }
      }
    );
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(16);
    // The box's own 15 px are a sideways scrollbar: jsdom's clientHeight is 0.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.kind === 'alert' ? height : 15;
    });
    const tray = (alert: boolean, covered = false) => (
      <NoticeTray covered={covered}>
        <Notice kind="toast" title="Saved" />
        {alert && <Notice kind="alert" title="Disk full" />}
      </NoticeTray>
    );
    const { rerender } = render(tray(false));
    const box = screen.getByTestId('notice-tray');
    // On what the tray sits in: what lies on the stage starts under the alerts too.
    const room = () => box.parentElement!.parentElement!.style.getPropertyValue('--alerts');
    expect(room()).toBe('0px');
    expect(box).toHaveClass('min-h-[min(var(--alerts),15rem)]');
    rerender(tray(true));
    expect(room()).toBe('117px');
    height = 126;
    watched.get(boxOf('Disk full'))!();
    expect(room()).toBe('157px');
    rerender(tray(false));
    expect(room()).toBe('0px');
    expect(watched.size).toBe(0);
    rerender(tray(true, true));
    expect(box).toHaveClass('min-h-0', 'sm:min-h-[min(var(--alerts),15rem)]');
    expect(box).not.toHaveClass('min-h-[min(var(--alerts),15rem)]');
  });

  it('bears a change of size that is heard between its end and the end of its watch', () => {
    let changed = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(heard: () => void) {
          changed = heard;
        }
        observe() {}
        disconnect() {}
      }
    );
    const errors: unknown[] = [];
    // It goes with the tray: the elements are gone by then, and the tray's own effect is not cleaned up yet.
    const Goes = () => {
      useLayoutEffect(
        () => () => {
          try {
            changed();
          } catch (e) {
            errors.push(e);
          }
        },
        []
      );
      return null;
    };
    const tray = (
      <NoticeTray covered={false}>
        <Notice kind="alert" title="Disk full" />
        <Goes />
      </NoticeTray>
    );
    const { rerender } = render(<main>{tray}</main>);
    rerender(<main />);
    expect(errors).toEqual([]);
  });

  it('brings a red alert that comes into view, and moves for nothing else', () => {
    const shown: (string | null)[] = [];
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, how) {
      expect(how).toEqual({ block: 'nearest' });
      shown.push(this.querySelector('.font-semibold')!.textContent);
    };
    const tray = (alerts: string[], toast = true) => (
      <NoticeTray covered={false}>
        {alerts.map((title, i) => (
          <Notice key={i} kind="alert" title={title} />
        ))}
        <Notice kind="warn" title="Quiet" actions={[action('Fix')]} />
        {toast && <Notice kind="toast" title="Saved" />}
      </NoticeTray>
    );
    try {
      const { rerender } = render(tray([]));
      act(() => screen.getByRole('button', { name: 'Fix' }).focus());
      expect(shown).toEqual([]);
      rerender(tray(['Disk full']));
      rerender(tray(['Disk full']));
      expect(shown).toEqual(['Disk full']);
      rerender(tray(['Disk full', 'Camera lost']));
      expect(shown).toEqual(['Disk full', 'Camera lost']);
      // The same box with other words is another alert.
      rerender(tray(['Disk full', 'Microphone lost']));
      expect(shown).toEqual(['Disk full', 'Camera lost', 'Microphone lost']);
      rerender(tray(['Disk full', 'Microphone lost'], false));
      rerender(tray(['Disk full'], false));
      expect(shown).toHaveLength(3);
      expect(screen.getByRole('button', { name: 'Fix' })).toHaveFocus();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('ends at the top edge of a phone’s sheet, which stands on the keyboard', () => {
    vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { height: window.innerHeight - 300, scale: 1 }));
    const tray = (sheet: boolean) => (
      <NoticeTray covered={sheet} chatSheet={sheet}>
        <Notice kind="toast" title="Saved" />
      </NoticeTray>
    );
    const { rerender } = render(tray(true));
    const outer = () => screen.getByTestId('notice-tray').parentElement!;
    expect(outer().style.getPropertyValue('--kb')).toBe('300px');
    expect(outer()).toHaveClass('bottom-[min((100dvh+var(--kb,0px))/2,100%)]');
    expect(outer()).toHaveClass('[@media(max-height:20rem)]:bottom-[100dvh]');
    expect(outer()).not.toHaveClass('bottom-[var(--dock,0px)]');
    rerender(tray(false));
    // Above the teleprompter's text, when that is at the bottom.
    expect(outer()).toHaveClass('bottom-[var(--dock,0px)]');
    expect(outer()).not.toHaveClass('bottom-[min((100dvh+var(--kb,0px))/2,100%)]');
  });

  // jsdom lays nothing out, so the order is read from the classes. By px: what a phone's sheet goes by is in px too.
  it('puts a warning above the bar on a phone, with the toasts, and leaves it at the top over a sheet', () => {
    const tray = (covered: boolean, chatSheet: boolean) => (
      <NoticeTray covered={covered} chatSheet={chatSheet}>
        <Notice kind="warn" title="Muted" />
      </NoticeTray>
    );
    const { rerender } = render(tray(false, false));
    const box = screen.getByTestId('notice-tray');
    const DOCKED = 'max-[640px]:*:data-[kind=warn]:order-5';
    const always = ['alert]:order-1', 'knock]:order-2', 'offer]:order-2', 'warn]:order-3', 'toast]:order-5'].map((c) => `*:data-[kind=${c}`);
    expect(box).toHaveClass(DOCKED, ...always);
    expect(box.querySelector(':scope > :not([data-kind])')).toHaveClass('order-4');
    for (const [covered, sheet] of [[true, true], [false, true], [true, false]] as const) {
      rerender(tray(covered, sheet));
      expect(box).not.toHaveClass(DOCKED);
      expect(box).toHaveClass(...always);
    }
  });

  // jsdom lays nothing out: the room between the warnings and the toasts is what puts the toasts above the bar.
  it('puts the toasts at the top on a phone while the bar is covered', () => {
    const { rerender } = render(
      <NoticeTray covered={false}>
        <Notice kind="toast" title="Saved" />
      </NoticeTray>
    );
    const room = () => screen.getByTestId('notice-tray').querySelector(':scope > :not([data-kind])')!;
    expect(room()).not.toHaveClass('hidden');
    rerender(
      <NoticeTray covered>
        <Notice kind="toast" title="Saved" />
      </NoticeTray>
    );
    expect(room()).toHaveClass('hidden', 'sm:block');
  });
});

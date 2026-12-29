'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Role } from '@openmeet/protocol';
import { setSingleKeys, singleKeysOn, useSingleKeys } from '@/hooks/use-single-keys';
import { Icon } from '@/components/Icon';
import { Dialog, modalOpen } from '@/components/ui/Dialog';
import { Kbd } from '@/components/ui/Kbd';
import { Switch } from '@/components/ui/Switch';

/** What a letter does where no button on screen carries it. */
export type ShortcutActions = Partial<Record<string, () => void>>;

type Row = [keys: ReactNode, does: string];
const ARROWS = (
  <>
    <Kbd label="Left arrow">
      <Icon name="arrow_back" size={16} />
    </Kbd>
    <Kbd label="Right arrow">
      <Icon name="arrow_forward" size={16} />
    </Kbd>
  </>
);
const IN_THE_CALL: Row[] = [
  ['A', 'Microphone on or off'],
  ['V', 'Camera on or off'],
  ['C', 'Chat'],
  ['T', 'Teleprompter'],
];
const LAST: Row[] = [
  [ARROWS, 'Previous or next slide'],
  ['?', 'This list'],
];
const MARKERS: Row[] = [
  ['M', 'Mark this moment, while recording'],
  ['N', 'Mark with a note, while recording'],
];
const FOR_THE_HOST: Row[] = [
  ['Alt+R', 'Record'],
  ['Alt+S', 'End & save'],
  ['M', 'Marker'],
  ['N', 'Marker with a note'],
];

function Column({ title, rows, children }: { title: string; rows: Row[]; children?: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <h2 className="pb-1 text-xs/4 font-semibold text-fg-3">{title}</h2>
      <dl>
        {rows.map(([keys, does]) => (
          <div key={does} className="flex min-h-10 items-center gap-3 text-sm/5 text-fg">
            <dt className="flex w-18 shrink-0 items-center gap-1">
              {typeof keys === 'string' ? <Kbd>{keys}</Kbd> : keys}
            </dt>
            <dd className="min-w-0">{does}</dd>
          </div>
        ))}
      </dl>
      {children && <div className="pt-2 text-sm/5 text-fg-2">{children}</div>}
    </section>
  );
}

/**
 * The call's keyboard shortcuts, and the list of them.
 *
 * A key presses the button that carries it in `aria-keyshortcuts`, so a button
 * that is disabled or not on screen cannot be reached from the keyboard either,
 * whatever the reason it is off. A letter whose control is inside a menu has no
 * such button: its caller gives it in `actions`, and it works while the toolbar
 * shows.
 *
 * Given `open`, the caller opens the list and no button is drawn here.
 */
export function Shortcuts({
  role,
  recording,
  open: asked,
  onOpenChange,
  actions,
}: {
  role: Role | null;
  recording: boolean;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  actions?: ShortcutActions | undefined;
}): ReactNode {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = asked ?? ownOpen;
  const setOpen = (next: boolean) => (asked === undefined ? setOwnOpen(next) : onOpenChange?.(next));
  // The key listener is added once and reads these as the key arrives.
  const latest = useRef({ setOpen, actions });
  latest.current = { setOpen, actions };
  const singleKeys = useSingleKeys();
  const list = useRef<HTMLDivElement>(null);

  const toggle = () => {
    const own = list.current?.closest('dialog');
    if (own) own.close();
    else if (!modalOpen()) latest.current.setOpen(true);
  };

  // A modal makes the page inert, so the line that says recording started would be neither seen nor spoken.
  useEffect(() => {
    if (recording) list.current?.closest('dialog')?.close();
  }, [recording]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A held key would switch over and over, and a Ctrl or Cmd chord is the browser's.
      if (e.repeat || e.ctrlKey || e.metaKey) return;
      // Typing is never a shortcut; the list's own switch is an input, but nobody types in it.
      const el = e.target as Element | null;
      if (el?.closest?.('input, textarea, select, [contenteditable]') && !list.current?.contains(el)) return;
      // Speech input types letters, so a person who dictates turns the single
      // keys off. Asked as the key arrives: this listener is added once. A
      // chord with Alt is not a single key and stays.
      if (!e.altKey && !singleKeysOn()) return;
      if (e.key === '?' && !e.altKey) {
        toggle();
        return;
      }
      if (modalOpen()) return;
      if (e.shiftKey) return;
      // With Alt held a Mac types a symbol in place of the letter, so a chord is
      // read from the key code: the letter this keyboard has on that key, or the
      // key's place on a keyboard without Latin letters. `code` is the place
      // alone, and Colemak has R where QWERTY has S: the key that starts a take
      // would end one. Not upper-cased: the key codes of the function keys and
      // the number pad are lower-case letters, F4 being "s".
      const letter = e.altKey ? String.fromCharCode(e.keyCode) : e.key.toUpperCase();
      // One Latin letter: it goes into a selector.
      if (!/^[A-Z]$/.test(letter)) return;
      const button = document.querySelector<HTMLElement>(
        `button[aria-keyshortcuts="${e.altKey ? 'Alt+' : ''}${letter}"]`
      );
      // A narrow window hides the control bar while chat or the summary covers
      // the stage; a button nobody can see is not pressed.
      const shown = (el: Element | null) => el?.checkVisibility?.() !== false;
      const press =
        button && shown(button)
          ? () => button.click()
          : !e.altKey && shown(document.querySelector('[role="toolbar"]'))
            ? latest.current.actions?.[letter]
            : undefined;
      if (!press) return;
      // Chat focuses its field as it opens, and the letter would be typed into it.
      e.preventDefault();
      press();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const host = role === 'host';
  return (
    <>
      {/* Not below sm: a phone has no keyboard, and its top bar has no room. */}
      {asked === undefined && (
        <div className="-my-2 ml-auto hidden shrink-0 sm:block">
          <button
            type="button"
            onClick={toggle}
            aria-label="Keyboard shortcuts"
            title={singleKeys ? 'Keyboard shortcuts (?)' : 'Keyboard shortcuts'}
            aria-expanded={open}
            className="flex h-11 w-11 items-center justify-center rounded-full text-base font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8]"
          >
            ?
          </button>
        </div>
      )}
      {/* Outside the wrapper above: a modal under display: none would be open, inert and unseen. */}
      {open && (
        <Dialog title="Keyboard shortcuts" dismissible width={host ? 640 : 480} onClose={() => setOpen(false)}>
          {/* aria-live off: a Present-only device has this in its status bar, a live region, and the list is not news. */}
          <div ref={list} aria-live="off" className="flex flex-col gap-6">
            <Switch
              label="Single-key shortcuts"
              hint={
                singleKeys
                  ? 'A, V, C, T, M, N and ? work on their own. Turn this off if you use voice control or dictation.'
                  : 'Single-key shortcuts are off. Turn them on if you want A, V, C, T, M, N and ? to work.'
              }
              checked={singleKeys}
              onChange={setSingleKeys}
            />
            <hr className="border-hairline" />
            {host ? (
              <div className="flex flex-col gap-6 sm:flex-row sm:gap-8">
                <Column title="In the call" rows={[...IN_THE_CALL, ...LAST]} />
                <Column title="For the host" rows={FOR_THE_HOST}>
                  <p>M and N work during a take.</p>
                  <p>Alt+R and Alt+S stay on when single-key shortcuts are off.</p>
                </Column>
              </div>
            ) : (
              <Column title="In the call" rows={[...IN_THE_CALL, ...MARKERS, ...LAST]}>
                <p>The arrow keys keep working when single-key shortcuts are off.</p>
              </Column>
            )}
            <p className="text-sm/5 text-fg-2">
              {host
                ? 'Keys do nothing while you type in a field. On a Mac, Alt is the Option key.'
                : 'Keys do nothing while you type in a field.'}
            </p>
          </div>
        </Dialog>
      )}
    </>
  );
}

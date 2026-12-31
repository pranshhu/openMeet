'use client';

import { Children, useId, type ReactNode } from 'react';
import { Icon, type IconName } from '../Icon';

// The 7rem are for a very low window (400% zoom), where 100dvh-11rem leaves nothing: there every menu shows as many rows as with 60dvh alone.
export const MENU_PANEL =
  'absolute bottom-full z-30 mb-2 max-h-[min(28rem,60dvh,max(7rem,100dvh-11rem))] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-hairline bg-float p-2 text-fg shadow-elev [scrollbar-width:thin]';

export const MENU_GROUP = 'not-first:mt-2 not-first:border-t not-first:border-hairline not-first:pt-2';

export const MENU_NOTE = 'px-3 py-2 text-sm/5';

export function MenuSection({ title, children }: { title: string; children: ReactNode }): ReactNode {
  const titleId = useId();
  if (Children.toArray(children).length === 0) return null;
  return (
    <div role="group" aria-labelledby={titleId} className={MENU_GROUP}>
      <div id={titleId} className="px-3 pb-1 pt-2 text-xs/4 font-semibold text-fg-3">
        {title}
      </div>
      {children}
    </div>
  );
}

/** A switch that is only drawn, as a menu may not hold one: the row's `aria-checked` says it. The knob is a border, so forced colours keep it. */
export function DrawnSwitch({ on }: { on: boolean }): ReactNode {
  return (
    <span
      aria-hidden="true"
      className={`relative h-[24px] w-[44px] shrink-0 rounded-full border-2 ${on ? 'border-fg bg-fg' : 'border-edge bg-hover'}`}
    >
      <span
        className={`absolute top-[2px] rounded-full border-8 ${on ? 'left-[22px] border-bg' : 'left-[2px] border-fg-2'}`}
      />
    </span>
  );
}

export function MenuRow({
  role = 'menuitem',
  checked,
  icon,
  trailing,
  disabled = false,
  unavailable,
  note,
  danger = false,
  onClick,
  children,
}: {
  role?: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox' | undefined;
  checked?: boolean | undefined;
  /** In the first column, where a row without one shows its tick. With one, the tick is at the end of the row. */
  icon?: IconName | undefined;
  trailing?: ReactNode;
  disabled?: boolean | undefined;
  /** Why the row does nothing for now: shown under it and read with it. */
  unavailable?: string | undefined;
  /** What the row does or how it stands: shown under it and read with it. */
  note?: string | undefined;
  /** Red: it does harm that cannot be undone. */
  danger?: boolean | undefined;
  onClick: () => void;
  children: string;
}): ReactNode {
  const id = useId();
  const under = unavailable ?? note;
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      disabled={disabled}
      aria-disabled={unavailable ? true : undefined}
      aria-labelledby={under ? `${id}-label` : undefined}
      aria-describedby={under ? `${id}-under` : undefined}
      onClick={() => {
        if (!unavailable) onClick();
      }}
      // The gaps in px: with large text the room is for the words.
      className={`flex min-h-12 w-full items-center gap-[12px] rounded-lg px-[12px] py-2 text-left text-sm/5 ${danger ? 'text-rec hover:text-fg' : 'text-fg'} transition-colors focus-visible:-outline-offset-2 hover:not-disabled:not-aria-disabled:bg-hover disabled:cursor-not-allowed disabled:text-fg-3 aria-disabled:cursor-not-allowed aria-disabled:text-fg-3 sm:min-h-10`}
    >
      <span className="flex w-[20px] shrink-0 justify-center">
        {icon ? <Icon name={icon} size={20} className={danger ? 'text-rec' : 'text-fg-2'} /> : checked && <Icon name="check" size={20} />}
      </span>
      <span className="min-w-0 flex-1">
        <span id={`${id}-label`} className="block truncate max-[640px]:whitespace-normal max-[640px]:wrap-anywhere">
          {children}
        </span>
        {under && (
          // Hidden, it is still the row's description, and it no longer counts as words that the row's name leaves out.
          <span id={`${id}-under`} aria-hidden="true" className={unavailable ? 'block text-xs/4' : `mt-1 block ${disabled ? '' : 'text-fg-2'}`}>
            {under}
          </span>
        )}
      </span>
      {trailing ?? (icon && checked && <Icon name="check" size={20} />)}
    </button>
  );
}

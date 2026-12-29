'use client';

import { useId, type ReactNode } from 'react';
import { Icon, type IconName } from '../Icon';

/** The panel of a device menu; its caller places it. */
export const MENU_PANEL =
  'absolute bottom-full z-30 mb-2 max-h-[min(28rem,60dvh)] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-hairline bg-float p-2 text-fg shadow-elev [scrollbar-width:thin]';

/** Rows that belong together: a line sets them apart from what is above. */
export const MENU_GROUP = 'not-first:mt-2 not-first:border-t not-first:border-hairline not-first:pt-2';

/** A line of text in place of rows. */
export const MENU_NOTE = 'px-3 py-2 text-sm/5';

export function MenuSection({ title, children }: { title: string; children: ReactNode }): ReactNode {
  const titleId = useId();
  return (
    <div role="group" aria-labelledby={titleId} className={MENU_GROUP}>
      <div id={titleId} className="px-3 pb-1 pt-2 text-xs/4 font-semibold text-fg-3">
        {title}
      </div>
      {children}
    </div>
  );
}

export function MenuRow({
  role = 'menuitem',
  checked,
  icon,
  end,
  disabled = false,
  unavailable,
  onClick,
  children,
}: {
  role?: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox' | undefined;
  checked?: boolean | undefined;
  /** In the first column, where a row without one shows its tick. */
  icon?: IconName | undefined;
  /** Drawn at the end of the row. */
  end?: ReactNode;
  disabled?: boolean | undefined;
  /** Why the row does nothing for now: shown under it and read with it. */
  unavailable?: string | undefined;
  onClick: (row: HTMLButtonElement) => void;
  children: string;
}): ReactNode {
  const id = useId();
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      disabled={disabled}
      aria-disabled={unavailable ? true : undefined}
      aria-labelledby={unavailable ? `${id}-label` : undefined}
      aria-describedby={unavailable ? `${id}-why` : undefined}
      onClick={(e) => {
        if (!unavailable) onClick(e.currentTarget);
      }}
      className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm/5 text-fg transition-colors focus-visible:-outline-offset-2 hover:not-disabled:not-aria-disabled:bg-hover disabled:cursor-not-allowed disabled:text-fg-3 aria-disabled:cursor-not-allowed aria-disabled:text-fg-3 sm:min-h-10"
    >
      <span className="flex w-5 shrink-0 justify-center">
        {icon ? <Icon name={icon} size={20} className="text-fg-2" /> : checked && <Icon name="check" size={20} />}
      </span>
      <span className="min-w-0 flex-1">
        <span id={`${id}-label`} className="block truncate">
          {children}
        </span>
        {unavailable && (
          <span id={`${id}-why`} className="block text-xs/4">
            {unavailable}
          </span>
        )}
      </span>
      {end}
    </button>
  );
}

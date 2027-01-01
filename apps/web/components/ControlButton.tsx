'use client';

import type { ReactNode, RefObject } from 'react';
import { Icon, type IconName } from './Icon';
import { useSingleKeys } from '@/hooks/use-single-keys';

export type ControlVariant = 'default' | 'active' | 'open' | 'off' | 'leave';

export type ControlButtonProps = {
  icon: IconName;
  /** The accessible name. It starts with `text`, so a person who says the word on the key finds it. */
  label: string;
  /** The word under the icon from sm up and in a five-key bar; elsewhere a phone draws the icon alone. */
  text?: string | undefined;
  /** The key that presses this button; `Shortcuts` looks it up and the tooltip names it. */
  shortcut?: string | undefined;
  onClick?: (() => void) | undefined;
  variant?: ControlVariant | undefined;
  /** The key stays focusable, so that its reason can be read, and does nothing. */
  disabled?: boolean | undefined;
  /** The id of the text that says why the key is disabled. */
  describedBy?: string | undefined;
  /** True is a dot in the corner, a number above 0 a count. Put the count in `label` too. */
  badge?: boolean | number | undefined;
  popup?: { open: boolean } | undefined;
  /** The key opens a panel that is no menu, and it is open or not. */
  expanded?: boolean | undefined;
};

const FILL: Record<ControlVariant, string> = {
  default: 'bg-control text-fg hover:not-disabled:not-aria-disabled:bg-hover',
  leave: 'bg-control text-fg hover:not-disabled:not-aria-disabled:bg-hover',
  open: 'bg-hover text-fg hover:not-disabled:not-aria-disabled:bg-hover/80',
  off: 'bg-hover text-fg hover:not-disabled:not-aria-disabled:bg-hover/80',
  active: 'bg-fg text-bg hover:not-disabled:not-aria-disabled:bg-fg/90',
};

/**
 * What a key is in a bar with `data-five` (ControlBar), beside the `sm:` classes: 64 px high, as wide as its share of
 * the row, never under 44 px or its word. With large text the keys wrap.
 */
export const FIVE_KEY = 'group-data-five/bar:flex-[1_0_44px]';

/** A key of the call's control bar: a circle below sm or without a word, else the icon over its word. */
export function ControlButton({
  icon,
  label,
  text,
  shortcut,
  onClick,
  variant = 'default',
  disabled = false,
  describedBy,
  badge = false,
  popup,
  expanded,
}: ControlButtonProps): ReactNode {
  // A single key that is switched off presses nothing, so the button does not
  // name it. A chord such as Alt+R is longer than one character and stays.
  const singleKeys = useSingleKeys();
  const named = shortcut && (singleKeys || shortcut.length > 1) ? shortcut : undefined;
  // 44 px wide below 384 px: a guest in a take on a 360 px phone has ten
  // buttons and Leave, which fit two rows only at that width.
  const shape = `h-12 w-11 rounded-full min-[384px]:w-12 ${text ? `sm:h-16 sm:w-auto sm:min-w-18 sm:flex-col sm:gap-1 sm:rounded-lg sm:px-1 ${FIVE_KEY} group-data-five/bar:h-auto group-data-five/bar:min-h-[64px] group-data-five/bar:w-auto group-data-five/bar:min-w-auto group-data-five/bar:flex-col group-data-five/bar:gap-1 group-data-five/bar:rounded-lg group-data-five/bar:px-[2px]` : ''}`;
  const redIcon = !disabled && variant === 'leave';
  const quietWord = !disabled && variant !== 'off' && variant !== 'active';

  return (
    <button
      type="button"
      // Shortcuts presses a key with click(), which an aria-disabled button still receives.
      onClick={() => {
        if (!disabled) onClick?.();
      }}
      aria-disabled={disabled || undefined}
      aria-describedby={disabled ? describedBy : undefined}
      aria-label={label}
      aria-keyshortcuts={named}
      aria-haspopup={popup && 'menu'}
      aria-expanded={popup ? popup.open : expanded}
      title={named ? `${label} (${named})` : label}
      className={`relative inline-flex shrink-0 items-center justify-center transition-colors duration-150 aria-disabled:cursor-not-allowed aria-disabled:text-fg-3 ${shape} ${FILL[variant]}`}
    >
      <Icon name={icon} size={24} className={redIcon ? 'text-rec' : ''} />
      {text && (
        <span className={`hidden whitespace-nowrap text-xs/4 sm:inline group-data-five/bar:inline ${quietWord ? 'text-fg-2' : ''}`}>{text}</span>
      )}
      {typeof badge === 'number' && badge > 0 ? (
        <span
          data-testid="badge"
          aria-hidden="true"
          className="absolute -right-0.5 -top-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-fg px-1 text-xs/4 font-semibold text-bg ring-2 ring-control sm:right-1 sm:top-1 group-data-five/bar:right-1 group-data-five/bar:top-1"
        >
          {badge}
        </span>
      ) : (
        badge === true && (
          <span
            data-testid="badge"
            aria-hidden="true"
            className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-link ring-2 ring-control"
          />
        )
      )}
    </button>
  );
}

/** The box around a key and its chevron: one pill below sm, two attached halves a pixel apart from sm. */
export const SPLIT_KEY =
  'relative inline-flex items-center rounded-full bg-control sm:gap-px sm:rounded-none sm:bg-transparent sm:[&>button:first-child]:rounded-r-none group-data-five/bar:static group-data-five/bar:grow group-data-five/bar:items-stretch group-data-five/bar:gap-px group-data-five/bar:rounded-none group-data-five/bar:bg-transparent group-data-five/bar:[&>button:first-child]:rounded-r-none';

export function KeyChevron({
  ref,
  label,
  open,
  variant = 'default',
  disabled = false,
  onClick,
}: {
  ref?: RefObject<HTMLButtonElement | null> | undefined;
  label: string;
  open: boolean;
  variant?: ControlVariant | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
}): ReactNode {
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-haspopup="menu"
      aria-expanded={open}
      className={`inline-flex h-12 w-11 shrink-0 items-center justify-center rounded-r-full transition-colors duration-150 focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:text-fg-3 sm:h-16 sm:w-6 sm:rounded-r-lg group-data-five/bar:h-auto group-data-five/bar:w-[44px] group-data-five/bar:rounded-r-lg ${FILL[variant]}`}
    >
      <Icon name={open ? 'expand_less' : 'expand_more'} size={20} className={disabled || variant === 'active' ? '' : 'text-fg-2'} />
    </button>
  );
}

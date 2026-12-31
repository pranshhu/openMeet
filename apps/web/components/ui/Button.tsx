'use client';

import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent, ReactNode, RefCallback } from 'react';
import { Icon, type IconName } from '@/components/Icon';

export type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg';
type ButtonCommon = {
  kind?: ButtonKind | undefined;
  size?: ButtonSize | undefined;
  icon?: IconName | undefined;
  block?: boolean | undefined;
  quiet?: boolean | undefined;
  loading?: boolean | undefined;
  loadingLabel?: string | undefined;
  disabled?: boolean | undefined;
  ref?: RefCallback<HTMLElement> | undefined;
  children: ReactNode;
};
export type ButtonProps = ButtonCommon &
  (
    | ({ href: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'className' | 'children'>)
    | ({ href?: undefined } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled' | 'className' | 'children'>)
  );

// min-height 32, 40, 48; a link is 32 at sm and md, and 48 at lg (the phone's quiet Leave link).
const SIZES: Record<ButtonSize, string> = {
  sm: 'min-h-8 px-3 text-sm/5',
  md: 'min-h-10 px-4 text-sm/5',
  lg: 'min-h-12 px-6 text-base/6',
};
const LINK_SIZES: Record<ButtonSize, string> = {
  sm: 'min-h-8 text-sm/5',
  md: 'min-h-8 text-sm/5',
  lg: 'min-h-12 px-2 text-base/6',
};

// The Desk draws a secondary Button on the surface fill; a dark scope inside a light one (a Dialog) keeps its own.
const DESK_SURFACE = '[.theme-light_&:not(.theme-dark_*)]:bg-surface';
const LINK = 'border-transparent bg-transparent underline decoration-1 underline-offset-[3px]';

// One border colour per state: two in the same layer resolve by Tailwind's emit order, not by their order here.
const KINDS: Record<ButtonKind, string> = {
  primary: 'border-transparent bg-primary text-primary-fg hover:bg-primary-hover',
  secondary: `border-hairline bg-control text-fg hover:bg-hover ${DESK_SURFACE}`,
  ghost: 'border-transparent bg-transparent text-fg hover:bg-hover',
  danger: 'border-transparent bg-rec-fill text-on-fill',
  link: `${LINK} text-link`,
};

// "Off" is never white: a disabled Button takes the control fill, or none for a ghost or a link.
const DISABLED: Record<ButtonKind, string> = {
  primary: `border-transparent bg-control text-fg-3 ${DESK_SURFACE}`,
  secondary: `border-transparent bg-control text-fg-3 ${DESK_SURFACE}`,
  ghost: 'border-transparent bg-transparent text-fg-3',
  danger: `border-transparent bg-control text-fg-3 ${DESK_SURFACE}`,
  link: `${LINK} text-fg-3`,
};

/**
 * The house button, on the tokens of the `.theme-dark` or `.theme-light` scope it sits in. With `href` it is a link
 * with the same look. Disabled is `aria-disabled`, never the `disabled` attribute: the Button stays focusable and a
 * press does nothing, also when Shortcuts calls `click()` on it. Loading is `aria-busy` and swallows a press the same way.
 */
export function Button(props: ButtonProps): ReactNode {
  const { kind = 'primary', size = 'md', icon, block, quiet, loading, loadingLabel, disabled, children, ...rest } = props;
  const look = disabled ? DISABLED[kind] : kind === 'link' && quiet ? `${LINK} text-fg-2` : KINDS[kind];
  const className = [
    block ? 'flex w-full' : 'inline-flex',
    'items-center justify-center gap-2 rounded-lg border text-center font-semibold whitespace-nowrap max-[20rem]:whitespace-normal max-[20rem]:py-1.5',
    kind === 'link' ? LINK_SIZES[size] : SIZES[size],
    look,
    disabled ? 'cursor-not-allowed' : 'cursor-pointer',
  ].join(' ');
  const glyph = size === 'sm' ? 16 : 20;
  const content = loading ? (
    <>
      <svg
        width={glyph}
        height={glyph}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="shrink-0 animate-spin motion-reduce:animate-none"
      >
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".24" strokeWidth="3" />
        <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
      <span>{loadingLabel ?? children}</span>
    </>
  ) : (
    <>
      {icon && <Icon name={icon} size={glyph} className="shrink-0" />}
      <span>{children}</span>
    </>
  );
  const off = disabled || loading;
  const state = { className, 'aria-disabled': disabled ? true : undefined, 'aria-busy': loading ? true : undefined };

  if (rest.href !== undefined) {
    const { onClick, ...anchor } = rest;
    const press = (e: MouseEvent<HTMLAnchorElement>) => (off ? e.preventDefault() : onClick?.(e));
    return (
      <a {...anchor} {...state} onClick={press}>
        {content}
      </a>
    );
  }
  const { onClick, type = 'button', ...button } = rest;
  // preventDefault also keeps a disabled submit Button from submitting its form.
  const press = (e: MouseEvent<HTMLButtonElement>) => (off ? e.preventDefault() : onClick?.(e));
  return (
    <button {...button} {...state} type={type} onClick={press}>
      {content}
    </button>
  );
}

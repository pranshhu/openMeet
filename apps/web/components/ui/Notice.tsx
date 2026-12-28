'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '@/components/Icon';
import { announce, type Politeness } from '@/lib/announce';
import { Avatar } from './Avatar';
import { Button, type ButtonKind } from './Button';

export type NoticeKind = 'alert' | 'warn' | 'toast' | 'knock' | 'offer';
export type NoticeAction = {
  label: string;
  onClick: () => void;
  /** The accessible name when it is longer than the label: "Let Wanda in" on "Let in". */
  name?: string | undefined;
  disabled?: boolean | undefined;
};
/** At most two. */
export type NoticeActions = readonly [NoticeAction] | readonly [NoticeAction, NoticeAction];

const BOXES: Record<NoticeKind, string> = {
  // The house ring is blue, too close to the red fill to be seen on it.
  alert: 'w-full max-w-160 border-transparent bg-rec-fill text-on-fill [--ring:var(--on-fill)]',
  warn: 'w-full border-warn bg-float text-fg',
  toast: 'min-w-70 max-w-140 border-hairline bg-float text-fg',
  knock: 'w-full max-w-130 border-hairline bg-float text-fg',
  offer: 'w-full max-w-140 border-hairline bg-float text-fg',
};
const FIRST_ACTION: Record<NoticeKind, ButtonKind> = {
  alert: 'primary',
  knock: 'primary',
  offer: 'primary',
  warn: 'secondary',
  toast: 'link',
};

/**
 * One message over the call. It has no live role: it says its title and text through `announce()` when it appears and
 * when those words change, without what is `aria-hidden`, so a percentage ticks in silence. Its owner decides whether
 * it exists; `onDismiss` tells the owner it was sent away, by the × or, with `fadeMs`, by time.
 */
export function Notice({
  kind,
  title,
  text,
  tone,
  avatar,
  actions,
  onDismiss,
  fadeMs,
  speak = kind === 'alert' ? 'assertive' : 'polite',
  busy,
  pickerContainer,
  hidden,
}: {
  kind: NoticeKind;
  title: ReactNode;
  text?: ReactNode;
  /** Something worked: a green check. */
  tone?: 'ok' | undefined;
  /** A person's own name, whose initials take the icon's place. */
  avatar?: string | undefined;
  actions?: NoticeActions | undefined;
  onDismiss?: (() => void) | undefined;
  /** Calls `onDismiss` after this long, not while the notice is hovered or holds the focus. */
  fadeMs?: number | undefined;
  speak?: Politeness | false | undefined;
  busy?: boolean | undefined;
  /** A press in it is not a click outside the device menus. */
  pickerContainer?: boolean | undefined;
  /** Drawn only: a screen reader is told elsewhere. */
  hidden?: boolean | undefined;
}): ReactNode {
  const words = useRef<HTMLDivElement>(null);
  const said = useRef('');
  // No dependency list: the words are nodes, so only the page can tell whether they changed.
  useEffect(() => {
    if (speak === false || hidden || !words.current) return;
    const spoken = words.current.cloneNode(true) as HTMLElement;
    for (const el of spoken.querySelectorAll('[aria-hidden="true"]')) el.remove();
    const now = Array.from(spoken.children, (el) => el.textContent).join(' ').replace(/\s+/g, ' ').trim();
    if (now === said.current) return;
    said.current = now;
    announce(now, speak);
  });

  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  });
  useEffect(() => {
    if (!fadeMs || hovered || focused) return;
    const timer = setTimeout(() => dismiss.current?.(), fadeMs);
    return () => clearTimeout(timer);
  }, [fadeMs, hovered, focused]);

  const icon = kind === 'alert' ? 'error' : kind === 'warn' ? 'warning' : tone === 'ok' ? 'check_circle' : null;
  return (
    <div
      data-kind={kind}
      data-picker-container={pickerContainer || undefined}
      aria-busy={busy || undefined}
      aria-hidden={hidden || undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      // The margin is the 8 px between two notices, which a notice drawn outside a tray needs too.
      className={`pointer-events-auto mb-2 flex flex-wrap items-center gap-3 rounded-2xl border py-3 pr-3 pl-4 text-left text-sm/5 shadow-elev ${BOXES[kind]} ${kind === 'warn' ? (actions?.length === 2 ? 'max-w-180' : 'max-w-140') : ''}`}
    >
      {avatar !== undefined ? (
        <Avatar name={avatar} />
      ) : (
        icon && (
          <Icon
            name={icon}
            size={24}
            className={`shrink-0 ${kind === 'warn' ? 'text-warn' : kind === 'alert' ? '' : 'text-ok'}`}
          />
        )
      )}
      {/* The basis is what sends the actions to a line of their own where they do not fit beside the words. */}
      <div ref={words} className="min-w-0 flex-[1_1_12rem] wrap-anywhere">
        <div className="font-semibold">{title}</div>
        {text && <div className={kind === 'alert' ? '' : 'text-fg-2'}>{text}</div>}
      </div>
      {actions && (
        <div className="ml-auto flex flex-wrap gap-2">
          {actions.map((action, i) => (
            <Button
              key={action.label}
              kind={i === 0 ? FIRST_ACTION[kind] : 'ghost'}
              size="sm"
              aria-label={action.name}
              disabled={action.disabled}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      )}
      {onDismiss && kind !== 'alert' && actions?.length !== 2 && !fadeMs && (
        <Button kind="ghost" size="sm" onClick={onDismiss}>
          <Icon name="close" size={16} />
          <span className="sr-only">Dismiss</span>
        </Button>
      )}
    </div>
  );
}

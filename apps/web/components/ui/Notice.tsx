'use client';

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Icon } from '@/components/Icon';
import { announce, type Politeness } from '@/lib/announce';
import { Avatar } from './Avatar';
import { Button, type ButtonKind } from './Button';

export type NoticeKind = 'alert' | 'warn' | 'toast' | 'knock' | 'offer';
export type NoticeAction = {
  label: string;
  onClick: () => void;
  /** Makes it a link, to a file with `download`. The press still runs `onClick`. */
  href?: string | undefined;
  download?: string | undefined;
  /** For a screen reader, which can meet a button without the title beside it. */
  name?: string | undefined;
  disabled?: boolean | undefined;
};
export type NoticeActions = readonly [NoticeAction] | readonly [NoticeAction, NoticeAction];

const BOXES: Record<NoticeKind, string> = {
  // The house ring is blue, too close to the red fill to be seen on it.
  alert: 'w-full max-w-160 border-transparent bg-rec-fill text-on-fill [--ring:var(--on-fill)]',
  warn: 'w-full border-warn bg-float text-fg',
  toast: 'min-w-[min(100%,17.5rem)] max-w-140 border-hairline bg-float text-fg',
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

/** Runs as a button goes, while it is still in the page: the focus that it has goes to the stage, never to the page's body. */
const focusToStage = (button: HTMLElement) => () => {
  if (button === document.activeElement) button.closest('main')?.focus();
};

/** What a screen reader gets of it: a copy without the hidden parts. */
export function heard(el: Element): Element {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy;
}

/** No live role: one that is inserted with its text is not reliably spoken, so an effect calls `announce()`. */
export function Notice({
  kind,
  title,
  text,
  textId,
  tone,
  avatar,
  actions,
  onDismiss,
  fadeMs,
  speak = kind === 'alert' ? 'assertive' : 'polite',
  busy,
  pickerContainer,
  hidden,
  waiting,
}: {
  kind: NoticeKind;
  title: ReactNode;
  text?: ReactNode;
  /** For what the text explains: a button that is off while the notice stands. */
  textId?: string | undefined;
  tone?: 'ok' | undefined;
  avatar?: string | undefined;
  actions?: NoticeActions | undefined;
  onDismiss?: (() => void) | undefined;
  fadeMs?: number | undefined;
  speak?: Politeness | false | undefined;
  busy?: boolean | undefined;
  /** A press in it is not a click outside the device menus. */
  pickerContainer?: boolean | undefined;
  /** Drawn only: a screen reader is told elsewhere. */
  hidden?: boolean | undefined;
  /** Somebody else has to answer: a spinner in the icon's place. */
  waiting?: boolean | undefined;
}): ReactNode {
  const words = useRef<HTMLDivElement>(null);
  const said = useRef('');
  // No dependency list: the words are nodes, so only the page can tell whether they changed.
  useEffect(() => {
    if (speak === false || hidden || !words.current) return;
    const now = Array.from(heard(words.current).children, (el) => el.textContent).join(' ').replace(/\s+/g, ' ').trim();
    // Words that only went from the end leave nothing new to hear.
    const heardAlready = `${said.current} `.startsWith(`${now} `);
    said.current = now;
    if (!heardAlready) announce(now, speak);
  });

  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const dismiss = useEffectEvent(() => onDismiss?.());
  useEffect(() => {
    if (!fadeMs || hovered || focused) return;
    const timer = setTimeout(() => dismiss(), fadeMs);
    return () => clearTimeout(timer);
  }, [fadeMs, hovered, focused]);

  // What interrupts a screen reader also draws over an open menu of the control bar, which is z-35.
  const layer = speak === 'assertive' ? 'z-50' : 'z-30';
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
      className={`pointer-events-auto ${layer} mb-2 flex items-center gap-3 rounded-2xl border py-3 pr-3 pl-4 text-left text-sm/5 shadow-elev max-sm:[&_a]:min-h-11 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11 [&>button]:min-w-[44px]! [&>button]:self-start [&>button]:px-0 max-sm:[&>button]:min-h-[44px]! ${BOXES[kind]} ${kind === 'warn' ? (actions?.length === 2 ? 'max-w-180' : 'max-w-140') : ''}`}
    >
      {/* Beside the ×, which so stays at the end of the first line whatever wraps in here. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
        {/* The basis is what sends the actions to a line of their own where they do not fit beside the words. */}
        <div className={`flex min-w-0 flex-wrap items-center gap-3 ${waiting || icon || avatar !== undefined ? 'flex-[1_1_14.25rem]' : 'flex-[1_1_12rem]'}`}>
          {waiting ? (
            <span
              aria-hidden="true"
              className="size-8 shrink-0 animate-spin rounded-full border-[3px] border-hairline border-t-fg motion-reduce:animate-none"
            />
          ) : avatar !== undefined ? (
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
          <div ref={words} className="max-h-48 min-w-0 flex-[1_1_6rem] overflow-y-auto wrap-anywhere">
            <div className="font-semibold">{title}</div>
            {text && (
              <div id={textId} className={kind === 'alert' ? '' : 'text-fg-2'}>
                {text}
              </div>
            )}
          </div>
        </div>
        {actions && (
          <div className="ml-auto flex flex-wrap gap-2">
            {/* Counted from the end: the focus stays on an action whose label changes, and on the last when one comes before it. */}
            {actions.map((action, i) => {
              const button = {
                kind: i === 0 ? FIRST_ACTION[kind] : ('ghost' as const),
                size: 'sm' as const,
                'aria-label': action.name,
                disabled: action.disabled,
                onClick: action.onClick,
                ref: kind === 'alert' ? focusToStage : undefined,
                children: action.label,
              };
              const key = actions.length - i;
              return action.href === undefined ? (
                <Button key={key} {...button} />
              ) : (
                <Button key={key} {...button} href={action.href} download={action.download} />
              );
            })}
          </div>
        )}
      </div>
      {onDismiss && kind !== 'alert' && actions?.length !== 2 && !fadeMs && (
        <Button kind="ghost" size="sm" onClick={onDismiss}>
          <Icon name="close" size={16} />
          <span className="sr-only">Dismiss</span>
        </Button>
      )}
    </div>
  );
}

'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { Logo } from './Logo';
import { Button } from './ui/Button';

/**
 * Every Room screen that ends a visit, on the dark theme: the logo top-left (linking home), what happened, and the
 * next step. The heading takes focus when it appears, so a screen reader starts at what happened. An action without
 * an href reloads, which lands back in the lobby with fresh devices. `actions` replaces `action` and `secondary`.
 */
export function StatusScreen({
  children,
  title,
  action,
  href,
  spinner = false,
  secondary,
  actions,
  icon,
}: {
  children: ReactNode;
  title?: string;
  action?: string;
  href?: string;
  spinner?: boolean;
  secondary?: { label: string; href: string };
  actions?: ReactNode;
  icon?: IconName | undefined;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // RoomView keeps this instance from one ended phase to the next, so a new title focuses again.
  useEffect(() => heading.current?.focus(), [title]);
  return (
    <div className="theme-dark flex min-h-dvh flex-col bg-bg text-fg">
      <header className="flex h-14 shrink-0 items-center px-4 sm:h-18 sm:px-6">
        <a href="/" aria-label="openMeet home" className="inline-flex rounded-lg">
          <Logo />
        </a>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 pb-14 text-center sm:pb-18">
        <div className="flex w-full max-w-120 flex-col items-center gap-6" role={spinner ? 'status' : undefined}>
          {spinner && (
            <span
              aria-hidden
              className="size-8 animate-spin rounded-full border-[3px] border-hairline border-t-fg motion-reduce:animate-none"
            />
          )}
          {icon && (
            <span
              aria-hidden="true"
              className="flex size-12 shrink-0 items-center justify-center rounded-full border border-hairline bg-control text-fg-2"
            >
              <Icon name={icon} size={24} />
            </span>
          )}
          <div className="flex flex-col gap-3">
            {title && (
              <h1
                ref={heading}
                tabIndex={-1}
                className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em] outline-hidden"
              >
                {title}
              </h1>
            )}
            {/* FileLinks (RoomView) still draws its links in the light theme's blue: the link colour and ring here. */}
            <div className="text-base/6 text-balance text-fg-2 [&_a]:text-link [&_a:focus-visible]:outline-ring">
              {children}
            </div>
          </div>
          {actions && <div className="flex w-full flex-col items-center gap-3">{actions}</div>}
          {!actions && (action || secondary) && (
            <div className="flex w-full flex-col items-center gap-3">
              {action &&
                (href ? (
                  <Button size="lg" href={href}>
                    {action}
                  </Button>
                ) : (
                  <Button size="lg" onClick={() => window.location.reload()}>
                    {action}
                  </Button>
                ))}
              {secondary && (
                <Button kind="link" quiet href={secondary.href}>
                  {secondary.label}
                </Button>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

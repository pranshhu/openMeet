'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { inviteMessage } from '@/lib/calendar-invite';
import { isComposing } from '@/lib/ime';
import type { RoomAccess as Access } from '@/lib/room-access';
import { CopyButton, roomLink } from './CopyButton';
import { MoreWaysToJoin } from './MoreWaysToJoin';
import { RoomAccess, joinRule, type AccessChange } from './RoomAccess';
import { Button } from './ui/Button';

interface InviteProps {
  /** What the Room last said; null before it has. */
  access: Access | null;
  onAccess?: ((change: AccessChange) => void) | undefined;
}

/** All the host needs to invite somebody, in the call and alone: the link, a ready message, who can join, the other links. */
export function InviteOptions({ access, onAccess }: InviteProps): ReactNode {
  const rule = access && joinRule(access);
  return (
    <div className="flex w-full min-w-0 flex-col gap-4 text-left">
      <p className="text-sm/5 text-fg-2">
        {rule === 'nobody'
          ? 'The room is locked. Nobody new can join.'
          : `They appear here as soon as they join.${rule === 'ask' ? ' Guests wait until you let them in.' : ''}`}
      </p>
      <div className="flex min-h-12 flex-wrap items-center gap-2 rounded-lg border border-hairline bg-control py-1.5 pr-2 pl-4">
        <span className="min-w-[min(8rem,100%)] flex-1 truncate font-mono text-sm/5 text-fg">{`${location.host}${location.pathname}`}</span>
        <CopyButton kind="secondary" size="sm" text={roomLink} done="Link copied">
          Copy<span className="sr-only"> room link</span>
        </CopyButton>
      </div>
      {/* At large text the message button gives up its icon and its side padding, and its words wrap, so that its longest word stays whole. */}
      <div className="@container">
        <div className="grid grid-cols-1 gap-2 @max-[12rem]:[&_button]:px-2 @max-[12rem]:[&_button]:whitespace-normal @max-[12rem]:[&_svg]:hidden">
          <CopyButton kind="primary" size="lg" text={() => inviteMessage(roomLink())} done="Message copied">
            Copy invite message
          </CopyButton>
          <CopyButton kind="link" text={roomLink} done="Link copied">
            Copy link only
          </CopyButton>
        </div>
      </div>
      {access && onAccess && <RoomAccess access={access} onChange={onAccess} title="Who can join" />}
      <MoreWaysToJoin checkLink links />
      <p className="text-sm/5 text-fg-2">This room stays open for 30 days after someone last joined.</p>
    </div>
  );
}

// Space kept under the popover, and the least it shrinks to: at 400% zoom the bar can be most of the window, and the page scrolls.
const EDGE_PX = 16;
const MIN_PX = 160;

/** The key "Invite" of the call's top bar, and the popover that hangs from the bar's bottom edge. */
export function InvitePopover({ access, onAccess }: InviteProps): ReactNode {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const focusKey = () => root.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();

  // The bar is what the popover hangs from. It wraps onto more lines while this is open.
  useLayoutEffect(() => {
    const el = dialog.current;
    const bar = el?.offsetParent;
    if (!open || !el || !bar) return;
    const fit = () => {
      el.style.maxHeight = `${Math.max(MIN_PX, Math.floor(window.innerHeight - bar.getBoundingClientRect().bottom - EDGE_PX))}px`;
    };
    fit();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    watch?.observe(bar);
    window.addEventListener('resize', fit);
    return () => {
      watch?.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    dialog.current?.focus();
    const onClick = (e: MouseEvent) => {
      // The path as it was at the press: Let in and Remove passcode are gone from the page by now.
      if (root.current && e.composedPath().includes(root.current)) return;
      // A shortcut presses a button and moves no focus. On the page itself one letter would switch the microphone.
      if (dialog.current?.contains(document.activeElement)) focusKey();
      setOpen(false);
    };
    window.addEventListener('click', onClick);
    return () => window.removeEventListener('click', onClick);
  }, [open]);

  function close() {
    // Before the popover goes, so the focus never falls on the page.
    focusKey();
    setOpen(false);
  }

  return (
    // Not live: the bar around it is, and would read out the whole popover. 44 px tall for a finger, and the negative
    // margin keeps the bar as high as it is.
    <div
      ref={root}
      aria-live="off"
      onKeyDown={(e) => {
        if (open && e.key === 'Escape' && !isComposing(e)) close();
      }}
      className="-my-2 inline-flex [&>button]:min-h-11 pointer-fine:[&>button]:min-h-8"
    >
      <Button
        kind="secondary"
        size="sm"
        icon="person_add"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        Invite
      </Button>
      {open && (
        <div
          ref={dialog}
          role="dialog"
          aria-label="Invite guests"
          tabIndex={-1}
          className="absolute top-full left-4 z-[60] mt-2 w-[400px] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-hairline bg-float p-4 shadow-elev min-[53.8125rem]:left-14"
        >
          <InviteOptions access={access} onAccess={onAccess} />
        </div>
      )}
    </div>
  );
}

'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import { SendFile } from './SendFile';
import { Chip } from './ui/Chip';
import { MAX_CHAT_MESSAGE_LENGTH, type ChatMessage } from '@/lib/sync-report';

export type { ChatMessage };

// Hours and minutes in the reader's own format.
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

export function chatSenderLabel(
  m: Pick<ChatMessage, 'from' | 'fromName' | 'self'>
): string {
  return m.self ? 'You' : (m.fromName || (m.from.charAt(0).toUpperCase() + m.from.slice(1)));
}

/** Who else is on a private line, in this page's own words. */
export function privateDetail(
  m: Pick<ChatMessage, 'from' | 'self' | 'fromPeerId' | 'toPeerId' | 'toRole'>,
  numbers: Map<string, number>
): string {
  if (m.self) return m.toPeerId ? `to ${personTag(m.toPeerId, m.toRole ?? 'guest', numbers)}` : 'to one person';
  if (m.fromPeerId) return `from ${personTag(m.fromPeerId, m.from, numbers)}`;
  return m.from === 'host' ? 'from Host' : m.from === 'producer' ? 'from a producer' : 'from a guest';
}

/**
 * The mark of a message the Room delivered to one person. It is an element of
 * its own, drawn from the flag this page set when the message arrived or was
 * sent, never from the label's text: a display name is its owner's to choose,
 * and no name can draw this. In the list the whole line is in a box; the
 * pop-up on the stage has none, so there the mark is filled.
 */
export function PrivateMark({ detail }: { detail: string }): ReactNode {
  return (
    <span
      data-private-mark=""
      className="mr-1.5 inline-flex items-center align-bottom gap-1 rounded bg-link px-1.5 text-xs/4 font-semibold text-bg [[role=log]_&]:mb-1 [[role=log]_&]:bg-transparent [[role=log]_&]:px-0 [[role=log]_&]:text-fg-2"
    >
      <Icon name="lock" size={16} className="shrink-0" />
      {`Private · ${detail}`}
    </span>
  );
}

/**
 * What a line for everyone starts with for someone who hears the page. The
 * private mark is told from a name by its box, which is not read out, so a
 * name could say the mark's words; with this the first words of every line
 * are this page's own. It is not drawn.
 */
export function PublicMark() {
  return <span className="sr-only">To everyone: </span>;
}

// A display name is its owner's text, up to 64 characters; an option has to fit a phone.
const optionName = (name: string) => {
  const chars = Array.from(name);
  return chars.length > 16 ? `${chars.slice(0, 16).join('')}…` : name;
};

// For a placeholder, which takes no `<bdi>`: without the characters that turn the reading direction. Empty when nothing is left.
function firstName(name: string): string {
  return optionName(name.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim().split(/\s+/)[0] ?? '');
}

/**
 * What this page calls a person, in its own words: the role the Room gave
 * them and, for anyone but the host, a number this page gave them when it
 * first met them. Nothing in it is the person's own text, so no name can
 * draw it, imitate it or share it. `numbers` is the caller's memory for as
 * long as the page is in the room: a number stays with its id and is never
 * given to anyone else, also after that person has left.
 */
export function personTag(peerId: string, role: string, numbers: Map<string, number>): string {
  if (role === 'host') return 'Host';
  let n = numbers.get(peerId);
  if (!n) {
    n = numbers.size + 1;
    numbers.set(peerId, n);
  }
  return `${role === 'producer' ? 'Producer' : 'Guest'} ${n}`;
}

/**
 * Numbers the people listed, in the order they are listed, so the numbers
 * follow who joined first and not who first wrote. A present-only device is
 * someone's second screen, not a person to write to: it takes a number only
 * once it writes.
 */
export function numberPeers(
  peers: { peerId: string; role?: string | undefined; companion?: boolean | undefined }[],
  numbers: Map<string, number>
): void {
  for (const p of peers) if (!p.companion) personTag(p.peerId, p.role ?? 'guest', numbers);
}

// A person under To: this page's words for them first, then the name they
// chose, cut to fit a phone. An option holds text only, so the name comes
// last, where nothing this page writes can be changed by it.
export function recipientLabels<T extends { peerId: string; name: string; role: string }>(
  recipients: T[],
  numbers: Map<string, number>
): (T & { tag: string; label: string })[] {
  return recipients.map((r) => {
    const tag = personTag(r.peerId, r.role, numbers);
    return { ...r, tag, label: `${tag}: ${optionName(r.name)}` };
  });
}

export function ChatPanel({
  messages,
  recipients = [],
  to = '',
  onTo,
  numbers,
  draft,
  onDraft,
  onSend,
  onSendFile,
  variant = 'panel',
  notRecorded,
}: {
  messages: ChatMessage[];
  /** The people a message can be sent to on its own. */
  recipients?: { peerId: string; name: string; role: string }[];
  /**
   * Who the next message is for: '' is everyone, otherwise a peerId. The
   * caller keeps it, because this panel is gone whenever chat is closed.
   */
  to?: string;
  onTo?: (to: string) => void;
  /**
   * The numbers this page has given people, kept by the caller for the
   * reason it keeps `to`: this panel is gone whenever chat is closed.
   */
  numbers?: Map<string, number>;
  /** What is typed and not sent, kept by the caller for the same reason. Left out, the panel keeps its own. */
  draft?: string | undefined;
  onDraft?: ((text: string) => void) | undefined;
  onSend: (text: string, to?: string) => void;
  /** Offer the host one file from this device. Left out on the host's own page. */
  onSendFile?: ((file: File) => void) | undefined;
  /** `sheet`: inside a phone's `Sheet`, not the `Drawer`. Either owns the title, the close button and Escape. */
  variant?: 'panel' | 'sheet' | undefined;
  /** The host set this viewer as not recorded: their lines are left out of the saved chat. */
  notRecorded?: boolean | undefined;
}) {
  const sheet = variant === 'sheet';
  const [ownText, setOwnText] = useState('');
  const text = draft ?? ownText;
  const setText = onDraft ?? setOwnText;
  const [own] = useState(() => new Map<string, number>());
  const known = numbers ?? own;
  // The person the next message is for, while they are in the call. Once they
  // have left, or come back under a new id, nothing is sent until the sender
  // chooses again: falling back to everyone would publish a message written
  // for one person.
  const labelled = recipientLabels(recipients, known);
  const person = labelled.find((r) => r.peerId === to);
  const gone = to !== '' && !person;
  // The caller lists a person who gave no name by their role.
  const first = person && !['Host', 'Producer', 'Guest'].includes(person.name) ? firstName(person.name) : '';
  const fieldName = person ? `Message ${first || person.tag} privately` : 'Message';
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const showTo = recipients.length > 1 || to !== '';
  // Asked while rendering: what has the focus is gone after it, and a letter typed on the page switches the microphone or the camera.
  const focused = document.activeElement?.id;
  const losesFocus = (focused === 'chat-to' && !showTo) || (focused === 'chat-to-everyone' && !person);
  useLayoutEffect(() => {
    if (!losesFocus) return;
    // The sheet takes the focus itself, as a field in it would bring the keyboard up.
    (sheet ? inputRef.current?.closest<HTMLElement>('[role="dialog"]') : inputRef.current)?.focus();
  }, [losesFocus]);
  // Follow new messages only while the reader is at the bottom; scrolling up to
  // read history pins the list until they come back down. Your own send always
  // jumps to the bottom.
  const atBottomRef = useRef(true);
  useEffect(() => {
    const l = listRef.current;
    if (l && (atBottomRef.current || messages[messages.length - 1]?.self)) l.scrollTop = l.scrollHeight;
  }, [messages.length]);

  // The keyboard makes the sheet's list shorter, and choosing a person does in both, which would push the newest message out of view.
  useEffect(() => {
    const l = listRef.current;
    if (!l || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => {
      if (atBottomRef.current) l.scrollTop = l.scrollHeight;
    });
    watch.observe(l);
    return () => watch.disconnect();
  }, []);

  // Smaller only beside a mouse: under 16 px an iPhone or iPad zooms the page to a field.
  const fieldText = sheet ? 'text-base' : 'text-base pointer-fine:text-sm';
  // In the sheet its first line stays at the top of the block when To has scrolled away; the message box gives up its gaps there for it.
  const noteBox = sheet ? 'sticky -top-2 bg-float px-4 pt-2' : 'mb-2';
  const content = (
    <>
      <div
        ref={listRef}
        role="log"
        aria-label="Chat messages"
        data-testid="chat-list"
        onScroll={(e) => {
          const l = e.currentTarget;
          atBottomRef.current = l.scrollHeight - l.scrollTop - l.clientHeight < 80;
        }}
        // Where the drawer is too low for this list and the rest, the drawer scrolls.
        className={`relative flex-1 space-y-4 overflow-y-auto px-4 [scrollbar-color:var(--edge)_transparent] [scrollbar-width:thin] ${sheet ? 'min-h-12 py-2' : 'min-h-24 border-b border-hairline py-4'}`}
      >
        {messages.length === 0 && to === '' && (
          <>
            <p className="text-center text-sm/5 text-fg-2">
              Messages are visible to everyone in the call.
            </p>
            <p className="text-center text-sm/5 text-fg-2">
              They go straight to each person, not through the server.
            </p>
          </>
        )}
        {messages.map((m, i) => {
          const name = m.self ? 'You' : m.fromName;
          return (
            <div key={i} className={`text-sm/5 ${m.private ? 'rounded-lg border border-hairline bg-control px-3 py-2' : ''}`}>
              {m.private ? <PrivateMark detail={privateDetail(m, known)} /> : <PublicMark />}
              <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                {!m.private && !m.self && (
                  <Chip kind="role">
                    {m.fromPeerId ? personTag(m.fromPeerId, m.from, known) : chatSenderLabel({ from: m.from })}
                  </Chip>
                )}
                {name && <bdi className="min-w-0 font-semibold wrap-anywhere">{name}</bdi>}
                <time dateTime={new Date(m.ts).toISOString()} className="text-xs/4 text-fg-3">
                  {clock.format(m.ts)}
                </time>
              </div>
              <p className="wrap-anywhere">{m.text}</p>
              {m.self && m.notDeliveredTo ? (
                <p role="status" className="mt-0.5 text-xs text-warn">
                  {m.private || !m.notDeliveredTo.length
                    ? 'Not delivered.'
                    : `Not delivered to ${m.notDeliveredTo.map((r) => personTag(r.peerId, r.role, known)).join(', ')}.`}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      {!notRecorded && to === '' && (
        <p className={`px-4 text-sm/5 text-fg-2 ${sheet ? 'pb-2' : 'pt-3'}`}>
          Chat is saved with the recording while a take runs.{!sheet && ' Private messages aren’t saved.'}
        </p>
      )}
      {onSendFile && <SendFile onSend={onSendFile} />}
      <form
        data-testid="chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          const t = text.trim();
          if (t && !gone) {
            if (to) onSend(t, to);
            else onSend(t);
            setText('');
            // Send switches itself off now and would drop the focus on the page, where a letter is a shortcut.
            if (!sheet) inputRef.current?.focus();
          }
        }}
        // One block at the sheet's end. Where even that has no room it scrolls by itself, from its end: a reversed column starts there.
        className={
          sheet
            ? 'sticky bottom-0 flex max-h-[100cqh] shrink-0 flex-col-reverse overflow-y-auto bg-float [scrollbar-width:thin]'
            : 'px-4 pt-2 pb-4'
        }
      >
        <div>
          {showTo && (
            <div className={`flex items-center gap-2 ${sheet ? 'px-4 pt-2' : 'mb-2'}`}>
              <label htmlFor="chat-to" className="shrink-0 text-sm/5 text-fg-2">
                To
              </label>
              <select
                id="chat-to"
                value={to}
                onChange={(e) => onTo?.(e.target.value)}
                aria-describedby={to ? 'chat-to-note' : undefined}
                className={`min-h-11 min-w-0 flex-1 truncate rounded-lg border border-edge bg-control px-2 text-fg ${sheet ? 'focus-visible:-outline-offset-2' : 'pointer-fine:min-h-10'} ${fieldText}`}
              >
                <option value="">Everyone</option>
                {gone && <option value={to}>Not available</option>}
                {labelled.map((r) => (
                  <option key={r.peerId} value={r.peerId}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {gone ? (
            <p key="gone" id="chat-to-note" role="alert" className={`text-sm/5 text-warn ${noteBox}`}>
              That person left the call or reconnected. Choose who to send to.
            </p>
          ) : person ? (
            <p key="note" id="chat-to-note" className={`text-sm/5 text-fg-2 wrap-anywhere ${noteBox}`}>
              Only {person.tag} (<bdi>{optionName(person.name)}</bdi>) can read this. It isn’t saved with the
              recording.
            </p>
          ) : null}
          {/* In the sheet over the line above, as the message box is: in a low block the chip is what stays in view. */}
          {person && (
            <div className={sheet ? 'relative bg-float px-4 pt-2' : 'mb-2'}>
              <div className="flex items-center gap-[8px] rounded-lg bg-primary pl-[12px] text-sm/5 font-semibold text-primary-fg">
                <Icon name="lock" size={16} className="shrink-0" />
                <span className="min-w-0 flex-1 py-1.5 wrap-anywhere">
                  Private to {person.tag}
                  {first && (
                    <>
                      {' · '}
                      <bdi>{optionName(person.name)}</bdi>
                    </>
                  )}
                </span>
                <button
                  id="chat-to-everyone"
                  type="button"
                  aria-label="Back to everyone"
                  onClick={() => {
                    onTo?.('');
                    inputRef.current?.focus();
                  }}
                  // The ring's blue does not show on white.
                  className={`flex shrink-0 size-[44px] cursor-pointer items-center justify-center rounded-lg hover:bg-primary-hover focus-visible:-outline-offset-2 focus-visible:outline-primary-fg ${sheet ? '' : 'pointer-fine:size-[32px]'}`}
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
            </div>
          )}
          <div
            className={
              sheet
                ? 'relative flex gap-2 bg-float px-4 pt-2 pb-1 [@container_(max-height:6.25rem)]:py-0 [@container_(max-height:6.25rem)]:*:-outline-offset-2'
                : 'flex gap-2'
            }
          >
            <input
              ref={inputRef}
              id="chat-message"
              // Opening chat means "I want to type", so Drawer puts the focus here. Mouse/trackpad only, so a phone or
              // tablet doesn't throw its keyboard over the call. The sheet takes the focus itself.
              data-autofocus={!sheet && window.matchMedia?.('(pointer: fine)')?.matches ? '' : undefined}
              value={text}
              onChange={(e) => setText(e.target.value)}
              // The Enter that pressed "Back to everyone" or opened chat may still be down: its repeats would send what is typed here.
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.repeat) e.preventDefault();
              }}
              maxLength={MAX_CHAT_MESSAGE_LENGTH}
              placeholder={person ? fieldName : gone ? 'Send a message' : 'Message everyone'}
              aria-label={fieldName}
              aria-describedby={to ? 'chat-to-note' : undefined}
              className={`${sheet ? 'min-h-12' : 'min-h-10'} min-w-0 flex-1 rounded-lg border border-edge bg-control px-[16px] text-fg placeholder:text-fg-2 ${fieldText}`}
            />
            <button
              type="submit"
              aria-label="Send message"
              title="Send"
              className={`flex shrink-0 items-center justify-center rounded-lg border border-hairline bg-control text-fg enabled:hover:bg-hover disabled:text-fg-3 ${sheet ? 'min-h-12 w-[48px]' : 'min-h-10 w-[40px]'}`}
              disabled={!text.trim() || gone}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" />
              </svg>
            </button>
          </div>
        </div>
      </form>
    </>
  );
  if (sheet) {
    return (
      // The basis keeps the sheet from growing with every message. The margin is this box less half the file button's
      // 44 px and 2 px of slack: a focused file button scrolls to the top, clear of the block at the end whatever that holds.
      <div className="relative flex min-h-0 basis-[100dvh] flex-col overflow-y-auto [container-type:size] [&_[type=file]]:scroll-mb-[calc(100cqh-1.5rem)]">
        {content}
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col">{content}</div>
  );
}

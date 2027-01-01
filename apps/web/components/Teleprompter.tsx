'use client';

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { MAX_SCRIPT_LENGTH } from '@openmeet/protocol';
import { Button } from './ui/Button';

/**
 * A script to read from: its editor, and the text high on the stage, so the reader's eyeline stays near the camera.
 *
 * Each person's script is their own: the text lives in localStorage keyed by room, and nothing about it reaches the
 * recording. It leaves this browser only when a host presses Send to guests, and a script that arrives that way
 * replaces nothing until the person presses Use it.
 */

const key = (slug: string) => `om_prompter_${slug}`;

/** Whole minutes to read `text` aloud at 150 words a minute, a usual speaking pace. */
export function readingMinutes(text: string): number {
  // Words are what spaces separate, so a script in a language written
  // without them counts as one word and reads as a minute.
  return Math.ceil((text.match(/\S+/g)?.length ?? 0) / 150);
}

export interface Prompter {
  text: string;
  setText(text: string): void;
  size: number;
  setSize(px: number): void;
  speed: number;
  setSpeed(pxPerSecond: number): void;
  /** How strong the scrim behind the text on the stage is, 0 to 1. */
  backdrop: number;
  setBackdrop(alpha: number): void;
  minutes: number;
  /** The text is on the stage. */
  reading: boolean;
  setReading(on: boolean): void;
  /** Null until somebody chooses: whoever draws the text picks the place. */
  dock: 'top' | 'bottom' | null;
  setDock(dock: 'top' | 'bottom'): void;
}

export function usePrompter(slug: string): Prompter {
  // Read once and saved only by an edit: a save on mount from a second tab would put an old script over the newer one.
  const [text, write] = useState(() => {
    try {
      return localStorage.getItem(key(slug)) ?? '';
    } catch {
      return ''; // storage is closed: the script lasts for this page
    }
  });
  const [size, setSize] = useState(28);
  const [speed, setSpeed] = useState(40);
  const [backdrop, setBackdrop] = useState(0.85);
  const [reading, setReading] = useState(false);
  const [dock, setDock] = useState<Prompter['dock']>(null);
  const minutes = useMemo(() => readingMinutes(text), [text]);
  const setText = (next: string) => {
    write(next);
    // For good: text that came back to the stage with the next letter would take the focus from the field.
    if (!next.trim()) setReading(false);
    try {
      localStorage.setItem(key(slug), next);
    } catch {
      /* private mode — the script just doesn't persist */
    }
  };
  return { text, setText, size, setSize, speed, setSpeed, backdrop, setBackdrop, minutes, reading, setReading, dock, setDock };
}

function Slider({
  label,
  name,
  shown,
  min,
  max,
  value,
  onChange,
}: {
  label: string;
  /** What it is called where the word beside it is not seen. */
  name: string;
  shown: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2 text-sm/5 font-semibold text-fg">
        <label htmlFor={id}>{label}</label>
        <span className="font-mono text-xs/4 font-medium text-fg-2">{shown}</span>
      </div>
      <input
        id={id}
        type="range"
        aria-label={name}
        aria-valuetext={shown}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="ds-range"
        style={{ '--p': `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
      />
    </div>
  );
}

const sizeWord = (px: number) => (px < 24 ? 'Small' : px < 36 ? 'Medium' : px < 48 ? 'Large' : 'Extra large');
const speedWord = (pxPerSecond: number) => (pxPerSecond < 30 ? 'Slow' : pxPerSecond < 70 ? 'Medium' : 'Fast');

/** What the offer of the host's script says. `own`: there is a script that it would replace. */
function offerLine(incoming: string, hostName: string | null | undefined, own: boolean): string {
  return `${hostName ?? 'The host'} sent a script, about ${readingMinutes(incoming)} min to read.${own ? ' Using it replaces yours.' : ''}`;
}

function getsCopy(to: readonly string[]): string {
  if (to.length === 0) return 'Nobody else is here yet.';
  const who = to.length > 3 ? 'Everyone here' : new Intl.ListFormat('en-GB').format(to);
  return `${who} ${to.length === 2 || to.length === 3 ? 'get' : 'gets'} a copy. They can use it or ignore it.`;
}

/** The host's script, waiting beside what this person writes or reads. `onAnswer` gives the focus a place: both keys go with the offer. */
function Offer({
  prompter,
  incoming,
  onIncomingDone,
  hostName,
  onAnswer,
}: {
  prompter: Prompter;
  incoming: string;
  onIncomingDone: (() => void) | undefined;
  hostName: string | null | undefined;
  onAnswer(use: boolean): void;
}): ReactNode {
  const answer = (use: boolean) => {
    if (use) {
      // Here the host's script replaces this person's own: their click.
      prompter.setText(incoming);
      prompter.setReading(false);
    }
    onAnswer(use);
    onIncomingDone?.();
  };
  return (
    <div
      role="group"
      aria-label={`Script from ${hostName ?? 'the host'}`}
      className="flex flex-col gap-3 rounded-2xl border border-hairline bg-control p-4 text-sm/5 text-fg"
    >
      <p className="wrap-anywhere">{offerLine(incoming, hostName, !!prompter.text.trim())}</p>
      <div className="flex flex-wrap gap-2 max-sm:[&_button]:min-h-[44px]">
        <Button onClick={() => answer(true)}>Use it</Button>
        <Button kind="secondary" onClick={() => answer(false)}>
          Ignore
        </Button>
      </div>
    </div>
  );
}

export function PrompterEditor({
  prompter,
  incoming,
  onIncomingDone,
  hostName,
  send,
}: {
  prompter: Prompter;
  /** A script the host sent that this person has not answered; null when none. */
  incoming?: string | null | undefined;
  /** The person took the offered script or turned it down. */
  onIncomingDone?: (() => void) | undefined;
  /** The host's first name. */
  hostName?: string | null | undefined;
  /** Host only. `to`: who gets a copy, by first name. `onSend` is false when the script did not go out. */
  send?: { to: readonly string[]; onSend(text: string): boolean } | undefined;
}): ReactNode {
  const { text, setText, size, setSize, speed, setSpeed, backdrop, setBackdrop, minutes, setReading } = prompter;
  // What the last Send did. An edit clears it: the line is about the text that was sent.
  const [sent, setSent] = useState<boolean | null>(null);
  const keys = useRef<HTMLDivElement>(null);
  const empty = !text.trim();
  const tooLong = text.length > MAX_SCRIPT_LENGTH;
  const sendNote = tooLong
    ? `Too long to send: ${MAX_SCRIPT_LENGTH.toLocaleString('en-US')} characters at most.`
    : sent === true
      ? 'Sent. The others can use it or ignore it.'
      : sent === false
        ? 'Not sent: no connection. Try again in a moment.'
        : null;

  return (
    <>
      <div className="flex flex-col gap-4 p-4">
        {incoming != null && (
          <Offer
            prompter={prompter}
            incoming={incoming}
            onIncomingDone={onIncomingDone}
            hostName={hostName}
            // A letter typed on the page switches the microphone.
            onAnswer={() => keys.current?.querySelector('button')?.focus()}
          />
        )}
        <div className="flex flex-col gap-2">
          <label htmlFor="teleprompter-script" className="text-sm/5 font-semibold text-fg">
            Script
          </label>
          <textarea
            id="teleprompter-script"
            aria-describedby="teleprompter-hint"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setSent(null);
            }}
            placeholder="Paste your script or talking points…"
            className="block h-54 w-full resize-none rounded-lg border border-edge bg-control px-4 py-3 text-base/6 text-fg placeholder:text-fg-2 max-sm:h-36"
          />
          <p id="teleprompter-hint" className="text-sm/5 text-fg-2">
            {minutes > 0 && `About ${minutes} min to read. `}
            {`Your script stays in this browser${send ? ' until you send it' : ''}.`}
          </p>
        </div>
        <Slider label="Size" name="Text size" shown={sizeWord(size)} min={16} max={56} value={size} onChange={setSize} />
        <Slider label="Speed" name="Scroll speed" shown={speedWord(speed)} min={10} max={150} value={speed} onChange={setSpeed} />
        <Slider
          label="Backdrop"
          name="Backdrop opacity"
          shown={`${Math.round(backdrop * 100)}%`}
          min={30}
          max={100}
          value={Math.round(backdrop * 100)}
          onChange={(percent) => setBackdrop(percent / 100)}
        />
      </div>
      <div className="mt-auto flex flex-col gap-2 border-t border-hairline px-4 pt-3 pb-4 text-sm/5 text-fg-2">
        <div ref={keys} className="flex flex-wrap gap-2 max-sm:[&_button]:min-h-[44px]">
          <Button disabled={empty} onClick={() => setReading(true)}>
            Read on stage
          </Button>
          {send && (
            <Button kind="secondary" disabled={empty || tooLong || send.to.length === 0} onClick={() => setSent(send.onSend(text))}>
              Send to guests
            </Button>
          )}
        </div>
        {send && (
          <>
            <p className="wrap-anywhere">{getsCopy(send.to)}</p>
            {/* Mounted whether or not it has something to say: many screen
                readers skip a live region inserted along with its text. */}
            <div role="status">{sendNote && <p>{sendNote}</p>}</div>
          </>
        )}
      </div>
    </>
  );
}

const TICK_MS = 33;

const atEnd = (el: HTMLElement) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1;

/** Scrolls what is in `box` from its first line as it appears, until its end or a stop. */
function useScroll(speed: number) {
  const [scrolling, setScrolling] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  // The part of a pixel left over: at slow speeds a whole-pixel step per tick stutters.
  const carry = useRef(0);
  useEffect(() => {
    if (!scrolling) return;
    const id = setInterval(() => {
      const el = box.current;
      if (!el) return;
      carry.current += (speed * TICK_MS) / 1000;
      const step = Math.floor(carry.current);
      if (step < 1) return;
      carry.current -= step;
      el.scrollTop += step;
      if (atEnd(el)) setScrolling(false);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [scrolling, speed]);
  return { scrolling, setScrolling, box, carry };
}

/** The text over the stage, in a column that decides how much room it has. It scrolls from the first line as it appears. */
export function PrompterStage({
  prompter,
  bottom,
  onClose,
}: {
  prompter: Prompter;
  bottom: boolean;
  onClose: () => void;
}): ReactNode {
  const { text, size, speed, backdrop, setDock } = prompter;
  const { scrolling, setScrolling, box, carry } = useScroll(speed);
  const keys = useRef<HTMLDivElement>(null);

  useEffect(() => keys.current?.querySelector('button')?.focus(), []);

  return (
    <section
      aria-label="Teleprompter"
      className={`pointer-events-auto mx-auto flex min-h-0 w-full max-w-[720px] flex-col overflow-hidden rounded-2xl border border-hairline text-fg shadow-elev backdrop-blur ${bottom ? 'order-last mt-auto' : ''}`}
      // The scrim fades, never the whole box: the keys keep a dark row of their own.
      style={{ backgroundColor: `rgba(0, 0, 0, ${backdrop})` }}
    >
      <div
        ref={box}
        data-testid="prompter-text"
        // Reached with Tab, so that the arrow keys can scroll it.
        tabIndex={0}
        // Never lower than two lines and the padding round them.
        className="h-36 min-h-[calc(2.6em+1.5rem)] overflow-y-auto px-4 py-3 leading-[1.3] tracking-[-0.012em] focus-visible:-outline-offset-2 sm:px-6"
        style={{ fontSize: size }}
      >
        <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
        {/* Trailing space so the last line can scroll to the middle of the box. */}
        <div aria-hidden className="h-24" />
      </div>
      <div ref={keys} className="flex shrink-0 flex-wrap items-center gap-[8px] bg-scrim-strong p-[8px] max-sm:[&_button]:min-h-[44px] sm:px-6">
        <Button kind="secondary" size="sm" icon={scrolling ? 'pause' : 'play_arrow'} onClick={() => setScrolling((on) => !on)}>
          {scrolling ? 'Stop scrolling' : 'Start scrolling'}
        </Button>
        <Button
          kind="ghost"
          size="sm"
          icon="refresh"
          onClick={() => {
            if (box.current) box.current.scrollTop = 0;
            carry.current = 0;
          }}
        >
          Restart
        </Button>
        <Button
          kind="ghost"
          size="sm"
          icon={bottom ? 'vertical_align_top' : 'vertical_align_bottom'}
          onClick={() => setDock(bottom ? 'top' : 'bottom')}
        >
          {bottom ? 'Move to top' : 'Move to bottom'}
        </Button>
        <div className="ml-auto">
          <Button kind="ghost" size="sm" icon="close" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </section>
  );
}

// As high as half the window leaves beside the sheet's title, Show tools and the keys, so that those stay in view. The sheet
// is then as high as it may be, and what comes under the keys does not push them up.
const SHEET_TEXT =
  'h-[max(88px,50dvh-267px)] overflow-y-auto leading-[1.3] tracking-[-0.012em] whitespace-pre-wrap wrap-anywhere focus-visible:-outline-offset-2';
const SHEET_KEYS = 'flex flex-wrap gap-[8px] [&_button]:min-h-[48px] [&>button]:grow';

/** The text in the sheet, scrolling at once. An offer that comes meanwhile stands under the keys, so that none of them moves. */
function PrompterReading({
  prompter,
  incoming,
  onIncomingDone,
  hostName,
  onTop,
  onEdit,
}: {
  prompter: Prompter;
  incoming: string | null;
  onIncomingDone: (() => void) | undefined;
  hostName: string | null;
  onTop: () => void;
  onEdit: () => void;
}): ReactNode {
  const { scrolling, setScrolling, box } = useScroll(prompter.speed);
  const keys = useRef<HTMLDivElement>(null);
  const start = () => {
    box.current!.scrollTop = 0;
    setScrolling(true);
  };
  return (
    <section aria-label="Script" className="flex flex-col gap-[12px] p-4">
      {/* Reached with Tab, so that the arrow keys can scroll it. */}
      <div ref={box} data-testid="prompter-text" tabIndex={0} className={SHEET_TEXT} style={{ fontSize: prompter.size }}>
        {prompter.text}
        {/* Trailing space so the last line can scroll to the middle of the box. */}
        <div aria-hidden className="h-24" />
      </div>
      <div ref={keys} className={SHEET_KEYS}>
        <Button
          kind="secondary"
          icon={scrolling ? 'pause' : 'play_arrow'}
          // At the end it starts over: the next tick would only stop it.
          onClick={() => (!scrolling && atEnd(box.current!) ? start() : setScrolling(!scrolling))}
        >
          {scrolling ? 'Stop scrolling' : 'Start scrolling'}
        </Button>
        <Button kind="ghost" icon="vertical_align_top" aria-label="Top, move the script to the top of the screen" onClick={onTop}>
          Top
        </Button>
        <Button kind="ghost" onClick={onEdit}>
          Edit
        </Button>
      </div>
      {incoming !== null && (
        <Offer
          prompter={prompter}
          incoming={incoming}
          onIncomingDone={onIncomingDone}
          hostName={hostName}
          onAnswer={(use) => {
            if (use) start();
            keys.current?.querySelector('button')?.focus();
          }}
        />
      )}
    </section>
  );
}

/** A guest's teleprompter in the sheet of a phone: the host's offer, the text to read, or the editor. */
export function PrompterSheet({
  prompter,
  incoming,
  onIncomingDone,
  onOfferBelow,
  hostName,
  onTop,
}: {
  prompter: Prompter;
  incoming: string | null;
  onIncomingDone: (() => void) | undefined;
  /** Whether an offer waits under the keys of the text, where a low screen does not show it. */
  onOfferBelow: (below: boolean) => void;
  hostName: string | null;
  onTop: () => void;
}): ReactNode {
  const empty = !prompter.text.trim();
  const [editing, setEditing] = useState(false);
  // Kept, not worked out: the first letter that is typed does not take the field away.
  if (!editing && empty && incoming === null) setEditing(true);
  // An offer that waited as the sheet opened comes first. One that comes later takes no line from somebody who reads.
  const [offerFirst, setOfferFirst] = useState(incoming !== null);
  if (offerFirst && incoming === null) setOfferFirst(false);
  // While somebody writes, the editor shows the offer itself.
  const view = editing ? 'edit' : incoming !== null && (offerFirst || empty) ? 'offer' : 'read';
  const offerBelow = view === 'read' && incoming !== null;
  useEffect(() => {
    onOfferBelow(offerBelow);
    return () => onOfferBelow(false);
  }, [offerBelow]);
  const box = useRef<HTMLDivElement>(null);
  const drawn = useRef(view);
  useEffect(() => {
    if (drawn.current === view) return;
    drawn.current = view;
    // The key that was pressed is gone, and on the page itself one letter switches the microphone. The offer takes the
    // focus itself: on Use it, a press that was meant for another key would replace the script.
    if (document.activeElement !== document.body) return;
    box.current?.querySelector<HTMLElement>({ edit: empty ? 'button' : 'textarea', offer: 'section', read: 'button' }[view])?.focus();
  }, [view]);
  return (
    <div ref={box} className="contents">
      {view === 'edit' ? (
        <>
          <PrompterEditor prompter={prompter} incoming={incoming} onIncomingDone={onIncomingDone} hostName={hostName} />
          <div className={`px-4 pb-4 ${SHEET_KEYS}`}>
            <Button kind="secondary" disabled={empty} onClick={() => setEditing(false)}>
              Done
            </Button>
          </div>
        </>
      ) : view === 'read' ? (
        <PrompterReading
          prompter={prompter}
          incoming={incoming}
          onIncomingDone={onIncomingDone}
          hostName={hostName}
          onTop={onTop}
          onEdit={() => setEditing(true)}
        />
      ) : (
        incoming !== null && (
          <section tabIndex={-1} aria-label={`Script from ${hostName ?? 'the host'}`} className="flex flex-col gap-[12px] p-4">
            <p className="text-sm/5 text-fg-2 wrap-anywhere">{offerLine(incoming, hostName, !empty)}</p>
            <div tabIndex={0} className={`${SHEET_TEXT} text-fg-2`} style={{ fontSize: prompter.size }}>
              {incoming}
            </div>
            <div className={SHEET_KEYS}>
              <Button
                onClick={() => {
                  // The one place here where the host's script replaces this person's own: their click.
                  prompter.setText(incoming);
                  prompter.setReading(false);
                  onIncomingDone?.();
                }}
              >
                Use it
              </Button>
              <Button kind="ghost" onClick={() => onIncomingDone?.()}>
                Ignore
              </Button>
            </div>
          </section>
        )
      )}
    </div>
  );
}

/** The record-alone page's panel, over a page with no drawer: the editor, or the text in its place. */
export function Teleprompter({ slug, onClose }: { slug: string; onClose: () => void }): ReactNode {
  const prompter = usePrompter(slug);
  const panel = useRef<HTMLElement>(null);
  return (
    <div className="theme-dark flex h-full flex-col items-center p-2 sm:p-4">
      {prompter.reading ? (
        <PrompterStage
          prompter={prompter}
          bottom={prompter.dock === 'bottom'}
          onClose={() => {
            prompter.setReading(false);
            // Its button goes with it, and a letter typed on the page switches the microphone.
            setTimeout(() => panel.current?.focus());
          }}
        />
      ) : (
        <section
          ref={panel}
          tabIndex={-1}
          aria-label="Teleprompter"
          className="pointer-events-auto flex min-h-0 w-full max-w-[360px] flex-col rounded-2xl border border-hairline bg-surface text-fg shadow-elev"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline py-2 pr-2 pl-4">
            <h2 className="min-w-0 text-sm/5 font-semibold wrap-anywhere">Teleprompter</h2>
            <Button kind="ghost" icon="close" onClick={onClose}>
              <span className="sr-only">Close teleprompter</span>
            </Button>
          </div>
          <div className="min-h-0 overflow-y-auto">
            <PrompterEditor prompter={prompter} />
          </div>
        </section>
      )}
    </div>
  );
}

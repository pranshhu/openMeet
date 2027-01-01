'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { MAX_RUNDOWN_LENGTH, loadRundown, parseRundown, saveRundown, type Segment } from '@/lib/rundown';
import { formatTimecode } from '@/lib/sync-report';
import { Icon } from './Icon';
import { Button } from './ui/Button';

export interface RundownState {
  text: string;
  setText(text: string): void;
  segments: readonly Segment[];
  /** The segment that is running; null until one is started in this take. */
  index: number | null;
  /** The segment chosen to start next, when it is not the one that follows. */
  picked: number | null;
  /** When the running segment started, on this page's clock. */
  since: number;
  pick(i: number): void;
  /** Runs segment `i` and adds a chapter marker with its name. */
  start(i: number): void;
}

/**
 * The host's running order for a show: written between takes, stepped through during one, so that a take's chapters
 * file is its rundown with the real times. Host-only and never sent: the text lives in localStorage keyed by room.
 * The place in the show is kept here, by whoever outlives the panel, which is gone while its tab is closed.
 */
export function useRundown(slug: string, recording: boolean, onMark: (label: string) => void): RundownState {
  const [text, write] = useState(() => loadRundown(slug));
  const segments = useMemo(() => parseRundown(text), [text]);
  const [index, setIndex] = useState<number | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [since, setSince] = useState(0);
  // Every take starts its rundown over.
  useEffect(() => {
    if (!recording) {
      setIndex(null);
      setPicked(null);
    }
  }, [recording]);
  return {
    text,
    setText(next) {
      write(next);
      saveRundown(slug, next);
    },
    segments,
    index,
    picked,
    since,
    pick: setPicked,
    start(i) {
      const segment = segments[i];
      if (!segment) return;
      setIndex(i);
      setPicked(null);
      setSince(Date.now());
      onMark(segment.name);
    },
  };
}

/** The place in `segments` of the one that Start segment starts. */
const nextOf = ({ index, picked }: RundownState) => picked ?? (index === null ? 0 : index + 1);

/** How long the running segment has run. It draws the component that asks once a second, and nothing above it. */
function useElapsed(since: number): number {
  const [elapsed, setElapsed] = useState(() => Date.now() - since);
  useEffect(() => {
    let id: ReturnType<typeof setTimeout>;
    // On the segment's own whole seconds, so that the panel and the stage always show the same time.
    const tick = () => {
      const ran = Date.now() - since;
      setElapsed(ran);
      id = setTimeout(tick, 1000 - (ran % 1000));
    };
    tick();
    return () => clearTimeout(id);
  }, [since]);
  return elapsed;
}

/** Whole seconds: a segment a few milliseconds past its length is not over yet. */
const secondsOver = (elapsed: number, plannedMs: number | null) =>
  plannedMs === null ? 0 : Math.floor((elapsed - plannedMs) / 1000);

const against = (elapsed: number, plannedMs: number | null) =>
  `${formatTimecode(elapsed)}${plannedMs === null ? '' : ` / ${formatTimecode(plannedMs)}`}`;

function SegmentClock({ since, plannedMs }: { since: number; plannedMs: number | null }) {
  const elapsed = useElapsed(since);
  const over = secondsOver(elapsed, plannedMs);
  // aria-live off, like the take's own clock: read out every second it would
  // drown out the announcements that matter.
  return (
    <span role="timer" aria-live="off" className="shrink-0 font-mono font-medium text-fg-2">
      {against(elapsed, plannedMs)}
      {/* In words as well as in colour. */}
      {over > 0 && <span className="text-warn">{` ${formatTimecode(over * 1000)} over`}</span>}
    </span>
  );
}

export function RundownPanel({
  rundown,
  recording,
  take,
}: {
  rundown: RundownState;
  recording: boolean;
  take: number | undefined;
}): ReactNode {
  const { text, setText, segments, index, since, pick, start } = rundown;
  const planned = segments.reduce((sum, s) => sum + (s.plannedMs ?? 0), 0);
  if (!recording) {
    return (
      <div className="flex flex-col gap-2 p-4 text-sm/5 text-fg-2">
        <label htmlFor="rundown-segments" className="font-semibold text-fg">
          Rundown segments
        </label>
        <p id="rundown-hint">
          One segment per line; end a line with its planned length, like 2:00. During a take, each segment you start adds a chapter marker.
        </p>
        <textarea
          id="rundown-segments"
          aria-describedby="rundown-hint"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={MAX_RUNDOWN_LENGTH}
          placeholder={'Intro 2:00\nInterview 20:00\nQuestions'}
          className="block h-54 w-full resize-none rounded-lg border border-edge bg-control px-4 py-3 text-base/6 text-fg placeholder:text-fg-2 max-sm:h-36"
        />
        {/* What was understood: a length typed another way is part of the name. */}
        {segments.length > 0 && (
          <p>
            {`${segments.length} segment${segments.length === 1 ? '' : 's'}${
              planned ? `, ${formatTimecode(planned)} planned` : ''
            }`}
          </p>
        )}
      </div>
    );
  }
  if (segments.length === 0) {
    return <p className="p-4 text-sm/5 text-fg-2">No rundown for this room. Write one before the next take.</p>;
  }
  const target = nextOf(rundown);
  const next = segments[target];
  return (
    <>
      <div className="flex flex-col gap-2 p-4 text-sm/5">
        {/* The role: Safari takes it from a list drawn without bullets. */}
        <ul role="list" aria-label="Rundown segments" className="flex flex-col gap-2">
          {segments.map((s, i) => {
            const current = i === index;
            return (
              <li
                key={i}
                aria-current={current || undefined}
                className={`flex min-h-12 items-center gap-3 rounded-lg border bg-control px-3 py-2 ${current ? 'border-fg' : 'border-hairline'}`}
              >
                <Icon name={current ? 'play_arrow' : 'schedule'} size={20} className="shrink-0 text-fg-2" />
                {/* A name that leaves no room for its time has the time under it. */}
                <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3">
                  <span className="min-w-0 font-semibold text-fg wrap-anywhere">{s.name}</span>
                  {current ? (
                    <SegmentClock since={since} plannedMs={s.plannedMs} />
                  ) : (
                    s.plannedMs !== null && (
                      <span className="shrink-0 font-mono font-medium text-fg-2">{formatTimecode(s.plannedMs)}</span>
                    )
                  )}
                </span>
              </li>
            );
          })}
        </ul>
        {planned > 0 && (
          <p className="flex items-center justify-between gap-2 px-3 font-semibold text-fg-2">
            Planned total <span className="font-mono font-medium text-fg">{formatTimecode(planned)}</span>
          </p>
        )}
      </div>
      <div className="mt-auto flex flex-col gap-2 border-t border-hairline px-4 pt-3 pb-4 text-sm/5 text-fg-2 max-sm:[&_button]:min-h-[44px]">
        {/* A status, so that a press of Start segment is heard. */}
        <p role="status" className="wrap-anywhere">
          {next ? `Next: ${next.name}` : 'Last segment'}
        </p>
        {/* Choosing here starts nothing: a keyboard moves through a list one row
            at a time, and a row passed on the way must not become a marker. */}
        <select
          aria-label="Segment to start next"
          title="Segment to start next"
          value={next ? target : ''}
          onChange={(e) => pick(Number(e.target.value))}
          className="ds-select w-full min-w-0 max-sm:min-h-11"
        >
          {!next && (
            <option value="" disabled>
              End of the rundown
            </option>
          )}
          {segments.map((s, i) => (
            <option key={i} value={i}>
              {`${i + 1}. ${optionName(s.name)}`}
            </option>
          ))}
        </select>
        {/* Always here, so pressing it again and again never loses the
            keyboard's place; after the last segment it is switched off. */}
        <Button block disabled={!next} onClick={() => start(target)}>
          Start segment
        </Button>
        <p>{`Each segment you start adds a marker to ${take === undefined ? 'the take' : `Take ${take}`}.`}</p>
      </div>
    </>
  );
}

/** The running segment on the stage, in one line: a long name is cut short there, its time never. */
export function RundownChip({ rundown }: { rundown: RundownState }): ReactNode {
  const current = rundown.index === null ? undefined : rundown.segments[rundown.index];
  return current && <Chip segment={current} next={rundown.segments[nextOf(rundown)]} since={rundown.since} />;
}

function Chip({ segment, next, since }: { segment: Segment; next: Segment | undefined; since: number }) {
  const elapsed = useElapsed(since);
  const over = secondsOver(elapsed, segment.plannedMs);
  return (
    <div
      data-testid="rundown-chip"
      className={`inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border bg-scrim-strong px-3 text-sm/5 font-semibold text-fg sm:px-4 ${over > 0 ? 'border-warn' : 'border-hairline'}`}
    >
      <Icon name={over > 0 ? 'warning' : 'schedule'} size={16} className={`shrink-0 ${over > 0 ? 'text-warn' : 'text-fg-2'}`} />
      <span className="flex min-w-0 whitespace-pre">
        <span className="truncate">{over > 0 ? segment.name : `Now: ${segment.name}`}</span>
        {' · '}
        <span role="timer" aria-live="off" className="shrink-0">
          <span className="font-mono font-medium">
            {over > 0 ? formatTimecode(over * 1000) : against(elapsed, segment.plannedMs)}
          </span>
          {over > 0 && ' over'}
        </span>
      </span>
      {/* It gives up its room first. */}
      {next && over <= 0 && <span className="min-w-0 shrink-999 truncate font-normal text-fg-2">{`Next: ${next.name}`}</span>}
    </div>
  );
}

// A native list is as wide as its longest row, so a long name is cut there.
// The marker and the row above the list carry it whole.
function optionName(name: string): string {
  return name.length > 30 ? `${name.slice(0, 29)}…` : name;
}

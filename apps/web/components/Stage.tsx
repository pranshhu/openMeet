'use client';

import type { CSSProperties, ReactNode } from 'react';
import { VideoTile } from './VideoTile';
import { Icon } from './Icon';
import { Button } from './ui/Button';

export interface StageFeed {
  /** 'local' or the peerId. The React key, so a <video> stays its person's own when somebody leaves. */
  id: string;
  stream: MediaStream | null;
  name: string;
  /** The person's own title, a second line on the name tag. */
  title?: string;
  muted: boolean;
  camOff: boolean;
  isHost?: boolean | undefined;
  /** Never set on the viewer's own feed. */
  micOff?: boolean | undefined;
  notRecorded?: boolean | undefined;
  /** Takes the place of "Not recorded" on the tile. */
  laneChip?: ReactNode;
  /** The connection to this person is lost: an overlay, the <video> stays. */
  reconnecting?: boolean | undefined;
  presence?: ReactNode;
  /** Flip the picture, for your own camera. Display only. */
  mirror?: boolean;
  /** How loud this feed plays in this tab, 0 to 1; 1 when left out. */
  volume?: number;
}

function feedProps(f: StageFeed) {
  return {
    stream: f.stream,
    muted: f.muted,
    label: f.name,
    camOff: f.camOff,
    ...(f.title ? { title: f.title } : {}),
    ...(f.isHost ? { isHost: true } : {}),
    ...(f.micOff ? { micOff: true } : {}),
    ...(f.notRecorded ? { notRecorded: true } : {}),
    ...(f.laneChip !== undefined ? { laneChip: f.laneChip } : {}),
    ...(f.reconnecting ? { reconnecting: true } : {}),
    // Avoid passing an explicit `presence: undefined` (exactOptionalPropertyTypes).
    ...(f.presence !== undefined ? { presence: f.presence } : {}),
    ...(f.mirror ? { mirror: true } : {}),
    ...(f.volume !== undefined ? { volume: f.volume } : {}),
  };
}

interface StageProps {
  local: StageFeed;
  remote: StageFeed | null; // null while alone
  /** Additional remotes beyond the first. Non-empty means a mesh call. */
  others?: StageFeed[];
  remoteScreen: MediaStream | null; // peer's shared screen (viewer side)
  /** Drawn at the top right of `remoteScreen`. */
  screenChip?: ReactNode;
  /** Screens beyond the first one, drawn beside it. `own`: it is what this viewer shares. `chip` as `screenChip`. */
  otherScreens?: { stream: MediaStream; label: string; muted?: boolean; own?: boolean; chip?: ReactNode }[];
  localScreen?: MediaStream | null; // our own shared screen (self-preview)
  localPresenting: boolean;
  /** A producer, a Present-only device and somebody whose video has not arrived have no tile here, and all can see the screen. */
  hasViewers?: boolean | undefined;
  presenterName?: string;
  screenLabel?: string;
  /** Who shares `remoteScreen`, as a sentence. */
  sharingNote?: string | undefined;
  /** Whether what this viewer shares is recorded: on the card, or over their own shared picture. */
  ownNote?: string | undefined;
  /** A red dot before `ownNote`: it is being recorded now. */
  ownNoteLive?: boolean | undefined;
  /** The keys that turn the slides, under this viewer's own shared picture. */
  slideStrip?: ReactNode;
  /** Drawn as the first tile. */
  card?: ReactNode;
  companion?: boolean | undefined;
  onStopPresenting?: () => void;
  /** Given while this viewer has incoming video off: a remote screen is covered by a note with this way back. */
  onShowVideo?: (() => void) | undefined;
}

/** The widest 16:9 tile of which `count` fit the container, 12 px apart. */
export function tileWidth(count: number): string {
  const widths = Array.from({ length: count }, (_, i) => {
    const cols = i + 1;
    const rows = Math.ceil(count / cols);
    return `min((100cqw - ${(cols - 1) * 12}px) / ${cols}, (100cqh - ${(rows - 1) * 12}px) / ${rows} * 16 / 9)`;
  });
  // 1 px less, so that a rounding error never wraps a row early.
  return `calc(max(${widths.join(', ')}) - 1px)`;
}

// Two people on a phone: over each other in a tall stage, as wide as it, and side by side in a low one, as above a sheet.
// 13 px, not 12: a rounding error never wraps the row.
const PAIR =
  'max-[640px]:aspect-[2/3] max-[640px]:w-[min((100cqw-13px)/2,100cqh*2/3)] max-[640px]:[@container(orientation:portrait)]:aspect-auto max-[640px]:[@container(orientation:portrait)]:w-full';
const PAIR_HEIGHT = [
  'max-[640px]:[@container(orientation:portrait)]:h-[calc((100cqh-12px)*0.62)]',
  'max-[640px]:[@container(orientation:portrait)]:h-[calc((100cqh-12px)*0.38)]',
];

/** A sentence at the top left of a shared picture. It wraps: it may be a promise about privacy, which is never cut off. */
const PILL = 'rounded-lg bg-scrim px-2 py-1 text-xs/4 font-semibold wrap-anywhere @[320px]:px-3 @[320px]:text-sm/5';
/** What stays free at its right; beside a chip that is the chip's icon, and from 24rem on its words. */
const BESIDE = { nothing: 'mr-1 @[320px]:mr-3', chip: 'mr-9 @[320px]:mr-16 @[24rem]:mr-48' };

/**
 * One tree for every layout: the shared screens, if there are any, and then one
 * container with everybody's tiles, other people first and yourself last. A
 * layout only changes classes: another tree or a wrapper here would mount every
 * <video> again.
 *  - nobody shares: tiles of one size fill the stage, however many people there are; two on a phone have sizes of their own.
 *  - somebody shares: from md up, and from sm up in landscape, the people are a
 *    column beside the screens, below that one low row under them. Somebody who shares their computer's
 *    screen sees a card with a Stop button instead of a picture of itself;
 *    whoever shares a rear camera or a file passes `localScreen` and sees it.
 * Pure layout — no media logic.
 */
export function Stage({
  local,
  remote,
  others = [],
  remoteScreen,
  screenChip,
  otherScreens = [],
  localScreen,
  localPresenting,
  hasViewers,
  presenterName,
  screenLabel: screenLabelProp,
  sharingNote,
  ownNote,
  ownNoteLive,
  slideStrip,
  card,
  companion,
  onStopPresenting,
  onShowVideo,
}: StageProps) {
  const presenting = !!remoteScreen || localPresenting;
  const everyoneElse = [...(remote ? [remote] : []), ...others];
  const viewers = hasViewers ?? everyoneElse.length > 0;
  const presenter = presenterName ?? remote?.name?.split(' — ')[0];
  const screenLabel =
    screenLabelProp ??
    (remoteScreen
      ? (presenter ? `${presenter}’s screen` : 'Shared screen')
      : 'Your screen');
  const screens = [
    {
      // The first screen of somebody else, or else this viewer's own; null is a computer's screen, which has a card.
      stream: remoteScreen ?? localScreen ?? null,
      label: screenLabel,
      muted: companion ? true : !remoteScreen,
      own: !remoteScreen,
      chip: remoteScreen && screenChip,
    },
    ...otherScreens,
  ];
  // A Present-only device has no camera, so it sees its own tile only while there is nothing else to see.
  const tiles = companion && (presenting || everyoneElse.length > 0) ? everyoneElse : [...everyoneElse, local];
  const pair = tiles.length === 2 && !presenting && !card;
  const note = ownNote && (
    <>
      {ownNoteLive && <span aria-hidden="true" className="mr-2 inline-block size-2 rounded-full bg-rec align-middle" />}
      {ownNote}
    </>
  );

  return (
    // With a card that large text made too tall this box scrolls, not the tiles' own: `cqw` counts a scrollbar as room for tiles.
    <div className={`absolute inset-0 flex gap-[12px] p-4 ${presenting ? 'flex-col md:flex-row sm:landscape:flex-row' : ''} ${card ? 'overflow-y-auto' : ''}`}>
      {presenting && (
        <div key="screens" className="flex min-h-0 min-w-0 flex-1 flex-col gap-[12px] md:flex-row sm:landscape:flex-row">
          {screens.map(({ stream, label, muted, own, chip }, i) => {
            const says = own ? note : i === 0 && sharingNote;
            return (
              // Keyed by its stream, so a screen plays on when another share starts or stops.
              <div
                key={stream?.id ?? 'card'}
                className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-hairline bg-surface"
              >
                {stream ? (
                  <VideoTile
                    stream={stream}
                    muted={muted ?? false}
                    label={label}
                    fit="contain"
                    className={`min-h-0 w-full flex-1 ${own && slideStrip ? 'rounded-b-none' : ''}`}
                    presence={says && <span className={`${PILL} ${chip ? BESIDE.chip : BESIDE.nothing}`}>{says}</span>}
                    laneChip={chip}
                  />
                ) : (
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-2 overflow-y-auto p-4 text-center">
                    <Icon name="present" size={64} className="mb-2 shrink-0 text-fg-2" />
                    <span className="-mx-2 text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em] text-fg">You’re sharing your screen{companion && ' from this device'}</span>
                    {companion ? (
                      <span className="text-base/6 text-fg-2">{viewers && 'Everyone in the call can see it. '}This device has no camera or microphone.</span>
                    ) : (
                      viewers && <span className="text-base/6 text-fg-2">Everyone in the call can see your screen.</span>
                    )}
                    {note && <span className="text-base/6 text-fg">{note}</span>}
                    {onStopPresenting && (
                      <div className="-mx-4 mt-4 shrink-0">
                        <Button kind="secondary" size="lg" icon="stop_screen_share" onClick={onStopPresenting}>
                          Stop sharing
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                {/* Laid over the tile, not in its place: the tile still plays the
                    shared screen's sound. */}
                {i === 0 && remoteScreen && onShowVideo && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center-safe gap-2 overflow-y-auto rounded-2xl bg-surface p-4 text-center">
                    <Icon name="present" size={40} className="mb-2 shrink-0 text-fg-2" />
                    <span className="max-w-full text-xl/7 font-semibold text-fg wrap-anywhere">{label}</span>
                    <span className="text-sm/5 text-fg-2">Incoming video is off, so you can’t see it.</span>
                    <div className="mt-4 shrink-0">
                      <Button size="lg" onClick={onShowVideo}>
                        Show video
                      </Button>
                    </div>
                  </div>
                )}
                {own && slideStrip}
              </div>
            );
          })}
        </div>
      )}
      {(card || tiles.length > 0) && (
        <div
          key="tiles"
          className={`flex flex-wrap justify-center gap-[12px] [container-type:size] ${presenting ? 'h-[96px] w-full shrink-0 md:h-full md:w-[min(345px,40%)] sm:landscape:h-full sm:landscape:w-[min(345px,40%)]' : 'size-full'} ${card ? 'content-center-safe items-center' : 'content-center'}`}
          style={{ '--tile': tileWidth(tiles.length + (card ? 1 : 0)) } as CSSProperties}
        >
          {/* At a tile's size at least: large text makes it taller. Never too narrow to read. */}
          {card && (
            <div key="card" className="flex min-h-[calc(var(--tile)*9/16)] w-(--tile) min-w-[min(100%,20rem)] shrink-0">
              {card}
            </div>
          )}
          {tiles.map((f, i) => (
            <VideoTile
              key={f.id}
              {...feedProps(f)}
              className={`aspect-video w-(--tile) shrink-0 ${pair ? `${PAIR} ${PAIR_HEIGHT[i]}` : ''}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

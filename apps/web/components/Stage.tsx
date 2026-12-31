'use client';

import type { CSSProperties, ReactNode } from 'react';
import { VideoTile } from './VideoTile';
import { Icon } from './Icon';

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
  /** Screens beyond the first one, drawn beside it. */
  otherScreens?: { stream: MediaStream; label: string; muted?: boolean }[];
  localScreen?: MediaStream | null; // our own shared screen (self-preview)
  localPresenting: boolean;
  /** A producer, a Present-only device and somebody whose video has not arrived have no tile here, and all can see the screen. */
  hasViewers?: boolean | undefined;
  presenterName?: string;
  screenLabel?: string;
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

/**
 * Derives the layout from the available feeds, other people first and yourself
 * last in both:
 *  - presenting (a screen is live): the screen + cameras (desktop column /
 *    mobile floating peer PiP). A desktop
 *    screen sharer sees a "You're presenting" placeholder with a Stop button
 *    instead of a self-mirror; whoever presents a rear camera or a file
 *    passes `localScreen` and sees what it is showing.
 *  - otherwise: tiles of one size in one container, however many people there
 *    are. Another tree or a wrapper here would mount every <video> again.
 * Pure layout — no media logic.
 */
export function Stage({
  local,
  remote,
  others = [],
  remoteScreen,
  otherScreens = [],
  localScreen,
  localPresenting,
  hasViewers,
  presenterName,
  screenLabel: screenLabelProp,
  companion,
  onStopPresenting,
  onShowVideo,
}: StageProps) {
  const presenting = !!remoteScreen || localPresenting;
  const everyoneElse = [...(remote ? [remote] : []), ...others];
  const viewers = hasViewers ?? everyoneElse.length > 0;
  // The peer's screen if we're viewing, else our own (self-preview).
  const screen = remoteScreen ?? localScreen ?? null;
  const presenter = presenterName ?? remote?.name?.split(' — ')[0];
  const screenLabel =
    screenLabelProp ??
    (remoteScreen
      ? (presenter ? `${presenter}'s screen` : 'Shared screen')
      : 'Your screen');

  if (presenting) {
    const cams = [...everyoneElse, ...(!companion ? [local] : [])];
    const firstScreen = (
      <>
        {screen ? (
          <VideoTile
            stream={screen}
            muted={companion ? true : !remoteScreen}
            label={screenLabel}
            fit="contain"
            className="h-full w-full"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-2xl bg-[#3c4043] px-4 text-center ring-1 ring-white/5">
            <Icon name="present" size={40} className="mb-2 text-[#8ab4f8]" />
            <span className="text-lg font-medium text-white">You’re presenting</span>
            {viewers && (
              <span className="text-sm text-white/70">
                Everyone in the call can see what you’re sharing.
              </span>
            )}
            {onStopPresenting && (
              <button
                type="button"
                onClick={onStopPresenting}
                className="mt-4 rounded-full bg-[#8ab4f8] px-6 py-3 text-sm font-medium text-[#062e6f] transition-colors hover:bg-[#aecbfa] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Stop presenting
              </button>
            )}
          </div>
        )}
        {/* Laid over the tile, not in its place: the tile still plays the
            shared screen's sound. */}
        {remoteScreen && onShowVideo && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-2xl bg-[#3c4043] px-4 text-center ring-1 ring-white/5">
            <Icon name="present" size={40} className="mb-2 text-[#8ab4f8]" />
            <span className="max-w-full text-lg font-medium text-white wrap-anywhere">{screenLabel}</span>
            <span className="text-sm text-white/70">Incoming video is off, so you can’t see it.</span>
            <button
              type="button"
              onClick={onShowVideo}
              className="mt-4 rounded-full bg-[#8ab4f8] px-6 py-3 text-sm font-medium text-[#062e6f] transition-colors hover:bg-[#aecbfa] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              Show video
            </button>
          </div>
        )}
      </>
    );
    return (
      <div className="flex h-full w-full flex-col gap-2 p-2 md:flex-row">
        {/* Screen spotlight */}
        <div className="relative min-h-0 flex-1">
          {otherScreens.length > 0 ? (
            <div className="flex h-full w-full flex-col gap-2 md:flex-row">
              <div className="relative min-h-0 min-w-0 flex-1">{firstScreen}</div>
              {otherScreens.map((o) => (
                <div key={o.stream.id} className="min-h-0 min-w-0 flex-1">
                  <VideoTile
                    stream={o.stream}
                    muted={o.muted ?? false}
                    label={o.label}
                    fit="contain"
                    className="h-full w-full"
                  />
                </div>
              ))}
            </div>
          ) : (
            firstScreen
          )}
          {/* Mobile: floating PiP of the peer over the screen */}
          {remote && (
            <div className="absolute bottom-4 right-4 z-10 w-28 overflow-hidden [--om-marks-top:initial] rounded-xl shadow-lg ring-1 ring-white/15 md:hidden">
              <VideoTile {...feedProps(remote)} className="aspect-video w-full" />
            </div>
          )}
        </div>
        {/* Desktop: camera side column */}
        {cams.length > 0 && (
          <div className="hidden shrink-0 flex-col gap-2 md:flex md:w-52 lg:w-60">
            {cams.map((c) => (
              <VideoTile key={c.id} {...feedProps(c)} className="aspect-video w-full" />
            ))}
          </div>
        )}
      </div>
    );
  }

  // A Present-only device has no camera, so it sees its own tile only while nobody else has one.
  const tiles = companion && everyoneElse.length > 0 ? everyoneElse : [...everyoneElse, local];
  return (
    <div className="absolute inset-0 p-4">
      <div
        key="tiles"
        className="flex h-full flex-wrap content-center justify-center gap-[12px] [container-type:size]"
        style={{ '--tile': tileWidth(tiles.length) } as CSSProperties}
      >
        {tiles.map((f) => (
          <VideoTile key={f.id} {...feedProps(f)} className="aspect-video w-(--tile) shrink-0" />
        ))}
      </div>
    </div>
  );
}

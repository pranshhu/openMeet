'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode, SyntheticEvent } from 'react';
import { followSpeaker } from '@/lib/speaker';
import { Icon } from './Icon';
import { initials } from './ui/Avatar';

/** What a tile without a picture shows for the person: the host's note after the name is no part of it. */
export function initial(label: string): string {
  const name = label.split(' — ')[0]!;
  return initials(name) || (name.match(/[0-9]/)?.[0] ?? '?');
}

export function VideoTile({
  stream,
  muted,
  label,
  title,
  presence,
  isHost,
  micOff,
  notRecorded,
  laneChip,
  reconnecting,
  camOff = false,
  fit = 'cover',
  // Outer-box sizing. Default 16:9 (waiting room); the stage passes the width of
  // its tiles, or 'h-full w-full' for a shared screen that fills its place.
  className = 'aspect-video w-full',
  // Width cap for the name tag, which truncates to it. The waiting room passes a
  // tighter one, and the lobby preview hides the tag.
  tagClassName = 'max-w-[calc(100%-0.5rem)] @[320px]:max-w-[calc(100%-1.5rem)]',
  // Flip the picture like a mirror, as a self-view should be. Display only: the
  // stream (and so the recording) is untouched.
  mirror = false,
  // How loud this tile plays in this tab, 0 to 1. It is the element's own
  // volume: nobody else hears it, and a recorder reads the stream, never
  // this element.
  volume = 1,
}: {
  stream: MediaStream | null;
  muted: boolean;
  label: string;
  /** The person's own title, a second line under the name. Not shown in a narrow tile. */
  title?: string;
  /** The marks at the top left: a raised hand and a reaction. */
  presence?: ReactNode;
  isHost?: boolean | undefined;
  /** This person's microphone is off. Never set on your own tile: your Mic key says it. */
  micOff?: boolean | undefined;
  notRecorded?: boolean | undefined;
  /** Drawn at the top right as given, in place of "Not recorded". */
  laneChip?: ReactNode;
  /** The connection to this person is lost: said over the picture, which stays mounted. */
  reconnecting?: boolean | undefined;
  camOff?: boolean;
  fit?: 'cover' | 'contain';
  className?: string;
  tagClassName?: string;
  mirror?: boolean;
  volume?: number;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  // Whether the picture the element holds is taller than wide (a phone held
  // upright). Such a picture is drawn whole, as a contained one is, instead of as
  // a band across its middle.
  const [tall, setTall] = useState(false);
  const whole = fit === 'contain' || tall;
  const showVideo = !!stream && !camOff;
  // The black box belongs to a picture that is shown; a tile with the camera off
  // keeps the colour every such tile has.
  const black = fit === 'contain' || (tall && showVideo);
  // Not wrapped: without a title, tests find the tile through the label's parent, which is the tag.
  const tagLine = (
    <>
      {isHost && (
        <span className="mr-1.5 inline-block rounded-md bg-(--white) px-1.5 align-middle text-xs/4 text-(--stage-0) @[320px]:mr-2 @[320px]:rounded-lg @[320px]:px-2 @[320px]:py-0.5">
          Host
        </span>
      )}
      {label}
    </>
  );

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A stream that is new, or gone, has not told its size yet.
    setTall(false);
    // Assign AND clear. Only assigning meant a tile whose stream went away kept
    // rendering the last frame of a dead stream — e.g. after the peer left or
    // the call was torn down — so the UI showed video that no longer existed.
    el.srcObject = stream ?? null;
    if (!stream) return;
    // An element given a stream that lists a video track waits for that
    // track's first frame before it plays anything, sound included. When the
    // track is taken out first (the other side was told not to send it), the
    // wait never ends, so the element is given the stream as it then stands.
    // One that already plays is left alone: loading it again would cut the sound.
    const reload = () => {
      if (el.readyState === 0) el.srcObject = stream;
    };
    stream.addEventListener('removetrack', reload);
    return () => stream.removeEventListener('removetrack', reload);
  }, [stream]);

  // A tile that sounds plays through the speaker the person chose. A muted one
  // (their own camera, the lobby preview) plays nothing, so it is left alone.
  useEffect(() => {
    const el = ref.current;
    if (!el || muted) return;
    return followSpeaker(el);
  }, [muted]);

  // The element reports its picture size when it first knows it and when it
  // changes. It is read there, not per frame.
  const readShape = ({ currentTarget: v }: SyntheticEvent<HTMLVideoElement>) =>
    setTall(v.videoWidth > 0 && v.videoHeight > v.videoWidth);

  useEffect(() => {
    if (ref.current) ref.current.volume = volume;
  }, [volume]);

  // The palette's own names, not a scope's roles: a tile is dark in the light lobby too.
  return (
    <div
      className={`@container group relative overflow-hidden rounded-2xl text-(--text-1) ring-1 ring-(--stage-line) ${black ? 'bg-black' : 'bg-(--stage-2)'} ${className}`}
    >
      <video
        ref={ref}
        autoPlay
        playsInline
        muted={muted}
        onLoadedMetadata={readShape}
        onResize={readShape}
        className={`h-full w-full ${whole ? 'object-contain' : 'object-cover'} transition-opacity duration-200 ${showVideo ? 'opacity-100' : 'opacity-0'} ${mirror ? '-scale-x-100' : ''}`}
      />
      {!showVideo && !reconnecting && (
        // Above the tag and sized by the tile, so the smallest tile still shows whole letters.
        <div className="absolute inset-x-0 top-0 bottom-7 flex items-center justify-center @[320px]:bottom-0">
          <div className="flex size-[25cqw] items-center justify-center rounded-full bg-(--stage-3) text-[10cqw] font-semibold tracking-[0.02em] select-none @[320px]:size-16 @[320px]:text-xl">
            {initial(label)}
          </div>
        </div>
      )}
      {reconnecting && (
        // Between the name and the marks, which are as high as the text is large. A tile too low for that keeps the spinner alone, in the row of the marks.
        <div className="absolute inset-0 flex items-center justify-center gap-[0.5em] bg-scrim pb-7 text-xs/none font-semibold @[7.5rem]:pb-0 @[20rem]:text-sm/5">
          <span
            aria-hidden="true"
            className="size-[1em] shrink-0 animate-spin rounded-full border-2 border-(--stage-line) border-t-(--text-1) motion-reduce:animate-none @[20rem]:size-5"
          />
          <span className="sr-only @[7.5rem]:not-sr-only @[7.5rem]:whitespace-nowrap">Reconnecting…</span>
        </div>
      )}
      <span
        title={title ? `${label}\n${title}` : label}
        className={`absolute bottom-1 left-1 truncate rounded-lg bg-scrim pl-2 text-xs/6 font-semibold [border-left:var(--om-tag-bar,none)] @[320px]:bottom-3 @[320px]:left-3 @[320px]:pl-3 @[320px]:text-sm/7 ${micOff ? 'pr-7 @[320px]:pr-10' : 'pr-2 @[320px]:pr-3'} ${tagClassName}`}
      >
        {title ? <span className="block truncate">{tagLine}</span> : tagLine}
        {/* Stands in the padding that micOff reserves on the tag. */}
        {micOff && (
          <span role="img" aria-label="Muted" title="Muted" className="absolute right-2 top-1 @[320px]:right-3">
            <Icon name="mic_off" size={20} className="size-4 @[320px]:size-5" />
          </span>
        )}
        {title && <span className="hidden truncate pb-1.5 text-xs/4 font-normal @[320px]:block">{title}</span>}
      </span>
      {/* Before the marks, which are painted over it where a narrow tile has no room for both. */}
      {(laneChip || notRecorded) && (
        <div className="absolute right-1 top-[min(var(--om-marks-top,0.25rem),100%-1.75rem)] max-w-[calc(100%-0.5rem)] @[320px]:right-3 @[320px]:top-[var(--om-marks-top,0.75rem)] @[320px]:max-w-[calc(100%-1.5rem)]">
          {laneChip || (
            <span
              role="img"
              aria-label="Not recorded"
              title="Not recorded"
              className="flex size-6 items-center justify-center gap-2 rounded-full bg-scrim text-sm/5 font-semibold whitespace-nowrap @[320px]:h-7 @[320px]:w-auto @[320px]:rounded-lg @[320px]:px-3"
            >
              <Icon name="visibility_off" size={16} />
              <span className="hidden @[320px]:inline">Not recorded</span>
            </span>
          )}
        </div>
      )}
      {/* It wraps for a wide but low tile, where a reaction under the hand would reach the name tag. */}
      {presence && (
        <div className="absolute left-1 top-[min(var(--om-marks-top,0.25rem),100%-1.75rem)] flex items-start gap-1 @[320px]:bottom-16 @[320px]:left-3 @[320px]:top-[var(--om-marks-top,0.75rem)] @[320px]:flex-col @[320px]:flex-wrap @[320px]:content-start">
          {presence}
        </div>
      )}
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { REACTION_SHOWN_MS, type Reaction } from '@/lib/reactions';

/** How this build draws and names each code. The codes are what travels. */
export const REACTION_FACE: Record<Reaction, { emoji: string; label: string }> = {
  'thumbs-up': { emoji: '👍', label: 'Thumbs up' },
  clap: { emoji: '👏', label: 'Clap' },
  laugh: { emoji: '😂', label: 'Laugh' },
  heart: { emoji: '❤️', label: 'Heart' },
};

/**
 * One reaction among the marks at the top left of its sender's tile, which
 * places it clear of the raised hand and the name tag. Give it `key={at}`: each reaction is then an element of its
 * own, and a second one from the same person shows again. It takes itself
 * away REACTION_SHOWN_MS after `at`, the moment this page took the reaction.
 */
export function ReactionBadge({ reaction, at }: { reaction: Reaction; at: number }) {
  // What is left of its time, read once at mount: a tile that is drawn again
  // (a new layout) shows the rest of a reaction, and nothing of an old one.
  const [left] = useState(() => Math.min(REACTION_SHOWN_MS, at + REACTION_SHOWN_MS - Date.now()));
  const [gone, setGone] = useState(left <= 0);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setGone(true), left);
    return () => clearTimeout(timer);
  }, [left]);
  if (gone) return null;
  const face = REACTION_FACE[reaction];
  return (
    <span
      role="img"
      aria-label={face.label}
      // The padding is the height of the bounce, so it never reaches the hand, the logo or the tile's edge.
      className="pointer-events-none pt-1.5 text-lg leading-none select-none @[320px]:pt-2.5 @[320px]:text-4xl @[320px]:leading-none"
    >
      <span className="block animate-bounce motion-reduce:animate-none">{face.emoji}</span>
    </span>
  );
}

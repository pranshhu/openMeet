'use client';

import { useEffect } from 'react';
import { isRoomName } from '@openmeet/protocol';
import type { RoomPhase } from './useRoom';

/** What the tab says while visible: the screen, and the room when a host named it (a random slug says nothing). */
export function roomTitle(phase: RoomPhase, slug: string): string {
  const named = isRoomName(slug);
  const room = named ? ` · ${slug}` : '';
  switch (phase) {
    case 'lobby':
      return `Get ready${room} · openMeet`;
    case 'in-call':
    case 'recording':
    case 'finalizing':
    case 'done':
      return named ? `In ${slug} · openMeet` : 'In a call · openMeet';
    case 'waiting':
    case 'connecting':
    case 'peer-left':
      return `Waiting${room} · openMeet`;
    default:
      return 'openMeet';
  }
}

/** What the tab says while hidden: a running take, how many things wait, and who is at the door. */
export function hiddenTitle(o: { base: string; recording: boolean; unread: number; knocks: readonly string[] }): string {
  const count = o.unread + o.knocks.length;
  const rest =
    o.knocks.length === 0
      ? o.base
      : o.knocks.length === 1
        ? `${o.knocks[0]} wants to join`
        : `${o.knocks.length} people want to join`;
  return `${o.recording ? '● REC ' : ''}${count > 0 ? `(${count}) ` : ''}${rest}`;
}

/** Sets `document.title` to `base` while the page is visible and to `whileHidden` while it is hidden. */
export function useDocumentTitle(base: string, whileHidden: string): void {
  useEffect(() => {
    const found = document.title;
    return () => {
      document.title = found;
    };
  }, []);
  useEffect(() => {
    const set = () => {
      document.title = document.hidden ? whileHidden : base;
    };
    set();
    document.addEventListener('visibilitychange', set);
    return () => document.removeEventListener('visibilitychange', set);
  }, [base, whileHidden]);
}

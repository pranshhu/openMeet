import { within } from './reactions';
import { MAX_CHAT_MESSAGE_LENGTH } from './sync-report';

/** First frame each side sends on a `control` channel: it says this page reads chat from it. */
export const PEER_CHAT_HELLO = '{"type":"hello"}';

/** The longest frame read: a line of MAX_CHAT_MESSAGE_LENGTH units, every unit escaped. */
export const MAX_PEER_CHAT_FRAME = 32_768;

/** The lines one connection sends in any ten seconds. The Room lets as many through. */
export const MAX_CHAT_SENT = 20;
/** The lines it takes. More than 20, because lines held up on the way arrive together, and one that the sender shows as delivered must not be dropped. */
export const MAX_CHAT_TAKEN = 40;

/** The times in `times` that lie less than ten seconds before `now`. */
export const lastTenSeconds = (times: readonly number[], now: number) => times.filter((at) => within(at, now, 10_000));

export type PeerChatFrame = { type: 'hello' } | { type: 'chat'; text: string; private: boolean };

/** A line for everyone, or, with isPrivate, for the one person at the other end. */
export function encodePeerChat(text: string, isPrivate: boolean): string {
  return JSON.stringify(isPrivate ? { type: 'chat', text, private: true } : { type: 'chat', text });
}

/**
 * Reads one frame from another participant. Size and shape are checked here, before
 * anything else sees the data; whatever does not fit is null and nothing throws.
 * Only the known fields are copied out.
 */
export function readPeerChat(data: unknown): PeerChatFrame | null {
  if (typeof data !== 'string' || data.length > MAX_PEER_CHAT_FRAME) return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  // A primitive or an array has no `type`, so only null needs a check of its own.
  const frame = value as Record<string, unknown> | null;
  if (frame?.type === 'hello') return { type: 'hello' };
  if (frame?.type !== 'chat') return null;
  const { text } = frame;
  if (typeof text !== 'string' || text.length > MAX_CHAT_MESSAGE_LENGTH) return null;
  if (frame.private !== undefined && typeof frame.private !== 'boolean') return null;
  return { type: 'chat', text, private: frame.private === true };
}

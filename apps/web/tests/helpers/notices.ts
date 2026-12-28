import type { NoticeKind } from '@/components/ui/Notice';

/** The notices on screen, in page order: they carry no live role, so tests find them by kind. */
export const notices = (kind?: NoticeKind) =>
  Array.from(document.querySelectorAll<HTMLElement>(kind ? `[data-kind="${kind}"]` : '[data-kind]'));

/** The one notice of a kind. */
export function notice(kind: NoticeKind): HTMLElement {
  const found = notices(kind);
  if (found.length !== 1) throw new Error(`expected one ${kind}, found ${found.length}`);
  return found[0]!;
}

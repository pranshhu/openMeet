export type Politeness = 'polite' | 'assertive';

/** The two regions `components/Announcer.tsx` mounts. Tests read them by these ids. */
export const ANNOUNCER_IDS: Readonly<Record<Politeness, string>> = {
  polite: 'om-announce-polite',
  assertive: 'om-announce-assertive',
};

const EMPTIES_AFTER_MS = 5000;
// Not read aloud, but it makes a repeat differ from the text before it.
const NO_BREAK_SPACE = String.fromCodePoint(0xa0);

// What each region was last given and the one timer that will empty it. Kept per element, not per
// politeness: a region that is mounted again starts clean.
const regions = new WeakMap<HTMLElement, { last: string; timer?: ReturnType<typeof setTimeout> }>();

/**
 * Says `text` to a screen reader through one of the page's two live regions, which stay mounted so
 * the text is a change to a region it already knows. Call it from the code that learns the fact (an
 * effect that diffs a list, a click's `.then`), never from render. With no region in the document it
 * does nothing.
 */
export function announce(text: string, politeness: Politeness = 'polite'): void {
  const region = document.getElementById(ANNOUNCER_IDS[politeness]);
  if (!region) return;
  const mine = regions.get(region) ?? { last: '' };
  regions.set(region, mine);
  // VoiceOver skips a text identical to the last one the region held, even after it was emptied.
  mine.last = text === mine.last ? `${text}${NO_BREAK_SPACE}` : text;
  region.textContent = mine.last;
  clearTimeout(mine.timer);
  mine.timer = setTimeout(() => {
    region.textContent = '';
  }, EMPTIES_AFTER_MS);
}

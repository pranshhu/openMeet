export type Politeness = 'polite' | 'assertive';

export const ANNOUNCER_IDS: Readonly<Record<Politeness, string>> = {
  polite: 'om-announce-polite',
  assertive: 'om-announce-assertive',
};

const EMPTIES_AFTER_MS = 5000;
// Not read aloud, but it makes a repeat differ from the text before it.
const NO_BREAK_SPACE = '\u00a0';

// Keyed by element, not by politeness: a region that is mounted again starts clean.
const regions = new WeakMap<
  HTMLElement,
  { last: string; before: string; words: string; timer?: ReturnType<typeof setTimeout> }
>();

/**
 * Says `text` to a screen reader through one of the page's two live regions, which stay mounted so
 * the text is a change to a region it already knows. A second text in the same tick is added to the
 * first, because a region is read once for all that changed in it. Call it from the code that learns
 * the fact (an effect that diffs a list, a click's `.then`), never from render. With no region in the
 * document it does nothing.
 */
export function announce(text: string, politeness: Politeness = 'polite'): void {
  const region = document.getElementById(ANNOUNCER_IDS[politeness]);
  if (!region) return;
  const mine = regions.get(region) ?? { last: '', before: '', words: '' };
  regions.set(region, mine);
  if (!mine.words) {
    mine.before = mine.last;
    queueMicrotask(() => {
      mine.words = '';
    });
  }
  mine.words = mine.words ? `${mine.words} ${text}` : text;
  // VoiceOver skips a text identical to the last one the region held, even after it was emptied.
  mine.last = mine.words === mine.before ? `${mine.words}${NO_BREAK_SPACE}` : mine.words;
  region.textContent = mine.last;
  clearTimeout(mine.timer);
  mine.timer = setTimeout(() => {
    region.textContent = '';
  }, EMPTIES_AFTER_MS);
}

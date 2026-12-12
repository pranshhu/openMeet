import { ANNOUNCER_IDS, type Politeness } from '@/lib/announce';

/** A no-break space, spelled here on its own so the tests pin the character `announce()` appends to a repeat. */
export const NBSP = String.fromCodePoint(0xa0);

/** One of the page's two live regions, found by its id as a test of a component beside `<Announcer />` reads it. */
export const liveRegion = (politeness: Politeness = 'polite') => document.getElementById(ANNOUNCER_IDS[politeness])!;

/**
 * For a text query beside `<Announcer />`: leaves the two regions out, because they hold the very
 * words of the line a person sees. `screen.getByText('Asked Ana.', onScreen)`.
 */
export const onScreen = { ignore: `#${ANNOUNCER_IDS.polite}, #${ANNOUNCER_IDS.assertive}` };

/**
 * Starts recording every text a region takes, which `liveRegion()` cannot show: it holds only the last.
 * Call the result for what was spoken so far, in order. Start it once the region is in the document.
 */
export function spoken(politeness: Politeness = 'polite'): () => string[] {
  const texts: string[] = [];
  const take = (records: MutationRecord[]) => {
    for (const r of records) for (const node of r.addedNodes) texts.push(node.textContent ?? '');
  };
  const observer = new MutationObserver(take);
  observer.observe(liveRegion(politeness), { childList: true });
  return () => {
    take(observer.takeRecords());
    return texts;
  };
}

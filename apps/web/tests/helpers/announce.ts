import { act } from '@testing-library/react';
import { ANNOUNCER_IDS, type Politeness } from '@/lib/announce';

export const NBSP = '\u00a0';

export const liveRegion = (politeness: Politeness = 'polite') => document.getElementById(ANNOUNCER_IDS[politeness])!;

export const onScreen = { ignore: `#${ANNOUNCER_IDS.polite}, #${ANNOUNCER_IDS.assertive}` };

/** What is said in one tick is joined, so a test that says things one after the other waits between them. */
export const laterTick = () => act(async () => {});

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

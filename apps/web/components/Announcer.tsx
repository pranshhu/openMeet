import type { ReactNode } from 'react';
import { ANNOUNCER_IDS } from '@/lib/announce';

/**
 * The page's two live regions, mounted empty once by the root layout. Text that is inserted together
 * with its live region is not reliably spoken, so `announce()` writes into these instead.
 */
export function Announcer(): ReactNode {
  return (
    <>
      <div id={ANNOUNCER_IDS.polite} role="status" aria-atomic="true" className="sr-only" />
      <div id={ANNOUNCER_IDS.assertive} role="alert" aria-atomic="true" className="sr-only" />
    </>
  );
}

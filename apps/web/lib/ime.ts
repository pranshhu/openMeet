import type { KeyboardEvent } from 'react';

// Safari reports `isComposing: false` on the key that ends a composition; 229 is its only sign.
export function isComposing(e: KeyboardEvent | globalThis.KeyboardEvent): boolean {
  return ('nativeEvent' in e ? e.nativeEvent : e).isComposing || e.keyCode === 229;
}

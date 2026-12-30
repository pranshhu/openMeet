import { describe, it, expect } from 'vitest';
import type { KeyboardEvent } from 'react';
import { isComposing } from '@/lib/ime';

const key = (composing: boolean, keyCode: number) =>
  ({ nativeEvent: { isComposing: composing }, keyCode }) as unknown as KeyboardEvent;

describe('isComposing', () => {
  it.each([
    ['a key inside a composition', key(true, 27), true],
    ['the key that ends one in Safari, which says false and 229', key(false, 229), true],
    ['a plain key', key(false, 27), false],
  ])('%s', (_name, e, want) => {
    expect(isComposing(e)).toBe(want);
  });
});

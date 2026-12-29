import { it, expect } from 'vitest';
import { metadata } from '@/app/r/[slug]/layout';

it('previews every room link with the same words, that the host may record, and no image', () => {
  const words = {
    title: 'Join the call · openMeet',
    description: 'You’ve been invited to a call on openMeet. The host may record it.',
  };
  expect(metadata).toStrictEqual({ ...words, openGraph: words });
});

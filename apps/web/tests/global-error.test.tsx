import { render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import GlobalError from '@/app/global-error';
import { axe } from './helpers/axe';

vi.mock('@/app/fonts', () => ({
  geist: { variable: 'font-geist' },
  geistMono: { variable: 'font-geist-mono' },
}));

afterEach(() => {
  document.documentElement.className = '';
});

it('shows its message in a whole document without axe violations', async () => {
  // The page renders its own <html>, so it takes the place of the whole document.
  render(<GlobalError error={new Error('render failed')} />, { container: document as unknown as HTMLElement });
  expect(document.body.textContent).toContain('Something went wrong');
  expect(await axe(document.body)).toHaveNoViolations();
  expect(document.documentElement).toHaveAttribute('lang', 'en');
  expect(document.title).toBe('Something went wrong · openMeet');
});

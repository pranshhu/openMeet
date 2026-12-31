import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Logo } from '@/components/Logo';
import { axe } from './helpers/axe';

describe('Logo', () => {
  it('draws the name and a decorative red dot from the scope’s tokens, with no hex colour', async () => {
    const { container } = render(<Logo />);
    const root = container.firstElementChild!;
    expect(root.textContent).toBe('openMeet');
    expect(root.className).toMatch(/\bfont-semibold\b/);
    expect(root.className).toMatch(/\btext-fg\b/);
    const dot = root.querySelector('[aria-hidden="true"]')!;
    expect(dot.className).toMatch(/\bbg-rec\b/);
    expect(container.innerHTML).not.toMatch(/\[#/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('takes a className from its caller', () => {
    const { container } = render(<Logo className="shrink-0" />);
    expect(container.firstElementChild!.className).toMatch(/\bshrink-0\b/);
  });
});

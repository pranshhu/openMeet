import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Logo } from '@/components/Logo';
import { axe } from './helpers/axe';

describe('Logo', () => {
  it('with no tone draws the name and a decorative red dot from the scope’s tokens, with no hex colour', async () => {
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

  it('with no tone still takes a className from its caller', () => {
    const { container } = render(<Logo className="shrink-0" />);
    expect(container.firstElementChild!.className).toMatch(/\bshrink-0\b/);
  });

  it('as a mark draws the red dot alone and still says the name', async () => {
    const { container } = render(<Logo mark className="shrink-0" />);
    const root = container.firstElementChild!;
    expect(root).toHaveClass('shrink-0');
    expect(root.querySelector('[aria-hidden="true"]')).toHaveClass('bg-rec');
    expect(root.querySelector('.sr-only')).toHaveTextContent(/^openMeet$/);
    expect(root).toHaveTextContent(/^openMeet$/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders dark tone with white text and light blue Meet', () => {
    const { container } = render(<Logo tone="dark" />);
    const root = container.firstElementChild!;
    expect(root.textContent).toBe('openMeet');
    expect(root.className).toMatch(/text-\[22px\]/);
    expect(root.className).toMatch(/font-medium/);
    expect(root.className).toMatch(/tracking-tight/);
    expect(root.className).toMatch(/text-white/);
    const meetSpan = root.querySelector('span')!;
    expect(meetSpan.textContent).toBe('Meet');
    expect(meetSpan.className).toMatch(/text-\[#8ab4f8\]/);
  });

  it('renders light tone with dark text and blue Meet', () => {
    const { container } = render(<Logo tone="light" />);
    const root = container.firstElementChild!;
    expect(root.textContent).toBe('openMeet');
    expect(root.className).toMatch(/text-\[22px\]/);
    expect(root.className).toMatch(/font-medium/);
    expect(root.className).toMatch(/tracking-tight/);
    expect(root.className).toMatch(/text-\[#202124\]/);
    const meetSpan = root.querySelector('span')!;
    expect(meetSpan.textContent).toBe('Meet');
    expect(meetSpan.className).toMatch(/text-\[#0b57d0\]/);
  });
});

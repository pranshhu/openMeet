import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Chip } from '@/components/ui/Chip';
import { axe } from './helpers/axe';

describe('Chip', () => {
  it('names a room after a decorative icon', async () => {
    const { container } = render(<Chip kind="room">my-show</Chip>);
    expect(container).toHaveTextContent(/^my-show$/);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says a role with no icon', async () => {
    const { container } = render(<Chip kind="role">You’re hosting</Chip>);
    expect(screen.getByText('You’re hosting')).toBeInTheDocument();
    expect(container.querySelector('svg')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['delivered', 'Delivered'],
    ['unconfirmed', 'Not confirmed'],
  ] as const)('says that a copy is %s in words, beside a decorative icon', async (kind, words) => {
    const { container } = render(<Chip kind={kind}>{words}</Chip>);
    expect(container.textContent).toBe(words);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });
});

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

  it('lets a long role take more lines, and cuts a long room name', () => {
    render(
      <>
        <Chip kind="role">Producer · camera and voice not recorded</Chip>
        <Chip kind="room">my-show</Chip>
      </>
    );
    const role = screen.getByText('Producer · camera and voice not recorded');
    expect(role).toHaveClass('wrap-anywhere');
    expect(role).not.toHaveClass('truncate');
    expect(role.parentElement).toHaveClass('min-h-6');
    expect(role.parentElement).not.toHaveClass('h-6');
    expect(role.parentElement).not.toHaveClass('whitespace-nowrap');
    expect(screen.getByText('my-show')).toHaveClass('truncate');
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

  // Red words on the red tint have less contrast than 4.5:1.
  it('has only its icon in red for a file that is not whole', () => {
    const { container } = render(<Chip kind="cut">Cut short</Chip>);
    expect(container.querySelector('svg')).toHaveClass('text-rec');
    expect(screen.getByText('Cut short').closest('.text-rec')).toBeNull();
    expect(container.firstElementChild).toHaveClass('text-fg');
  });
});

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PresenceBadge } from '@/components/PresenceBadge';
import { axe } from './helpers/axe';

describe('PresenceBadge accessible names', () => {
  it('names a raised hand, a camera that is off and a shared screen', async () => {
    const { container } = render(<PresenceBadge camOn={false} screenSharing handRaised />);
    expect(screen.getAllByRole('img').map((el) => el.getAttribute('aria-label'))).toEqual([
      'Hand raised',
      'Camera off',
      'Sharing screen',
    ]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('draws only the hand: the other two are for a screen reader', () => {
    render(<PresenceBadge camOn={false} screenSharing handRaised />);
    expect(screen.getByRole('img', { name: 'Hand raised' })).toHaveTextContent('Hand raised');
    expect(screen.getByRole('img', { name: 'Hand raised' })).not.toHaveClass('sr-only');
    expect(screen.getByRole('img', { name: 'Camera off' })).toHaveClass('sr-only');
    expect(screen.getByRole('img', { name: 'Sharing screen' })).toHaveClass('sr-only');
  });
});

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Kbd } from '@/components/ui/Kbd';
import { Icon } from '@/components/Icon';
import { axe } from './helpers/axe';

describe('Kbd', () => {
  it('is a key cap that reads its letter', async () => {
    const { container } = render(<Kbd>Alt+R</Kbd>);
    const cap = container.querySelector('kbd');
    expect(cap).toHaveTextContent('Alt+R');
    expect(cap).not.toHaveAttribute('aria-label');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('reads an icon key by its label, as one name', async () => {
    const { container } = render(
      <p>
        <Kbd label="Left arrow">
          <Icon name="arrow_back" size={16} />
        </Kbd>
        <Kbd label="Right arrow">
          <Icon name="arrow_forward" size={16} />
        </Kbd>
      </p>
    );
    expect(screen.getByRole('img', { name: 'Left arrow' }).tagName).toBe('KBD');
    expect(screen.getByRole('img', { name: 'Right arrow' }).tagName).toBe('KBD');
    expect(await axe(container)).toHaveNoViolations();
  });
});

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Avatar, initials } from '@/components/ui/Avatar';
import { axe } from './helpers/axe';

describe('initials', () => {
  it.each([
    ['Ana Ortiz', 'AO'],
    ['ana maria ortiz', 'AO'],
    ['Maya', 'M'],
    ['Host (You)', 'H'],
    ['Lee Park (Producer)', 'LP'],
    ['Ana Ortiz (Presenting)', 'AO'],
    ['Sam [Acme]', 'SA'],
    ['🎙️ Pat', 'P'],
    ['🎙️', ''],
    ['Élodie Ñunez', 'ÉÑ'],
    ['', ''],
  ])('reads %j as %j', (name, expected) => {
    expect(initials(name)).toBe(expected);
  });
});

describe('Avatar', () => {
  it('draws the initials only, hidden from a screen reader', async () => {
    const { container } = render(<Avatar name="Ana Ortiz" />);
    expect(container).toHaveTextContent(/^AO$/);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });
});

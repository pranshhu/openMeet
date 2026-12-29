import { describe, it, expect, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Switch } from '@/components/ui/Switch';
import { axe } from './helpers/axe';

afterEach(cleanup);

function Held({ hint, start = false }: { hint?: string | undefined; start?: boolean }) {
  const [on, setOn] = useState(start);
  return (
    <div className="theme-dark">
      <Switch label="Auto focus" hint={hint} checked={on} onChange={setOn} />
    </div>
  );
}

describe('Switch', () => {
  it('is a switch named by its label, and shows its state', async () => {
    const { container } = render(<Held start />);
    const sw = screen.getByRole('switch', { name: 'Auto focus' });
    expect(sw).toBeChecked();
    expect(sw.className).toMatch(/\bds-switch\b/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('toggles with a click on the switch or on its label', () => {
    render(<Held />);
    const sw = screen.getByRole('switch', { name: 'Auto focus' });
    fireEvent.click(sw);
    expect(sw).toBeChecked();
    fireEvent.click(screen.getByText('Auto focus'));
    expect(sw).not.toBeChecked();
  });

  // jsdom has no keyboard activation: a browser turns Space on a focused checkbox into a click, which it can do
  // only because the switch is a native, focusable checkbox. The browser check presses Space for real.
  it('is a native, focusable checkbox, so Space toggles it the way a click does', () => {
    render(<Held />);
    const sw = screen.getByRole('switch', { name: 'Auto focus' }) as HTMLInputElement;
    expect(sw.tagName).toBe('INPUT');
    expect(sw.type).toBe('checkbox');
    sw.focus();
    expect(document.activeElement).toBe(sw);
    fireEvent.keyDown(sw, { key: ' ', code: 'Space' });
    sw.click();
    expect(sw).toBeChecked();
  });

  it('is described by its hint only while there is one', async () => {
    const { container, rerender } = render(<Held hint="Only you see it" />);
    const sw = screen.getByRole('switch', { name: 'Auto focus' });
    expect(sw).toHaveAccessibleDescription('Only you see it');
    expect(screen.getByText('Only you see it').tagName).toBe('P');
    expect(await axe(container)).toHaveNoViolations();

    rerender(<Held />);
    expect(screen.getByRole('switch', { name: 'Auto focus' })).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText('Only you see it')).toBeNull();
  });
});

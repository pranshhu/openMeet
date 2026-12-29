import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ControlButton } from '@/components/ControlButton';
import { axe } from './helpers/axe';

const key = () => screen.getByRole('button');

describe('ControlButton', () => {
  it('shows its word, is named by its label and calls onClick', async () => {
    const onClick = vi.fn();
    const { container } = render(
      <ControlButton icon="mic" text="Mic" label="Mic, turn off microphone" shortcut="A" onClick={onClick} />
    );
    expect(key()).toHaveAccessibleName('Mic, turn off microphone');
    expect(key()).toHaveTextContent(/^Mic$/);
    expect(key()).not.toHaveAttribute('aria-disabled');
    expect(key()).not.toHaveAttribute('aria-haspopup');
    fireEvent.click(key());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('while disabled it can take focus and nothing presses it: no pointer, no click(), no Enter', async () => {
    const onClick = vi.fn();
    const { container } = render(<ControlButton icon="call_end" text="Leave" label="Leave call" disabled onClick={onClick} />);
    expect(key()).toHaveAttribute('aria-disabled', 'true');
    expect(key()).not.toHaveAttribute('disabled');
    key().focus();
    expect(document.activeElement).toBe(key());

    fireEvent.click(key());
    key().click();
    // A browser turns Enter into a click with detail 0; jsdom sends the key alone.
    fireEvent.keyDown(key(), { key: 'Enter' });
    fireEvent.click(key(), { detail: 0 });
    expect(onClick).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('points at its reason only while it is disabled', async () => {
    const draw = (disabled: boolean) => (
      <>
        <ControlButton icon="record" label="Start recording" disabled={disabled} describedBy="why" />
        <p id="why">Choose a folder first</p>
      </>
    );
    const { container, rerender } = render(draw(true));
    expect(key()).toHaveAccessibleDescription('Choose a folder first');
    expect(await axe(container)).toHaveNoViolations();
    rerender(draw(false));
    expect(key()).not.toHaveAttribute('aria-describedby');
  });

  it('draws a dot for true, a count for a number above 0, and nothing for 0 or false', () => {
    const { rerender } = render(<ControlButton icon="chat" label="Chat" badge />);
    expect(screen.getByTestId('badge')).toBeEmptyDOMElement();
    expect(screen.getByTestId('badge')).toHaveAttribute('aria-hidden', 'true');

    rerender(<ControlButton icon="chat" label="Chat, 2 unread" badge={2} />);
    expect(screen.getByTestId('badge')).toHaveTextContent('2');
    expect(screen.getByTestId('badge')).toHaveAttribute('aria-hidden', 'true');
    expect(key()).toHaveAccessibleName('Chat, 2 unread');

    for (const badge of [0, false]) {
      rerender(<ControlButton icon="chat" label="Chat" badge={badge} />);
      expect(screen.queryByTestId('badge')).toBeNull();
      expect(key()).toHaveTextContent(/^$/);
    }
  });

  it('says that it opens a menu, and whether the menu is open', () => {
    const { rerender } = render(<ControlButton icon="present" label="Share" popup={{ open: false }} />);
    expect(key()).toHaveAttribute('aria-haspopup', 'menu');
    expect(key()).toHaveAttribute('aria-expanded', 'false');
    rerender(<ControlButton icon="present" label="Share" popup={{ open: true }} />);
    expect(key()).toHaveAttribute('aria-expanded', 'true');
  });

  // White is the fill of a key that is doing something (Stop, End & save), so a muted key must never wear it.
  it('draws a key that is off in the hover fill, not in the inverted one', () => {
    const { rerender } = render(<ControlButton icon="mic_off" text="Muted" label="Muted, turn on microphone" variant="off" />);
    expect(key()).toHaveClass('bg-hover');
    expect(key()).not.toHaveClass('bg-fg');
    rerender(<ControlButton icon="stop_screen_share" text="Stop" label="Stop, stop sharing" variant="active" />);
    expect(key()).toHaveClass('bg-fg');
  });
});

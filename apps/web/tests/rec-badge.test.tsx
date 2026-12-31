import type { ReactElement } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RecBadge } from '@/components/ui/RecBadge';
import { axe } from './helpers/axe';

const draw = (ui: ReactElement) => render(<div className="theme-dark">{ui}</div>);

// The dot is steady: nothing in the badge animates.
const animated = (root: HTMLElement) => root.querySelector('[class*="animate"], [style*="animation"]');

describe('RecBadge', () => {
  it('idle: a hollow ring and Ready to record, nothing that says a take runs', async () => {
    const { container } = draw(<RecBadge state="idle" />);
    expect(container).toHaveTextContent(/^Ready to record$/);
    expect(screen.queryByText('REC')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('guest-idle: says the host may record until a take has run, then that the host records', async () => {
    const { container, rerender } = draw(<RecBadge state="guest-idle" />);
    expect(container).toHaveTextContent(/^The host may record this call$/);
    rerender(
      <div className="theme-dark">
        <RecBadge state="guest-idle" afterTake={false} />
      </div>
    );
    expect(container).toHaveTextContent(/^The host may record this call$/);
    rerender(
      <div className="theme-dark">
        <RecBadge state="guest-idle" afterTake />
      </div>
    );
    expect(container).toHaveTextContent(/^The host records this call$/);
    expect(await axe(container)).toHaveNoViolations();
  });

  // At 200 % text REC, the clock and the take are wider than a phone, and one row would push them off the page.
  it('recording: goes on a second row where the page is too narrow', () => {
    const { container } = draw(<RecBadge state="recording" time="00:12:31" take={2} />);
    expect(container.firstElementChild!.firstElementChild).toHaveClass('flex-wrap', 'max-w-full');
  });

  it('watching: says what is not recorded of a producer, behind the ring of a badge that waits', async () => {
    const { container } = draw(<RecBadge state="watching" />);
    expect(container).toHaveTextContent(/^You’re watching · camera and voice not recorded$/);
    expect(container.querySelector('[aria-hidden="true"]')).toHaveClass('border-2', 'border-fg-3');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('recording: says Recording to a screen reader, shows REC, the clock and the take, with a steady dot', async () => {
    const { container } = draw(<RecBadge state="recording" time={<span role="timer">00:12:31</span>} take={2} />);
    expect(screen.getByText('Recording')).toHaveClass('sr-only');
    expect(screen.getByText('REC')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('timer')).toHaveTextContent('00:12:31');
    expect(screen.getByText('·')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Take 2')).toBeInTheDocument();
    expect(container).toHaveTextContent(/^RecordingREC00:12:31·Take 2$/);
    expect(animated(container)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([0, undefined])('recording: no separator and no Take for take %s', (take) => {
    const { container } = draw(<RecBadge state="recording" time="00:00:05" take={take} />);
    expect(container).toHaveTextContent(/^RecordingREC00:00:05$/);
    expect(screen.queryByText(/Take/)).toBeNull();
    expect(screen.queryByText('·')).toBeNull();
  });

  it('recording: draws no clock where the page does not know when the take began', () => {
    const { container } = draw(<RecBadge state="recording" />);
    expect(container).toHaveTextContent(/^RecordingREC$/);
    expect(container.querySelector('.font-mono')).toBeNull();
  });

  it('countdown: Recording starts in, the count and the take', async () => {
    const { container } = draw(<RecBadge state="countdown" time={3} take={2} />);
    expect(container).toHaveTextContent(/^Recording starts in 3·Take 2$/);
    expect(screen.queryByText('REC')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('saving: Saving and the take, with a ring that does not spin', async () => {
    const { container } = draw(<RecBadge state="saving" take={2} />);
    expect(container).toHaveTextContent(/^Saving Take 2…$/);
    expect(animated(container)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('stopped: Stopped, the clock and the take, and a stop square', async () => {
    const { container } = draw(<RecBadge state="stopped" time="00:12:31" take={2} />);
    expect(container).toHaveTextContent(/^Stopped00:12:31·Take 2$/);
    expect(container.querySelector('svg path')).not.toBeNull();
    expect(container.querySelector('rect, circle')).toBeNull();
    expect(screen.queryByText('REC')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('grows in height and wraps within its container when text is doubled', () => {
    const { container } = draw(<RecBadge state="guest-idle" />);
    const badge = container.querySelector('span')!;
    expect(badge).toHaveClass('min-h-8', 'max-w-full');
    expect(badge).not.toHaveClass('h-8');
    expect(badge).not.toHaveClass('whitespace-nowrap');
  });
});

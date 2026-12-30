import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Disclosure } from '@/components/ui/Disclosure';
import { axe } from './helpers/axe';

describe('Disclosure', () => {
  it('starts closed, opens on summary click, stays open across rerender, and passes axe closed and open', async () => {
    const { container, rerender } = render(
      <div className="theme-dark">
        <Disclosure title="Recording settings" summary="1080p · 30 fps · about 2.8 GB an hour">
          <p>Inside content</p>
        </Disclosure>
      </div>
    );

    const details = container.querySelector('details')!;
    const summary = container.querySelector('summary')!;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(summary).toHaveTextContent('Recording settings');
    expect(summary).toHaveTextContent('1080p · 30 fps · about 2.8 GB an hour');
    expect(summary.querySelector('h1, h2, h3, h4, h5, h6')).toBeNull();
    expect(summary).toHaveClass('min-h-16', 'focus-visible:-outline-offset-2');
    expect(details).toHaveClass('rounded-2xl', 'border', 'border-hairline', 'bg-surface');
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(summary);
    expect(details.open).toBe(true);
    expect(screen.getByText('Inside content')).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();

    rerender(
      <div className="theme-dark">
        <Disclosure title="Recording settings" summary="720p · 30 fps · about 1.6 GB an hour">
          <p>Updated content</p>
        </Disclosure>
      </div>
    );
    expect(details.open).toBe(true);
    expect(summary).toHaveTextContent('720p · 30 fps · about 1.6 GB an hour');
  });

  it('omits the summary span when summary is unset', () => {
    const { container } = render(
      <Disclosure title="More ways to join">
        <p>Extra</p>
      </Disclosure>
    );
    const textWrap = container.querySelector('summary > span')!;
    expect(textWrap.querySelectorAll('span')).toHaveLength(1);
    expect(textWrap.textContent).toBe('More ways to join');
  });

  it('draws no border box when flat', async () => {
    const { container } = render(
      <div className="theme-dark">
        <Disclosure title="Advanced" flat>
          <p>Bitrate</p>
        </Disclosure>
      </div>
    );
    const details = container.querySelector('details')!;
    const summary = container.querySelector('summary')!;
    expect(details.open).toBe(false);
    expect(details).toHaveClass('border-t', 'border-hairline');
    expect(details).not.toHaveClass('rounded-2xl', 'border', 'bg-surface');
    expect(summary).toHaveClass('min-h-11');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('turns the arrow of a row only when that row is open, not the row around it', async () => {
    const { container } = render(
      <div className="theme-dark">
        <Disclosure title="Recording settings">
          <Disclosure title="Advanced" flat>
            <p>Bitrate</p>
          </Disclosure>
        </Disclosure>
      </div>
    );
    const [outer, inner] = Array.from(container.querySelectorAll('summary'));
    const outerArrow = outer!.lastElementChild!;
    const innerArrow = inner!.lastElementChild!;
    for (const arrow of [outerArrow, innerArrow]) {
      expect(arrow).toHaveClass('[[open]>summary>&]:rotate-180');
      expect(Array.from(arrow.classList).filter((c) => c.startsWith('group-open'))).toEqual([]);
    }
    // jsdom applies no Tailwind: this is the selector that the class stands for.
    const turned = (arrow: Element) => arrow.matches('[open] > summary > *');

    fireEvent.click(outer!);
    expect(turned(outerArrow)).toBe(true);
    expect(turned(innerArrow)).toBe(false);

    fireEvent.click(inner!);
    expect(turned(outerArrow)).toBe(true);
    expect(turned(innerArrow)).toBe(true);
    expect(await axe(container)).toHaveNoViolations();
  });
});

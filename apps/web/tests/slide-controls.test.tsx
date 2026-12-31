import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SlideControls } from '@/components/SlideControls';
import { Dialog } from '@/components/ui/Dialog';
import type { PresentedSlides } from '@/lib/slides';
import { axe } from './helpers/axe';

const deckAt = (index: number, count = 3) =>
  ({
    count,
    index,
    show: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn(),
    stream: new EventTarget() as unknown as MediaStream,
  }) satisfies PresentedSlides;

afterEach(cleanup);

describe('SlideControls', () => {
  it('turns the slides with Previous and Next and says where it is', () => {
    const slides = deckAt(0);
    render(<SlideControls slides={slides} />);

    const previous = screen.getByRole('button', { name: 'Previous' });
    const next = screen.getByRole('button', { name: 'Next' });
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    expect(next).not.toHaveAttribute('aria-disabled');
    expect(screen.getByText('Slide 1 of 3')).toBeInTheDocument();

    fireEvent.click(next);
    expect(slides.show).toHaveBeenCalledWith(1);
    expect(screen.getByText('Slide 2 of 3')).toBeInTheDocument();
    expect(previous).not.toHaveAttribute('aria-disabled');

    fireEvent.click(previous);
    expect(slides.show).toHaveBeenLastCalledWith(0);
    expect(screen.getByText('Slide 1 of 3')).toBeInTheDocument();
  });

  it('leaves the keys alone when they come from inside a dialog that is not modal', () => {
    const slides = deckAt(0);
    render(
      <>
        <SlideControls slides={slides} />
        <div role="dialog" aria-label="Camera settings">
          <button type="button">Close</button>
        </div>
      </>
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), { key: 'ArrowRight' });
    expect(slides.show).not.toHaveBeenCalled();
  });

  it('disables Next on the last slide', () => {
    render(<SlideControls slides={deckAt(0, 2)} />);
    expect(screen.getByRole('button', { name: 'Next' })).not.toHaveAttribute('aria-disabled');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Slide 2 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Previous' })).not.toHaveAttribute('aria-disabled');
  });

  it('starts from the slide the deck is on', () => {
    render(<SlideControls slides={deckAt(2)} />);
    expect(screen.getByText('Slide 3 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('is one labelled group with a polite live count and touch-sized buttons', () => {
    render(<SlideControls slides={deckAt(0)} />);
    const group = screen.getByRole('group', { name: 'Slides' });
    expect(group).toContainElement(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByText('Slide 1 of 3')).toHaveAttribute('aria-live', 'polite');
    for (const name of ['Previous', 'Next']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAttribute('type', 'button');
      expect(button).toHaveClass('min-h-12');
    }
  });
});

describe('SlideControls keys', () => {
  const press = (key: string, init: KeyboardEventInit = {}, target: Window | Element = window) =>
    fireEvent.keyDown(target, { key, ...init });

  afterEach(() => localStorage.removeItem('om_single_keys'));

  it('turns to the next slide with ArrowRight and PageDown, and back with ArrowLeft and PageUp', () => {
    for (const [forward, back] of [
      ['ArrowRight', 'ArrowLeft'],
      ['PageDown', 'PageUp'],
    ] as const) {
      const slides = deckAt(1);
      render(<SlideControls slides={slides} />);
      press(forward);
      expect(slides.show).toHaveBeenLastCalledWith(2);
      expect(screen.getByText('Slide 3 of 3')).toBeInTheDocument();
      press(back);
      press(back);
      expect(slides.show).toHaveBeenLastCalledWith(0);
      expect(screen.getByText('Slide 1 of 3')).toBeInTheDocument();
      cleanup();
    }
  });

  it('does nothing past the first or the last slide, and still takes the key from the page', () => {
    const last = deckAt(2);
    render(<SlideControls slides={last} />);
    expect(press('ArrowRight')).toBe(false);
    expect(press('PageDown')).toBe(false);
    expect(last.show).not.toHaveBeenCalled();
    cleanup();

    const first = deckAt(0);
    render(<SlideControls slides={first} />);
    expect(press('ArrowLeft')).toBe(false);
    expect(press('PageUp')).toBe(false);
    expect(first.show).not.toHaveBeenCalled();
  });

  it('takes the key it used from the page and leaves every other key alone', () => {
    const slides = deckAt(0);
    render(<SlideControls slides={slides} />);
    expect(press('ArrowRight')).toBe(false);
    for (const key of ['ArrowDown', 'ArrowUp', ' ', 'Enter', 'Home', 'End']) expect(press(key)).toBe(true);
    expect(slides.show).toHaveBeenCalledTimes(1);
  });

  it('leaves a held key and a key with Ctrl, Cmd, Alt or Shift to the browser', () => {
    const slides = deckAt(1);
    render(<SlideControls slides={slides} />);
    for (const init of [
      { repeat: true },
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
    ]) {
      expect(press('ArrowRight', init)).toBe(true);
    }
    expect(slides.show).not.toHaveBeenCalled();
  });

  it('leaves the arrow keys to a field, a list and a fader', () => {
    const slides = deckAt(1);
    render(
      <>
        <SlideControls slides={slides} />
        <input aria-label="field" />
        <textarea aria-label="area" />
        <select aria-label="list" />
        <div contentEditable suppressContentEditableWarning aria-label="editable" />
      </>
    );
    for (const label of ['field', 'area', 'list', 'editable']) {
      expect(press('ArrowRight', {}, screen.getByLabelText(label))).toBe(true);
    }
    expect(slides.show).not.toHaveBeenCalled();
  });

  it('leaves the keys alone while its row is not displayed', () => {
    const slides = deckAt(1);
    render(<SlideControls slides={slides} />);
    screen.getByRole('group', { name: 'Slides' }).checkVisibility = () => false;
    expect(press('ArrowRight')).toBe(true);
    expect(slides.show).not.toHaveBeenCalled();
  });

  it('stops listening when it unmounts', () => {
    const slides = deckAt(1);
    const { unmount } = render(<SlideControls slides={slides} />);
    unmount();
    expect(press('ArrowRight')).toBe(true);
    expect(slides.show).not.toHaveBeenCalled();
  });

  it('turns the slide while the single keys are off', () => {
    localStorage.setItem('om_single_keys', '0');
    const slides = deckAt(0);
    render(<SlideControls slides={slides} />);
    press('ArrowRight');
    expect(slides.show).toHaveBeenCalledWith(1);
  });

  it('names its keys on its buttons', () => {
    render(<SlideControls slides={deckAt(1)} />);
    expect(screen.getByRole('button', { name: 'Next' })).toHaveAttribute('aria-keyshortcuts', 'ArrowRight PageDown');
    expect(screen.getByRole('button', { name: 'Previous' })).toHaveAttribute('aria-keyshortcuts', 'ArrowLeft PageUp');
  });

  it('leaves every slide key to the page while a dialog is open', async () => {
    const slides = deckAt(1);
    const { container } = render(
      <>
        <SlideControls slides={slides} />
        <Dialog title="Delete this backup?" onClose={vi.fn()}>
          <button type="button" data-autofocus>
            Cancel
          </button>
        </Dialog>
      </>
    );
    for (const key of ['ArrowRight', 'PageDown', 'ArrowLeft', 'PageUp']) expect(press(key)).toBe(true);
    expect(slides.show).not.toHaveBeenCalled();
    expect(screen.getByText('Slide 2 of 3')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});

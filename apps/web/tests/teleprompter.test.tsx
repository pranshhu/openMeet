import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Teleprompter } from '@/components/Teleprompter';
import { axe } from './helpers/axe';

beforeEach(() => localStorage.clear());

const editor = () => screen.getByPlaceholderText<HTMLTextAreaElement>(/paste your script/i);
const button = (name: string) => screen.getByRole('button', { name });
const read = () => fireEvent.click(button('Read on stage'));
const text = () => screen.getByTestId('prompter-text');
// jsdom reports zero layout, so give the text a scrollable geometry.
function tall() {
  Object.defineProperty(text(), 'scrollHeight', { value: 5000, configurable: true });
  Object.defineProperty(text(), 'clientHeight', { value: 200, configurable: true });
}

describe('Teleprompter', () => {
  it('opens in the editor', () => {
    render(<Teleprompter slug="abc-defg-hij" onClose={() => {}} />);
    expect(screen.getByPlaceholderText(/paste your script/i)).toBeTruthy();
  });

  it('persists the script per room, not globally', () => {
    const { unmount } = render(<Teleprompter slug="room-one" onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/paste your script/i), {
      target: { value: 'Welcome to episode 12' },
    });
    unmount();

    render(<Teleprompter slug="room-one" onClose={() => {}} />);
    expect(editor()).toHaveValue('Welcome to episode 12');
  });

  it('does not leak one room’s script into another', () => {
    const { unmount } = render(<Teleprompter slug="room-one" onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/paste your script/i), {
      target: { value: 'Room one script' },
    });
    unmount();
    render(<Teleprompter slug="room-two" onClose={() => {}} />);
    expect(editor()).toHaveValue('');
  });

  it('survives localStorage being unavailable (private mode)', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => render(<Teleprompter slug="x" onClose={() => {}} />)).not.toThrow();
    spy.mockRestore();
  });

  it('takes a script that storage refuses, for as long as the page is open', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    try {
      render(<Teleprompter slug="full" onClose={() => {}} />);
      fireEvent.change(editor(), { target: { value: 'Hello' } });
      expect(editor()).toHaveValue('Hello');
    } finally {
      spy.mockRestore();
    }
  });

  it('writes nothing until somebody types: a second tab must not put an old script over the newer one', () => {
    localStorage.setItem('om_prompter_two', 'Newer');
    const spy = vi.spyOn(Storage.prototype, 'setItem');
    try {
      render(<Teleprompter slug="two" onClose={() => {}} />);
      read();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('has a label of its own on each control, and passes axe in both views', async () => {
    localStorage.setItem('om_prompter_label', 'Hello');
    const { container } = render(<Teleprompter slug="label" onClose={() => {}} />);
    expect(editor().labels?.[0]?.textContent).toBe('Script');
    expect(await axe(container)).toHaveNoViolations();
    read();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says where the script stays', () => {
    render(<Teleprompter slug="stays" onClose={() => {}} />);
    expect(editor()).toHaveAccessibleDescription('Your script stays in this browser.');
    expect(button('Read on stage')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(editor(), { target: { value: 'Hello' } });
    expect(editor()).toHaveAccessibleDescription('About 1 min to read. Your script stays in this browser.');
    expect(button('Read on stage')).not.toHaveAttribute('aria-disabled');
  });

  it('scrolls at once, stops on Stop scrolling and goes on from there', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem('om_prompter_r', 'line\n'.repeat(200));
      render(<Teleprompter slug="r" onClose={() => {}} />);
      read();
      tall();
      act(() => void vi.advanceTimersByTime(1000));
      const there = text().scrollTop;
      expect(there).toBeGreaterThan(0);
      fireEvent.click(button('Stop scrolling'));
      act(() => void vi.advanceTimersByTime(1000));
      expect(text().scrollTop).toBe(there);
      fireEvent.click(button('Start scrolling'));
      act(() => void vi.advanceTimersByTime(1000));
      expect(text().scrollTop).toBeGreaterThan(there);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops by itself at the end', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem('om_prompter_end', 'line\n'.repeat(200));
      render(<Teleprompter slug="end" onClose={() => {}} />);
      read();
      tall();
      text().scrollTop = 4795;
      act(() => void vi.advanceTimersByTime(1000));
      expect(button('Start scrolling')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fades only the backdrop, never the controls', () => {
    localStorage.setItem('om_prompter_fade', 'Hello');
    render(<Teleprompter slug="fade" onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Backdrop opacity'), { target: { value: '30' } });
    read();
    const panel = screen.getByRole('region', { name: 'Teleprompter' });
    expect(panel.style.opacity).toBe('');
    expect(panel.style.backgroundColor).toBe('rgba(0, 0, 0, 0.3)');
    expect(button('Restart').closest('.bg-scrim-strong')).not.toBeNull();
  });

  it('Restart returns to the top', () => {
    localStorage.setItem('om_prompter_r2', 'a\n'.repeat(200));
    render(<Teleprompter slug="r2" onClose={() => {}} />);
    read();
    text().scrollTop = 400;
    fireEvent.click(button('Restart'));
    expect(text().scrollTop).toBe(0);
  });

  it.each([
    ['Text size', 23, 'Small'],
    ['Text size', 24, 'Medium'],
    ['Text size', 36, 'Large'],
    ['Text size', 48, 'Extra large'],
    ['Scroll speed', 29, 'Slow'],
    ['Scroll speed', 30, 'Medium'],
    ['Scroll speed', 70, 'Fast'],
    ['Backdrop opacity', 45, '45%'],
  ])('says %s %i as "%s"', (name, value, word) => {
    render(<Teleprompter slug="sliders" onClose={() => {}} />);
    const slider = screen.getByRole('slider', { name });
    fireEvent.change(slider, { target: { value: String(value) } });
    expect(slider).toHaveAttribute('aria-valuetext', word);
    expect(slider.previousElementSibling).toHaveTextContent(word);
  });

  it('goes back to the editor on Close, with the focus kept off the page', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem('om_prompter_back', 'Hello');
      const onClose = vi.fn();
      render(<Teleprompter slug="back" onClose={onClose} />);
      read();
      expect(button('Stop scrolling')).toHaveFocus();
      fireEvent.click(button('Close'));
      act(() => void vi.advanceTimersByTime(0));
      expect(editor()).toHaveValue('Hello');
      expect(screen.getByRole('region', { name: 'Teleprompter' })).toHaveFocus();
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(button('Close teleprompter'));
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

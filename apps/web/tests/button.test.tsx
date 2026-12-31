import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Button, type ButtonKind, type ButtonSize } from '@/components/ui/Button';
import { axe } from './helpers/axe';

/**
 * The Button every redesigned screen draws. Its look is the scope's tokens (jsdom has no stylesheet, so a look is
 * pinned by the token utility that carries it), and a disabled or loading Button stays focusable and does nothing
 * when pressed, by pointer or by `element.click()` (Shortcuts presses a key's button that way).
 */

afterEach(cleanup);

function inDark(ui: React.ReactNode) {
  return render(<div className="theme-dark">{ui}</div>);
}

describe('Button', () => {
  it('is a button of type "button" by default, and calls its handler when pressed', async () => {
    const onClick = vi.fn();
    const { container } = inDark(<Button onClick={onClick}>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('type', 'button');
    fireEvent.click(button);
    button.click();
    expect(onClick).toHaveBeenCalledTimes(2);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps a type its caller passes', () => {
    inDark(<Button type="submit">Join</Button>);
    expect(screen.getByRole('button', { name: 'Join' })).toHaveAttribute('type', 'submit');
  });

  it.each<[ButtonKind, RegExp[]]>([
    ['primary', [/\bbg-primary\b/, /\btext-primary-fg\b/, /\bhover:bg-primary-hover\b/]],
    ['secondary', [/\bbg-control\b/, /\bborder-hairline\b/, /\btext-fg\b/, /\bhover:bg-hover\b/]],
    ['ghost', [/\bbg-transparent\b/, /\btext-fg\b/, /\bhover:bg-hover\b/]],
    ['danger', [/\bbg-rec-fill\b/, /\btext-on-fill\b/]],
    ['link', [/\btext-link\b/, /\bunderline\b/]],
  ])('draws the %s kind from the scope’s tokens, with no hex colour and no transition', async (kind, looks) => {
    const { container } = inDark(<Button kind={kind}>Go</Button>);
    const button = screen.getByRole('button', { name: 'Go' });
    for (const look of looks) expect(button.className).toMatch(look);
    expect(button.className).not.toMatch(/\[#|transition/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each<[string, React.ReactNode]>(
    (['primary', 'secondary', 'ghost', 'danger', 'link'] as const).flatMap((kind): [string, React.ReactNode][] => [
      [kind, <Button kind={kind}>Go</Button>],
      [`disabled ${kind}`, <Button kind={kind} disabled>Go</Button>],
    ]).concat([['quiet link', <Button kind="link" quiet>Go</Button>]]),
  )('a %s Button carries at most one border colour', (_, ui) => {
    inDark(ui);
    const tokens = screen.getByRole('button', { name: 'Go' }).className.split(' ');
    const colours = tokens.filter((t) => /^border-(?!(?:solid|dashed|dotted|double|hidden|none)$)[a-z]/.test(t));
    expect(colours.length).toBeLessThanOrEqual(1);
  });

  it('an enabled secondary draws its hairline border, not a transparent one', () => {
    inDark(<Button kind="secondary">Cancel</Button>);
    const tokens = screen.getByRole('button', { name: 'Cancel' }).className.split(' ');
    expect(tokens).toContain('border-hairline');
    expect(tokens).not.toContain('border-transparent');
  });

  it('is primary when no kind is given', () => {
    inDark(<Button>Go</Button>);
    expect(screen.getByRole('button', { name: 'Go' }).className).toMatch(/\bbg-primary\b/);
  });

  it('gives a secondary Button the surface fill on the light theme, unless a dark scope sits between', () => {
    render(
      <div className="theme-light">
        <Button kind="secondary">Cancel</Button>
      </div>,
    );
    expect(screen.getByRole('button', { name: 'Cancel' }).className).toContain(
      '[.theme-light_&:not(.theme-dark_*)]:bg-surface',
    );
  });

  it.each<[ButtonSize | undefined, string]>([
    ['sm', 'min-h-8'],
    ['md', 'min-h-10'],
    [undefined, 'min-h-10'],
    ['lg', 'min-h-12'],
  ])('is %s: %s high at least', (size, height) => {
    inDark(<Button size={size}>Go</Button>);
    expect(screen.getByRole('button', { name: 'Go' }).className.split(' ')).toContain(height);
  });

  it.each<[ButtonSize, string]>([
    ['sm', 'min-h-8'],
    ['md', 'min-h-8'],
    ['lg', 'min-h-12'],
  ])('a link at %s is %s high at least (the phone’s quiet Leave link is lg)', (size, height) => {
    inDark(<Button kind="link" size={size}>Leave</Button>);
    expect(screen.getByRole('button', { name: 'Leave' }).className.split(' ')).toContain(height);
  });

  it('draws its icon before the label, 20 px, and 16 px at sm, hidden from assistive technology', async () => {
    const { container } = inDark(
      <>
        <Button icon="content_copy">Copy link</Button>
        <Button icon="check" size="sm">
          Done
        </Button>
      </>,
    );
    const copy = screen.getByRole('button', { name: 'Copy link' });
    const icon = copy.firstElementChild!;
    expect(icon.tagName.toLowerCase()).toBe('svg');
    expect(icon).toHaveAttribute('width', '20');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon.nextSibling?.textContent).toBe('Copy link');
    expect(screen.getByRole('button', { name: 'Done' }).querySelector('svg')).toHaveAttribute('width', '16');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('fills its row when block', () => {
    inDark(
      <>
        <Button block>Join</Button>
        <Button>Leave</Button>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Join' }).className.split(' ')).toEqual(
      expect.arrayContaining(['flex', 'w-full']),
    );
    expect(screen.getByRole('button', { name: 'Leave' }).className.split(' ')).not.toContain('w-full');
  });

  it('stays on one line normally and wraps with vertical padding below 20rem', () => {
    inDark(<Button>Choose your own link</Button>);
    const tokens = screen.getByRole('button', { name: 'Choose your own link' }).className.split(' ');
    expect(tokens).toEqual(
      expect.arrayContaining(['whitespace-nowrap', 'max-[20rem]:whitespace-normal', 'max-[20rem]:py-1.5']),
    );
  });

  it('a quiet link reads in fg-2 instead of the link colour', async () => {
    const { container } = inDark(
      <Button kind="link" quiet>
        Leave
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Leave' });
    expect(button.className).toMatch(/\btext-fg-2\b/);
    expect(button.className).not.toMatch(/\btext-link\b/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('with href is a link with the same look, and no button type', async () => {
    const onClick = vi.fn();
    const { container } = inDark(
      <Button href="/" size="lg" onClick={onClick}>
        Go to openMeet
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Go to openMeet' });
    expect(link.tagName.toLowerCase()).toBe('a');
    expect(link).toHaveAttribute('href', '/');
    expect(link).not.toHaveAttribute('type');
    expect(link.className.split(' ')).toEqual(expect.arrayContaining(['bg-primary', 'min-h-12']));
    fireEvent.click(link);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  describe('disabled', () => {
    it('stays focusable, says so with aria-disabled, and draws no white fill', async () => {
      const { container } = inDark(
        <Button disabled kind="primary">
          Record
        </Button>,
      );
      const button = screen.getByRole('button', { name: 'Record' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).not.toHaveAttribute('disabled');
      button.focus();
      expect(button).toHaveFocus();
      expect(button.className).toMatch(/\bbg-control\b/);
      expect(button.className).toMatch(/\btext-fg-3\b/);
      expect(button.className).not.toMatch(/\bbg-primary\b|hover:/);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('does nothing when pressed, by pointer or by element.click()', () => {
      const onClick = vi.fn();
      const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
      inDark(
        <form onSubmit={onSubmit}>
          <Button disabled type="submit" onClick={onClick}>
            Leave
          </Button>
        </form>,
      );
      const button = screen.getByRole('button', { name: 'Leave' });
      fireEvent.click(button);
      button.click();
      expect(onClick).not.toHaveBeenCalled();
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('as a link does nothing either, and does not follow its href', () => {
      const onClick = vi.fn();
      inDark(
        <Button disabled href="#next" onClick={onClick}>
          Next
        </Button>,
      );
      const link = screen.getByRole('link', { name: 'Next' });
      expect(link).toHaveAttribute('aria-disabled', 'true');
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      link.click();
      expect(event.defaultPrevented).toBe(true);
      expect(onClick).not.toHaveBeenCalled();
    });

    it('as a ghost or a link has no fill', () => {
      inDark(
        <>
          <Button disabled kind="ghost">
            Ghost
          </Button>
          <Button disabled kind="link">
            Link
          </Button>
        </>,
      );
      for (const name of ['Ghost', 'Link']) {
        const button = screen.getByRole('button', { name });
        expect(button.className).toMatch(/\bbg-transparent\b/);
        expect(button.className).not.toMatch(/\bbg-control\b/);
      }
    });
  });

  describe('loading', () => {
    it('is busy, shows a spinner and the working word in place of the label, and does nothing when pressed', async () => {
      const onClick = vi.fn();
      const { container } = inDark(
        <Button loading loadingLabel="Saving…" icon="check" onClick={onClick}>
          Save
        </Button>,
      );
      const button = screen.getByRole('button', { name: 'Saving…' });
      expect(button).toHaveAttribute('aria-busy', 'true');
      expect(button).not.toHaveAttribute('disabled');
      expect(button.textContent).toBe('Saving…');
      const spinner = button.querySelector('svg')!;
      expect(spinner).toHaveAttribute('aria-hidden', 'true');
      expect(spinner.getAttribute('class')).toMatch(/\banimate-spin\b/);
      expect(spinner.getAttribute('class')).toMatch(/\bmotion-reduce:animate-none\b/);
      expect(button.querySelectorAll('svg')).toHaveLength(1);
      fireEvent.click(button);
      button.click();
      expect(onClick).not.toHaveBeenCalled();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('keeps its label when no working word is given', () => {
      inDark(<Button loading>Save</Button>);
      expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-busy', 'true');
    });

    it('is not busy, and calls its handler, once loading ends', () => {
      const onClick = vi.fn();
      const { rerender } = inDark(
        <Button loading onClick={onClick}>
          Save
        </Button>,
      );
      rerender(
        <div className="theme-dark">
          <Button onClick={onClick}>Save</Button>
        </div>,
      );
      const button = screen.getByRole('button', { name: 'Save' });
      expect(button).not.toHaveAttribute('aria-busy');
      button.click();
      expect(onClick).toHaveBeenCalledTimes(1);
    });
  });
});

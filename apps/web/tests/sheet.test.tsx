import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Sheet } from '@/components/ui/Sheet';
import { axe } from './helpers/axe';

describe('Sheet', () => {
  afterEach(() => vi.unstubAllGlobals());
  const show = () => {
    const onClose = vi.fn();
    const { container } = render(
      <Sheet title="Chat" onClose={onClose}>
        <input aria-label="Message" />
      </Sheet>
    );
    return { container, onClose, sheet: screen.getByRole('dialog', { name: 'Chat' }) };
  };

  it('is a dialog named by its title that takes the focus itself and leaves the page behind it live', async () => {
    const { container, sheet } = show();
    expect(sheet).toHaveFocus();
    expect(sheet).toContainElement(screen.getByLabelText('Message'));
    expect(sheet).not.toHaveAttribute('aria-modal');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('stands on the keyboard', () => {
    vi.stubGlobal('visualViewport', Object.assign(new EventTarget(), { height: window.innerHeight - 300, scale: 1 }));
    const { sheet } = show();
    expect(sheet.style.getPropertyValue('--kb')).toBe('300px');
    expect(sheet).toHaveClass('bottom-[var(--kb,0px)]');
  });

  it('takes all the height above the keyboard in a very low window', () => {
    expect(show().sheet).toHaveClass('[@media(max-height:20rem)]:max-h-[calc(100dvh-var(--kb,0px))]');
  });

  it('closes once on its Close button', () => {
    const { onClose } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes once on Escape, also from a field inside it', () => {
    const { onClose, sheet } = show();
    fireEvent.keyDown(sheet, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['while a composition is open', { isComposing: true }],
    ['on the key that ends one in Safari', { isComposing: false, keyCode: 229 }],
  ])('stays open on Escape %s', (_when, init) => {
    const { onClose } = show();
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape', ...init });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stays open on Escape while a menu is open inside it', () => {
    const onClose = vi.fn();
    render(
      <Sheet title="People" onClose={onClose}>
        <div role="menu">
          <button type="button" role="menuitem">
            Mute
          </button>
        </div>
      </Sheet>
    );
    fireEvent.keyDown(screen.getByRole('menuitem'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});

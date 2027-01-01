import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { MenuRow } from '@/components/bar/MenuRow';
import { toolbarKeyDown } from '@/components/ui/Menu';
import { MenuSheet, Sheet } from '@/components/ui/Sheet';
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

  it('stands on the bar it is drawn in with `above`, never higher than half the window or the room over the bar', () => {
    render(
      <Sheet above title="More" onClose={vi.fn()}>
        <button type="button">Row</button>
      </Sheet>
    );
    const sheet = screen.getByRole('dialog', { name: 'More' });
    expect(sheet).toHaveClass('absolute', 'inset-x-0', 'bottom-full', 'max-h-[min(50dvh,100dvh-100%)]');
    // The menu in it decides who has the focus.
    expect(document.body).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'More' })).toBeInTheDocument();
  });
});

describe('MenuSheet', () => {
  function Bar({ onRow = () => {}, label }: { onRow?: () => void; label?: string }) {
    const [open, setOpen] = useState(false);
    const close = () => setOpen(false);
    return (
      <div role="toolbar" aria-label="Bar" onKeyDown={toolbarKeyDown}>
        <div data-picker-container>
          <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            Key
          </button>
          <MenuSheet open={open} onClose={close} title="More" label={label}>
            <MenuRow
              onClick={() => {
                close();
                onRow();
              }}
            >
              First
            </MenuRow>
            <MenuRow onClick={() => {}}>Second</MenuRow>
          </MenuSheet>
        </div>
        <button type="button">Leave</button>
      </div>
    );
  }
  const key = () => screen.getByRole('button', { name: 'Key' });
  const sheet = () => screen.queryByRole('dialog');
  const row = (name: string) => screen.getByRole('menuitem', { name });
  const openByKeyboard = () => {
    key().focus();
    fireEvent.click(key());
  };

  it('is a dialog with a heading around a menu, both named by the title until the menu has a name of its own', async () => {
    const { container, rerender } = render(<Bar />);
    expect(sheet()).toBeNull();
    fireEvent.click(key());
    expect(sheet()).toHaveAccessibleName('More');
    expect(within(sheet()!).getByRole('heading', { name: 'More' })).toBeInTheDocument();
    expect(within(sheet()!).getByRole('menu', { name: 'More' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    rerender(<Bar label="Ways" />);
    expect(sheet()).toHaveAccessibleName('More');
    expect(screen.getByRole('menu', { name: 'Ways' })).toBeInTheDocument();
  });

  it('opens on its first row from the keyboard, and the arrows and letters move over the rows alone', () => {
    render(<Bar />);
    openByKeyboard();
    expect(row('First')).toHaveFocus();
    fireEvent.keyDown(row('First'), { key: 'ArrowUp' });
    expect(row('Second')).toHaveFocus();
    fireEvent.keyDown(row('Second'), { key: 'f' });
    expect(row('First')).toHaveFocus();
  });

  it('gives the focus to its key on Close, also where a press on a button does not focus it', () => {
    render(<Bar />);
    fireEvent.click(key());
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(sheet()).toBeNull();
    expect(key()).toHaveFocus();
  });

  it.each([
    ['button', 'Close'],
    ['menuitem', 'First'],
  ])('closes on Escape from the %s %s, back to its key', (role, name) => {
    render(<Bar />);
    fireEvent.click(key());
    const from = screen.getByRole(role, { name });
    from.focus();
    fireEvent.keyDown(from, { key: 'Escape' });
    expect(sheet()).toBeNull();
    expect(key()).toHaveFocus();
  });

  it.each([
    ['while a composition is open', { isComposing: true }],
    ['on the key that ends one in Safari', { keyCode: 229 }],
  ])('stays open on Escape %s', (_when, init) => {
    render(<Bar />);
    fireEvent.click(key());
    fireEvent.keyDown(document.body, { key: 'Escape', ...init });
    expect(sheet()).toBeInTheDocument();
  });

  it('does what the chosen row says once and leaves the focus on its key', () => {
    const onRow = vi.fn();
    render(<Bar onRow={onRow} />);
    openByKeyboard();
    fireEvent.click(row('First'));
    expect(onRow).toHaveBeenCalledTimes(1);
    expect(sheet()).toBeNull();
    expect(key()).toHaveFocus();
  });

  it('is left out where the arrows move over the keys of the bar', () => {
    render(<Bar />);
    fireEvent.click(key());
    key().focus();
    fireEvent.keyDown(key(), { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: 'Leave' })).toHaveFocus();
  });
});

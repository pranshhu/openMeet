import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Drawer, type PanelId } from '@/components/Drawer';
import { Menu } from '@/components/ui/Menu';
import { axe } from './helpers/axe';

const TABS = [
  { id: 'chat', label: 'Chat' },
  { id: 'people', label: 'People' },
  { id: 'take', label: 'Summary' },
] as const;

const tab = (name: string) => screen.getByRole('tab', { name });
const key = (k: string, init = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...init });

function show(over: { tabs?: readonly { id: PanelId; label: string }[]; start?: PanelId; takeFocus?: boolean; menu?: boolean } = {}) {
  const onClose = vi.fn();
  const onChange = vi.fn();
  function Page() {
    const [value, setValue] = useState<PanelId>(over.start ?? 'chat');
    return (
      <Drawer
        tabs={over.tabs ?? TABS}
        value={value}
        onChange={(id) => {
          onChange(id);
          setValue(id);
        }}
        onClose={onClose}
        takeFocus={over.takeFocus ?? false}
      >
        {value === 'chat' ? <input aria-label="Message" data-autofocus="" /> : <button type="button">In {value}</button>}
        {over.menu && (
          <div data-picker-container="">
            <Menu open onClose={vi.fn()} label="Options">
              <button type="button" role="menuitem">
                Mute
              </button>
            </Menu>
          </div>
        )}
      </Drawer>
    );
  }
  return { onClose, onChange, ...render(<Page />) };
}

describe('Drawer: the tabs', () => {
  it('names the list and the open panel, keeps one tab in the Tab order, and passes axe on every tab', async () => {
    const { container } = show();
    expect(screen.getByRole('tablist', { name: 'Call panels' })).toBeInTheDocument();
    for (const { label } of TABS) {
      fireEvent.click(tab(label));
      expect(screen.getAllByRole('tab').map((t) => [t.textContent, t.getAttribute('aria-selected'), t.tabIndex])).toEqual(
        TABS.map((t) => [t.label, String(t.label === label), t.label === label ? 0 : -1])
      );
      expect(tab(label)).toHaveAttribute('aria-controls', screen.getByRole('tabpanel', { name: label }).id);
      expect(await axe(container)).toHaveNoViolations();
    }
  });

  it('moves the focus and the panel with the arrows, Home and End, and wraps', () => {
    show();
    tab('Chat').focus();
    for (const [press, lands] of [
      ['ArrowRight', 'People'],
      ['ArrowRight', 'Summary'],
      ['ArrowRight', 'Chat'],
      ['ArrowLeft', 'Summary'],
      ['Home', 'Chat'],
      ['End', 'Summary'],
    ] as const) {
      key(press);
      expect(tab(lands)).toHaveFocus();
      expect(screen.getByRole('tabpanel', { name: lands })).toBeInTheDocument();
    }
  });

  it('keeps those keys from the page, and leaves every other key and a chord to it', () => {
    const page = vi.fn();
    const onKey = (e: KeyboardEvent) => page(e.key);
    window.addEventListener('keydown', onKey);
    try {
      const { onChange } = show();
      tab('Chat').focus();
      for (const k of ['ArrowRight', 'ArrowLeft', 'End', 'Home']) key(k);
      expect(page).not.toHaveBeenCalled();
      onChange.mockClear();
      key('ArrowLeft', { altKey: true });
      key('c');
      expect(page.mock.calls).toEqual([['ArrowLeft'], ['c']]);
      expect(onChange).not.toHaveBeenCalled();
      // In a field of the panel an arrow moves the caret.
      screen.getByLabelText('Message').focus();
      expect(key('ArrowRight')).toBe(true);
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });

  it('gives a pressed tab the focus, also in a browser that does not focus a button on a press', () => {
    show();
    fireEvent.click(tab('People'));
    expect(tab('People')).toHaveFocus();
  });

  it('is 360 px wide whatever the text size, and asks no rem breakpoint', () => {
    const { container } = show();
    const drawer = container.firstElementChild!;
    expect(drawer).toHaveClass('w-[360px]', 'shrink-0');
    expect(drawer.outerHTML).not.toMatch(/\bsm:/);
  });
});

describe('Drawer: closing', () => {
  it('has a close button as large as a sheet’s', () => {
    show();
    expect(screen.getByRole('button', { name: 'Close panel' })).toHaveClass('min-h-12');
  });

  it('closes once on Close panel, and on Escape from a tab or from a field', () => {
    const { onClose } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(tab('Chat'), { key: 'Escape' });
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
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
    const { onClose } = show({ menu: true });
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Mute' }), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Drawer: the focus as it opens', () => {
  it('goes to the field that asks for it, else to the selected tab', () => {
    const { unmount } = show({ takeFocus: true });
    expect(screen.getByLabelText('Message')).toHaveFocus();
    unmount();
    show({ takeFocus: true, start: 'people' });
    expect(tab('People')).toHaveFocus();
  });

  it('stays where it was without takeFocus', () => {
    show();
    expect(document.body).toHaveFocus();
  });

  it('never goes from a tab into the field: an arrow to Chat stays on its tab', () => {
    show({ takeFocus: true, start: 'people' });
    key('ArrowLeft');
    expect(tab('Chat')).toHaveFocus();
  });
});

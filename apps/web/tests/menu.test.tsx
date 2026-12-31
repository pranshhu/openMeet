import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useState } from 'react';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { Menu, menuKeyDown, toolbarKeyDown } from '@/components/ui/Menu';
import { ReactionMenu } from '@/components/ReactionMenu';
import { MenuRow, MenuSection } from '@/components/bar/MenuRow';
import { axe } from './helpers/axe';

// A trigger and its menu in one [data-picker-container], as the control bar draws them.
function Picker({
  initialOpen = false,
  onClose = () => {},
  haspopup = true,
  children,
}: {
  initialOpen?: boolean;
  onClose?: () => void;
  haspopup?: boolean;
  children?: React.ReactNode | ((close: () => void) => React.ReactNode);
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <div>
      <div data-picker-container>
        <button type="button">Mute</button>
        <button
          type="button"
          aria-label="Select microphone"
          {...(haspopup ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': open } : {})}
          onClick={() => setOpen((o) => !o)}
        >
          v
        </button>
        <Menu
          open={open}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          label="Devices"
          className="absolute bottom-full"
        >
          {(typeof children === 'function' ? children(() => setOpen(false)) : children) ?? (
            <>
              <button type="button" role="menuitemradio" aria-checked="true">
                Default Microphone
              </button>
              <button type="button" role="menuitemradio" aria-checked="false">
                USB Podcast Mic
              </button>
              <button type="button" role="menuitemradio" aria-checked="false">
                Studio Mic
              </button>
            </>
          )}
        </Menu>
      </div>
      <div data-picker-container>
        <button type="button">Choose microphone</button>
      </div>
      <button type="button">Outside</button>
    </div>
  );
}

const item = (name: string) =>
  screen.queryByRole('menuitem', { name }) ??
  screen.queryByRole('menuitemcheckbox', { name }) ??
  screen.getByRole('menuitemradio', { name });
const trigger = () => screen.getByRole('button', { name: 'Select microphone' });

// Focus as a mouse click leaves it: focused, but not :focus-visible.
function pointerFocused(el: HTMLElement) {
  const matches = el.matches.bind(el);
  el.matches = (selector: string) => selector !== ':focus-visible' && matches(selector);
  el.focus();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Menu', () => {
  it('renders nothing while closed and one labelled menu with its classes while open', async () => {
    const { container, rerender } = render(
      <Menu open={false} onClose={() => {}} label="Present options" className="absolute left-0">
        <button type="button" role="menuitem">
          A photo or video
        </button>
      </Menu>
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <Menu open onClose={() => {}} label="Present options" className="absolute left-0">
        <button type="button" role="menuitem">
          A photo or video
        </button>
      </Menu>
    );
    const menus = screen.getAllByRole('menu');
    expect(menus).toHaveLength(1);
    expect(menus[0]).toHaveAccessibleName('Present options');
    expect(menus[0]!.className).toBe('absolute left-0');
    expect(container.firstElementChild).toBe(menus[0]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no aria-label when it is given no label', () => {
    render(
      <Menu open onClose={() => {}}>
        <button type="button" role="menuitem">
          One
        </button>
      </Menu>
    );
    expect(screen.getByRole('menu')).not.toHaveAttribute('aria-label');
  });

  it('closes on a click outside, but not on a click inside any picker container', () => {
    const onClose = vi.fn();
    render(<Picker initialOpen onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Choose microphone' }));
    fireEvent.click(item('USB Podcast Mic'));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Outside' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // A row that closes its own menu is gone before its click reaches the window: the menu that it opens must not take that for a click outside.
  it('stays open on a click whose target left the page on the way, when that was in a picker container', () => {
    const onClose = vi.fn();
    render(<Picker initialOpen onClose={onClose} />);
    const pressed = screen.getByRole('button', { name: 'Choose microphone' });
    pressed.parentElement!.addEventListener('click', () => pressed.remove(), { once: true });
    fireEvent.click(pressed);
    expect(pressed.isConnected).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    const outside = screen.getByRole('button', { name: 'Outside' });
    outside.addEventListener('click', () => outside.remove(), { once: true });
    fireEvent.click(outside);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('on Escape puts focus on the trigger before it closes', async () => {
    let focusedAtClose: Element | null = null;
    const { container } = render(<Picker initialOpen onClose={() => (focusedAtClose = document.activeElement)} />);
    item('USB Podcast Mic').focus();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(focusedAtClose).toBe(trigger());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('hands focus to no other button of the container when none has aria-haspopup', () => {
    render(
      <Picker initialOpen haspopup={false}>
        {(close) => (
          <button type="button" role="menuitem" onClick={close}>
            Camera settings
          </button>
        )}
      </Picker>
    );
    item('Camera settings').focus();
    fireEvent.click(item('Camera settings'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(trigger());
    item('Camera settings').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('closes on Escape with focus outside its container and leaves focus there', () => {
    const onClose = vi.fn();
    render(<Picker initialOpen onClose={onClose} />);
    const outside = screen.getByRole('button', { name: 'Outside' });
    outside.focus();
    fireEvent.keyDown(outside, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(outside);
  });

  it('on Tab from an item puts focus on the trigger, closes, and lets the key go on', () => {
    let focusedAtClose: Element | null = null;
    render(<Picker initialOpen onClose={() => (focusedAtClose = document.activeElement)} />);
    item('Studio Mic').focus();
    // fireEvent returns false when the default action was prevented.
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab' })).toBe(true);
    expect(focusedAtClose).toBe(trigger());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('hands focus to the trigger when choosing an item closes it, by pointer or by keyboard', async () => {
    const onChoose = vi.fn();
    const { container } = render(
      <Picker>
        {(close) => (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onChoose();
              close();
            }}
          >
            Camera settings
          </button>
        )}
      </Picker>
    );
    trigger().focus();
    fireEvent.click(trigger());
    // Enter on the focused item is a click on it.
    fireEvent.click(item('Camera settings'));
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(await axe(container)).toHaveNoViolations();

    trigger().blur();
    fireEvent.click(trigger());
    fireEvent.click(item('Camera settings'));
    expect(document.activeElement).toBe(trigger());
  });

  it('leaves focus where a chosen item put it', () => {
    render(
      <Picker>
        {(close) => (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close();
              screen.getByRole('button', { name: 'Mute' }).focus();
            }}
          >
            Share your screen
          </button>
        )}
      </Picker>
    );
    fireEvent.click(trigger());
    fireEvent.click(item('Share your screen'));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mute' }));
  });

  it('takes no focus when a click outside closes it, also after an item that kept it open', () => {
    render(<Picker />);
    fireEvent.click(trigger());
    fireEvent.click(item('USB Podcast Mic'));
    fireEvent.click(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('gives the focus of its row back to the trigger when a shortcut presses a button outside', () => {
    render(<Picker initialOpen />);
    item('USB Podcast Mic').focus();
    act(() => screen.getByRole('button', { name: 'Outside' }).click());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('is entered with ArrowDown from the trigger that a pointer opened it with', () => {
    render(<Picker />);
    pointerFocused(trigger());
    // Closed, the key is the browser's.
    expect(fireEvent.keyDown(trigger(), { key: 'ArrowDown' })).toBe(true);
    fireEvent.click(trigger());
    expect(document.activeElement).toBe(trigger());
    expect(fireEvent.keyDown(trigger(), { key: 'ArrowDown', altKey: true })).toBe(true);
    expect(document.activeElement).toBe(trigger());
    expect(fireEvent.keyDown(trigger(), { key: 'ArrowDown' })).toBe(false);
    expect(document.activeElement).toBe(item('Default Microphone'));
  });

  it('leaves ArrowDown on any other button alone while it is open', () => {
    render(<Picker initialOpen />);
    const mute = screen.getByRole('button', { name: 'Mute' });
    mute.focus();
    expect(fireEvent.keyDown(mute, { key: 'ArrowDown' })).toBe(true);
    expect(document.activeElement).toBe(mute);
  });

  it('opened from its focused trigger, moves focus to the first enabled item', () => {
    render(
      <Picker>
        <button type="button" role="menuitem" disabled>
          Send my recording later
        </button>
        <button type="button" role="menuitem">
          Camera settings
        </button>
      </Picker>
    );
    trigger().focus();
    fireEvent.click(trigger());
    expect(document.activeElement).toBe(item('Camera settings'));
  });

  it('opened by a pointer that focuses its trigger, leaves focus on the trigger', () => {
    render(<Picker />);
    // Chromium focuses a clicked button but does not make it :focus-visible; jsdom always does.
    pointerFocused(trigger());
    fireEvent.click(trigger());
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(document.activeElement).toBe(trigger());
  });

  it('opened with nothing in its container focused, leaves focus where it is', () => {
    render(<Picker />);
    const ask = screen.getByRole('button', { name: 'Choose microphone' });
    ask.focus();
    fireEvent.click(trigger());
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(document.activeElement).toBe(ask);

    fireEvent.click(trigger());
    (document.activeElement as HTMLElement).blur();
    // A pointer open in a browser that does not focus a clicked button.
    fireEvent.click(trigger());
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });
});

describe('menuKeyDown', () => {
  it('moves down and up through the items and wraps at both ends', () => {
    render(<Picker initialOpen />);
    item('Default Microphone').focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })).toBe(false);
    expect(document.activeElement).toBe(item('USB Podcast Mic'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('Default Microphone'));
    expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })).toBe(false);
    expect(document.activeElement).toBe(item('Studio Mic'));
  });

  it('jumps to the first item on Home and the last on End', () => {
    render(<Picker initialOpen />);
    item('USB Podcast Mic').focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'End' })).toBe(false);
    expect(document.activeElement).toBe(item('Studio Mic'));
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Home' })).toBe(false);
    expect(document.activeElement).toBe(item('Default Microphone'));
  });

  it('reaches an aria-disabled item and skips a disabled one', () => {
    render(
      <Picker initialOpen>
        <button type="button" role="menuitem">
          First
        </button>
        <button type="button" role="menuitem" disabled>
          Second
        </button>
        <button type="button" role="menuitem" aria-disabled="true">
          Third
        </button>
        <button type="button" role="menuitem">
          Fourth
        </button>
        <button type="button" role="menuitem" disabled>
          Fifth
        </button>
      </Picker>
    );
    item('First').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('Third'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('Fourth'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('First'));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(item('Fourth'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(item('Third'));
  });

  it('opens on the first enabled item when an aria-disabled item comes first, and lets ArrowUp and Home reach it', () => {
    render(
      <Picker>
        <button type="button" role="menuitem" aria-disabled="true">
          Test your mic
        </button>
        <button type="button" role="menuitem">
          USB Podcast Mic
        </button>
      </Picker>
    );
    trigger().focus();
    fireEvent.click(trigger());
    expect(document.activeElement).toBe(item('USB Podcast Mic'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(item('Test your mic'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('USB Podcast Mic'));
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(item('Test your mic'));

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    pointerFocused(trigger());
    fireEvent.click(trigger());
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('USB Podcast Mic'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(item('Test your mic'));
  });

  // A row that a narrow window hides takes no focus, so the arrows would stop at it.
  it('skips an item that is not shown, also as the first of a menu opened from the keyboard', () => {
    render(
      <Picker>
        <button
          type="button"
          role="menuitem"
          ref={(el) => {
            if (el) el.checkVisibility = () => false;
          }}
        >
          Hidden
        </button>
        <button type="button" role="menuitem">
          Second
        </button>
        <button type="button" role="menuitem">
          Third
        </button>
      </Picker>
    );
    trigger().focus();
    fireEvent.click(trigger());
    expect(document.activeElement).toBe(item('Second'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(item('Third'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('Second'));
  });

  it('jumps to the next item whose name starts with the typed letters, after the current one', () => {
    render(
      <Picker initialOpen>
        <button type="button" role="menuitemradio" aria-checked="true">
          Default Microphone
        </button>
        <button type="button" role="menuitemradio" aria-checked="false">
          Studio Mic
        </button>
        <button type="button" role="menuitemradio" aria-checked="false">
          Speakerphone
        </button>
        <button type="button" role="menuitem" aria-label="Sound check">
          <span aria-hidden="true">♪</span>
        </button>
      </Picker>
    );
    item('Default Microphone').focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 's' })).toBe(false);
    expect(document.activeElement).toBe(item('Studio Mic'));

    // A second letter within 500 ms extends what was typed.
    vi.advanceTimersByTime(100);
    fireEvent.keyDown(document.activeElement!, { key: 'p' });
    expect(document.activeElement).toBe(item('Speakerphone'));

    // After a pause the buffer starts again, and the search goes on after the current item.
    vi.advanceTimersByTime(600);
    fireEvent.keyDown(document.activeElement!, { key: 'S' });
    expect(document.activeElement).toBe(item('Sound check'));
    vi.advanceTimersByTime(600);
    fireEvent.keyDown(document.activeElement!, { key: 's' });
    expect(document.activeElement).toBe(item('Studio Mic'));
  });

  it('keeps the letters typed in each menu apart', () => {
    render(
      <>
        <Menu open onClose={() => {}} label="Microphones">
          <button type="button" role="menuitem">
            Default Microphone
          </button>
          <button type="button" role="menuitem">
            Studio Mic
          </button>
        </Menu>
        <Menu open onClose={() => {}} label="Cameras">
          <button type="button" role="menuitem">
            Default Camera
          </button>
          <button type="button" role="menuitem">
            Rear camera
          </button>
        </Menu>
      </>
    );
    item('Default Microphone').focus();
    fireEvent.keyDown(document.activeElement!, { key: 's' });
    expect(document.activeElement).toBe(item('Studio Mic'));

    vi.advanceTimersByTime(100);
    item('Default Camera').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'r' });
    expect(document.activeElement).toBe(item('Rear camera'));
  });

  it('leaves Space to the item, and stops every printable key at the menu', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      render(<Picker initialOpen />);
      item('Default Microphone').focus();
      expect(fireEvent.keyDown(document.activeElement!, { key: ' ' })).toBe(true);
      expect(document.activeElement).toBe(item('Default Microphone'));
      fireEvent.keyDown(document.activeElement!, { key: 'a' });
      fireEvent.keyDown(document.activeElement!, { key: 'M' });
      fireEvent.keyDown(document.activeElement!, { key: '?' });
      expect(onWindowKey).not.toHaveBeenCalled();
      // Escape is not printable: it goes on to the window.
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(onWindowKey).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  // Firefox opens Quick Find on / and ', which would take the keyboard out of the menu.
  it('takes every printable key, one that matches no item too, and leaves focus where it was', () => {
    render(<Picker initialOpen />);
    item('USB Podcast Mic').focus();
    for (const key of ['/', "'", 'z']) {
      expect(fireEvent.keyDown(document.activeElement!, { key })).toBe(false);
      expect(document.activeElement).toBe(item('USB Podcast Mic'));
      vi.advanceTimersByTime(600);
    }
  });

  it('leaves a key with Ctrl, Meta or Alt alone', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      render(<Picker initialOpen />);
      item('Default Microphone').focus();
      expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown', altKey: true })).toBe(true);
      expect(fireEvent.keyDown(document.activeElement!, { key: 's', ctrlKey: true })).toBe(true);
      expect(fireEvent.keyDown(document.activeElement!, { key: 'r', altKey: true })).toBe(true);
      expect(fireEvent.keyDown(document.activeElement!, { key: 'End', metaKey: true })).toBe(true);
      expect(document.activeElement).toBe(item('Default Microphone'));
      expect(onWindowKey).toHaveBeenCalledTimes(4);
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

});

describe('toolbarKeyDown', () => {
  function Bar() {
    return (
      <div role="toolbar" aria-label="Call controls" onKeyDown={toolbarKeyDown}>
        <button type="button">Turn off microphone</button>
        <div data-picker-container>
          <button type="button" aria-haspopup="menu" aria-expanded="true">
            Select microphone
          </button>
          <div role="menu">
            <button type="button" role="menuitem">
              In a menu
            </button>
          </div>
        </div>
        <button type="button" disabled>
          No camera in this call
        </button>
        <button type="button">Hidden reactions</button>
        <input aria-label="A field" />
        <button type="button">Chat</button>
        <button type="button">Leave call</button>
      </div>
    );
  }
  const button = (name: string) => screen.getByRole('button', { name });

  function renderBar() {
    const view = render(<Bar />);
    button('Hidden reactions').checkVisibility = () => false;
    return view;
  }

  it('moves over the bar buttons in DOM order with the arrows, wrapping, past disabled and hidden ones', async () => {
    const { container } = renderBar();
    button('Turn off microphone').focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })).toBe(false);
    expect(document.activeElement).toBe(button('Select microphone'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('Chat'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('Turn off microphone'));
    expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })).toBe(false);
    expect(document.activeElement).toBe(button('Leave call'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(button('Chat'));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('jumps to the first and last button on Home and End', () => {
    renderBar();
    button('Chat').focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Home' })).toBe(false);
    expect(document.activeElement).toBe(button('Turn off microphone'));
    expect(fireEvent.keyDown(document.activeElement!, { key: 'End' })).toBe(false);
    expect(document.activeElement).toBe(button('Leave call'));
  });

  it('lets every other key pass, and the arrows with Ctrl, Meta or Alt', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      renderBar();
      button('Chat').focus();
      for (const key of ['a', 'A', 'v', 'm', 'Tab', 'Enter', ' ', 'ArrowDown', 'ArrowUp']) {
        expect(fireEvent.keyDown(document.activeElement!, { key })).toBe(true);
      }
      expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft', altKey: true })).toBe(true);
      expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight', ctrlKey: true })).toBe(true);
      expect(fireEvent.keyDown(document.activeElement!, { key: 'Home', metaKey: true })).toBe(true);
      expect(document.activeElement).toBe(button('Chat'));
      expect(onWindowKey).toHaveBeenCalledTimes(12);
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('ignores keys from inside a menu and from a field', () => {
    renderBar();
    const inMenu = screen.getByRole('menuitem', { name: 'In a menu' });
    inMenu.focus();
    expect(fireEvent.keyDown(inMenu, { key: 'ArrowRight' })).toBe(true);
    expect(fireEvent.keyDown(inMenu, { key: 'End' })).toBe(true);
    expect(document.activeElement).toBe(inMenu);

    const field = screen.getByRole('textbox', { name: 'A field' });
    field.focus();
    expect(fireEvent.keyDown(field, { key: 'ArrowLeft' })).toBe(true);
    expect(fireEvent.keyDown(field, { key: 'Home' })).toBe(true);
    expect(document.activeElement).toBe(field);
  });
});

describe('MenuRow', () => {
  const row = () => screen.getByRole('menuitemcheckbox', { name: 'Volume' });
  const menu = (rows: React.ReactNode) => (
    <Menu open onClose={() => {}} label="More">
      {rows}
    </Menu>
  );

  it('reads a note as the description, never as part of the name', async () => {
    const onClick = vi.fn();
    const { container } = render(
      menu(
        <MenuRow role="menuitemcheckbox" checked={false} icon="volume_up" note="Only changes what you hear" onClick={onClick}>
          Volume
        </MenuRow>
      )
    );
    expect(row()).toHaveAccessibleDescription('Only changes what you hear');
    expect(screen.getByText('Only changes what you hear')).toBeInTheDocument();
    expect(row()).not.toHaveAttribute('aria-disabled');
    fireEvent.click(row());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('draws a tick beside its icon only while it is on', () => {
    const draw = (checked: boolean) =>
      menu(
        <MenuRow role="menuitemcheckbox" checked={checked} icon="volume_up" onClick={vi.fn()}>
          Volume
        </MenuRow>
      );
    const { rerender } = render(draw(false));
    expect(row().querySelectorAll('svg')).toHaveLength(1);
    rerender(draw(true));
    expect(row().querySelectorAll('svg')).toHaveLength(2);
  });

  it('is red, with its icon, only where it does harm', () => {
    render(
      menu(
        <>
          <MenuRow icon="person_remove" danger onClick={vi.fn()}>
            Remove from call
          </MenuRow>
          <MenuRow icon="link" onClick={vi.fn()}>
            Copy view link
          </MenuRow>
        </>
      )
    );
    const [danger, plain] = screen.getAllByRole('menuitem');
    expect(danger).toHaveClass('text-rec');
    expect(danger).not.toHaveClass('text-fg');
    expect(danger!.querySelector('svg')).toHaveClass('text-rec');
    expect(plain).toHaveClass('text-fg');
    expect(plain!.querySelector('svg')).toHaveClass('text-fg-2');
  });

  it('draws no heading over a section that has no rows', () => {
    const { rerender } = render(
      menu(
        <MenuSection title="View">
          {null}
          {[]}
        </MenuSection>
      )
    );
    expect(screen.queryByText('View')).toBeNull();
    rerender(
      menu(
        <MenuSection title="View">
          {null}
          <MenuRow onClick={vi.fn()}>Use in OBS</MenuRow>
        </MenuSection>
      )
    );
    expect(screen.getByRole('group', { name: 'View' })).toBeInTheDocument();
  });
});

describe('ReactionMenu in a menu', () => {
  const page = (onReact = vi.fn()) => (
    <Picker>
      <MenuRow role="menuitemcheckbox" checked={false} icon="pan_tool" onClick={vi.fn()}>
        Raise hand
      </MenuRow>
      <ReactionMenu onReact={onReact} />
    </Picker>
  );
  const open = () => {
    trigger().focus();
    fireEvent.click(trigger());
  };

  it('is four items of the menu it sits in, reached with its arrows, Home, End and letters', async () => {
    const { container } = render(page());
    open();
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    for (const name of ['Thumbs up', 'Clap', 'Laugh', 'Heart']) {
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(screen.getByRole('menuitem', { name }));
    }
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(item('Raise hand'));
    fireEvent.keyDown(document.activeElement!, { key: 'l' });
    expect(document.activeElement).toBe(item('Laugh'));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('on Tab from a reaction closes the menu and puts focus on its trigger, and Escape finds nothing left open', () => {
    render(page());
    open();
    item('Clap').focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab' })).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger());

    const outside = screen.getByRole('button', { name: 'Outside' });
    outside.focus();
    fireEvent.keyDown(outside, { key: 'Escape' });
    expect(document.activeElement).toBe(outside);
  });

  it('stops a letter at the row, so no shortcut fires', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      render(page());
      open();
      item('Clap').focus();
      fireEvent.keyDown(document.activeElement!, { key: 'a' });
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });
});

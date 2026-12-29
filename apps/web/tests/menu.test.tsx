import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { Menu, menuKeyDown, toolbarKeyDown } from '@/components/ui/Menu';
import { ReactionMenu } from '@/components/ReactionMenu';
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

  it('hands focus to the first button of the container when no button has aria-haspopup', () => {
    render(<Picker initialOpen haspopup={false} />);
    item('Studio Mic').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mute' }));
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

  it('leaves Tab from another control in the panel to the browser', () => {
    const onClose = vi.fn();
    render(
      <Picker initialOpen onClose={onClose}>
        <label>
          Speaker
          <select aria-label="Speaker">
            <option value="">System default</option>
          </select>
        </label>
        <button type="button" role="menuitemradio" aria-checked="true">
          Default Microphone
        </button>
      </Picker>
    );
    const select = screen.getByRole('combobox', { name: 'Speaker' });
    select.focus();
    expect(fireEvent.keyDown(select, { key: 'Tab' })).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(select);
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

  it('skips disabled items, by attribute or by aria-disabled', () => {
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
    expect(document.activeElement).toBe(item('Fourth'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('First'));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(item('Fourth'));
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

  it('focuses a label item through its input, and reaches it by arrow and by letter', () => {
    render(
      <Picker initialOpen>
        <label role="menuitem">
          <span>A photo or video</span>
          <input type="file" className="sr-only" />
        </label>
        <label role="menuitem">
          <span>Slides (PDF or pictures)</span>
          <input type="file" className="sr-only" multiple />
        </label>
        <button type="button" role="menuitem">
          Rear camera
        </button>
      </Picker>
    );
    const [photo, slides] = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    photo!.focus();
    fireEvent.keyDown(photo!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(slides);
    fireEvent.keyDown(slides!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('Rear camera'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(photo);
    fireEvent.keyDown(photo!, { key: 's' });
    expect(document.activeElement).toBe(slides);
  });

  it('opened from its trigger, focuses a first label item through its input', () => {
    render(
      <Picker>
        <label role="menuitem">
          <span>A photo or video</span>
          <input type="file" className="sr-only" />
        </label>
      </Picker>
    );
    trigger().focus();
    fireEvent.click(trigger());
    expect(document.activeElement).toBe(document.querySelector('input[type="file"]'));
  });

  it('goes up from the first item to a select in the panel, and leaves the select its keys', () => {
    render(
      <Picker initialOpen>
        <label>
          Speaker
          <select aria-label="Speaker">
            <option value="">System default</option>
            <option value="h">Headphones</option>
          </select>
        </label>
        <button type="button" role="menuitemradio" aria-checked="true">
          Default Microphone
        </button>
        <button type="button" role="menuitemradio" aria-checked="false">
          Headset Mic
        </button>
      </Picker>
    );
    const select = screen.getByRole('combobox', { name: 'Speaker' });
    item('Default Microphone').focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })).toBe(false);
    expect(document.activeElement).toBe(select);

    expect(fireEvent.keyDown(select, { key: 'ArrowDown' })).toBe(true);
    expect(fireEvent.keyDown(select, { key: 'h' })).toBe(true);
    expect(fireEvent.keyDown(select, { key: 'End' })).toBe(true);
    expect(document.activeElement).toBe(select);
  });

  it('with a select in the panel, goes up from a later item to the item above', () => {
    render(
      <Picker initialOpen>
        <label>
          Speaker
          <select aria-label="Speaker">
            <option value="">System default</option>
          </select>
        </label>
        <button type="button" role="menuitemradio" aria-checked="true">
          Default Microphone
        </button>
        <button type="button" role="menuitemradio" aria-checked="false">
          Headset Mic
        </button>
      </Picker>
    );
    item('Headset Mic').focus();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })).toBe(false);
    expect(document.activeElement).toBe(item('Default Microphone'));
  });

  it('with no select in the panel, wraps up from the first item to the last', () => {
    render(<Picker initialOpen />);
    item('Default Microphone').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(item('Studio Mic'));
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

describe('ReactionMenu keys', () => {
  const arrow = () => screen.getByRole('button', { name: 'Reactions' });
  const reaction = (name: string) => screen.getByRole('menuitem', { name });

  it('opened from the keyboard, focuses the first reaction, and the arrows, Home, End and letters move', async () => {
    const { container } = render(
      <div className="relative">
        <ReactionMenu onReact={vi.fn()} />
      </div>
    );
    arrow().focus();
    fireEvent.click(arrow());
    expect(document.activeElement).toBe(reaction('Thumbs up'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(reaction('Applause'));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(reaction('Heart'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(reaction('Thumbs up'));
    fireEvent.keyDown(document.activeElement!, { key: 'l' });
    expect(document.activeElement).toBe(reaction('Laugh'));
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(reaction('Thumbs up'));
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Reactions' })).toBeNull();
    expect(document.activeElement).toBe(arrow());
  });

  it('opened by a pointer that focuses the arrow, leaves focus on the arrow', () => {
    render(<ReactionMenu onReact={vi.fn()} />);
    pointerFocused(arrow());
    fireEvent.click(arrow());
    expect(screen.getByRole('menu', { name: 'Reactions' })).toBeInTheDocument();
    expect(document.activeElement).toBe(arrow());
  });

  it('opened by a pointer that does not focus the arrow, leaves focus alone', () => {
    render(<ReactionMenu onReact={vi.fn()} />);
    fireEvent.click(arrow());
    expect(screen.getByRole('menu', { name: 'Reactions' })).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });

  it('stops a letter at the row, so no shortcut fires', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      render(<ReactionMenu onReact={vi.fn()} />);
      arrow().focus();
      fireEvent.click(arrow());
      fireEvent.keyDown(document.activeElement!, { key: 'a' });
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });
});

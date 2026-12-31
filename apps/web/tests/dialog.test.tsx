import { describe, it, expect, vi, afterEach } from 'vitest';
import { StrictMode, type ReactNode } from 'react';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import { Dialog, modalOpen, useConfirm } from '@/components/ui/Dialog';
import { axe } from './helpers/axe';

/**
 * The house modal: a native <dialog> opened with showModal(), and useConfirm, the yes-or-no question a handler
 * awaits. jsdom has no <dialog> methods; vitest.setup.ts gives it showModal, close, returnValue and Escape.
 */

afterEach(cleanup);

type Ask = Parameters<ReturnType<typeof useConfirm>['confirm']>[0];
const DELETE: Ask = { title: 'Delete this backup?', body: 'It can’t be recovered.', confirmLabel: 'Delete', danger: true };

/** A page that asks with useConfirm when its button is pressed, and hands each answer to `answered`. */
function Asker({ ask = DELETE, answered }: { ask?: Ask | undefined; answered: (yes: boolean) => void }) {
  const { confirm, dialog } = useConfirm();
  return (
    <main className="theme-light">
      <button type="button" onClick={() => void confirm(ask).then(answered)}>
        Remove
      </button>
      {dialog}
    </main>
  );
}

function open(ask?: Ask) {
  const answered = vi.fn();
  const view = render(<Asker ask={ask} answered={answered} />);
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  return { ...view, answered, dialog: screen.getByRole('alertdialog', { name: (ask ?? DELETE).title }) };
}

describe('useConfirm', () => {
  it('asks in an open modal alertdialog named by its h1, with the body, on the dark scope, and Cancel focused', async () => {
    const { container, dialog } = open();
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog).toHaveAttribute('open');
    expect(within(dialog).getByRole('heading', { level: 1, name: 'Delete this backup?' })).toBeInTheDocument();
    expect(within(dialog).getByText('It can’t be recovered.')).toBeInTheDocument();
    expect(dialog).toHaveClass('theme-dark');
    // The native modal already is a dialog to assistive tech, modal and trapping focus.
    expect(dialog).not.toHaveAttribute('aria-modal');
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    // Focus lands on Cancel, so the body is read with it.
    expect(cancel).toHaveAccessibleDescription('It can’t be recovered.');
    expect(await axe(container)).toHaveNoViolations();
  });

  // jsdom lays nothing out, so this reads the class: with large text on a phone Cancel was out of reach on the left.
  it('puts its buttons on two lines where one is too narrow for both', () => {
    const { dialog } = open();
    expect(within(dialog).getByRole('button', { name: 'Cancel' }).parentElement).toHaveClass('flex-wrap', 'justify-end');
  });

  it('resolves true when the confirm button is pressed, and closes', async () => {
    const { dialog, answered } = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await act(async () => {});
    expect(answered).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('resolves false on Cancel, and closes', async () => {
    const { dialog, answered } = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await act(async () => {});
    expect(answered).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('resolves false on Escape, and closes', async () => {
    const { dialog, answered } = open();
    fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    await act(async () => {});
    expect(answered).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('resolves false when its owner unmounts with the question open', async () => {
    const { unmount, answered } = open();
    unmount();
    await act(async () => {});
    expect(answered).toHaveBeenCalledWith(false);
  });

  it('stays mounted until the dialog’s close event has fired', async () => {
    // A browser fires close a task after close(): hold it back to see what happens in between.
    const close = vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement, value?: string) {
      this.removeAttribute('open');
      if (value !== undefined) this.returnValue = value;
    });
    try {
      const { dialog, answered } = open();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
      await act(async () => {});
      expect(dialog).toBeInTheDocument();
      expect(answered).not.toHaveBeenCalled();

      act(() => {
        dialog.dispatchEvent(new Event('close'));
      });
      await act(async () => {});
      expect(dialog).not.toBeInTheDocument();
      expect(answered).toHaveBeenCalledWith(true);
    } finally {
      close.mockRestore();
    }
  });

  it('draws the confirm as a danger Button when asked to, and a primary one otherwise', () => {
    const { dialog } = open();
    expect(within(dialog).getByRole('button', { name: 'Delete' }).className).toMatch(/\bbg-rec-fill\b/);
    expect(within(dialog).getByRole('button', { name: 'Cancel' }).className).toMatch(/\bbg-transparent\b/);
    cleanup();

    const plain = open({ title: 'Keep going?', body: 'Nothing is lost.', confirmLabel: 'Go on' }).dialog;
    expect(within(plain).getByRole('button', { name: 'Go on' }).className).toMatch(/\bbg-primary\b/);
  });
});

describe('useConfirm: the words, the width and an owner that takes the question back', () => {
  const LEAVE: Ask = { title: 'Leave?', body: 'It stops now.', confirmLabel: 'Leave', cancelLabel: 'Stay', danger: true, width: 480 };

  it('puts the caller’s word on the safe answer, first and focused, and draws the width asked for', async () => {
    const { container, dialog, answered } = open(LEAVE);
    const buttons = within(dialog).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Stay', 'Leave']);
    expect(buttons[0]).toHaveFocus();
    expect(dialog).toHaveStyle({ width: '480px' });
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(buttons[0]!);
    await act(async () => {});
    expect(answered).toHaveBeenCalledWith(false);
    cleanup();
    expect(open().dialog.style.width).toBe('');
  });

  it('answers false and closes when the owner dismisses it, and does nothing with no question open', async () => {
    const answered = vi.fn();
    let room!: ReturnType<typeof useConfirm>;
    function Owner() {
      room = useConfirm();
      return room.dialog;
    }
    render(<Owner />);
    act(() => room.dismiss());
    act(() => void room.confirm(LEAVE).then(answered));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await act(async () => room.dismiss());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(answered.mock.calls).toEqual([[false]]);
  });
});

describe('modalOpen', () => {
  it('is true only while a dialog is open', async () => {
    expect(modalOpen()).toBe(false);
    const { dialog } = open();
    expect(modalOpen()).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await act(async () => {});
    expect(modalOpen()).toBe(false);
  });
});

describe('Dialog', () => {
  it('opens as a modal once under StrictMode, which runs its effect twice', () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    try {
      render(
        <StrictMode>
          <Dialog title="Settings" onClose={vi.fn()}>
            <button type="button">Done</button>
          </Dialog>
        </StrictMode>
      );
      expect(showModal).toHaveBeenCalledTimes(1);
      // No role prop, no role: the native element is the dialog.
      const dialog = screen.getByRole('dialog', { name: 'Settings' });
      expect(dialog).not.toHaveAttribute('role');
    } finally {
      showModal.mockRestore();
    }
  });

  it('hands its return value to onClose once closed', () => {
    const onClose = vi.fn();
    render(
      <Dialog title="Settings" onClose={onClose}>
        <button type="button" data-autofocus>
          Done
        </button>
      </Dialog>
    );
    const dialog = screen.getByRole('dialog', { name: 'Settings' }) as HTMLDialogElement;
    expect(screen.getByRole('button', { name: 'Done' })).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    act(() => dialog.close('done'));
    expect(onClose).toHaveBeenCalledWith('done');
    // Escape sets no value, so a stale one must not leak into the next close.
    expect(dialog.returnValue).toBe('');
  });

  it('draws a Close button in the title row when dismissible, which closes with "close"', async () => {
    const onClose = vi.fn();
    const { container } = render(
      <Dialog title="Keyboard shortcuts" dismissible onClose={onClose}>
        <p>Keys</p>
      </Dialog>
    );
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    const close = within(dialog).getByRole('button', { name: 'Close' });
    expect(close.parentElement).toBe(within(dialog).getByRole('heading', { level: 1 }).parentElement);
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledWith('close');
    expect(dialog).not.toHaveAttribute('open');
  });

  it('takes a width in px, capped at the viewport less 2rem', () => {
    render(
      <Dialog title="Keyboard shortcuts" width={640} onClose={vi.fn()}>
        <p>Keys</p>
      </Dialog>
    );
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(dialog.style.width).toBe('640px');
    expect(dialog).toHaveClass('max-w-[calc(100%-2rem)]');
  });

  it('without either, keeps its width and draws no Close', () => {
    render(
      <Dialog title="Settings" onClose={vi.fn()}>
        <p>Body</p>
      </Dialog>
    );
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    expect(dialog.style.width).toBe('');
    expect(dialog).toHaveClass('w-110', 'max-w-[calc(100%-2rem)]');
    expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull();
  });
});

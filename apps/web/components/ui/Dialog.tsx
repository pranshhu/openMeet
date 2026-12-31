'use client';

import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Button } from './Button';

/** Whether a dialog is open. jsdom has no `:modal`, so the open attribute is asked. A question can open over another dialog; the answer is the same. */
export function modalOpen(): boolean {
  return document.querySelector('dialog[open]') !== null;
}

/**
 * A native modal `<dialog>`: mounted means open. The browser makes the page behind inert, traps focus, closes it on
 * Escape and hands focus back on close, so none of that is written here. It stays mounted until its `close` event has
 * fired, and only then calls `onClose`, which is where its owner unmounts it.
 */
export function Dialog({
  title,
  onClose,
  role,
  describedBy,
  dismissible,
  width,
  children,
}: {
  title: string;
  onClose: (returnValue: string) => void;
  role?: 'alertdialog' | undefined;
  describedBy?: string | undefined;
  dismissible?: boolean | undefined;
  width?: number | undefined;
  children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // StrictMode runs this effect twice.
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }, []);
  const heading = (
    <h1 id={titleId} className="text-xl/7 font-semibold tracking-[-0.006em] text-fg">
      {title}
    </h1>
  );
  return (
    <dialog
      ref={ref}
      role={role}
      aria-labelledby={titleId}
      aria-describedby={describedBy}
      onClose={(e) => {
        const value = e.currentTarget.returnValue;
        // Escape sets no value, and browsers differ on clearing the last one.
        e.currentTarget.returnValue = '';
        onClose(value);
      }}
      style={{ width }}
      className="theme-dark m-auto w-110 max-w-[calc(100%-2rem)] flex-col gap-4 rounded-2xl border border-hairline bg-float p-6 text-fg shadow-elev open:flex"
    >
      {dismissible ? (
        <div className="flex flex-wrap items-center justify-between gap-4 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11">
          {heading}
          <Button kind="ghost" size="sm" onClick={() => ref.current?.close('close')}>
            Close
          </Button>
        </div>
      ) : (
        heading
      )}
      {children}
    </dialog>
  );
}

type Ask = {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel?: string | undefined;
  danger?: boolean | undefined;
  width?: number | undefined;
};

/**
 * A yes-or-no question a handler can await. A hook cannot mount JSX, so its owner renders `dialog` once. Escape,
 * Cancel, `dismiss()` and the owner unmounting all answer false.
 */
export function useConfirm(): { confirm(o: Ask): Promise<boolean>; dismiss(): void; dialog: ReactNode } {
  const [asked, setAsked] = useState<{ o: Ask; answer: (yes: boolean) => void } | null>(null);
  const pending = useRef<((yes: boolean) => void) | null>(null);
  const bodyId = useId();
  useEffect(() => () => pending.current?.(false), []);

  function confirm(o: Ask): Promise<boolean> {
    return new Promise((resolve) => {
      pending.current?.(false);
      pending.current = resolve;
      setAsked({ o, answer: resolve });
    });
  }

  /** Closed as Cancel closes it, so the browser hands the focus back. */
  const dismiss = () => document.getElementById(bodyId)?.closest('dialog')?.close('cancel');

  const close = (value: string) => (e: MouseEvent<HTMLElement>) => e.currentTarget.closest('dialog')?.close(value);
  const dialog = asked && (
    <Dialog
      role="alertdialog"
      title={asked.o.title}
      width={asked.o.width}
      onClose={(value) => {
        pending.current = null;
        setAsked(null);
        asked.answer(value === 'confirm');
      }}
    >
      <div id={bodyId} className="text-base/6 text-fg-2">
        {asked.o.body}
      </div>
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        {/* Focused first, and the body read with it: the safe answer to a destructive question. */}
        <Button kind="ghost" data-autofocus aria-describedby={bodyId} onClick={close('cancel')}>
          {asked.o.cancelLabel ?? 'Cancel'}
        </Button>
        <Button kind={asked.o.danger ? 'danger' : 'primary'} onClick={close('confirm')}>
          {asked.o.confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
  return { confirm, dismiss, dialog };
}

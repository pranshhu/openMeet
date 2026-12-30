'use client';

import { useId, type ReactNode } from 'react';
import { Icon } from '@/components/Icon';

export type FieldControlProps = { id: string; 'aria-invalid': boolean; 'aria-describedby': string | undefined };

/**
 * A label, a 48 px box holding an optional `start`, the control the caller draws and an optional `end`, and the error
 * and optional `hint` under it. The control is `aria-invalid="false"` until there is an error; the error is an alert,
 * and `aria-describedby` holds the error while it shows and the hint whenever passed. The box turns red by the
 * control's `aria-invalid`.
 */
export function Field({
  label,
  error,
  end,
  start,
  hint,
  children,
}: {
  label: string;
  error?: ReactNode;
  end?: ReactNode;
  start?: ReactNode;
  hint?: ReactNode;
  children: (control: FieldControlProps) => ReactNode;
}): ReactNode {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const invalid = !!error;
  const describedBy = [invalid ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex w-full flex-col gap-2 text-left">
      <label htmlFor={id} className="text-sm/5 font-semibold text-fg">
        {label}
      </label>
      {/* 16 px on a touch screen, so iOS does not zoom into the field. */}
      <div
        className={`flex h-12 items-center rounded-lg border border-edge bg-control text-sm/5 text-fg focus-within:border-ring focus-within:ring-1 focus-within:ring-ring has-aria-invalid:border-rec pointer-coarse:text-base/6 ${start ? 'gap-3 overflow-hidden pr-4 pl-0' : 'gap-2 px-4'}`}
      >
        {start}
        {children({ id, 'aria-invalid': invalid, 'aria-describedby': describedBy })}
        {end}
      </div>
      {invalid && (
        <div id={errorId} role="alert" className="flex items-start gap-2 text-sm/5 text-rec">
          <Icon name="error" size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {hint && (
        <div id={hintId} className="flex flex-col gap-2 text-sm/5 text-fg-2">
          {hint}
        </div>
      )}
    </div>
  );
}

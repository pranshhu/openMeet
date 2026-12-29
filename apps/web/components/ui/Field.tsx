'use client';

import { useId, type ReactNode } from 'react';
import { Icon } from '@/components/Icon';

export type FieldControlProps = { id: string; 'aria-invalid': boolean; 'aria-describedby': string | undefined };

/**
 * A label, a 48 px box holding the control the caller draws and an optional `end`, and the error under it. The
 * control is `aria-invalid="false"` until there is an error; the error is an alert, and names the control's
 * description only while it shows. The box turns red by the control's `aria-invalid`.
 */
export function Field({
  label,
  error,
  end,
  children,
}: {
  label: string;
  error?: ReactNode;
  end?: ReactNode;
  children: (control: FieldControlProps) => ReactNode;
}): ReactNode {
  const id = useId();
  const errorId = `${id}-error`;
  const invalid = !!error;
  return (
    <div className="flex w-full flex-col gap-2 text-left">
      <label htmlFor={id} className="text-sm/5 font-semibold text-fg">
        {label}
      </label>
      {/* 16 px on a touch screen, so iOS does not zoom into the field. */}
      <div className="flex h-12 items-center gap-2 rounded-lg border border-edge bg-control px-4 text-sm/5 text-fg focus-within:border-ring focus-within:ring-1 focus-within:ring-ring has-aria-invalid:border-rec pointer-coarse:text-base/6">
        {children({ id, 'aria-invalid': invalid, 'aria-describedby': invalid ? errorId : undefined })}
        {end}
      </div>
      {invalid && (
        <div id={errorId} role="alert" className="flex items-start gap-2 text-sm/5 text-rec">
          <Icon name="error" size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}

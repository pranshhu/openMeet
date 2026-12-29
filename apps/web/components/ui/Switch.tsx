'use client';

import { useId, type ReactNode } from 'react';

/**
 * An on/off setting: a native checkbox with `role="switch"`, so the browser keeps its keyboard, form and focus
 * behaviour, drawn as a track and knob by `ds-switch`. The native `switch` attribute is Safari-only.
 */
export function Switch({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string | undefined;
  checked: boolean;
  onChange: (on: boolean) => void;
}): ReactNode {
  const hintId = useId();
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-6 cursor-pointer items-center gap-3 text-sm/5 text-fg">
        <input
          type="checkbox"
          role="switch"
          className="ds-switch"
          checked={checked}
          aria-describedby={hint ? hintId : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
      {hint && (
        <p id={hintId} className="ml-14 text-xs/4 text-fg-2">
          {hint}
        </p>
      )}
    </div>
  );
}

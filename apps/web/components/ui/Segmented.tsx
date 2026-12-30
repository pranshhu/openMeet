'use client';

import { useId, type ReactNode } from 'react';

export function Segmented({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean | undefined;
}): ReactNode {
  const labelId = useId();
  const name = useId();
  const wrapped = options.length > 4;
  return (
    <div className="flex flex-col gap-2 text-left">
      <span id={labelId} className="text-sm/5 font-semibold text-fg">
        {label}
      </span>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className={`ds-seg${wrapped ? ' grid grid-cols-3' : ''}${disabled ? ' opacity-40' : ''}`}
      >
        {options.map((opt, i) => (
          <label
            key={opt.value}
            className={
              [
                wrapped ? 'min-h-10 [&:nth-child(3n+1)]:border-s-0' : '',
                wrapped && i >= 3 ? 'border-t border-hairline' : '',
                disabled ? 'cursor-not-allowed' : '',
              ]
                .filter(Boolean)
                .join(' ') || undefined
            }
          >
            <input
              type="radio"
              name={name}
              value={opt.value}
              checked={value === opt.value}
              disabled={disabled}
              onChange={() => onChange(opt.value)}
              className={disabled ? 'cursor-not-allowed' : undefined}
            />
            {opt.label}
          </label>
        ))}
      </div>
    </div>
  );
}

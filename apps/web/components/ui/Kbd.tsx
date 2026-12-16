import type { ReactNode } from 'react';

/** A key cap. An icon key (an arrow) takes `label`, its spoken name, and reads as that one name. */
export function Kbd({ label, children }: { label?: string | undefined; children: ReactNode }): ReactNode {
  return (
    <kbd
      role={label ? 'img' : undefined}
      aria-label={label}
      className="inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-lg border border-hairline bg-hover px-2 font-mono text-sm/5 font-medium text-fg"
    >
      {children}
    </kbd>
  );
}

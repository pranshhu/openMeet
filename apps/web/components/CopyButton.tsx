'use client';

import type { ReactNode } from 'react';
import { Button, type ButtonKind, type ButtonSize } from '@/components/ui/Button';
import { useCopy } from '@/hooks/use-copy';

// The plain room link: never the query this page has.
export const roomLink = () => `${location.origin}${location.pathname}`;

export function CopyButton({
  kind,
  size,
  text,
  done,
  help = 'Use the address bar.',
  children,
}: {
  kind: ButtonKind;
  size?: ButtonSize;
  text(): string;
  done: string;
  /** What to do when the browser refuses the copy. */
  help?: string | undefined;
  children: ReactNode;
}): ReactNode {
  const { state, copy } = useCopy({ say: { copied: done, failed: `Couldn’t copy. ${help}` } });
  return (
    <>
      <Button
        kind={kind}
        size={size}
        icon={kind === 'link' ? undefined : state === 'copied' ? 'check' : 'copy'}
        onClick={() => void copy(text())}
      >
        {state === 'copied' ? done : state === 'failed' ? 'Couldn’t copy' : children}
      </Button>
      {/* Not in the button, whose words stay on one line in all but the narrowest windows, and not a live region: `say` reads it out. */}
      {state === 'failed' && <p className="basis-full text-sm/5 text-fg-2">{help}</p>}
    </>
  );
}

'use client';

import { useEffect, type ReactNode } from 'react';
import { Icon } from '@/components/Icon';
import { StatusScreen } from '@/components/StatusScreen';
import { Button } from '@/components/ui/Button';

/** Never throws: a crash screen that fails would hide the first error. */
function messageOf(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return '';
  }
}

export default function CrashScreen({ error }: { error: unknown }): ReactNode {
  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
    import('@sentry/nextjs').then(({ captureException }) => captureException(error)).catch(() => {});
  }, [error]);

  const message = messageOf(error);
  const digest =
    error instanceof Error && 'digest' in error && typeof error.digest === 'string' ? error.digest : undefined;

  return (
    <StatusScreen
      title="Something went wrong"
      icon="error"
      actions={
        <>
          <div className="flex flex-wrap justify-center gap-2 sm:ml-6">
            {/* Not Next's retry: it would mount a new Room while the old one is still closing its files. */}
            <Button size="lg" onClick={() => window.location.reload()}>
              Reload
            </Button>
            <Button kind="ghost" size="lg" href="/">
              Back to home
            </Button>
          </div>
          <details className="group w-full rounded-2xl border border-hairline bg-surface text-left">
            <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-3 rounded-2xl px-4 text-sm/5 font-semibold text-fg [&::-webkit-details-marker]:hidden">
              <span>Details</span>
              <Icon
                name="expand_more"
                size={20}
                className="shrink-0 text-fg-2 transition-transform group-open:rotate-180 motion-reduce:transition-none"
              />
            </summary>
            <div className="select-text px-4 pt-1 pb-4 font-mono text-xs/4 break-words text-fg-2">
              <div>{message}</div>
              {digest && <div>{digest}</div>}
            </div>
          </details>
        </>
      }
    >
      {/* Keep the alert off the heading so focusing h1 does not announce it twice. */}
      <div role="alert" className="flex flex-col gap-3">
        <p>
          If this tab was recording, your camera and microphone have stopped. A screen you were sharing stops when you
          reload.
        </p>
        <p>
          If you are the host, wait a few seconds before you reload, so your files can finish closing in your folder.
          The lobby at the room’s normal link lists any recording or safety copy this browser still holds.
        </p>
      </div>
    </StatusScreen>
  );
}

'use client';

// A render error that nothing below caught. Reported when the build set a Sentry DSN and
// instrumentation-client.ts started Sentry; without a DSN Sentry is not even loaded.
import NextError from 'next/error';
import { useEffect } from 'react';

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
    import('@sentry/nextjs').then(({ captureException }) => captureException(error)).catch(() => {});
  }, [error]);

  return (
    <html lang="en">
      <body>
        {/* The App Router gives an error no status code; 0 renders Next's generic message. */}
        <NextError statusCode={0} />
      </body>
    </html>
  );
}

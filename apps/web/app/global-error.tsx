'use client';

// A render error that nothing below caught. Reported when the build set a Sentry DSN
// (instrumentation-client.ts); without one the call below does nothing.
import * as Sentry from '@sentry/nextjs';
import NextError from 'next/error';
import { useEffect } from 'react';

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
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

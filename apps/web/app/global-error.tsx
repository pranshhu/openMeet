'use client';

import type { ReactNode } from 'react';
import { geist, geistMono } from './fonts';
import './globals.css';
import CrashScreen from './r/[slug]/error';

export default function GlobalError({ error }: { error: unknown }): ReactNode {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`}>
      <body>
        <title>Something went wrong · openMeet</title>
        <CrashScreen error={error} />
      </body>
    </html>
  );
}

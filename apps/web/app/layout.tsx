import type { Metadata } from 'next';
import { Announcer } from '@/components/Announcer';
import { geist, geistMono } from './fonts';
import './globals.css';

export const metadata: Metadata = {
  icons: { icon: '/icon.svg' },
  title: 'openMeet',
  description: 'Open-source studio-quality remote recording.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`}>
      <body>
        {children}
        <Announcer />
      </body>
    </html>
  );
}

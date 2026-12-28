import type { Metadata } from 'next';
import { Roboto } from 'next/font/google';
import { Announcer } from '@/components/Announcer';
import { geist, geistMono } from './fonts';
import './globals.css';

// Roboto stays for the screens that are not in a theme scope yet; a scope switches its screen to Geist.
const roboto = Roboto({
  subsets: ['latin'],
  weight: ['400', '500', '700'],
  variable: '--font-roboto',
  display: 'swap',
});

export const metadata: Metadata = {
  icons: { icon: '/icon.svg' },
  title: 'openMeet',
  description: 'Open-source studio-quality remote recording.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${roboto.variable} ${geist.variable} ${geistMono.variable}`}>
      <body>
        {children}
        <Announcer />
      </body>
    </html>
  );
}

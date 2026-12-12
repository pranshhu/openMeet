import type { Metadata } from 'next';
import { Roboto } from 'next/font/google';
import { Announcer } from '@/components/Announcer';
import './globals.css';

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
    <html lang="en" className={roboto.variable}>
      <body>
        {children}
        <Announcer />
      </body>
    </html>
  );
}

import { Geist, Geist_Mono } from 'next/font/google';

// One module, one instance of each font: layout.tsx is a server component and global-error.tsx renders its own
// <html>. next/font/google is empty at run time (only the Next compiler rewrites these calls), so a test that
// imports this file or layout.tsx mocks '@/app/fonts'.
export const geist = Geist({ subsets: ['latin'], variable: '--font-geist', display: 'swap' });
export const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono', display: 'swap' });

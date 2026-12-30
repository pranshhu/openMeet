import type { ReactNode } from 'react';
import { Logo } from '@/components/Logo';
import { DATA_MAP_URL, TelemetryNotice } from '@/components/TelemetryNotice';

const REPO = 'https://github.com/pranshhu/openMeet';
const SELF_HOST = `${REPO}#self-hosting`;

// 48 px targets on a phone, 32 px from `sm` (640 px) up.
const quiet =
  'inline-flex min-h-12 items-center px-2 text-base/6 font-semibold text-fg-2 underline decoration-1 underline-offset-[3px] sm:min-h-8 sm:px-0 sm:text-sm/5';

function Quiet({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={quiet}>
      {children}
    </a>
  );
}

/** The light shell of a page that is not a call: header, main, an optional full-width strip, and footer. */
export function DeskPage({ children, strip }: { children: ReactNode; strip?: ReactNode }): ReactNode {
  return (
    <div className="theme-light flex min-h-dvh flex-col bg-bg text-fg">
      <header className="flex h-18 shrink-0 items-center justify-between px-4 sm:px-12">
        <Logo />
        <nav className="-mr-2 flex items-center gap-6 sm:mr-0">
          <Quiet href={REPO}>Source</Quiet>
          <Quiet href={SELF_HOST}>Self-host</Quiet>
        </nav>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 sm:px-12">{children}</main>
      {strip}
      <footer className="flex min-h-16 shrink-0 flex-col justify-center px-4 py-4 text-sm/5 text-fg-2 sm:px-12 sm:py-0">
        <div className="-ml-2 flex flex-col items-start sm:ml-0 sm:flex-row sm:items-center sm:gap-4">
          <Quiet href={DATA_MAP_URL}>Privacy</Quiet>
          <span aria-hidden="true" className="hidden sm:inline">
            ·
          </span>
          <Quiet href={REPO}>Source on GitHub</Quiet>
          <span aria-hidden="true" className="hidden sm:inline">
            ·
          </span>
          <Quiet href={SELF_HOST}>Self-host on Cloudflare</Quiet>
        </div>
        <TelemetryNotice short privacyLink={false} className="mt-1 text-sm/5 text-fg-2" />
      </footer>
    </div>
  );
}

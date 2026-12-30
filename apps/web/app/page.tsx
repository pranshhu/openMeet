'use client';

import { useState, useEffect } from 'react';
import { createRoom, getSponsors } from '@/lib/api';
import type { SponsorsResponse } from '@/lib/api';
import { storeHostToken } from '@/lib/host-token';
import { NamedRoom } from '@/components/NamedRoom';
import { SponsorWall } from '@/components/SponsorWall';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { ProductFrame } from '@/components/landing/ProductFrame';
import { Button } from '@/components/ui/Button';
import { DeskPage } from '@/components/ui/DeskPage';

const CHIP =
  'min-h-8 items-center rounded-lg border border-hairline px-3 py-1 font-mono text-sm/5 font-medium text-fg-2';

export default function Landing() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sponsorsData, setSponsorsData] = useState<SponsorsResponse | null>(null);
  const [sponsored, setSponsored] = useState(false);

  useEffect(() => {
    let active = true;
    if (typeof getSponsors === 'function') {
      getSponsors()
        .then((data) => {
          if (active && data && data.checkoutUrl) {
            setSponsorsData(data);
          }
        })
        .catch(() => {
          if (active) setSponsorsData(null);
        });
    }

    if (typeof window !== 'undefined') {
      setSponsored(new URLSearchParams(window.location.search).get('sponsored') === '1');
    }

    return () => {
      active = false;
    };
  }, []);

  async function onNewRoom() {
    setBusy(true);
    setError(null);
    try {
      const { slug, host_token } = await createRoom();
      storeHostToken(slug, host_token);
      window.location.href = `/r/${slug}/`;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create room');
      setBusy(false);
    }
  }

  // Plain landing page when sponsors are not configured
  if (!sponsorsData || !sponsorsData.checkoutUrl) {
    return (
      <DeskPage>
        {/* self-start: main centres its child, so opening Choose your own link would move the headline. */}
        <div className="flex w-full max-w-[736px] flex-col gap-8 self-start pt-4 pb-8 xl:max-w-[1344px] xl:flex-row xl:gap-12 xl:pt-[max(2rem,calc((100dvh-37.5rem)/2))]">
          <div className="flex max-w-[560px] flex-col gap-6 xl:w-[560px] xl:shrink-0">
            <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em] sm:text-[length:var(--fs-56)] sm:leading-[var(--lh-56)] sm:tracking-[-0.025em]">
              Studio-quality remote recording that never uploads your footage
            </h1>
            <p className="text-base/6 text-fg-2 sm:text-xl/7">
              Each person is recorded in their own browser at full quality and saved straight to your computer. Free, no
              account.
            </p>
            <div>
              <Button size="lg" loading={busy} loadingLabel="Creating…" onClick={onNewRoom}>
                New Room
              </Button>
              <NamedRoom />
              {error && <p className="mt-5 text-sm text-rec">{error}</p>}
            </div>
            <ul className="flex flex-wrap gap-2">
              <li className={`inline-flex ${CHIP}`}>Up to 4 people recorded</li>
              <li className={`inline-flex ${CHIP}`}>Video + studio audio for each person</li>
              <li className={`hidden sm:inline-flex ${CHIP}`}>Host from Chrome, Edge or Arc on a computer</li>
            </ul>
          </div>
          <ProductFrame />
        </div>
      </DeskPage>
    );
  }

  // Sponsor wall landing page: two columns on desktop, stacked on mobile
  return (
    <div className="page">
      <header className="head">
        <a className="logo" href="/">
          open<span>Meet</span>
        </a>
      </header>

      <main className="main">
        <div className="hero">
          {sponsored && (
            <p className="mb-4 text-sm font-medium text-[#137333] bg-[#e6f4ea] px-3.5 py-2 rounded-lg">
              Thank you! Your logo appears here once it&apos;s approved.
            </p>
          )}

          <h1>Studio-quality remote recording</h1>
          <p className="lede">
            Record studio-quality remote interviews in the browser. Each person’s track is captured
            locally and saved straight to the host’s disk — zero cloud storage.
          </p>

          <div className="cta">
            <button
              onClick={onNewRoom}
              disabled={busy}
              className="btn"
              type="button"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4z" />
              </svg>
              {busy ? 'Creating…' : 'New Room'}
            </button>
            <span className="helper">Share the link — up to four people recorded.</span>
          </div>
          <NamedRoom />

          {error && <p className="mt-5 text-sm text-[#ea4335]">{error}</p>}
        </div>
      </main>

      <aside className="side" aria-labelledby="wall-title">
        <SponsorWall
          sponsors={sponsorsData.sponsors}
          available={sponsorsData.available}
          checkoutUrl={sponsorsData.checkoutUrl}
        />
      </aside>

      <footer className="foot">
        <a
          href="https://github.com/pranshhu/openMeet"
          target="_blank"
          rel="noopener noreferrer"
        >
          open-source
        </a>
        {' · self-hostable · MIT licensed · '}
        <a
          className="sponsor-link checkout"
          href={sponsorsData.checkoutUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Sponsor openMeet
        </a>
        <TelemetryNotice short className="mt-1" />
      </footer>
    </div>
  );
}


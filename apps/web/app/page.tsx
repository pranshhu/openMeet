'use client';

import { useState, useEffect } from 'react';
import { createRoom, getSponsors } from '@/lib/api';
import type { SponsorsResponse } from '@/lib/api';
import { storeHostToken } from '@/lib/host-token';
import { NamedRoom } from '@/components/NamedRoom';
import { SponsorStrip } from '@/components/SponsorStrip';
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

  return (
    <DeskPage
      {...(sponsorsData?.checkoutUrl
        ? {
            strip: (
              <SponsorStrip sponsors={sponsorsData.sponsors} checkoutUrl={sponsorsData.checkoutUrl} thanks={sponsored} />
            ),
          }
        : {})}
    >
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
            <li className={`inline-flex ${CHIP}`}>Up to 4 on camera, or 8 on microphone only</li>
            <li className={`inline-flex ${CHIP}`}>Video, plus studio audio in Chrome, Edge or Arc</li>
            <li className={`hidden sm:inline-flex ${CHIP}`}>Host from Chrome, Edge or Arc on a computer</li>
          </ul>
        </div>
        <ProductFrame />
      </div>
    </DeskPage>
  );
}

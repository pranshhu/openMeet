'use client';

import { useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from '@/components/Icon';
import { Button } from '@/components/ui/Button';
import type { Sponsor } from '@/lib/api';

const TILE =
  'flex h-16 w-[200px] items-center justify-center overflow-hidden rounded-2xl border border-hairline bg-bg px-4 py-2';

function SponsorTile({ sponsor }: { sponsor: Sponsor }) {
  const [imgFailed, setImgFailed] = useState(false);
  const face =
    sponsor.logo && !imgFailed ? (
      <img
        src={sponsor.logo}
        alt={sponsor.name}
        referrerPolicy="no-referrer"
        loading="lazy"
        className="max-h-full max-w-full object-contain"
        onError={() => setImgFailed(true)}
      />
    ) : (
      <span
        className="truncate text-[length:var(--fs-20)] leading-[var(--lh-20)] font-semibold tracking-[-0.02em] text-fg-2"
        title={sponsor.name}
      >
        {sponsor.name}
      </span>
    );

  if (!sponsor.url) return <div className={TILE}>{face}</div>;
  return (
    <a
      href={sponsor.url}
      target="_blank"
      rel="sponsored noopener noreferrer"
      aria-label={`Sponsor: ${sponsor.name}`}
      className={`${TILE} hover:border-edge`}
    >
      {face}
    </a>
  );
}

function ThankYou({ grow }: { grow: boolean }) {
  return (
    <p className={`flex min-w-0 ${grow ? 'flex-1 ' : ''}items-start gap-2 text-base/6 text-fg-2`}>
      <Icon name="check_circle" size={20} className="mt-0.5 shrink-0 text-ok" />
      <span>Thank you! Sponsors who give $25 or more appear here once approved.</span>
    </p>
  );
}

/**
 * Every sponsor at the same size, in the order the API gives. A phone shows the strip only with `thanks` (the address
 * has `?sponsored=1`), and then only that line.
 */
export function SponsorStrip({
  sponsors,
  checkoutUrl,
  thanks,
}: {
  sponsors: Sponsor[];
  checkoutUrl: string;
  thanks: boolean;
}): ReactNode {
  const action = (
    <Button kind="link" href={checkoutUrl} target="_blank" rel="noopener noreferrer">
      Sponsor openMeet
    </Button>
  );

  return (
    <section
      aria-label="Sponsors"
      className={`border-y border-hairline bg-surface px-4 py-4 sm:px-12 sm:py-6 ${thanks ? '' : 'hidden sm:block'}`}
    >
      {sponsors.length > 0 ? (
        <>
          {thanks && <ThankYou grow={false} />}
          <div className={thanks ? 'hidden sm:mt-4 sm:flex sm:items-start sm:gap-6' : 'flex items-start gap-6'}>
            <span className="flex h-16 shrink-0 items-center text-sm/5 font-semibold text-fg-2">Sponsors</span>
            <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-6">
              {sponsors.map((sponsor, i) => (
                <li key={`${sponsor.name}-${i}`}>
                  <SponsorTile sponsor={sponsor} />
                </li>
              ))}
            </ul>
            <div className="ml-auto flex h-16 shrink-0 items-center">{action}</div>
          </div>
        </>
      ) : (
        <div className="flex items-center gap-6">
          {thanks ? (
            <ThankYou grow />
          ) : (
            <p className="min-w-0 flex-1 text-base/6 text-fg-2">
              openMeet is free. Sponsor it with $25 or more and your logo appears here.
            </p>
          )}
          <div className={thanks ? 'ml-auto hidden shrink-0 sm:block' : 'ml-auto shrink-0'}>{action}</div>
        </div>
      )}
    </section>
  );
}

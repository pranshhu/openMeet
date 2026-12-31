'use client';

import { useState, useEffect, useRef } from 'react';
import { createProblem, createRoom, getRoom, getSponsors } from '@/lib/api';
import type { CreateProblem, SponsorsResponse } from '@/lib/api';
import { canStoreHostToken, clearLastHostRoom, getLastHostRoom, storeHostToken } from '@/lib/host-token';
import { isFsAccessSupported } from '@/lib/fs-writer';
import { isPhone } from '@/lib/switchable-media';
import { useCopy } from '@/hooks/use-copy';
import { NamedRoom } from '@/components/NamedRoom';
import { SponsorStrip } from '@/components/SponsorStrip';
import { ProductFrame } from '@/components/landing/ProductFrame';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { DeskPage } from '@/components/ui/DeskPage';

type Start = 'ok' | 'computer' | 'phone' | 'storage';
type Creating = { name: string | undefined } | null;
type Problem = (CreateProblem & { name: string | undefined }) | null;
type Form = 'closed' | 'open' | 'cancelled';
type LastRoom = { slug: string; live: boolean } | null;

const CHIP =
  'min-h-8 items-center rounded-lg border border-hairline px-3 py-1 font-mono text-sm/5 font-medium text-fg-2';

function revealAlert(el: HTMLDivElement | null) {
  el?.scrollIntoView?.({ block: 'nearest' });
}

export default function Landing() {
  const [start, setStart] = useState<Start>('ok');
  const [creating, setCreating] = useState<Creating>(null);
  const [problem, setProblem] = useState<Problem>(null);
  const [form, setForm] = useState<Form>('closed');
  const [last, setLast] = useState<LastRoom>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [sponsorsData, setSponsorsData] = useState<SponsorsResponse | null>(null);
  const [sponsored, setSponsored] = useState(false);

  const creatingRef = useRef(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const storageRef = useRef<HTMLDivElement>(null);
  const focusStorageRef = useRef(false);
  const lookRef = useRef(0);
  const { state: copyState, copy } = useCopy({ say: false });

  function look() {
    if (!isFsAccessSupported()) {
      setStart(isPhone() ? 'phone' : 'computer');
      return;
    }
    if (!canStoreHostToken()) {
      setStart('storage');
      return;
    }
    setStart('ok');
    const slug = getLastHostRoom();
    // Only the newest question may change the card: a page restored by Back asks again.
    const turn = ++lookRef.current;
    setLast((now) => (now?.slug === slug ? now : slug ? { slug, live: false } : null));
    if (!slug) return;
    const answer = (live: boolean) => {
      if (turn === lookRef.current) setLast(live ? { slug, live } : null);
    };
    getRoom(slug).then(
      (room) => {
        // New Room may have stored a newer room while this was out.
        if (!room && getLastHostRoom() === slug) clearLastHostRoom();
        answer(room !== null);
      },
      () => answer(false)
    );
  }

  useEffect(() => {
    let active = true;
    look();
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      creatingRef.current = false;
      setCreating(null);
      setProblem(null);
      look();
    };
    window.addEventListener('pageshow', onPageShow);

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
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  useEffect(() => {
    if (creating && (!document.activeElement || document.activeElement === document.body)) {
      actionsRef.current?.querySelector<HTMLButtonElement>('[aria-busy="true"]')?.focus();
    }
  }, [creating]);

  useEffect(() => {
    if (start === 'storage' && focusStorageRef.current) {
      focusStorageRef.current = false;
      storageRef.current?.focus();
    }
  }, [start]);

  async function create(name?: string) {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setProblem(null);
    setLinkError(null);
    setCreating({ name });
    if (name === undefined) setForm('closed');
    try {
      const { slug, host_token } = await createRoom(name);
      if (!storeHostToken(slug, host_token)) {
        focusStorageRef.current = true;
        creatingRef.current = false;
        setCreating(null);
        setForm('closed');
        setStart('storage');
        return;
      }
      window.location.href = `/r/${slug}/`;
    } catch (e) {
      const p = createProblem(e);
      if (p.at === 'link' && name !== undefined) setLinkError(p.title);
      else setProblem({ ...p, name });
      creatingRef.current = false;
      setCreating(null);
    }
  }

  const copyHome = () => void copy(`${window.location.origin}/`);
  const copyLabel =
    copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Couldn’t copy' : 'Copy openMeet address';

  return (
    <DeskPage
      strip={
        sponsorsData?.checkoutUrl ? (
          <SponsorStrip sponsors={sponsorsData.sponsors} checkoutUrl={sponsorsData.checkoutUrl} thanks={sponsored} />
        ) : null
      }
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
          <div ref={actionsRef} className="flex flex-col gap-6">
            {start === 'ok' && (
              <>
                {last !== null && form !== 'open' && (
                  <div
                    className={`flex flex-wrap items-center gap-4 rounded-2xl border border-hairline bg-surface p-6 ${last.live ? '' : 'invisible'}`}
                  >
                    <p className="min-w-0 grow basis-60 text-[length:var(--fs-20)] leading-[var(--lh-20)] font-semibold tracking-[-0.006em] text-fg">
                      You’re hosting <span className="font-mono wrap-anywhere">{last.slug}</span> in this browser
                    </p>
                    <Button kind="primary" size="md" href={`/r/${last.slug}/`}>
                      Back to your room
                    </Button>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    kind={form === 'open' || last?.live ? 'secondary' : 'primary'}
                    size="lg"
                    loading={creating !== null && creating.name === undefined}
                    loadingLabel="Creating your room…"
                    disabled={creating !== null && creating.name !== undefined}
                    onClick={() => void create()}
                  >
                    New Room
                  </Button>
                  {form !== 'open' && (
                    <Button
                      kind="ghost"
                      size="lg"
                      disabled={creating !== null}
                      autoFocus={form === 'cancelled'}
                      onClick={() => {
                        setForm('open');
                        setProblem(null);
                        setLinkError(null);
                      }}
                    >
                      Choose your own link
                    </Button>
                  )}
                </div>
                {form === 'open' && (
                  <NamedRoom
                    busy={creating !== null && creating.name !== undefined}
                    error={linkError}
                    onError={(line) => {
                      setLinkError(line);
                      setProblem(null);
                    }}
                    onCreate={(name) => void create(name)}
                    onCancel={() => {
                      setForm('cancelled');
                      setProblem(null);
                      setLinkError(null);
                    }}
                  />
                )}
                {problem && (
                  <div ref={revealAlert} role="alert">
                    <Callout
                      kind="danger"
                      title={problem.title}
                      actions={
                        <Button kind="secondary" onClick={() => void create(problem.name)}>
                          Try again
                        </Button>
                      }
                    >
                      {problem.text}
                    </Callout>
                  </div>
                )}
              </>
            )}
            {(start === 'computer' || start === 'phone') && (
              <div role="status" aria-atomic="false">
                <Callout
                  kind="info"
                  title={
                    start === 'phone'
                      ? 'To host, open openMeet in Chrome, Edge or Arc on a computer'
                      : 'Hosting needs Chrome, Edge or Arc on a computer'
                  }
                  actions={
                    <Button
                      kind="secondary"
                      size={start === 'phone' ? 'lg' : 'md'}
                      block={start === 'phone'}
                      onClick={copyHome}
                    >
                      {copyLabel}
                    </Button>
                  }
                >
                  {start === 'phone'
                    ? 'You can join a room from this phone.'
                    : 'Guests can join from any browser. In Firefox they are in the call but not recorded.'}
                </Callout>
              </div>
            )}
            {start === 'storage' && (
              <div ref={storageRef} role="alert" tabIndex={-1}>
                <Callout kind="warn" title="This browser blocks site storage">
                  A room you start here can’t be hosted from it. Allow site data for openMeet, or open this page in a
                  regular Chrome, Edge or Arc window.
                </Callout>
              </div>
            )}
          </div>
          {form !== 'open' && (
            <ul className="flex flex-wrap gap-2">
              <li className={`inline-flex ${CHIP}`}>Up to 4 on camera, or 8 on microphone only</li>
              <li className={`inline-flex ${CHIP}`}>Video, plus studio audio in Chrome, Edge or Arc</li>
              {start !== 'computer' && start !== 'phone' && (
                <li className={`hidden sm:inline-flex ${CHIP}`}>Host from Chrome, Edge or Arc on a computer</li>
              )}
            </ul>
          )}
        </div>
        <ProductFrame />
      </div>
    </DeskPage>
  );
}

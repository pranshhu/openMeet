'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { RemotePeer, RoomState } from '@/hooks/useRoom';
import type { RemoteScreen } from '@/lib/remote-screens';
import { followSpeaker } from '@/lib/speaker';
import { isStagePeer } from '@/lib/stage-peers';
import { findViewed, viewCamOff, type ViewLink } from '@/lib/view-link';
import { Icon, type IconName } from './Icon';
import { PasscodeForm } from './PasscodeForm';
import { Button } from './ui/Button';
import { initial } from './VideoTile';

/** Not `StatusScreen`: this page runs inside somebody's stream, so it draws no logo and leaves the focus alone. */
function Message({ icon, title, children }: { icon: IconName; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex max-w-full flex-col items-center gap-6 text-center wrap-anywhere">
      <span
        aria-hidden="true"
        className="flex size-12 shrink-0 items-center justify-center rounded-full border border-hairline bg-control text-fg-2"
      >
        <Icon name={icon} size={24} />
      </span>
      <div className="flex max-w-full flex-col gap-3">
        <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em]">{title}</h1>
        {children && <p className="text-base/6 text-fg-2">{children}</p>}
      </div>
    </div>
  );
}

/**
 * One sound state for the page. The elements are not muted: a page nobody
 * clicked may be refused sound by the browser. The first refusal mutes every
 * element, so every picture still runs, and shows one button; the button turns
 * the sound on for all of them. An element that starts later plays with sound.
 */
function useSharedSound() {
  const elements = useRef(new Set<HTMLVideoElement>());
  const [blocked, setBlocked] = useState(false);
  const add = useCallback((el: HTMLVideoElement) => {
    elements.current.add(el);
    return () => void elements.current.delete(el);
  }, []);
  const refuse = useCallback(() => {
    setBlocked(true);
    for (const el of elements.current) {
      if (el.muted) continue;
      el.muted = true;
      void el.play().catch(() => {});
    }
  }, []);
  const turnOn = useCallback(() => {
    setBlocked(false);
    for (const el of elements.current) {
      el.muted = false;
      void el.play().catch(() => {});
    }
  }, []);
  return { blocked, add, refuse, turnOn };
}

type Cell = { key: string; stream: MediaStream | null; label: string; camOff: boolean };

/** One picture and its sound, filling its place in the page. */
function ViewCell({
  stream,
  label,
  camOff,
  add,
  refuse,
}: Cell & { add: (el: HTMLVideoElement) => () => void; refuse: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const start = async () => {
      try {
        await el.play();
      } catch (e) {
        if (e instanceof DOMException && e.name === 'NotAllowedError') refuse();
      }
    };
    el.srcObject = stream;
    if (!stream) return;
    const remove = add(el);
    void start();
    // An element given a stream that lists a video track waits for that track's
    // first frame; one whose track was taken out first is given the stream as it
    // then stands. One that already plays is left alone: loading it again would
    // cut the sound.
    const reload = () => {
      if (el.readyState !== 0) return;
      el.srcObject = stream;
      void start();
    };
    stream.addEventListener('removetrack', reload);
    return () => {
      remove();
      stream.removeEventListener('removetrack', reload);
    };
  }, [stream, add, refuse]);

  useEffect(() => {
    const el = ref.current;
    return el ? followSpeaker(el) : undefined;
  }, []);

  return (
    <div className="relative min-h-0 min-w-0 bg-black">
      <video
        ref={ref}
        playsInline
        className={`h-full w-full object-contain ${camOff ? 'opacity-0' : 'opacity-100'}`}
      />
      {camOff && (
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="flex h-20 w-20 items-center justify-center rounded-full bg-(--stage-3) text-3xl font-medium select-none">
            {initial(label)}
          </div>
        </div>
      )}
    </div>
  );
}

const peerCell = (p: RemotePeer): Cell => ({
  key: p.peerId,
  stream: p.stream,
  label: p.name ?? (p.role === 'host' ? 'Host' : 'Guest'),
  camOff: viewCamOff(p),
});

/** Every presented screen, then every person with a camera, but nobody the host kept out of the recording. */
function stageCells(peers: readonly RemotePeer[], screens: readonly RemoteScreen[]): Cell[] {
  const recorded = (peerId: string) => !peers.some((p) => p.peerId === peerId && p.notRecorded === true);
  return [
    ...screens
      .filter((s) => recorded(s.peerId))
      .map((s) => ({ key: `screen:${s.peerId}`, stream: s.stream, label: '', camOff: false })),
    ...peers.filter((p) => isStagePeer(p) && p.notRecorded !== true).map(peerCell),
  ];
}

// Fixed class names, so the stylesheet keeps them: one column for one cell, two
// up to four, three beyond.
const columnsOf = (count: number) => (count === 1 ? 'grid-cols-1' : count <= 4 ? 'grid-cols-2' : 'grid-cols-3');

/**
 * The page a view link opens: one person's camera and sound on black, or with
 * the stage view everyone's and every shared screen, with no name tag and no
 * controls. Only what the person must act on is drawn: the passcode field, and
 * the button that turns the sound on when the browser held it back.
 */
export function CleanView({
  link,
  peers,
  screens,
  door,
  onPasscode,
}: {
  link: ViewLink;
  peers: readonly RemotePeer[];
  screens: readonly RemoteScreen[];
  door: RoomState['door'];
  onPasscode: (code: string) => void;
}) {
  const sound = useSharedSound();
  const viewed = findViewed(peers, link);
  const cells = link.kind === 'stage' ? stageCells(peers, screens) : viewed ? [peerCell(viewed)] : [];
  let body: ReactNode;
  if (door === 'passcode' || door === 'wrong-passcode') {
    body = (
      <div className="flex w-full max-w-xs flex-col gap-6">
        <Message icon="lock" title="This room needs a passcode" />
        <PasscodeForm wrong={door === 'wrong-passcode'} onSubmit={onPasscode} />
      </div>
    );
  } else if (door === 'waiting') {
    body = <Message icon="hourglass_empty" title="Waiting for the host to let this view in" />;
  } else if (link.kind === 'incomplete') {
    body = (
      <Message icon="link_off" title="This view link is incomplete">
        The host can copy it again in the call.
      </Message>
    );
  } else if (cells.length === 0) {
    body =
      link.kind === 'stage' ? (
        <Message icon="hourglass_empty" title="Waiting for someone to join">
          Cameras and sound appear here as soon as someone joins.
        </Message>
      ) : (
        <Message
          icon="hourglass_empty"
          title={<>Waiting for {link.kind === 'guest' ? <bdi>{link.name}</bdi> : 'the host'} to join</>}
        >
          Their camera and sound appear here as soon as they join.
        </Message>
      );
  } else {
    return (
      <div className={`theme-dark fixed inset-0 grid auto-rows-fr bg-black ${columnsOf(cells.length)}`}>
        {cells.map(({ key, ...cell }) => (
          <ViewCell key={key} {...cell} add={sound.add} refuse={sound.refuse} />
        ))}
        {sound.blocked && (
          <div className="absolute inset-x-4 bottom-4 flex justify-center">
            <Button size="lg" onClick={sound.turnOn}>
              Turn on sound
            </Button>
          </div>
        )}
      </div>
    );
  }
  // Auto margins, not items-center: a page taller than its window scrolls and loses nothing at the top.
  return <div className="theme-dark fixed inset-0 flex overflow-y-auto [scrollbar-width:none] bg-black p-4 *:m-auto">{body}</div>;
}

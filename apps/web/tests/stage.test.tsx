import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { Stage, type StageFeed } from '@/components/Stage';
import { axe } from './helpers/axe';

const local: StageFeed = { id: 'local', stream: null, name: 'Alice', muted: true, camOff: true };
const remote: StageFeed = { id: 'p-bob', stream: null, name: 'Bob', muted: false, camOff: true };
const fakeStream = Object.assign(new EventTarget(), { id: 'scr' }) as unknown as MediaStream;

describe('Stage', () => {
  it('solo: shows only the local feed, no swap PiP', () => {
    render(
      <Stage
        local={local}
        remote={null}
        remoteScreen={null}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.queryByText('Bob')).toBeNull();
    expect(screen.queryByLabelText('Swap spotlight')).toBeNull();
  });

  it('focused: both feeds + a tap-to-swap PiP that fires onSwapSpotlight', () => {
    const onSwap = vi.fn();
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={onSwap}
      />
    );
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Swap spotlight'));
    expect(onSwap).toHaveBeenCalledOnce();
  });

  it('focused: the spotlight tag is capped so it wraps left of the PiP; the PiP tag is not', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    // spotlight === 'remote' -> big tile is Bob, PiP tile is Alice.
    expect(screen.getByText('Bob').className).toContain('max-w-[calc(100%-9rem)]');
    expect(screen.getByText('Alice').className).not.toContain('max-w-[calc(100%-9rem)]');
  });

  // A long name used to wrap to 3-4 lines and grow out of the top of the PiP.
  it('name tags stay on one line and truncate, with the full name on hover', () => {
    const long = 'Guestopher Q. Extremely-Long-Surname (you)';
    const { unmount } = render(
      <Stage
        local={{ ...local, name: long }}
        remote={remote}
        remoteScreen={null}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    for (const name of [long, 'Bob']) {
      const tag = screen.getByText(name);
      expect(tag.className).toMatch(/\btruncate\b/);
      expect(tag.className).toMatch(/\bmax-w-/);
      expect(tag).toHaveAttribute('title', name);
    }
    unmount();

    // Grid (3+ people) tiles too.
    render(
      <Stage
        local={{ ...local, name: long }}
        remote={remote}
        others={[{ ...remote, id: 'p-carol', name: 'Carol' }]}
        remoteScreen={null}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    expect(screen.getByText('Carol').className).toMatch(/\btruncate\b/);
    expect(screen.getByText(long).className).toMatch(/\bmax-w-/);
  });

  it('presenting (remote screen): shows the shared screen surface + cameras', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    expect(screen.getByText("Bob's screen")).toBeTruthy();
    expect(screen.getByText('Alice')).toBeTruthy(); // camera column
  });

  it('presenting (two people present): remote screen is labelled with presenter name', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={true}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    expect(screen.getByText("Bob's screen")).toBeTruthy();
  });

  it('presenting (local sharer with self-preview): shows their own screen', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localScreen={fakeStream}
        localPresenting={true}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    expect(screen.getByText(/your screen/i)).toBeTruthy();
    expect(screen.queryByText('Shared screen')).toBeNull();
  });

  it('presenting (local sharer, no preview yet): falls back to the placeholder', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localScreen={null}
        localPresenting={true}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    expect(screen.getByText(/you’re presenting/i)).toBeTruthy();
    expect(screen.getByText('Everyone in the call can see what you’re sharing.')).toBeTruthy();
    expect(screen.queryByText(/the other participant/i)).toBeNull();
  });

  it('presenting placeholder hides the viewer line when nobody else is in the call', () => {
    render(
      <Stage
        local={local}
        remote={null}
        remoteScreen={null}
        localScreen={null}
        localPresenting={true}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    expect(screen.getByText(/you’re presenting/i)).toBeTruthy();
    expect(screen.queryByText('Everyone in the call can see what you’re sharing.')).toBeNull();
  });

  it('presenting placeholder shows the viewer line when hasViewers is true even without remote', () => {
    render(
      <Stage
        local={local}
        remote={null}
        remoteScreen={null}
        localScreen={null}
        localPresenting={true}
        hasViewers={true}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    expect(screen.getByText(/you’re presenting/i)).toBeTruthy();
    expect(screen.getByText('Everyone in the call can see what you’re sharing.')).toBeTruthy();
  });

  // The placeholder was a dead end: the only way out was a control-bar button
  // that looked the same whether you were presenting or not.
  it('presenting placeholder offers Stop presenting when the caller can stop it', () => {
    const onStop = vi.fn();
    const { rerender } = render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localScreen={null}
        localPresenting={true}
        spotlight="remote"
        onSwapSpotlight={() => {}}
        onStopPresenting={onStop}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop presenting' }));
    expect(onStop).toHaveBeenCalledTimes(1);

    rerender(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localScreen={null}
        localPresenting={true}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    expect(screen.queryByRole('button', { name: 'Stop presenting' })).toBeNull();
  });

  it('presenting camera column lists other people first and you last', () => {
    const { container } = render(
      <Stage
        local={local}
        remote={remote}
        others={[{ id: 'p-cara', stream: null, name: 'Cara', muted: false, camOff: true }]}
        remoteScreen={fakeStream}
        localPresenting={false}
        screenLabel="Bob's screen"
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    const column = container.querySelector('.md\\:flex')!;
    const names = Array.from(column.querySelectorAll('span[title]')).map((el) => el.textContent);
    expect(names).toEqual(['Bob', 'Cara', 'Alice']);
  });

  // Your tile is last, so an index key changed whenever someone joined or left
  // mid-presentation, and your camera remounted (a black flash).
  it('presenting camera column keeps your tile mounted when someone joins', () => {
    const props = {
      local,
      remote,
      remoteScreen: fakeStream,
      localPresenting: false,
      spotlight: 'remote' as const,
      onSwapSpotlight: () => {},
    };
    const { container, rerender } = render(<Stage {...props} />);
    const column = container.querySelector('.md\\:flex')!;
    const mine = column.lastElementChild;
    rerender(<Stage {...props} others={[{ id: 'p-cara', stream: null, name: 'Cara', muted: false, camOff: true }]} />);
    expect(column.lastElementChild).toBe(mine);
  });

  it('presenting (remote screen): VideoTile for remote screen is not muted so shared audio is heard', () => {
    const { container } = render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    const videoEls = container.querySelectorAll('video');
    const screenVideo = Array.from(videoEls).find((v) => (v as any).srcObject === fakeStream);
    expect(screenVideo).toBeDefined();
    expect(screenVideo?.muted).toBe(false);
  });

  it('presenting (companion presenter): screen is labelled Name (Presenting)', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
        screenLabel="Charlie (Presenting)"
      />
    );
    expect(screen.getByText('Charlie (Presenting)')).toBeTruthy();
    expect(screen.queryByText("Charlie (Presenting)'s screen")).toBeNull();
  });

  it('presenting (companion client): remote screen VideoTile is muted', () => {
    const { container } = render(
      <Stage
        companion={true}
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
      />
    );
    const videoEls = container.querySelectorAll('video');
    const screenVideo = Array.from(videoEls).find((v) => (v as any).srcObject === fakeStream);
    expect(screenVideo).toBeDefined();
    expect(screenVideo?.muted).toBe(true);
  });

  it('presenting (remote screen, incoming video off): a note covers the screen and offers the way back', () => {
    const onShow = vi.fn();
    const { rerender } = render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
        screenLabel="Bob's screen"
        onShowVideo={onShow}
      />
    );
    expect(screen.getByText('Incoming video is off, so you can’t see it.')).toBeTruthy();
    // The note names the screen; the tile's own tag is under the note.
    expect(screen.getAllByText("Bob's screen")).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Show video' }));
    expect(onShow).toHaveBeenCalledTimes(1);

    rerender(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
        screenLabel="Bob's screen"
      />
    );
    expect(screen.queryByText('Incoming video is off, so you can’t see it.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show video' })).toBeNull();
  });

  it('presenting (remote screen, incoming video off): the screen tile stays under the note, unmuted, so its sound plays', () => {
    const { container } = render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
        onShowVideo={() => {}}
      />
    );
    const screenVideo = Array.from(container.querySelectorAll('video')).find(
      (v) => (v as any).srcObject === fakeStream
    );
    expect(screenVideo).toBeDefined();
    expect(screenVideo?.muted).toBe(false);
  });

  it('presenting (remote screen, incoming video off): the note lies over the tile and a long name wraps inside it', () => {
    const label = `${'Bartholomew'.repeat(6)}'s screen`;
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        spotlight="remote"
        onSwapSpotlight={() => {}}
        screenLabel={label}
        onShowVideo={() => {}}
      />
    );
    const note = screen.getByText('Incoming video is off, so you can’t see it.').parentElement as HTMLElement;
    expect(note.className).toContain('absolute');
    expect(note.className).toContain('inset-0');
    const name = within(note).getByText(label);
    expect(name).toHaveClass('wrap-anywhere');
    expect(name).toHaveClass('max-w-full');
  });

  it('presenting (your own screen, incoming video off): nothing covers what you are sharing', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localScreen={fakeStream}
        localPresenting={true}
        spotlight="remote"
        onSwapSpotlight={() => {}}
        onShowVideo={() => {}}
      />
    );
    expect(screen.queryByText('Incoming video is off, so you can’t see it.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show video' })).toBeNull();
  });
});

describe('Stage: a person keeps their own picture', () => {
  const person = (id: string, name: string): StageFeed => ({ id, stream: null, name, muted: false, camOff: true });
  const [bob, cara, dan] = [person('p-bob', 'Bob'), person('p-cara', 'Cara'), person('p-dan', 'Dan')];
  const stage = ([first, ...rest]: StageFeed[], presenting: boolean) => (
    <Stage
      local={local}
      remote={first!}
      others={rest}
      remoteScreen={presenting ? fakeStream : null}
      localPresenting={false}
      screenLabel="A screen"
      spotlight="remote"
      onSwapSpotlight={() => {}}
    />
  );
  /** Everyone's <video> by the text of their tag, in page order, without the picture that floats over a screen on a phone. */
  const pictures = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('video'))
      .filter((v) => !v.closest('.md\\:hidden') && v.parentElement!.querySelector('[title]')!.textContent !== 'A screen')
      .map((v) => [v.parentElement!.querySelector('[title]')!.textContent, v] as const);

  it.each([
    ['in the grid', false],
    ['beside a presentation', true],
  ])('%s, when the first other person leaves', async (_, presenting) => {
    const { container, rerender } = render(stage([bob, cara, dan], presenting));
    const before = new Map(pictures(container));
    expect(before.size).toBe(4);

    rerender(stage([cara, dan], presenting));
    const after = pictures(container);
    expect(after.map(([name]) => name).sort()).toEqual(['Alice', 'Cara', 'Dan']);
    for (const [name, video] of after) expect(video, name!).toBe(before.get(name));
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['in the grid', false],
    ['beside a presentation', true],
  ])('%s, when they share a name with another person', (_, presenting) => {
    const sams = [person('p-sam-1', 'Sam'), person('p-sam-2', 'Sam'), dan];
    const { container, rerender } = render(stage(sams, presenting));
    const videos = pictures(container);
    expect(videos).toHaveLength(4);
    const secondSam = videos.filter(([name]) => name === 'Sam')[1]![1];

    rerender(stage(sams.slice(1), presenting));
    const left = pictures(container).filter(([name]) => name === 'Sam');
    expect(left).toHaveLength(1);
    expect(left[0]![1]).toBe(secondSam);
  });

  it('draws the lane chip of a feed on its tile', () => {
    render(stage([{ ...bob, laneChip: <span>12 MB</span> }, cara], false));
    expect(within(screen.getByText('Bob').parentElement!).getByText('12 MB')).toBeInTheDocument();
  });
});

describe('Stage: several screens', () => {
  const first = Object.assign(new EventTarget(), { id: 'first' }) as unknown as MediaStream;
  const second = Object.assign(new EventTarget(), { id: 'second' }) as unknown as MediaStream;
  const videoOf = (container: HTMLElement, s: MediaStream) =>
    Array.from(container.querySelectorAll('video')).find(
      (v) => (v as unknown as { srcObject?: unknown }).srcObject === s,
    ) as HTMLVideoElement;
  const stage = (
    otherScreens?: { stream: MediaStream; label: string; muted?: boolean }[],
    onShowVideo?: () => void,
  ) => (
    <Stage
      local={local}
      remote={remote}
      remoteScreen={first}
      {...(otherScreens ? { otherScreens } : {})}
      localPresenting={false}
      spotlight="remote"
      onSwapSpotlight={() => {}}
      screenLabel="Bob's screen"
      onShowVideo={onShowVideo}
    />
  );

  it('draws the first screen and every other one, each under its own name', () => {
    const { container } = render(stage([{ stream: second, label: "Cara's screen" }]));
    expect(screen.getByText("Bob's screen")).toBeInTheDocument();
    expect(screen.getByText("Cara's screen")).toBeInTheDocument();
    expect(videoOf(container, first)).toBeTruthy();
    expect(videoOf(container, second).muted).toBe(false);
  });

  it('mutes another screen when its entry says so', () => {
    const { container } = render(stage([{ stream: second, label: 'What you’re presenting', muted: true }]));
    expect(videoOf(container, second).muted).toBe(true);
    expect(videoOf(container, first).muted).toBe(false);
  });

  it('draws every screen after the first contained', () => {
    const third = Object.assign(new EventTarget(), { id: 'third' }) as unknown as MediaStream;
    const { container } = render(
      stage([
        { stream: second, label: "Cara's screen" },
        { stream: third, label: "Dan's screen" },
      ]),
    );
    for (const s of [second, third]) {
      expect(videoOf(container, s).className).toContain('object-contain');
      expect((videoOf(container, s).parentElement as HTMLElement).className).toContain('bg-black');
    }
  });

  it('stacks the screens below md and puts them side by side from md up', () => {
    const { container } = render(stage([{ stream: second, label: "Cara's screen" }]));
    const row = videoOf(container, second).closest('div.flex-col') as HTMLElement;
    expect(row.className).toContain('md:flex-row');
    expect(row.contains(videoOf(container, first))).toBe(true);
  });

  it('keeps a screen’s tile when the others change order', () => {
    const third = Object.assign(new EventTarget(), { id: 'third' }) as unknown as MediaStream;
    const a = { stream: second, label: "Cara's screen" };
    const b = { stream: third, label: "Dan's screen" };
    const { container, rerender } = render(stage([a, b]));
    const tile = videoOf(container, third);
    rerender(stage([b, a]));
    expect(videoOf(container, third)).toBe(tile);
  });

  it('keeps the note for incoming video off over the first screen only, and still plays the other', () => {
    const { container } = render(stage([{ stream: second, label: "Cara's screen" }], () => {}));
    expect(screen.getAllByRole('button', { name: 'Show video' })).toHaveLength(1);
    expect(videoOf(container, second)).toBeInTheDocument();
  });

  it('draws one screen as it does without the list when the list is empty', () => {
    const alone = render(stage());
    const html = alone.container.innerHTML;
    alone.unmount();
    expect(render(stage([])).container.innerHTML).toBe(html);
  });
});

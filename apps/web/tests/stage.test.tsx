import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { Stage, tileWidth, type StageFeed } from '@/components/Stage';
import { axe } from './helpers/axe';

const local: StageFeed = { id: 'local', stream: null, name: 'Alice', muted: true, camOff: true };
const remote: StageFeed = { id: 'p-bob', stream: null, name: 'Bob', muted: false, camOff: true };
const fakeStream = Object.assign(new EventTarget(), { id: 'scr' }) as unknown as MediaStream;

describe('Stage', () => {
  it('alone: shows only the local feed', () => {
    render(
      <Stage
        local={local}
        remote={null}
        remoteScreen={null}
        localPresenting={false}
      />
    );
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.queryByText('Bob')).toBeNull();
  });

  // A long name used to wrap to 3-4 lines and grow out of the top of a small tile.
  it('name tags stay on one line and truncate, with the full name on hover', () => {
    const long = 'Guestopher Q. Extremely-Long-Surname (you)';
    const { unmount } = render(
      <Stage
        local={{ ...local, name: long }}
        remote={remote}
        remoteScreen={null}
        localPresenting={false}
      />
    );
    for (const name of [long, 'Bob']) {
      const tag = screen.getByText(name);
      expect(tag.className).toMatch(/\btruncate\b/);
      expect(tag.className).toMatch(/\bmax-w-/);
      expect(tag).toHaveAttribute('title', name);
    }
    unmount();

    // With three people too.
    render(
      <Stage
        local={{ ...local, name: long }}
        remote={remote}
        others={[{ ...remote, id: 'p-carol', name: 'Carol' }]}
        remoteScreen={null}
        localPresenting={false}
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
      />
    );
    expect(screen.getByText('Bob’s screen')).toBeTruthy();
    expect(screen.getByText('Alice')).toBeTruthy(); // camera column
  });

  it('presenting (two people present): remote screen is labelled with presenter name', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={true}
      />
    );
    expect(screen.getByText('Bob’s screen')).toBeTruthy();
  });

  it('presenting (local sharer with self-preview): shows their own screen', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localScreen={fakeStream}
        localPresenting={true}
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
      />
    );
    expect(screen.getByText('You’re sharing your screen')).toBeTruthy();
    expect(screen.getByText('Everyone in the call can see your screen.')).toBeTruthy();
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
      />
    );
    expect(screen.getByText('You’re sharing your screen')).toBeTruthy();
    expect(screen.queryByText('Everyone in the call can see your screen.')).toBeNull();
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
      />
    );
    expect(screen.getByText('You’re sharing your screen')).toBeTruthy();
    expect(screen.getByText('Everyone in the call can see your screen.')).toBeTruthy();
  });

  // The placeholder was a dead end: the only way out was a control-bar button
  // that looked the same whether you were presenting or not.
  it('presenting placeholder offers Stop sharing when the caller can stop it', () => {
    const onStop = vi.fn();
    const { rerender } = render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localScreen={null}
        localPresenting={true}
        onStopPresenting={onStop}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
    expect(onStop).toHaveBeenCalledTimes(1);

    rerender(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={null}
        localScreen={null}
        localPresenting={true}
      />
    );
    expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull();
  });

  it('presenting camera column lists other people first and you last', () => {
    const { container } = render(
      <Stage
        local={local}
        remote={remote}
        others={[{ id: 'p-cara', stream: null, name: 'Cara', muted: false, camOff: true }]}
        remoteScreen={fakeStream}
        localPresenting={false}
        screenLabel="Bob’s screen"
      />
    );
    const column = screen.getByText('Alice').parentElement!.parentElement!;
    expect(container.querySelectorAll('video')).toHaveLength(4);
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
    };
    const { rerender } = render(<Stage {...props} />);
    const column = screen.getByText('Alice').parentElement!.parentElement!;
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
      />
    );
    const videoEls = container.querySelectorAll('video');
    const screenVideo = Array.from(videoEls).find((v) => (v as any).srcObject === fakeStream);
    expect(screenVideo).toBeDefined();
    expect(screenVideo?.muted).toBe(false);
  });

  it('presenting (companion presenter): screen is labelled Name · Present only', () => {
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        screenLabel="Charlie · Present only"
      />
    );
    expect(screen.getByText('Charlie · Present only')).toBeTruthy();
    expect(screen.queryByText('Charlie · Present only’s screen')).toBeNull();
  });

  it('presenting (companion client): remote screen VideoTile is muted', () => {
    const { container } = render(
      <Stage
        companion={true}
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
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
        screenLabel="Bob’s screen"
        onShowVideo={onShow}
      />
    );
    expect(screen.getByText('Incoming video is off, so you can’t see it.')).toBeTruthy();
    // The note names the screen; the tile's own tag is under the note.
    expect(screen.getAllByText('Bob’s screen')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Show video' }));
    expect(onShow).toHaveBeenCalledTimes(1);

    rerender(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
        screenLabel="Bob’s screen"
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
    const label = `${'Bartholomew'.repeat(6)}’s screen`;
    render(
      <Stage
        local={local}
        remote={remote}
        remoteScreen={fakeStream}
        localPresenting={false}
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
        onShowVideo={() => {}}
      />
    );
    expect(screen.queryByText('Incoming video is off, so you can’t see it.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show video' })).toBeNull();
  });
});

describe('Stage: tiles of one size', () => {
  const streamOf = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
  const person = (id: string, name: string): StageFeed => ({ id, stream: streamOf(id), name, muted: false, camOff: false });
  const me: StageFeed = { ...person('local', 'Alice (you)'), muted: true };
  const [bob, cara] = [person('p-bob', 'Bob'), person('p-cara', 'Cara')];
  const stage = ([first, ...rest]: StageFeed[], companion = false) => (
    <Stage local={me} remote={first ?? null} others={rest} remoteScreen={null} localPresenting={false} companion={companion} />
  );
  const names = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('span[title]')).map((tag) => tag.textContent);

  it('keeps every <video> through one person, two, three and two again', () => {
    const { container, rerender } = render(stage([]));
    const videoOf = (f: StageFeed) => Array.from(container.querySelectorAll('video')).find((v) => v.srcObject === f.stream);
    const mine = videoOf(me);
    expect(mine).toBeDefined();

    rerender(stage([bob]));
    const bobs = videoOf(bob);
    expect(bobs).toBeDefined();
    expect(videoOf(me)).toBe(mine);

    rerender(stage([bob, cara]));
    expect(videoOf(cara)).toBeDefined();
    expect(videoOf(bob)).toBe(bobs);
    expect(videoOf(me)).toBe(mine);

    rerender(stage([bob]));
    expect(videoOf(bob)).toBe(bobs);
    expect(videoOf(me)).toBe(mine);
  });

  it.each([
    [1, [], ['Alice (you)']],
    [2, [bob!], ['Bob', 'Alice (you)']],
    [3, [bob!, cara!], ['Bob', 'Cara', 'Alice (you)']],
  ])('%i on the stage: other people first and you last, at one width', async (count, people, order) => {
    const { container } = render(stage(people));
    expect(names(container)).toEqual(order);
    const tiles = Array.from(container.querySelectorAll('video')).map((v) => v.parentElement!);
    const box = tiles[0]!.parentElement!;
    expect(box.style.getPropertyValue('--tile')).toBe(tileWidth(count));
    // tileWidth counts 12 px between tiles: a gap that grows with the text size would wrap a row.
    expect(box).toHaveClass('gap-[12px]');
    for (const tile of tiles) {
      expect(tile.parentElement).toBe(box);
      expect(tile).toHaveClass('aspect-video', 'w-(--tile)', 'shrink-0');
    }
    expect(screen.queryByRole('button')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  // jsdom lays nothing out: only two people have sizes of their own on a phone, and only while nothing else is on the stage.
  it('gives two people the whole of a narrow stage, and leaves every other stage as it was', () => {
    const tilesOf = (container: HTMLElement) => Array.from(container.querySelectorAll('video')).map((v) => v.parentElement!);
    const own = (container: HTMLElement) => tilesOf(container).filter((t) => t.className.includes('max-[640px]:'));
    const { container, rerender } = render(stage([bob!]));
    const [first, second] = tilesOf(container);
    expect(own(container)).toEqual([first, second]);
    expect(first!.className).toMatch(/0\.62/);
    expect(second!.className).toMatch(/0\.38/);

    const props = { local: me, remote: bob!, remoteScreen: null, localPresenting: false };
    for (const other of [
      stage([]),
      stage([bob!, cara!]),
      <Stage {...props} remoteScreen={streamOf('scr')} />,
      <Stage {...props} localPresenting />,
      <Stage {...props} card={<p>Everyone else left</p>} />,
    ]) {
      rerender(other);
      expect(own(container)).toEqual([]);
    }
  });

  it('a Present-only device sees its own tile only while nobody else has one', () => {
    const { container, rerender } = render(stage([], true));
    expect(names(container)).toEqual(['Alice (you)']);
    rerender(stage([bob!], true));
    expect(names(container)).toEqual(['Bob']);
    rerender(stage([bob!, cara!], true));
    expect(names(container)).toEqual(['Bob', 'Cara']);
  });
});

describe('tileWidth', () => {
  it.each([
    [1, 'calc(max(min((100cqw - 0px) / 1, (100cqh - 0px) / 1 * 16 / 9)) - 1px)'],
    [
      2,
      'calc(max(min((100cqw - 0px) / 1, (100cqh - 12px) / 2 * 16 / 9), min((100cqw - 12px) / 2, (100cqh - 0px) / 1 * 16 / 9)) - 1px)',
    ],
    [
      3,
      'calc(max(min((100cqw - 0px) / 1, (100cqh - 24px) / 3 * 16 / 9), min((100cqw - 12px) / 2, (100cqh - 12px) / 2 * 16 / 9), min((100cqw - 24px) / 3, (100cqh - 0px) / 1 * 16 / 9)) - 1px)',
    ],
    [
      5,
      'calc(max(min((100cqw - 0px) / 1, (100cqh - 48px) / 5 * 16 / 9), min((100cqw - 12px) / 2, (100cqh - 24px) / 3 * 16 / 9), min((100cqw - 24px) / 3, (100cqh - 12px) / 2 * 16 / 9), min((100cqw - 36px) / 4, (100cqh - 12px) / 2 * 16 / 9), min((100cqw - 48px) / 5, (100cqh - 0px) / 1 * 16 / 9)) - 1px)',
    ],
  ])('of %i is one CSS value', (count, css) => {
    expect(tileWidth(count)).toBe(css);
  });

  // The browser puts as many tiles in a row as fit: the rows that makes must fit the height too.
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9])('of %i keeps every tile inside a wide, a square and a tall stage', (count) => {
    for (const [w, h] of [[1408, 772], [868, 772], [358, 600]] as const) {
      const sum = tileWidth(count).replaceAll('100cqw', `${w}`).replaceAll('100cqh', `${h}`).replaceAll('px', '')
        .replaceAll(/max|min/g, 'Math.$&').replace('calc', '');
      const tile = new Function(`return ${sum}`)() as number;
      const rows = Math.ceil(count / Math.floor((w + 12) / (tile + 12)));
      expect(tile).toBeGreaterThan(60);
      expect((rows * tile * 9) / 16 + (rows - 1) * 12).toBeLessThanOrEqual(h);
    }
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
    />
  );
  /** Everyone's <video> by the text of their tag, in page order. */
  const pictures = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('video'))
      .filter((v) => v.parentElement!.querySelector('[title]')!.textContent !== 'A screen')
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

  it.each([
    ['in the grid', false],
    ['beside a presentation', true],
  ])('%s, while their connection is lost', (_, presenting) => {
    const { container, rerender } = render(stage([bob, cara], presenting));
    const before = pictures(container);
    rerender(stage([bob, { ...cara, reconnecting: true }], presenting));
    const cover = screen.getByText('Reconnecting…');
    expect(cover.closest('.aspect-video')).toContainElement(screen.getByText('Cara'));
    expect(pictures(container)).toEqual(before);
    rerender(stage([bob, cara], presenting));
    expect(screen.queryByText('Reconnecting…')).toBeNull();
    expect(pictures(container)).toEqual(before);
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
      screenLabel="Bob’s screen"
      onShowVideo={onShowVideo}
    />
  );

  it('draws the first screen and every other one, each under its own name', () => {
    const { container } = render(stage([{ stream: second, label: 'Cara’s screen' }]));
    expect(screen.getByText('Bob’s screen')).toBeInTheDocument();
    expect(screen.getByText('Cara’s screen')).toBeInTheDocument();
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
        { stream: second, label: 'Cara’s screen' },
        { stream: third, label: 'Dan’s screen' },
      ]),
    );
    for (const s of [second, third]) {
      expect(videoOf(container, s).className).toContain('object-contain');
      expect((videoOf(container, s).parentElement as HTMLElement).className).toContain('bg-black');
    }
  });

  it('stacks the screens below md and puts them side by side from md up', () => {
    const { container } = render(stage([{ stream: second, label: 'Cara’s screen' }]));
    const row = videoOf(container, second).parentElement!.parentElement!.parentElement!;
    expect(row).toHaveClass('flex-col', 'md:flex-row', 'sm:landscape:flex-row');
    expect(row.contains(videoOf(container, first))).toBe(true);
  });

  it('keeps a screen’s tile when the others change order', () => {
    const third = Object.assign(new EventTarget(), { id: 'third' }) as unknown as MediaStream;
    const a = { stream: second, label: 'Cara’s screen' };
    const b = { stream: third, label: 'Dan’s screen' };
    const { container, rerender } = render(stage([a, b]));
    const tile = videoOf(container, third);
    rerender(stage([b, a]));
    expect(videoOf(container, third)).toBe(tile);
  });

  it('keeps the note for incoming video off over the first screen only, and still plays the other', () => {
    const { container } = render(stage([{ stream: second, label: 'Cara’s screen' }], () => {}));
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

describe('Stage: sharing joins the one tree', () => {
  const streamOf = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
  const person = (id: string, name: string): StageFeed => ({ id, stream: streamOf(id), name, muted: false, camOff: false });
  const me: StageFeed = { ...person('local', 'Alice (you)'), muted: true };
  const [bob, cara] = [person('p-bob', 'Bob'), person('p-cara', 'Cara')];
  const [theirs, mine] = [streamOf('theirs'), streamOf('mine')];
  const base = { local: me, remote: bob!, others: [cara!], remoteScreen: null, localPresenting: false };
  const strip = <div role="group" aria-label="Slides" />;
  const videosOf = (container: HTMLElement, s: MediaStream | null) =>
    Array.from(container.querySelectorAll('video')).filter((v) => v.srcObject === s);
  const tileOf = (container: HTMLElement, s: MediaStream) => videosOf(container, s)[0]!.parentElement!;

  it('keeps every camera’s one <video> before, during and after each kind of share', () => {
    const { container, rerender } = render(<Stage {...base} />);
    const people = [me, bob!, cara!];
    const before = people.map((f) => videosOf(container, f.stream));
    expect(before.map((v) => v.length)).toEqual([1, 1, 1]);
    const box = before[0]![0]!.parentElement!.parentElement;

    for (const share of [
      { remoteScreen: theirs },
      { remoteScreen: theirs, otherScreens: [{ stream: mine, label: 'Mine', muted: true, own: true }], localPresenting: true, slideStrip: strip },
      { localScreen: mine, localPresenting: true, slideStrip: strip },
      { localPresenting: true },
      {},
    ]) {
      rerender(<Stage {...base} {...share} />);
      const now = people.map((f) => videosOf(container, f.stream));
      expect(now).toEqual(before);
      now.forEach(([v], i) => expect(v === before[i]![0]).toBe(true));
      expect(now[0]![0]!.parentElement!.parentElement).toBe(box);
    }
  });

  it('keeps the <video> of a screen when another share starts before it or beside it', () => {
    const { container, rerender } = render(<Stage {...base} localPresenting localScreen={mine} slideStrip={strip} />);
    const [own] = videosOf(container, mine);
    const both = { localPresenting: true, otherScreens: [{ stream: mine, label: 'Mine', muted: true, own: true }], slideStrip: strip };
    rerender(<Stage {...base} {...both} remoteScreen={theirs} />);
    expect(videosOf(container, mine)).toHaveLength(1);
    expect(videosOf(container, mine)[0] === own).toBe(true);

    const [remote] = videosOf(container, theirs);
    rerender(<Stage {...base} remoteScreen={theirs} />);
    expect(videosOf(container, theirs)[0] === remote).toBe(true);
  });

  it('puts the screen before the people: beside them from md up, over one row of them below', () => {
    const { container } = render(<Stage {...base} remoteScreen={theirs} />);
    const people = tileOf(container, me.stream!).parentElement!;
    expect(people).toHaveClass('h-[96px]', 'w-full', 'shrink-0', 'md:h-full', 'md:w-[min(345px,40%)]', 'gap-[12px]');
    // A phone held sideways has no height to spare for a row under the screen.
    expect(people).toHaveClass('sm:landscape:h-full', 'sm:landscape:w-[min(345px,40%)]');
    expect(people.style.getPropertyValue('--tile')).toBe(tileWidth(3));
    expect(people.parentElement).toHaveClass('flex-col', 'md:flex-row', 'sm:landscape:flex-row', 'gap-[12px]');
    expect(people.previousElementSibling!.contains(videosOf(container, theirs)[0]!)).toBe(true);
    expect(people.nextElementSibling).toBeNull();
    expect(container.querySelector('.hidden.md\\:flex, .md\\:hidden')).toBeNull();
  });

  it('leaves the whole place to the screen on a Present-only device that is alone', () => {
    const { container } = render(<Stage {...base} companion remote={null} others={[]} localPresenting />);
    expect(container.querySelector('video')).toBeNull();
    expect(screen.getByText('You’re sharing your screen from this device')).toBeInTheDocument();
  });

  // At 320 px and 200 % text both are wider than the card without its padding, and the card would scroll sideways.
  it('lets the heading and "Stop sharing" use the padding of their card', () => {
    render(<Stage {...base} localPresenting onStopPresenting={() => {}} />);
    expect(screen.getByRole('button', { name: 'Stop sharing' }).parentElement).toHaveClass('-mx-4');
    expect(screen.getByText('You’re sharing your screen')).toHaveClass('-mx-2');
  });

  it('says on the first person’s screen that they share it, under the cover too, and on no other', async () => {
    const other = streamOf('other');
    const props = { ...base, remoteScreen: theirs, screenLabel: 'Bob’s screen', sharingNote: 'Bob is sharing their screen', otherScreens: [{ stream: other, label: 'Cara’s screen' }] };
    const { container, rerender } = render(<Stage {...props} />);
    expect(within(tileOf(container, theirs)).getByText('Bob is sharing their screen')).toBeInTheDocument();
    expect(screen.getAllByText('Bob is sharing their screen')).toHaveLength(1);
    const [video] = videosOf(container, theirs);
    expect(await axe(container)).toHaveNoViolations();

    rerender(<Stage {...props} onShowVideo={() => {}} />);
    expect(screen.getByRole('button', { name: 'Show video' })).toBeInTheDocument();
    expect(videosOf(container, theirs)[0] === video).toBe(true);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('puts on the card whether the screen is recorded, with a red dot only while it is', async () => {
    const props = { ...base, localPresenting: true, onStopPresenting: () => {}, ownNote: 'Whether it is recorded.' };
    const { container, rerender } = render(<Stage {...props} />);
    const note = screen.getByText('Whether it is recorded.');
    expect(note.parentElement!.querySelector('.bg-rec')).toBeNull();
    rerender(<Stage {...props} ownNoteLive />);
    expect(screen.getByText('Whether it is recorded.').parentElement!.querySelector('.bg-rec')).not.toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['alone', { localScreen: mine, screenLabel: 'Mine' }],
    ['beside somebody else’s', { remoteScreen: theirs, sharingNote: 'Bob is sharing their screen', otherScreens: [{ stream: mine, label: 'Mine', muted: true, own: true }] }],
  ])('puts the note over your own shared picture and the strip under it, %s', async (_, share) => {
    const { container } = render(
      <Stage {...base} {...share} localPresenting ownNote="Whether it is recorded." ownNoteLive slideStrip={strip} />
    );
    const tile = tileOf(container, mine);
    const note = within(tile).getByText('Whether it is recorded.');
    expect(note.parentElement!.querySelector('.bg-rec')).not.toBeNull();
    expect(screen.getAllByText('Whether it is recorded.')).toHaveLength(1);
    const strips = screen.getAllByRole('group', { name: 'Slides' });
    expect(strips).toHaveLength(1);
    expect(tile.contains(strips[0]!)).toBe(false);
    expect(tile.parentElement!.contains(strips[0]!)).toBe(true);
    expect(screen.queryByText('You’re sharing your screen')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });
});

import { describe, it, expect } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { VideoTile, initial } from '@/components/VideoTile';
import { axe } from './helpers/axe';

const newStream = () => new EventTarget() as unknown as MediaStream;

function tile(stream: MediaStream | null) {
  return <VideoTile stream={stream} muted={false} label="Bob" />;
}

function record(container: HTMLElement): { video: HTMLVideoElement; given: unknown[] } {
  const video = container.querySelector('video')!;
  const given: unknown[] = [];
  Object.defineProperty(video, 'srcObject', {
    configurable: true,
    get: () => given.at(-1) ?? null,
    set: (v) => {
      given.push(v);
    },
  });
  return { video, given };
}

describe('VideoTile', () => {
  it('gives the element its stream again when a track is taken out before anything loaded', () => {
    const stream = newStream();
    const { container } = render(tile(stream));
    const { given } = record(container);
    stream.dispatchEvent(new Event('removetrack'));
    expect(given).toEqual([stream]);
  });

  it('leaves an element that already plays alone', () => {
    const stream = newStream();
    const { container } = render(tile(stream));
    const { video, given } = record(container);
    Object.defineProperty(video, 'readyState', { configurable: true, get: () => 4 });
    stream.dispatchEvent(new Event('removetrack'));
    expect(given).toEqual([]);
  });

  it('stops listening to a stream it no longer shows', () => {
    const a = newStream();
    const b = newStream();
    const { container, rerender } = render(tile(a));
    const { given } = record(container);
    rerender(tile(b));
    given.length = 0;
    a.dispatchEvent(new Event('removetrack'));
    expect(given).toEqual([]);
    b.dispatchEvent(new Event('removetrack'));
    expect(given).toEqual([b]);
  });

  it('a tile with no stream sets nothing up', () => {
    const { container } = render(tile(null));
    expect(container.querySelector('video')!.srcObject).toBeNull();
  });
});

describe('VideoTile with a picture taller than wide', () => {
  function sized(video: HTMLVideoElement, videoWidth: number, videoHeight: number, event: string) {
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: videoWidth });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: videoHeight });
    act(() => {
      video.dispatchEvent(new Event(event));
    });
  }

  it('draws a tall picture whole', () => {
    const { container } = render(tile(newStream()));
    const video = container.querySelector('video')!;
    expect(video.className).toContain('object-cover');
    sized(video, 608, 1080, 'resize');
    expect(video.className).toContain('object-contain');
    expect(video.className).not.toContain('object-cover');
  });

  it('puts the tall picture on a black box', () => {
    const { container } = render(tile(newStream()));
    sized(container.querySelector('video')!, 608, 1080, 'resize');
    expect((container.firstChild as HTMLElement).className).toContain('bg-black');
  });

  it('keeps the usual background while the camera is off, and goes black when it is on', () => {
    const stream = newStream();
    const { container, rerender } = render(<VideoTile stream={stream} muted={false} label="Bob" camOff />);
    sized(container.querySelector('video')!, 608, 1080, 'resize');
    const box = container.firstChild as HTMLElement;
    expect(box.className).not.toContain('bg-black');
    rerender(<VideoTile stream={stream} muted={false} label="Bob" />);
    expect(box.className).toContain('bg-black');
  });

  it('fills the tile again when the picture turns wide', () => {
    const { container } = render(tile(newStream()));
    const video = container.querySelector('video')!;
    sized(video, 608, 1080, 'resize');
    sized(video, 1920, 1080, 'resize');
    expect(video.className).toContain('object-cover');
    expect(video.className).not.toContain('object-contain');
    expect((container.firstChild as HTMLElement).className).not.toContain('bg-black');
  });

  it('reads the size when the element first reports it', () => {
    const { container } = render(tile(newStream()));
    const video = container.querySelector('video')!;
    sized(video, 608, 1080, 'loadedmetadata');
    expect(video.className).toContain('object-contain');
  });

  it('treats an unknown size as not tall', () => {
    const { container } = render(tile(newStream()));
    const video = container.querySelector('video')!;
    sized(video, 0, 0, 'resize');
    expect(video.className).toContain('object-cover');
  });

  it('treats a square picture as not tall', () => {
    const { container } = render(tile(newStream()));
    const video = container.querySelector('video')!;
    sized(video, 720, 720, 'resize');
    expect(video.className).toContain('object-cover');
  });

  it('treats a picture with no width as not tall', () => {
    const { container } = render(tile(newStream()));
    const video = container.querySelector('video')!;
    sized(video, 0, 1080, 'resize');
    expect(video.className).toContain('object-cover');
  });

  it('starts again as not tall when given another stream', () => {
    const { container, rerender } = render(tile(newStream()));
    const video = container.querySelector('video')!;
    sized(video, 608, 1080, 'resize');
    rerender(tile(newStream()));
    expect(video.className).toContain('object-cover');
    sized(video, 608, 1080, 'loadedmetadata');
    expect(video.className).toContain('object-contain');
  });

  it('starts again as not tall when the stream is taken away', () => {
    const { container, rerender } = render(tile(newStream()));
    const video = container.querySelector('video')!;
    sized(video, 608, 1080, 'resize');
    rerender(tile(null));
    expect(video.className).toContain('object-cover');
  });

  it('keeps contain for a wide picture when asked for contain', () => {
    const { container } = render(<VideoTile stream={newStream()} muted={false} label="Bob" fit="contain" />);
    const video = container.querySelector('video')!;
    sized(video, 1920, 1080, 'resize');
    expect(video.className).toContain('object-contain');
  });
});

describe('VideoTile: a title under the name', () => {
  it('holds both texts in the tag, the name in a block of its own, and names both in the tooltip', () => {
    const { container } = render(<VideoTile stream={null} muted={false} label="Bob" title="Founder, Acme" />);
    const tag = container.querySelector('[title]') as HTMLElement;
    expect(tag.title).toBe('Bob\nFounder, Acme');
    const lines = Array.from(tag.children);
    expect(lines.map((l) => l.textContent)).toEqual(['Bob', 'Founder, Acme']);
    expect(lines[0]!.className).toMatch(/\bblock\b/);
    expect(lines[1]!.className).toMatch(/\bblock\b|:block\b/);
  });

  it('hides the second line in a tile narrower than 320 px, in CSS', () => {
    const { container } = render(<VideoTile stream={null} muted={false} label="Bob" title="Founder" />);
    expect((container.firstElementChild as HTMLElement).className).toMatch(/(^|\s)@container(\s|$)/);
    const second = screen.getByText('Founder');
    expect(second.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(second.className).toMatch(/@\[320px\]:block/);
  });

  it('truncates the name and the title each on a line of its own', () => {
    render(<VideoTile stream={null} muted={false} label="Bob" title="Founder" />);
    expect(screen.getByText('Bob')).toHaveClass('truncate');
    expect(screen.getByText('Founder')).toHaveClass('truncate');
  });

  it('keeps the title beside the Host pill and the muted mark', () => {
    render(<VideoTile stream={null} muted={false} label="Bob" title="Founder" isHost micOff />);
    for (const text of ['Host', 'Bob', 'Founder']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: 'Muted' })).toHaveLength(1);
  });

  it('draws the tag as one text with no second element when there is no title', () => {
    const { container } = render(<VideoTile stream={null} muted={false} label="Bob" />);
    const tag = container.querySelector('[title]') as HTMLElement;
    expect(tag.title).toBe('Bob');
    expect(tag.children).toHaveLength(0);
    expect(tag.textContent).toBe('Bob');
  });
});

describe('VideoTile: who it is, at a glance', () => {
  const img = (name: string) => screen.queryByRole('img', { name });

  it('shows no mark for a person with nothing to say about them', () => {
    render(tile(null));
    expect(screen.queryByText('Host')).toBeNull();
    expect(screen.queryAllByRole('img')).toHaveLength(0);
  });

  it('puts Host before the name of the host, in the tag', () => {
    render(<VideoTile stream={null} muted={false} label="Bob" isHost />);
    const tag = screen.getByText('Bob');
    expect(tag).toContainElement(screen.getByText('Host'));
    expect(tag.textContent).toBe('HostBob');
    expect(img('Muted')).toBeNull();
    expect(img('Not recorded')).toBeNull();
  });

  it('puts the muted mark after the name, in the tag', () => {
    render(<VideoTile stream={null} muted={false} label="Bob" micOff />);
    expect(img('Muted')).toBeInTheDocument();
    expect(screen.getByText('Bob').lastElementChild).toBe(img('Muted'));
    expect(screen.queryByText('Host')).toBeNull();
    expect(img('Not recorded')).toBeNull();
  });

  it('says who is not recorded, outside the tag', () => {
    render(<VideoTile stream={null} muted={false} label="Bob" notRecorded />);
    expect(img('Not recorded')).toBeInTheDocument();
    expect(screen.getByText('Bob')).not.toContainElement(img('Not recorded'));
    expect(img('Muted')).toBeNull();
  });

  it('draws a lane chip as given, in place of Not recorded', () => {
    render(<VideoTile stream={null} muted={false} label="Bob" notRecorded laneChip={<b>12 MB</b>} />);
    expect(screen.getByText('12 MB')).toBeInTheDocument();
    expect(img('Not recorded')).toBeNull();
  });

  it('still says Not recorded when there is no lane chip to draw', () => {
    render(<VideoTile stream={null} muted={false} label="Bob" notRecorded laneChip={false} />);
    expect(img('Not recorded')).toBeInTheDocument();
  });

  it('starts below the logo or the line over the tile, as the marks at the left do', () => {
    render(<VideoTile stream={null} muted={false} label="Bob" notRecorded />);
    expect(img('Not recorded')!.parentElement).toHaveClass(
      'top-[min(var(--om-marks-top,0.25rem),100%-1.75rem)]',
      '@[320px]:top-[var(--om-marks-top,0.75rem)]'
    );
  });

  // A narrow tile hides the words, so the name must not come from them.
  it('names Not recorded without its words', () => {
    render(<VideoTile stream={null} muted={false} label="Bob" notRecorded />);
    expect(screen.getByText('Not recorded')).toHaveClass('hidden');
    expect(img('Not recorded')).toHaveAttribute('aria-label', 'Not recorded');
  });

  it('flips the picture alone, never a word or a mark', () => {
    const { container } = render(
      <VideoTile stream={null} muted label="Bob" isHost micOff notRecorded presence={<i>hand</i>} mirror />
    );
    const flipped = container.querySelectorAll('.-scale-x-100');
    expect(Array.from(flipped, (el) => el.tagName)).toEqual(['VIDEO']);
  });

  it('has no accessibility violations with every mark on', async () => {
    const { container } = render(
      <VideoTile stream={null} muted={false} label="Bob" title="Founder" camOff isHost micOff notRecorded />
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('initial', () => {
  it.each([
    ['Sam Rivera (you)', 'SR'],
    ['Alice (you)', 'A'],
    ['You', 'Y'],
    ['Host (You)', 'H'],
    ['Sam Rivera — on speakers', 'SR'],
    ["Bob — won't be recorded (browser can't record MP4)", 'B'],
    ['42', '4'],
    ['🎙️', '?'],
  ])('draws %s as %s', (label, letters) => {
    expect(initial(label)).toBe(letters);
  });

  it('is what a tile with the camera off shows', () => {
    render(<VideoTile stream={null} muted={false} label="Sam Rivera" camOff />);
    expect(screen.getByText('SR')).toBeInTheDocument();
  });
});

describe('VideoTile: while the connection is lost', () => {
  it('lies over the same <video>, which plays on, and goes again', () => {
    const stream = newStream();
    const { container, rerender } = render(<VideoTile stream={stream} muted={false} label="Sam" />);
    const video = container.querySelector('video')!;
    rerender(<VideoTile stream={stream} muted={false} label="Sam" reconnecting />);
    expect(screen.getByText('Reconnecting…')).toBeInTheDocument();
    expect(container.querySelector('video')).toBe(video);
    expect(video).toHaveClass('opacity-100');
    expect(video.srcObject).toBe(stream);
    rerender(<VideoTile stream={stream} muted={false} label="Sam" />);
    expect(screen.queryByText('Reconnecting…')).toBeNull();
    expect(container.querySelector('video')).toBe(video);
  });

  it('takes the place of the initials, under the name, the chip and the raised hand', async () => {
    const { container } = render(
      <VideoTile stream={null} muted={false} label="Sam Rivera" reconnecting laneChip={<b>Stopped</b>} presence={<i>hand</i>} />
    );
    expect(screen.queryByText('SR')).toBeNull();
    const cover = screen.getByText('Reconnecting…').parentElement!;
    for (const mark of ['Sam Rivera', 'Stopped', 'hand']) {
      expect(cover.compareDocumentPosition(screen.getByText(mark)) & Node.DOCUMENT_POSITION_FOLLOWING, mark).toBeTruthy();
    }
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has a spinner that says nothing and stands still with reduced motion', () => {
    const { container } = render(<VideoTile stream={null} muted={false} label="Sam" reconnecting />);
    const spinner = container.querySelector('.animate-spin')!;
    expect(spinner).toHaveAttribute('aria-hidden', 'true');
    expect(spinner).toHaveClass('motion-reduce:animate-none');
  });
});

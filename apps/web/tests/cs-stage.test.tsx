import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { chooseTitle } from '@/lib/name-tag';
import { baseProps, LOGO, logoImgs } from './helpers/call-stage';
import { axe } from './helpers/axe';

// The host can't tell who is actually being captured until it's too
// late (playback). This label is that warning, shown before Record is pressed.
describe('CallStage recording-capability labels', () => {
  it("tells the host a guest that can't encode MP4 won't be recorded", () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null }]}
        capabilities={{ p1: { mp4: false, wav: true } }}
      />
    );
    expect(screen.getByText(/Bob.*won.t be recorded \(browser can.t record MP4\)/)).toBeInTheDocument();
  });

  it('tells the host a guest with MP4 but no PCM path gets no WAV master', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null }]}
        capabilities={{ p1: { mp4: true, wav: false } }}
      />
    );
    expect(screen.getByText(/Bob.*no WAV master/)).toBeInTheDocument();
  });

  it('says nothing extra once both mp4 and wav are supported', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null }]}
        capabilities={{ p1: { mp4: true, wav: true } }}
      />
    );
    expect(screen.getByText('Bob')).toBeInTheDocument();
  });

  it('shows short note on Safari guest tag for the host', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null }]}
        capabilities={{ p1: { mp4: true, wav: false, note: 'safari' } }}
      />
    );
    expect(screen.getByText('Bob — Safari: video only; no WAV master')).toBeInTheDocument();
  });

  it('shows short note on iPhone/iPad guest tag for the host', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null }]}
        capabilities={{ p1: { mp4: true, wav: false, note: 'ios' } }}
      />
    );
    expect(
      screen.getByText('Bob — iPhone/iPad: recording stops in background; no WAV master')
    ).toBeInTheDocument();
  });

  it('a guest viewer sees no capability label — only the host acts on it', () => {
    render(
      <CallStage
        {...baseProps}
        role="guest"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null }]}
        capabilities={{ p1: { mp4: false, wav: true } }}
      />
    );
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.queryByText(/won.t be recorded/)).toBeNull();
  });

  it('with two remote peers, each tile gets its own name and presence', () => {
    const s1 = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
    const s2 = Object.assign(new EventTarget(), { id: 'stream-carol' }) as unknown as MediaStream;
    render(
      <CallStage
        {...baseProps}
        localName="Alice"
        remoteStream={s1}
        remotePeers={[
          {
            peerId: 'p-bob',
            name: 'Bob',
            stream: s1,
            presence: { micOn: true, camOn: true, screenSharing: false },
          },
          {
            peerId: 'p-carol',
            name: 'Carol',
            stream: s2,
            presence: { micOn: false, camOn: false, screenSharing: true },
          },
        ]}
      />
    );

    expect(screen.getByText('Alice (you)')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Carol')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Muted' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Camera off' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Sharing screen' })).toBeInTheDocument();
  });

  it('draws the first person once, as an initial, while only a later person’s camera has arrived', () => {
    const carol = Object.assign(new EventTarget(), { id: 'stream-carol' }) as unknown as MediaStream;
    const { container } = render(
      <CallStage
        {...baseProps}
        remotePeers={[
          { peerId: 'p-bob', name: 'Bob', stream: null },
          { peerId: 'p-carol', name: 'Carol', stream: carol },
        ]}
      />
    );
    const bobTile = screen.getByText('Bob').parentElement as HTMLElement;
    expect(within(bobTile).getByText('B')).toBeInTheDocument();
    expect((bobTile.querySelector('video') as unknown as { srcObject?: unknown }).srcObject ?? null).toBeNull();
    expect(screen.getAllByText('Carol')).toHaveLength(1);
    const playing = Array.from(container.querySelectorAll('video')).filter(
      (v) => (v as unknown as { srcObject?: unknown }).srcObject === carol
    );
    expect(playing).toHaveLength(1);
  });

  it('keeps the stage on this camera until the only other person’s camera arrives', () => {
    render(<CallStage {...baseProps} remotePeers={[{ peerId: 'p-bob', name: 'Bob', stream: null }]} />);
    expect(screen.queryByText('Bob')).toBeNull();
    expect(screen.getByText('Alice (you)')).toBeInTheDocument();
  });

  it('draws no tile for a stream when nobody on the stage is listed', () => {
    render(<CallStage {...baseProps} remoteStream={new EventTarget() as unknown as MediaStream} />);
    expect(screen.queryByText('Bob')).toBeNull();
  });

  it('renders presenter placeholder for the local sharer when no remote screen is shown', () => {
    render(
      <CallStage
        {...baseProps}
        remotePeers={[{ peerId: 'p-bob', name: 'Bob', stream: null }]}
        screenSharing={true}
        remoteScreenStream={null}
        localScreenStream={null}
      />
    );
    expect(screen.getByText(/you’re presenting/i)).toBeInTheDocument();
    expect(screen.getByText('Everyone in the call can see what you’re sharing.')).toBeInTheDocument();
  });

  it('hides the viewer line on the presenter placeholder when remotePeers is empty', () => {
    render(
      <CallStage
        {...baseProps}
        remotePeers={[]}
        screenSharing={true}
        remoteScreenStream={null}
        localScreenStream={null}
      />
    );
    expect(screen.getByText(/you’re presenting/i)).toBeInTheDocument();
    expect(screen.queryByText('Everyone in the call can see what you’re sharing.')).toBeNull();
  });

  it('stops presenting from the placeholder with a plain toggle, no source', async () => {
    const onToggleScreen = vi.fn();
    const { container } = render(<CallStage {...baseProps} screenSharing onToggleScreen={onToggleScreen} />);
    expect(screen.getByRole('button', { name: 'Stop, stop sharing' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop presenting' }));
    expect(onToggleScreen).toHaveBeenCalledWith();
    expect(await axe(container)).toHaveNoViolations();
  });

  // A phone showing its rear camera has to see what it is aiming at.
  it('shows the rear camera itself, not the placeholder, when a self-preview is passed', () => {
    render(
      <CallStage
        {...baseProps}
        screenSharing
        presentingRearCamera
        localScreenStream={Object.assign(new EventTarget(), { id: 'rear' }) as unknown as MediaStream}
      />
    );
    expect(screen.getByText('Your rear camera')).toBeInTheDocument();
    expect(screen.queryByText(/you’re presenting/i)).toBeNull();
  });

  it('renders presenter screen label with presenter name when remote screen is shown', () => {
    render(
      <CallStage
        {...baseProps}
        screenSharing={false}
        remoteScreenStream={new EventTarget() as MediaStream}
        peerName="Bob"
      />
    );
    expect(screen.getByText("Bob's screen")).toBeInTheDocument();
  });

  it('names the screen after the peer who is sharing, not the first peer, in a group call', () => {
    render(
      <CallStage
        {...baseProps}
        remoteScreenStream={new EventTarget() as MediaStream}
        remotePeers={[
          { peerId: 'p1', name: 'Bob', stream: null, presence: { micOn: true, camOn: true, screenSharing: false } },
          { peerId: 'p2', name: 'Cara', stream: null, presence: { micOn: true, camOn: true, screenSharing: true } },
        ]}
      />
    );
    expect(screen.getByText("Cara's screen")).toBeInTheDocument();
  });

  it('shows placeholder instead of video frame when presenting rear camera on mobile device', () => {
    const origUserAgent = navigator.userAgent;
    try {
      Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)',
        configurable: true,
      });
      const dummyTrack = { kind: 'video', readyState: 'ended', enabled: true } as any;
      const dummyStream = Object.assign(new EventTarget(), {
        getVideoTracks: () => [dummyTrack],
        getAudioTracks: () => [],
      }) as any;

      const { container } = render(
        <CallStage
          {...baseProps}
          localStream={dummyStream}
          screenSharing={true}
          presentingRearCamera={true}
        />
      );
      // When placeholder is shown, VideoTile video has opacity-0
      const localVideo = container.querySelector('video');
      expect(localVideo).toHaveClass('opacity-0');
    } finally {
      Object.defineProperty(navigator, 'userAgent', {
        value: origUserAgent,
        configurable: true,
      });
    }
  });
});

describe('CallStage self-view', () => {
  // Mirrored like the lobby preview; the recording and the remote tiles never are.
  it('mirrors your own camera tile and no one else’s', () => {
    const video = { kind: 'video', enabled: true, getSettings: () => ({ facingMode: 'user' }) };
    const local = Object.assign(new EventTarget(), {
      id: 'local',
      getTracks: () => [video],
      getAudioTracks: () => [],
      getVideoTracks: () => [video],
    }) as unknown as MediaStream;
    const bob = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
    render(
      <CallStage
        {...baseProps}
        localStream={local}
        remoteStream={bob}
        remotePeers={[{ peerId: 'p-bob', name: 'Bob', stream: bob }]}
      />
    );
    const pip = screen.getByRole('button', { name: 'Swap spotlight' }).querySelector('video')!;
    const big = Array.from(document.querySelectorAll('video')).find((v) => !pip.isSameNode(v))!;
    expect(pip).toHaveClass('-scale-x-100');
    expect(big).not.toHaveClass('-scale-x-100');
  });
});

describe('CallStage initial device state from stream', () => {
  it('does not render peers with role=producer as stage tiles', () => {
    const s1 = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
    render(
      <CallStage
        {...baseProps}
        localName="Alice"
        remoteStream={s1}
        remotePeers={[
          {
            peerId: 'p-bob',
            name: 'Bob',
            stream: s1,
            presence: { micOn: true, camOn: true, screenSharing: false },
            role: 'guest',
          },
          {
            peerId: 'p-pat',
            name: 'Pat Producer',
            stream: null,
            presence: { micOn: false, camOn: false, screenSharing: false },
            role: 'producer',
          },
        ]}
      />
    );

    expect(screen.getByText('Alice (you)')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.queryByText('Pat Producer')).toBeNull();
  });

  it('companion peer has no camera tile on the stage', () => {
    const s1 = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
    render(
      <CallStage
        {...baseProps}
        localName="Alice"
        remoteStream={s1}
        remotePeers={[
          {
            peerId: 'p-bob',
            name: 'Bob',
            stream: s1,
            presence: { micOn: true, camOn: true, screenSharing: false },
            role: 'guest',
          },
          {
            peerId: 'p-colin',
            name: 'Colin Companion',
            stream: null,
            presence: { micOn: false, camOn: false, screenSharing: false },
            role: 'guest',
            companion: true,
          },
        ]}
      />
    );

    expect(screen.getByText('Alice (you)')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.queryByText('Colin Companion')).toBeNull();
  });

  it('companion peer sharing screen labels the screen as Name (Presenting)', () => {
    const fakeScreen = Object.assign(new EventTarget(), { id: 'scr-companion' }) as unknown as MediaStream;
    render(
      <CallStage
        {...baseProps}
        remoteScreenStream={fakeScreen}
        remotePeers={[
          {
            peerId: 'p-colin',
            name: 'Colin',
            stream: null,
            presence: { micOn: false, camOn: false, screenSharing: true },
            role: 'guest',
            companion: true,
          },
        ]}
      />
    );

    expect(screen.getByText('Colin (Presenting)')).toBeInTheDocument();
    expect(screen.queryByText("Colin's screen")).toBeNull();
  });
});

describe('CallStage: stop incoming video', () => {
  it('shows every other person as their initial while it is on, with the name tag kept', () => {
    const bob = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
    const carol = Object.assign(new EventTarget(), { id: 'stream-carol' }) as unknown as MediaStream;
    const props = {
      ...baseProps,
      remoteStream: bob,
      remotePeers: [
        { peerId: 'p-bob', name: 'Bob', stream: bob, presence: { micOn: true, camOn: true, screenSharing: false } },
        { peerId: 'p-carol', name: 'Carol', stream: carol, presence: { micOn: true, camOn: true, screenSharing: false } },
      ],
    };
    const { container, rerender } = render(<CallStage {...props} />);
    const tile = (s: MediaStream) =>
      Array.from(container.querySelectorAll('video')).find((v) => (v as { srcObject?: unknown }).srcObject === s)!;

    expect(tile(bob)).toHaveClass('opacity-100');
    expect(tile(carol)).toHaveClass('opacity-100');

    rerender(<CallStage {...props} incomingVideoOff />);
    expect(tile(bob)).toHaveClass('opacity-0');
    expect(tile(carol)).toHaveClass('opacity-0');
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Carol')).toBeInTheDocument();
  });

  it('covers a screen someone presents while it is on, with its own way back', () => {
    const spy = vi.fn();
    const bob = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
    const props = {
      ...baseProps,
      remoteStream: bob,
      remoteScreenStream: Object.assign(new EventTarget(), { id: 'screen-bob' }) as unknown as MediaStream,
      remotePeers: [
        { peerId: 'p-bob', name: 'Bob', stream: bob, presence: { micOn: true, camOn: true, screenSharing: true } },
      ],
      onSetIncomingVideoOff: spy,
    };
    const { rerender } = render(<CallStage {...props} />);
    expect(screen.queryByText('Incoming video is off, so you can’t see it.')).toBeNull();

    rerender(<CallStage {...props} incomingVideoOff />);
    const note = screen.getByText('Incoming video is off, so you can’t see it.');
    fireEvent.click(within(note.parentElement as HTMLElement).getByRole('button', { name: 'Show video' }));
    expect(spy).toHaveBeenLastCalledWith(false);
  });

  it('a person whose camera is off stays an initial when incoming video is on', () => {
    const bob = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
    const carol = Object.assign(new EventTarget(), { id: 'stream-carol' }) as unknown as MediaStream;
    const on = { micOn: true, camOn: true, screenSharing: false };
    const off = { micOn: true, camOn: false, screenSharing: false };
    const tile = (container: HTMLElement, s: MediaStream) =>
      Array.from(container.querySelectorAll('video')).find((v) => (v as { srcObject?: unknown }).srcObject === s)!;

    const one = render(
      <CallStage
        {...baseProps}
        remoteStream={bob}
        remotePeers={[{ peerId: 'p-bob', name: 'Bob', stream: bob, presence: off }]}
      />
    );
    expect(tile(one.container, bob)).toHaveClass('opacity-0');
    one.unmount();

    const two = render(
      <CallStage
        {...baseProps}
        remoteStream={bob}
        remotePeers={[
          { peerId: 'p-bob', name: 'Bob', stream: bob, presence: on },
          { peerId: 'p-carol', name: 'Carol', stream: carol, presence: off },
        ]}
      />
    );
    expect(tile(two.container, bob)).toHaveClass('opacity-100');
    expect(tile(two.container, carol)).toHaveClass('opacity-0');
  });
});

describe('CallStage: two people present', () => {
  const presenting = { micOn: true, camOn: true, screenSharing: true };
  const bothPresenting = [
    { peerId: 'p1', name: 'Bob', stream: null, presence: presenting },
    { peerId: 'p2', name: 'Cara', stream: null, presence: presenting },
  ];

  it("names the screen after the person whose stream comes first, whoever is listed first", () => {
    const first = new EventTarget() as unknown as MediaStream;
    const second = new EventTarget() as unknown as MediaStream;
    const { container } = render(
      <CallStage
        {...baseProps}
        remoteScreenStream={second}
        remoteScreens={[
          { peerId: 'p2', stream: second },
          { peerId: 'p1', stream: first },
        ]}
        remotePeers={bothPresenting}
      />
    );
    const tileOf = (s: MediaStream) =>
      Array.from(container.querySelectorAll('video'))
        .find((v) => (v as unknown as { srcObject?: unknown }).srcObject === s)!
        .parentElement as HTMLElement;
    expect(within(tileOf(second)).getByText("Cara's screen")).toBeInTheDocument();
    expect(within(tileOf(first)).getByText("Bob's screen")).toBeInTheDocument();
  });

  it('names the screen the usual way when its presenter is not listed', () => {
    const stream = new EventTarget() as unknown as MediaStream;
    render(
      <CallStage
        {...baseProps}
        remoteScreenStream={stream}
        remoteScreens={[{ peerId: 'gone', stream }]}
        remotePeers={bothPresenting}
      />
    );
    expect(screen.getByText("Bob's screen")).toBeInTheDocument();
  });

  it('names a present-only device as it names one without the list', () => {
    const stream = new EventTarget() as unknown as MediaStream;
    render(
      <CallStage
        {...baseProps}
        remoteScreenStream={stream}
        remoteScreens={[{ peerId: 'p2', stream }]}
        remotePeers={[
          { peerId: 'p1', name: 'Bob', stream: null, presence: presenting },
          { peerId: 'p2', name: 'Colin', stream: null, companion: true, presence: presenting },
        ]}
      />
    );
    expect(screen.getByText('Colin (Presenting)')).toBeInTheDocument();
  });
});

describe('CallStage: every screen is on the stage', () => {
  const presenting = { micOn: true, camOn: true, screenSharing: true };
  const stream = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
  const videoOf = (container: HTMLElement, s: MediaStream) =>
    Array.from(container.querySelectorAll('video')).find(
      (v) => (v as unknown as { srcObject?: unknown }).srcObject === s,
    ) as HTMLVideoElement;
  const peers = [
    { peerId: 'p1', name: 'Bob', stream: null, presence: presenting },
    { peerId: 'p2', name: 'Cara', stream: null, presence: presenting },
  ];

  it("labels each of two screens with its presenter's name", () => {
    const a = stream('a');
    const b = stream('b');
    const { container } = render(
      <CallStage
        {...baseProps}
        remoteScreenStream={a}
        remoteScreens={[
          { peerId: 'p1', stream: a },
          { peerId: 'p2', stream: b },
        ]}
        remotePeers={peers}
      />
    );
    expect(screen.getByText("Bob's screen")).toBeInTheDocument();
    expect(screen.getByText("Cara's screen")).toBeInTheDocument();
    expect(videoOf(container, b).muted).toBe(false);
  });

  it('names another screen the usual way when its presenter is not listed', () => {
    const a = stream('a');
    render(
      <CallStage
        {...baseProps}
        remoteScreenStream={a}
        remoteScreens={[
          { peerId: 'p1', stream: a },
          { peerId: 'gone', stream: stream('b') },
        ]}
        remotePeers={peers}
      />
    );
    expect(screen.getByText('Shared screen')).toBeInTheDocument();
  });

  it('plays no sound of another screen on a present-only device', () => {
    const a = stream('a');
    const b = stream('b');
    const { container } = render(
      <CallStage
        {...baseProps}
        companion
        remoteScreenStream={a}
        remoteScreens={[
          { peerId: 'p1', stream: a },
          { peerId: 'p2', stream: b },
        ]}
        remotePeers={peers}
      />
    );
    expect(videoOf(container, b).muted).toBe(true);
  });

  it('shows what you present beside another person’s screen, without its sound', () => {
    const a = stream('a');
    const mine = stream('mine');
    const { container } = render(
      <CallStage
        {...baseProps}
        remoteScreenStream={a}
        remoteScreens={[{ peerId: 'p1', stream: a }]}
        localScreenStream={mine}
        screenSharing
        remotePeers={peers}
      />
    );
    expect(screen.getByText("Bob's screen")).toBeInTheDocument();
    expect(screen.getByText('What you’re presenting')).toBeInTheDocument();
    expect(videoOf(container, mine).muted).toBe(true);
  });

  it('names your rear camera beside another person’s screen', () => {
    const a = stream('a');
    render(
      <CallStage
        {...baseProps}
        remoteScreenStream={a}
        remoteScreens={[{ peerId: 'p1', stream: a }]}
        localScreenStream={stream('mine')}
        presentingRearCamera
        screenSharing
        remotePeers={peers}
      />
    );
    expect(screen.getByText('Your rear camera')).toBeInTheDocument();
    expect(screen.queryByText('What you’re presenting')).toBeNull();
  });

  it('draws what you present once while nobody else presents', () => {
    render(<CallStage {...baseProps} localScreenStream={stream('mine')} screenSharing remotePeers={peers} />);
    expect(screen.getAllByText('What you’re presenting')).toHaveLength(1);
  });
});

describe('CallStage: a title under a name', () => {
  const stream = () => new EventTarget() as unknown as MediaStream;
  const eve = { peerId: 'p-eve', name: 'Eve', stream: null, role: 'guest' as const, title: 'Founder, Acme' };
  const fay = { peerId: 'p-fay', name: 'Fay', stream: null, role: 'guest' as const };

  it('puts a remote person’s title on their tile, and leaves a one-line tag for one without', () => {
    render(<CallStage {...baseProps} remoteStream={stream()} remotePeers={[eve]} />);
    const tag = document.querySelector('[title^="Eve"]') as HTMLElement;
    expect(tag.title).toBe('Eve\nFounder, Acme');
    expect(Array.from(tag.children).map((c) => c.textContent)).toEqual(['Eve', 'Founder, Acme']);
    cleanup();

    render(<CallStage {...baseProps} remoteStream={stream()} remotePeers={[fay]} />);
    const plain = document.querySelector('[title="Fay"]') as HTMLElement;
    expect(plain.children).toHaveLength(0);
  });

  it('puts the title on every tile of a mesh call, the first and the others', () => {
    const gus = { peerId: 'p-gus', name: 'Gus', stream: null, role: 'guest' as const, title: 'Producer' };
    render(<CallStage {...baseProps} remoteStream={stream()} remotePeers={[eve, gus, fay]} />);
    expect((document.querySelector('[title^="Eve"]') as HTMLElement).title).toBe('Eve\nFounder, Acme');
    expect((document.querySelector('[title^="Gus"]') as HTMLElement).title).toBe('Gus\nProducer');
    expect((document.querySelector('[title="Fay"]') as HTMLElement).children).toHaveLength(0);
  });

  it('puts the title this tab joined with on its own tile, and none on a screen tile', () => {
    chooseTitle('Host, Acme');
    try {
      render(<CallStage {...baseProps} remoteStream={stream()} remotePeers={[fay]} remoteScreenStream={stream()} />);
      const own = document.querySelector('[title^="Alice (you)"]') as HTMLElement;
      expect(own.title).toBe('Alice (you)\nHost, Acme');
      expect(Array.from(own.children).map((c) => c.textContent)).toEqual(['HostAlice (you)', 'Host, Acme']);
      expect(screen.queryAllByText('Host, Acme')).toHaveLength(1);
    } finally {
      chooseTitle('');
    }
  });

  it('keeps the host’s capability note after the name, with the title as the second line', () => {
    const noted = { ...eve, role: 'guest' as const };
    render(
      <CallStage
        {...baseProps}
        remoteStream={stream()}
        remotePeers={[noted]}
        capabilities={{ 'p-eve': { mp4: true, wav: true, listening: 'speakers' } }}
      />
    );
    const tag = document.querySelector('[title^="Eve"]') as HTMLElement;
    expect(tag.children[0]!.textContent).toBe('Eve — on speakers');
    expect(tag.children[1]!.textContent).toBe('Founder, Acme');
  });
});

describe('CallStage: the name tag colour', () => {
  const stream = () => new EventTarget() as unknown as MediaStream;
  const root = () => document.querySelector('.h-\\[100dvh\\]') as HTMLElement;

  it('sets the tag bar on the root in the colour of the look, and draws it on a tag', () => {
    render(<CallStage {...baseProps} remoteStream={stream()} look={{ accent: 'red' }} />);
    expect(root().style.getPropertyValue('--om-tag-bar')).toBe('3px solid #f28b82');
    const tag = document.querySelector('[title="Alice (you)"]') as HTMLElement;
    expect(tag.className).toContain('[border-left:var(--om-tag-bar,none)]');
  });

  it('has a light tint for each of the six codes', () => {
    const hex = { blue: '#8ab4f8', red: '#f28b82', green: '#81c995', yellow: '#fdd663', purple: '#c58af9', pink: '#ff8bcb' };
    for (const [accent, tint] of Object.entries(hex)) {
      const { unmount } = render(<CallStage {...baseProps} look={{ accent: accent as keyof typeof hex }} />);
      expect(root().style.getPropertyValue('--om-tag-bar')).toBe(`3px solid ${tint}`);
      unmount();
    }
  });

  it('sets nothing for the plain look, or when no look is handed over', () => {
    const { rerender } = render(<CallStage {...baseProps} look={{}} />);
    expect(root().style.getPropertyValue('--om-tag-bar')).toBe('');
    expect(root().getAttribute('style')).toBeNull();
    rerender(<CallStage {...baseProps} />);
    expect(root().style.getPropertyValue('--om-tag-bar')).toBe('');
  });
});

describe('CallStage: marks on the tiles', () => {
  const stream = () => new EventTarget() as unknown as MediaStream;
  const tileOf = (name: string) => within(screen.getByText(name).parentElement!);
  const on = { micOn: true, camOn: true, screenSharing: false };
  const peers = [
    { peerId: 'p-maya', name: 'Maya', stream: null, role: 'host' as const, presence: on },
    { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' as const, presence: { ...on, micOn: false } },
    { peerId: 'p-cara', name: 'Cara', stream: null, role: 'guest' as const, presence: on, notRecorded: true },
  ];

  it('tells a guest who hosts, who is muted and who is not recorded, each on that tile alone', async () => {
    const { container } = render(<CallStage {...baseProps} role="guest" remoteStream={stream()} remotePeers={peers} />);
    const stage = within(screen.getByTestId('stage-main'));
    expect(tileOf('Maya').getByText('Host')).toBeInTheDocument();
    expect(stage.getAllByText('Host')).toHaveLength(1);
    expect(tileOf('Bob').getByRole('img', { name: 'Muted' })).toBeInTheDocument();
    expect(stage.getAllByRole('img', { name: 'Muted' })).toHaveLength(1);
    expect(tileOf('Cara').getByRole('img', { name: 'Not recorded' })).toBeInTheDocument();
    expect(stage.getAllByRole('img', { name: 'Not recorded' })).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('marks the first other person too, whose tile is drawn from a feed of its own', () => {
    const first = { ...peers[1]!, notRecorded: true };
    render(<CallStage {...baseProps} role="host" remoteStream={stream()} remotePeers={[first, peers[2]!]} />);
    expect(tileOf('Bob').getByRole('img', { name: 'Muted' })).toBeInTheDocument();
    expect(tileOf('Bob').getByRole('img', { name: 'Not recorded' })).toBeInTheDocument();
  });

  it.each([
    ['second', [peers[1]!, peers[0]!, peers[2]!]],
    ['third', [peers[1]!, peers[2]!, peers[0]!]],
  ])('shows the Host pill on the tile of a host who is listed %s, and on no other', (_, remotePeers) => {
    render(<CallStage {...baseProps} role="guest" remoteStream={stream()} remotePeers={remotePeers} />);
    expect(within(screen.getByTestId('stage-main')).getAllByText('Host')).toHaveLength(1);
    expect(tileOf('Maya').getByText('Host')).toBeInTheDocument();
  });

  it('shows the host the Host pill on their own tile, and no muted mark there with their mic off', () => {
    render(<CallStage {...baseProps} role="host" remoteStream={stream()} remotePeers={peers.slice(1)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mic, turn off microphone' }));
    expect(screen.getByRole('button', { name: 'Muted, turn on microphone' })).toBeInTheDocument();
    expect(tileOf('Alice (you)').getByText('Host')).toBeInTheDocument();
    expect(tileOf('Alice (you)').queryByRole('img', { name: 'Muted' })).toBeNull();
  });
});

describe('CallStage: a person keeps their own picture', () => {
  const stream = () => new EventTarget() as unknown as MediaStream;
  const peers = ['Bob', 'Cara', 'Dan'].map((name) => ({ peerId: `p-${name}`, name, stream: null, role: 'guest' as const }));
  /** The <video> under a name tag, without the picture that floats over a screen on a phone: that one changes person. */
  const pictureOf = (name: string) => {
    const tags = Array.from(screen.getByTestId('stage-main').querySelectorAll(`[title="${name}"]`));
    const [tag, ...more] = tags.filter((t) => !t.closest('.md\\:hidden'));
    expect(more).toHaveLength(0);
    return tag!.parentElement!.querySelector('video');
  };

  it.each([
    ['in the grid', null],
    ['beside a presentation', stream()],
  ])('%s, when the first other person leaves', (_, remoteScreenStream) => {
    const call = (remotePeers: typeof peers) => (
      <CallStage {...baseProps} remoteStream={stream()} remoteScreenStream={remoteScreenStream} remotePeers={remotePeers} />
    );
    const { rerender } = render(call(peers));
    const stay = ['Alice (you)', 'Cara', 'Dan'];
    const before = stay.map(pictureOf);
    expect(new Set(before).size).toBe(3);

    rerender(call(peers.slice(1)));
    expect(document.querySelector('[title="Bob"]')).toBeNull();
    stay.forEach((name, i) => expect(pictureOf(name) === before[i], `${name} keeps their <video>`).toBe(true));
  });
});

describe('CallStage: the host logo', () => {
  const stream = () => new EventTarget() as unknown as MediaStream;

  it('draws one picture inside the stage with that source and an empty alt', () => {
    render(<CallStage {...baseProps} remoteStream={stream()} look={{ accent: 'red', logo: LOGO }} />);
    expect(logoImgs()).toHaveLength(1);
    expect(logoImgs()[0]!.getAttribute('src')).toBe(LOGO);
    expect(logoImgs()[0]!.getAttribute('alt')).toBe('');
  });

  it('draws none without a logo, for the plain look or when no look is handed over', () => {
    const { rerender } = render(<CallStage {...baseProps} look={{ accent: 'red' }} />);
    expect(logoImgs()).toHaveLength(0);
    rerender(<CallStage {...baseProps} look={{}} />);
    expect(logoImgs()).toHaveLength(0);
    rerender(<CallStage {...baseProps} />);
    expect(logoImgs()).toHaveLength(0);
    rerender(<CallStage {...baseProps} look={{ logo: LOGO }} />);
    expect(logoImgs()).toHaveLength(1);
  });

  it('sets the marks of a tile below the logo, and only while there is one', () => {
    const marksTop = () =>
      (document.querySelector('.h-\\[100dvh\\]') as HTMLElement).style.getPropertyValue('--om-marks-top');
    const { rerender } = render(<CallStage {...baseProps} look={{ logo: LOGO }} />);
    expect(marksTop()).toBe('3rem');
    rerender(<CallStage {...baseProps} look={{ accent: 'red' }} />);
    expect(marksTop()).toBe('');
    rerender(<CallStage {...baseProps} />);
    expect(marksTop()).toBe('');
  });

  it('starts the marks of a tile where the logo says, in a narrow tile and in a wide one', () => {
    const bob = { peerId: 'p-bob', name: 'Bob', stream: null, presence: { micOn: true, camOn: true, screenSharing: false, handRaised: true } };
    render(<CallStage {...baseProps} remoteStream={stream()} remotePeers={[bob]} look={{ logo: LOGO }} />);
    const box = within(screen.getByTestId('stage-main')).getByRole('img', { name: 'Hand raised' }).parentElement;
    expect(box).toHaveClass('top-[var(--om-marks-top,0.25rem)]');
    expect(box).toHaveClass('@[320px]:top-[var(--om-marks-top,0.75rem)]');
  });

  it('leaves the marks of both corner pictures at their own place', () => {
    const bob = { peerId: 'p-bob', name: 'Bob', stream: null };
    const call = (screenStream: MediaStream | null) => (
      <CallStage {...baseProps} remoteStream={stream()} remotePeers={[bob]} remoteScreenStream={screenStream} look={{ logo: LOGO }} />
    );
    const { rerender } = render(call(null));
    expect(screen.getByRole('button', { name: 'Swap spotlight' })).toHaveClass('[--om-marks-top:initial]');
    rerender(call(stream()));
    const floating = screen.getByTestId('stage-main').querySelector('.md\\:hidden video')!;
    expect(floating.closest('.md\\:hidden')).toHaveClass('[--om-marks-top:initial]');
  });

  it('puts it top left, 32 px high on a phone and 40 px from sm up, at most 96 px wide, and lets taps through', () => {
    render(<CallStage {...baseProps} look={{ logo: LOGO }} />);
    const cls = logoImgs()[0]!.className.split(' ');
    for (const c of ['absolute', 'top-3', 'left-3', 'h-8', 'sm:h-10', 'max-w-24', 'object-contain', 'pointer-events-none']) {
      expect(cls).toContain(c);
    }
  });
});

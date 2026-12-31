import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { tileWidth } from '@/components/Stage';
import { SCREEN_NOT_SAVED } from '@/hooks/useRoom';
import { chooseTitle } from '@/lib/name-tag';
import { baseProps, LOGO, logoImgs } from './helpers/call-stage';
import { axe } from './helpers/axe';
import { notice, notices } from './helpers/notices';
import { laterTick, spoken } from './helpers/announce';
import { Announcer } from '@/components/Announcer';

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
    expect(screen.getByText('You’re sharing your screen')).toBeInTheDocument();
    expect(screen.getByText('Everyone in the call can see your screen.')).toBeInTheDocument();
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
    expect(screen.getByText('You’re sharing your screen')).toBeInTheDocument();
    expect(screen.queryByText('Everyone in the call can see your screen.')).toBeNull();
  });

  it('stops presenting from the placeholder with a plain toggle, no source', async () => {
    const onToggleScreen = vi.fn();
    const { container } = render(<CallStage {...baseProps} screenSharing onToggleScreen={onToggleScreen} />);
    expect(screen.getByRole('button', { name: 'Stop, stop sharing' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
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
    expect(screen.queryByText('You’re sharing your screen')).toBeNull();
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
    expect(screen.getByText('Bob’s screen')).toBeInTheDocument();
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
    expect(screen.getByText('Cara’s screen')).toBeInTheDocument();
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
    const mine = screen.getByText(/\(you\)$/).parentElement!.querySelector('video')!;
    const theirs = screen.getByText('Bob').parentElement!.querySelector('video')!;
    expect(mine).toHaveClass('-scale-x-100');
    expect(theirs).not.toHaveClass('-scale-x-100');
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

  it('companion peer sharing screen labels the screen as Name · Present only', () => {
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

    expect(screen.getByText('Colin · Present only')).toBeInTheDocument();
    expect(screen.queryByText('Colin’s screen')).toBeNull();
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
    const first = Object.assign(new EventTarget(), { id: 'first' }) as unknown as MediaStream;
    const second = Object.assign(new EventTarget(), { id: 'second' }) as unknown as MediaStream;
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
    expect(within(tileOf(second)).getByText('Cara’s screen')).toBeInTheDocument();
    expect(within(tileOf(first)).getByText('Bob’s screen')).toBeInTheDocument();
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
    expect(screen.getByText('Bob’s screen')).toBeInTheDocument();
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
    expect(screen.getByText('Colin · Present only')).toBeInTheDocument();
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
    expect(screen.getByText('Bob’s screen')).toBeInTheDocument();
    expect(screen.getByText('Cara’s screen')).toBeInTheDocument();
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
    expect(screen.getByText('Bob’s screen')).toBeInTheDocument();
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
  /** The one <video> under a name tag. */
  const pictureOf = (name: string) => {
    const [tag, ...more] = screen.getByTestId('stage-main').querySelectorAll(`[title="${name}"]`);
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
    expect(box).toHaveClass('top-[min(var(--om-marks-top,0.25rem),100%-1.75rem)]');
    expect(box).toHaveClass('@[320px]:top-[var(--om-marks-top,0.75rem)]');
  });

  it('puts it top left, 32 px high on a phone and 40 px from sm up, at most 96 px wide, and lets taps through', () => {
    render(<CallStage {...baseProps} look={{ logo: LOGO }} />);
    const cls = logoImgs()[0]!.className.split(' ');
    for (const c of ['absolute', 'top-3', 'left-3', 'h-8', 'sm:h-10', 'max-w-24', 'object-contain', 'pointer-events-none']) {
      expect(cls).toContain(c);
    }
  });
});

describe('CallStage: whether what you share is recorded', () => {
  const stream = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
  const maya = { peerId: 'p-maya', name: 'Maya Chen', stream: null, role: 'host' as const };
  const sam = { peerId: 'p-sam', name: 'Sam Rivera', stream: null, role: 'guest' as const };
  const deck = { count: 3, index: 0, show: vi.fn().mockResolvedValue(undefined), stop: vi.fn(), stream: stream('deck') };
  const guest = { ...baseProps, role: 'guest' as const, canRecord: false, screenSharing: true, remotePeers: [maya, sam] };
  const host = { ...baseProps, screenSharing: true, remotePeers: [sam] };
  const recording = { phase: 'recording' as const, roomRecording: true };
  const IDLE = 'If Maya is recording, your screen is saved on Maya’s computer too.';
  const dotOf = (note: string) => screen.getByText(note).parentElement!.querySelector('.bg-rec');

  it.each([
    ['a guest before a take', { ...guest }, IDLE, false],
    ['a guest in a take', { ...guest, ...recording }, 'Maya is recording. Your screen is saved on Maya’s computer.', true],
    ['the host before a take', { ...host }, 'If you’re recording, your screen is saved on this computer too.', false],
    ['the host in a take', { ...host, ...recording }, 'You’re recording. Your screen is saved on this computer.', true],
    ['a guest who is left out', { ...guest, notRecorded: true, roomRecording: true }, 'Your screen isn’t recorded.', false],
    ['a browser that cannot record', { ...guest, recordBlocked: true, roomRecording: true }, 'Your screen isn’t recorded.', false],
    ['a producer', { ...guest, role: 'producer' as const, roomRecording: true }, 'Your screen isn’t recorded.', false],
    ['a host who cannot record', { ...host, canRecord: false }, 'Your screen isn’t recorded.', false],
    ['a guest who sends it later', { ...guest, ...recording, sendLater: true }, 'Your screen is offered to Maya after the take.', false],
    ['a left-out guest who had chosen to send it later', { ...guest, notRecorded: true, sendLater: true }, 'Your screen isn’t recorded.', false],
    // The take is lost for this share, or the host is gone: "is saved" would be false.
    ['a guest whose share is not saved', { ...guest, ...recording, recordingError: SCREEN_NOT_SAVED }, IDLE, false],
    ['a guest with another problem', { ...guest, ...recording, recordingError: 'Something else.' }, 'Maya is recording. Your screen is saved on Maya’s computer.', true],
    ['a guest whose host is gone', { ...guest, ...recording, remotePeers: [sam] }, 'If the host is recording, your screen is saved on the host’s computer too.', false],
    ['a guest whose host has no name', { ...guest, ...recording, remotePeers: [{ ...maya, name: null }] }, 'The host is recording. Your screen is saved on the host’s computer.', true],
  ])('%s', (_, props, note, live) => {
    render(<CallStage {...props} />);
    expect(screen.getByText('You’re sharing your screen')).toBeInTheDocument();
    expect(dotOf(note) !== null).toBe(live);
  });

  const SAVED = 'Your screen is recorded and saved on the host’s computer, not on a server.';
  const device = { ...guest, companion: true };
  it.each([
    ['before a take', { ...device }, IDLE, false],
    ['in a take that has it', { ...device, ...recording, readOwnShare: () => 'saved' as const }, SAVED, true],
    ['in a take that does not have it', { ...device, ...recording, readOwnShare: () => null }, null, false],
    ['left out by the host', { ...device, notRecorded: true, roomRecording: true }, 'Your screen isn’t recorded.', false],
    ['the host’s own, before a take', { ...host, companion: true }, 'If you’re recording, your screen is saved on this computer too.', false],
  ])('a Present-only device, %s', async (_, props, note, live) => {
    const { container } = render(<CallStage {...props} />);
    const card = screen.getByText('You’re sharing your screen from this device').parentElement!;
    expect(within(card).getByText('Everyone in the call can see it. This device has no camera or microphone.')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Stop sharing' })).toBeInTheDocument();
    if (note) expect(dotOf(note) !== null).toBe(live);
    else expect(card).not.toHaveTextContent(/saved|recorded/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('tells a Present-only device with nobody else in the call only what it has not', () => {
    render(<CallStage {...device} remotePeers={[]} />);
    expect(screen.getByText('This device has no camera or microphone.')).toBeInTheDocument();
    expect(screen.queryByText(/can see/)).toBeNull();
  });

  it('mounts no picture again when a take puts another sentence and a line on a Present-only device', () => {
    const { rerender } = render(<CallStage {...device} />);
    const videos = [...document.querySelectorAll('video')];
    expect(videos.length).toBeGreaterThan(0);
    rerender(<CallStage {...device} {...recording} readOwnShare={() => 'saved'} />);
    expect(screen.getByText(SAVED)).toBeInTheDocument();
    rerender(<CallStage {...device} screenSharing={false} />);
    rerender(<CallStage {...device} links={{ 'p-maya': { up: false, lostAt: null } }} />);
    expect([...document.querySelectorAll('video')].every((v, i) => v === videos[i])).toBe(true);
  });

  const LIVE = 'Maya is recording. Your screen is saved on Maya’s computer.';
  it.each([
    ['no save, and no alert says so', { ...guest, ...recording }, null, null, false],
    ['no save, under an alert about something else', { ...guest, ...recording, recordingError: 'Something else.' }, null, null, false],
    ['no save, under the alert that says so', { ...guest, ...recording, recordingError: SCREEN_NOT_SAVED }, null, null, false],
    ['no save of a share that no take has', { ...guest, ...recording, notRecorded: true }, null, 'Your screen isn’t recorded.', false],
    ['a save, under an alert about something else', { ...guest, ...recording, recordingError: 'Something else.' }, 'saved' as const, LIVE, true],
    ['a save, under the alert that denies it', { ...guest, ...recording, recordingError: SCREEN_NOT_SAVED }, 'saved' as const, null, false],
    ['a save now of a guest who sends later', { ...guest, ...recording, sendLater: true }, 'saved' as const, LIVE, true],
    ['a guest who sends later', { ...guest, ...recording, sendLater: true }, 'later' as const, 'Your screen is offered to Maya after the take.', false],
    ['no save of a guest who sends later', { ...guest, ...recording, sendLater: true }, null, null, false],
    ['no save on the host’s page', { ...host, ...recording }, null, null, false],
    ['a save on the host’s page', { ...host, ...recording }, 'saved' as const, 'You’re recording. Your screen is saved on this computer.', true],
  ])('goes by the recorder: %s', (_, props, saves, note, live) => {
    const { container } = render(<CallStage {...props} readOwnShare={() => saves} />);
    expect(screen.getByText('You’re sharing your screen')).toBeInTheDocument();
    if (note) expect(dotOf(note) !== null).toBe(live);
    // Beside the alert every sentence about a save would be untrue.
    else expect(container).not.toHaveTextContent(/is saved on|is offered to|isn’t recorded/);
  });

  it('asks the recorder at once and then every second, only while a share can be in a take', () => {
    vi.useFakeTimers();
    try {
      let saves: 'saved' | null = 'saved';
      const read = vi.fn(() => saves);
      const { rerender } = render(<CallStage {...guest} readOwnShare={read} />);
      rerender(<CallStage {...guest} {...recording} screenSharing={false} readOwnShare={read} />);
      act(() => void vi.advanceTimersByTime(5000));
      expect(read).not.toHaveBeenCalled();
      rerender(<CallStage {...guest} {...recording} readOwnShare={read} />);
      expect(dotOf(LIVE)).not.toBeNull();
      saves = null;
      act(() => void vi.advanceTimersByTime(1000));
      expect(screen.queryByText(/is saved on/)).toBeNull();
      saves = 'saved';
      act(() => void vi.advanceTimersByTime(1000));
      expect(dotOf(LIVE)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes the claim back while the alert shows, and gives it back after it', () => {
    const { rerender } = render(<CallStage {...host} {...recording} />);
    const live = 'You’re recording. Your screen is saved on this computer.';
    expect(dotOf(live)).not.toBeNull();
    rerender(<CallStage {...host} {...recording} recordingError={SCREEN_NOT_SAVED} />);
    expect(screen.queryByText(live)).toBeNull();
    expect(dotOf('If you’re recording, your screen is saved on this computer too.')).toBeNull();
    rerender(<CallStage {...host} {...recording} />);
    expect(dotOf(live)).not.toBeNull();
  });

  it('says it of slides, with the strip under them, alone and beside somebody else’s screen', async () => {
    const theirs = stream('theirs');
    const props = { ...guest, ...recording, localScreenStream: deck.stream, slides: deck };
    const note = 'Maya is recording. Your slides are saved on Maya’s computer.';
    const { container, rerender } = render(<CallStage {...props} />);
    const check = () => {
      const box = screen.getByText('What you’re presenting').parentElement!.parentElement!;
      expect(within(box).getByText(note)).toBeInTheDocument();
      expect(dotOf(note)).not.toBeNull();
      expect(within(box).getByRole('group', { name: 'Slides' })).toBeInTheDocument();
      expect(screen.getAllByRole('group', { name: 'Slides' })).toHaveLength(1);
    };
    check();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText('Slide 2 of 3')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...props} remoteScreenStream={theirs} remoteScreens={[{ peerId: 'p-sam', stream: theirs }]} />);
    check();
    expect(screen.getByText('Sam is sharing their screen')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('leaves room for a shared picture, and at large text for the sentence over your own', () => {
    const { rerender } = render(<CallStage {...guest} />);
    expect(screen.getByTestId('stage-main')).toHaveClass('min-h-[max(18rem,52rem_-_832px)]');
    rerender(<CallStage {...guest} screenSharing={false} remoteScreenStream={stream('theirs')} />);
    expect(screen.getByTestId('stage-main')).toHaveClass('min-h-[max(14rem,35rem_-_560px)]');
    rerender(<CallStage {...guest} screenSharing={false} />);
    expect(screen.getByTestId('stage-main')).toHaveClass('min-h-[max(0px,35rem_-_560px)]');
  });

  it('keeps a shared picture from being squeezed away in a very low window, whoever shares', () => {
    const LOW = 'max-sm:[@media(max-height:20rem)]:min-h-32';
    const SHARED = 'max-sm:[@media(max-height:20rem)]:min-h-96';
    const main = () => screen.getByTestId('stage-main');
    const { rerender } = render(<CallStage {...guest} />);
    expect(main()).toHaveClass(SHARED);
    expect(main()).not.toHaveClass(LOW);
    rerender(<CallStage {...guest} screenSharing={false} remoteScreenStream={stream('theirs')} />);
    expect(main()).toHaveClass(SHARED);
    expect(main()).not.toHaveClass(LOW);
    rerender(<CallStage {...guest} screenSharing={false} />);
    expect(main()).toHaveClass(LOW);
    expect(main()).not.toHaveClass(SHARED);
  });

  it('says it of a photo, a video and the rear camera, with no strip', () => {
    render(<CallStage {...guest} notRecorded localScreenStream={stream('photo')} />);
    expect(dotOf('What you’re presenting isn’t recorded.')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Slides' })).toBeNull();
  });

  it('says nothing of it to a person who shares nothing', () => {
    render(<CallStage {...guest} screenSharing={false} remoteScreenStream={stream('theirs')} />);
    expect(screen.queryByText(/recorded\.|saved on|after the take/)).toBeNull();
  });
});

describe('CallStage: who shares a screen', () => {
  const stream = () => Object.assign(new EventTarget(), { id: 'theirs' }) as unknown as MediaStream;
  it.each([
    [{ name: 'Sam Rivera' }, 'Sam is sharing their screen', 'Sam Rivera’s screen'],
    [{}, 'A guest is sharing their screen', 'Guest’s screen'],
    [{ name: 'Maya’s laptop', companion: true }, 'Maya’s laptop is sharing a screen', 'Maya’s laptop · Present only'],
    [{ companion: true }, 'A guest is sharing a screen', 'Guest · Present only'],
    [{ role: 'host' as const }, 'The host is sharing their screen', 'Guest’s screen'],
  ])('%o', (person, note, label) => {
    const shared = stream();
    const peer = { peerId: 'p1', name: null, stream: null, role: 'guest' as const, ...person };
    render(<CallStage {...baseProps} remotePeers={[peer]} remoteScreenStream={shared} remoteScreens={[{ peerId: 'p1', stream: shared }]} />);
    const tile = within(screen.getByText(label).parentElement!);
    expect(tile.getByText(note)).toBeInTheDocument();
  });

  it('names the same person as the screen’s tag when nobody is listed', () => {
    render(<CallStage {...baseProps} role="guest" peerName={null} remoteScreenStream={stream()} />);
    const tile = within(screen.getByText('Host’s screen').parentElement!);
    expect(tile.getByText('The host is sharing their screen')).toBeInTheDocument();
  });
});

describe('CallStage: everyone else left during a take', () => {
  const left = (name: string, recorded = true) => ({ peerId: `p-${name}`, name, recorded, lost: true });
  const sam = { peerId: 'p-sam', name: 'Sam Rivera', stream: null, role: 'guest' as const };
  const health = () => [{ key: 'own:camera', track: 'camera' as const, bytes: 1000 }];
  const alone = {
    ...baseProps,
    phase: 'recording' as const,
    roomRecording: true,
    localStream: Object.assign(new EventTarget(), { id: 'mine', getAudioTracks: () => [], getVideoTracks: () => [], getTracks: () => [] }) as unknown as MediaStream,
    readTrackHealth: health,
    leftInTake: [left('Sam Rivera')],
  };
  const title = () => screen.queryByRole('heading', { level: 2, name: 'Everyone else left' });
  const card = () => title()!.closest('.border-warn')!;
  const keep = () => screen.getByRole('button', { name: 'Keep recording alone' });
  const PICKED_UP = 'If they only lost connection, they’re picked up automatically when they come back.';

  it('is the first tile, says who left, and passes the accessibility check', async () => {
    const { container } = render(<CallStage {...alone} />);
    const mine = container.querySelector('video')!.parentElement!;
    const box = mine.parentElement!;
    expect(box.firstElementChild).toContainElement(card() as HTMLElement);
    expect(box.children).toHaveLength(2);
    expect(box.style.getPropertyValue('--tile')).toBe(tileWidth(2));
    expect(box.firstElementChild).toHaveClass('w-(--tile)', 'min-h-[calc(var(--tile)*9/16)]');
    expect(card()).toHaveTextContent(`Sam Rivera left. Your recording is still running. ${PICKED_UP}`);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    [[left('Sam Rivera'), left('Ana Ortiz')], 'Sam Rivera and Ana Ortiz left.'],
    [[left('Sam Rivera'), left('Ana Ortiz'), left('Lee Park')], 'Sam Rivera, Ana Ortiz and Lee Park left.'],
    [[left('')], 'A guest left.'],
    [[left('Sam Rivera'), left('')], 'Sam Rivera and a guest left.'],
  ])('%#: %s', (leftInTake, words) => {
    render(<CallStage {...alone} leftInTake={leftInTake} />);
    expect(card()).toHaveTextContent(`Everyone else left${words} Your`);
  });

  it('promises to pick somebody up only when one of them was being recorded', () => {
    const { rerender } = render(<CallStage {...alone} leftInTake={[left('Pat', false)]} />);
    expect(card()).not.toHaveTextContent('picked up');
    rerender(<CallStage {...alone} leftInTake={[left('Pat', false), left('Sam')]} />);
    expect(card()).toHaveTextContent(PICKED_UP);
  });

  it.each([
    ['a host who records alone from the start', { leftInTake: [] }],
    ['a host with somebody still here', { remotePeers: [sam] }],
    ['a host whose take is being saved', { phase: 'finalizing' as const }],
    ['a guest', { role: 'guest' as const }],
  ])('is not there for %s', (_, props) => {
    render(<CallStage {...alone} {...props} />);
    expect(title()).toBeNull();
    expect(screen.queryByText('Recording alone')).toBeNull();
  });

  it('ends the take as the key in the bar does', () => {
    const onEnd = vi.fn();
    render(<CallStage {...alone} onEnd={onEnd} />);
    fireEvent.click(screen.getByRole('button', { name: 'End & save' }));
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('hands the focus from its key to the one in the bar as the save starts, also when the bar’s key was pressed', () => {
    const { rerender } = render(<CallStage {...alone} />);
    const bar = screen.getByRole('button', { name: 'End & save recording' });
    screen.getByRole('button', { name: 'End & save' }).focus();
    rerender(<CallStage {...alone} phase="finalizing" leftInTake={[]} />);
    expect(title()).toBeNull();
    expect(bar).toHaveFocus();
    expect(bar).toHaveAccessibleName('Saving…');
  });

  it('goes on Keep recording alone, with the focus on the stage, and comes back when somebody came and left again', () => {
    const onEnd = vi.fn();
    const { container, rerender } = render(<CallStage {...alone} onEnd={onEnd} />);
    const mine = container.querySelector('video');
    keep().focus();
    fireEvent.click(keep());
    expect(title()).toBeNull();
    expect(screen.getByTestId('stage-main')).toHaveFocus();
    expect(screen.getByText('Recording alone')).toBeInTheDocument();
    expect(onEnd).not.toHaveBeenCalled();

    rerender(<CallStage {...alone} leftInTake={[]} remotePeers={[sam]} />);
    expect(title()).toBeNull();
    expect(screen.queryByText('Recording alone')).toBeNull();
    rerender(<CallStage {...alone} />);
    expect(card()).toHaveTextContent('Everyone else leftSam Rivera left. Your');
    // The card came and went twice, and your own picture played on.
    expect(container.querySelector('video')).toBe(mine);
  });

  it('is said once and moves no focus', async () => {
    const { rerender } = render(<><Announcer /><CallStage {...alone} leftInTake={[]} remotePeers={[sam]} /></>);
    const bar = screen.getByRole('button', { name: 'End & save recording' });
    bar.focus();
    await laterTick();
    const said = spoken('assertive');
    rerender(<><Announcer /><CallStage {...alone} /></>);
    await laterTick();
    rerender(<><Announcer /><CallStage {...alone} /></>);
    await laterTick();
    expect(said()).toEqual(['Everyone else left. Your recording is still running.']);
    expect(bar).toHaveFocus();
  });

  it.each([
    ['somebody comes back', 'Keep recording alone', { leftInTake: [], remotePeers: [sam] }],
    ['the room closed this tab', 'End & save', { leftInTake: [], recordingError: 'The connection to the room ended. Press End & save to keep this recording.' }],
  ])('gives the focus on its key to the stage when %s', (_, name, props) => {
    const { container, rerender } = render(<CallStage {...alone} />);
    const mine = container.querySelector('video');
    const key = screen.getByRole('button', { name });
    key.focus();
    rerender(<CallStage {...alone} leftInTake={[left('Sam Rivera'), left('Ana Ortiz')]} />);
    expect(key).toHaveFocus();
    rerender(<CallStage {...alone} {...props} />);
    expect(title()).toBeNull();
    expect(screen.getByTestId('stage-main')).toHaveFocus();
    expect(container.querySelector('video')).toBe(mine);
  });

  it('leaves the focus where it is when it goes and the focus is elsewhere', () => {
    const { rerender } = render(<CallStage {...alone} />);
    const bar = screen.getByRole('button', { name: 'End & save recording' });
    bar.focus();
    rerender(<CallStage {...alone} leftInTake={[]} remotePeers={[sam]} />);
    expect(title()).toBeNull();
    expect(bar).toHaveFocus();
  });
});

describe('CallStage: a tile whose connection is lost', () => {
  const stream = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
  const camera = stream('sam');
  const sam = { peerId: 'p-sam', name: 'Sam Rivera', stream: camera, role: 'guest' as const };
  const ana = { peerId: 'p-ana', name: 'Ana', stream: stream('ana'), role: 'guest' as const };
  const up = { up: true, lostAt: null };
  const lost = { up: false, lostAt: 5 };
  const props = { ...baseProps, phase: 'recording' as const, remotePeers: [sam, ana], remoteStream: camera };
  const covers = () => screen.queryAllByText('Reconnecting…');
  // The notice says the name too.
  const tileOf = (name: string) =>
    screen.getAllByText(name).map((el) => el.closest<HTMLElement>('.aspect-video')).find(Boolean)!;
  const videos = (c: HTMLElement) => Array.from(c.querySelectorAll('video'));

  it.each(['host', 'guest', 'producer'] as const)('says so over the same <video> on the page of a %s', (role) => {
    const { container, rerender } = render(<CallStage {...props} role={role} links={{ 'p-sam': up, 'p-ana': up }} />);
    const before = videos(container);
    expect(covers()).toEqual([]);
    // Sam's drops while Ana's connects.
    rerender(<CallStage {...props} role={role} links={{ 'p-sam': lost, 'p-ana': up }} />);
    expect(covers()).toHaveLength(1);
    expect(tileOf('Sam Rivera')).toContainElement(covers()[0]!);
    expect(videos(container)).toEqual(before);
    rerender(<CallStage {...props} role={role} links={{ 'p-sam': up, 'p-ana': up }} />);
    expect(covers()).toEqual([]);
    expect(videos(container)).toEqual(before);
  });

  it('says nothing of a first connection', () => {
    render(<CallStage {...props} links={{ 'p-sam': { up: false, lostAt: null }, 'p-ana': up }} />);
    expect(covers()).toEqual([]);
  });

  it('keeps the only other tile, and its <video>, while this page rebuilds the connection', () => {
    const one = { ...props, role: 'guest' as const, remotePeers: [{ ...sam, role: 'host' as const }] };
    const { container, rerender } = render(<CallStage {...one} links={{ 'p-sam': up }} />);
    const before = videos(container);
    expect(before).toHaveLength(2);
    rerender(
      <CallStage {...one} remoteStream={null} remotePeers={[{ ...one.remotePeers[0]!, stream: null }]} links={{ 'p-sam': lost }} />
    );
    expect(covers()).toHaveLength(1);
    expect(videos(container)).toEqual(before);
    rerender(<CallStage {...one} links={{ 'p-sam': up }} />);
    expect(videos(container)).toEqual(before);
  });

  describe('of somebody who dropped out of the take', () => {
    const gone = { peerId: 'p-sam', name: 'Sam Rivera', recorded: true, lost: true };
    const read = () => [{ key: 'own:camera', track: 'camera' as const, bytes: 9 }];
    const without = { ...props, remotePeers: [ana], remoteStream: ana.stream, readTrackHealth: read };
    const traces = () => [covers().length, notices('alert').length, screen.queryAllByText('Sam disconnected').length];

    it('stands beside the others with its chip, and counts as a tile', async () => {
      const { container } = render(<CallStage {...without} leftInTake={[gone]} />);
      expect(traces()).toEqual([1, 1, 1]);
      const tile = tileOf('Sam Rivera');
      expect(tile).toContainElement(covers()[0]!);
      expect(within(tile).getByText('Stopped')).toBeInTheDocument();
      expect(tile.parentElement!.style.getPropertyValue('--tile')).toBe(tileWidth(3));
      expect(await axe(container)).toHaveNoViolations();
    });

    it('keeps everybody’s <video>, Sam’s too', () => {
      const { container, rerender } = render(<CallStage {...props} readTrackHealth={read} />);
      const [, anas, mine] = videos(container);
      const sams = tileOf('Sam Rivera').querySelector('video');
      rerender(<CallStage {...without} leftInTake={[gone]} />);
      expect(tileOf('Sam Rivera').querySelector('video')).toBe(sams);
      expect(videos(container)).toEqual(expect.arrayContaining([sams, anas, mine]));
    });

    it('goes with its notice and its line when Sam is back, who has one tile', () => {
      const { rerender } = render(<CallStage {...without} leftInTake={[gone]} />);
      rerender(<CallStage {...without} remotePeers={[ana, { ...sam, peerId: 'p-sam-2' }]} leftInTake={[]} />);
      expect(traces()).toEqual([0, 0, 0]);
      expect(screen.getAllByText('Sam Rivera')).toHaveLength(1);
    });

    it('goes with its notice and its line on Dismiss, and all three come back when Sam drops again', () => {
      const leo = { ...gone, peerId: 'p-leo', name: 'Leo' };
      const { rerender } = render(<CallStage {...without} leftInTake={[gone]} />);
      fireEvent.click(within(notice('alert')).getByRole('button', { name: 'Dismiss' }));
      expect(traces()).toEqual([0, 0, 0]);
      expect(screen.queryByText('Sam Rivera')).toBeNull();
      // Somebody else who drops is named alone.
      rerender(<CallStage {...without} leftInTake={[gone, leo]} />);
      expect(notice('alert')).toHaveTextContent('Leo lost connection');
      expect(screen.getByText('Leo disconnected')).toBeInTheDocument();
      rerender(<CallStage {...without} leftInTake={[{ ...gone, peerId: 'p-sam-2' }]} />);
      expect(traces()).toEqual([1, 1, 1]);
    });

    it.each([
      ['pressed Leave or was removed', { lost: false }],
      ['was not recorded', { recorded: false }],
    ])('is not there for somebody who %s', (_, over) => {
      render(<CallStage {...without} leftInTake={[{ ...gone, ...over }]} />);
      expect(traces()).toEqual([0, 0, 0]);
    });

    it('leaves the last one to the card', () => {
      render(<CallStage {...without} remotePeers={[]} remoteStream={null} leftInTake={[gone]} />);
      expect(screen.getByRole('heading', { name: 'Everyone else left' })).toBeInTheDocument();
      expect(traces()).toEqual([0, 0, 0]);
      fireEvent.click(screen.getByRole('button', { name: 'Keep recording alone' }));
      expect(traces()).toEqual([0, 0, 0]);
      expect(screen.getByText('Recording alone')).toBeInTheDocument();
    });
  });
});

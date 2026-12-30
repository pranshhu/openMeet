import type {
  ClientMessage,
  IceCandidatePayload,
  ServerIceCandidate,
  ServerWebrtcAnswer,
  ServerWebrtcOffer,
} from '@openmeet/protocol';
import { sendEncoding, type SendKind } from './send-quality';
import {
  encodePeerChat,
  lastTenSeconds,
  MAX_CHAT_SENT,
  MAX_CHAT_TAKEN,
  PEER_CHAT_HELLO,
  readPeerChat,
} from './peer-chat';
import {
  DATA_CHANNEL_BACKUP,
  DATA_CHANNEL_RECORDING,
  DATA_CHANNEL_RECORDING_AUDIO,
  DATA_CHANNEL_RECORDING_SCREEN,
  recordingChannelKind,
} from '@openmeet/protocol';

type InboundSignal = ServerWebrtcOffer | ServerWebrtcAnswer | ServerIceCandidate;

export interface PeerOpts {
  polite: boolean;
  /** Remote peer this connection talks to. Stamped onto every outbound signal. */
  remotePeerId?: string;
  iceServers: RTCIceServer[];
  sendSignal: (msg: ClientMessage) => void;
  onRemoteStream: (stream: MediaStream) => void;
  pcFactory?: (config: RTCConfiguration) => RTCPeerConnection;
  onDataChannel?: (channel: RTCDataChannel) => void;
  /**
   * Reports RTCPeerConnection state changes.
   *
   * Nothing used to observe this, which made ICE failure completely silent: the
   * signalling channel stays healthy (both peers "joined"), but no candidate
   * pair ever succeeds, so no media arrives and the app sits on "Connecting…"
   * forever with no message anywhere. That is the expected outcome whenever a
   * direct path is unavailable and TURN is not configured.
   */
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
  // Screen share arrives as a SECOND remote MediaStream (distinct stream id).
  // The first remote stream seen is the camera; any later distinct one is the
  // shared screen, routed here instead of overwriting the camera.
  onRemoteScreen?: (stream: MediaStream) => void;
  /** Given the stream whose video track ended, so a stream that came later is left alone. */
  onRemoteScreenEnded?: (stream: MediaStream) => void;
  /** Negotiation failed locally (see onnegotiationneeded). */
  onNegotiationError?: (err: unknown) => void;
  /** Peer is unrecorded/screen-only (companion or producer). Every stream is routed to onRemoteScreen. */
  screenOnly?: boolean;
  /** The Room admitted this peer as microphone only: no camera video is received from it. A shared screen still is. */
  audioOnly?: boolean;
  /** A chat line that arrived on the `control` channel. Who sent it is this connection's remote peer. */
  onChat?: (line: { text: string; private: boolean }) => void;
}

export class ConnectionTimeoutError extends Error {
  constructor(message = 'The peer connection never connected.') {
    super(message);
    this.name = 'ConnectionTimeoutError';
  }
}

// Perfect-negotiation pattern
// (https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Perfect_negotiation).
// Exactly one peer must be impolite.
// `polite` is assigned by the room on join order and passed in — deliberately NOT
// derived from host/guest, because role assignment degrades to two guests
// whenever the host token doesn't reach the tab, and two polite peers deadlock.
export class PeerConnection {
  private readonly opts: PeerOpts;
  private pc: RTCPeerConnection | null = null;
  private makingOffer = false;
  private ignoreOffer = false;
  // The first remote stream id is the camera; a different id is the screen.
  private remoteCameraStreamId: string | null = null;
  // ICE candidates that arrived before a remote description existed. Holding
  // them is the difference between a connection and a permanent 'checking'.
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private hasRemoteDescription = false;
  private screenChannelSeq = 0;
  /** People in the room including us. 2 until told otherwise. */
  private peerCount = 2;
  private lowPower = false;
  /** This side has stopped taking the other side's video. Its audio is never touched. */
  private incomingVideoOff = false;
  /** Video transceivers that carry a microphone-only peer's camera stream. They stay off whatever incomingVideoOff says. */
  private readonly cameraVideoOff = new Set<RTCRtpTransceiver>();
  /** Serializes handleSignal() calls so signals are processed strictly in order. */
  private signalTail: Promise<void> = Promise.resolve();
  // Lazily created by whenConnected() so a caller that never asks pays nothing.
  private connectedPromise: Promise<void> | null = null;
  private resolveConnected: (() => void) | null = null;
  private connectedListeners: (() => void)[] = [];
  private pendingLocalStream: MediaStream | null = null;
  private pendingScreenStream: MediaStream | null = null;
  private controlChannel: RTCDataChannel | null = null;
  private tookReceivedControl = false;
  /** The page at the other end has said it reads chat on this connection. */
  private farReadsChat = false;
  /** When each chat line of the last ten seconds was sent, and taken on either channel. */
  private chatSentAt: number[] = [];
  private chatTakenAt: number[] = [];

  constructor(opts: PeerOpts) {
    this.opts = opts;
  }

  start(): RTCPeerConnection {
    const factory = this.opts.pcFactory ?? ((c: RTCConfiguration) => new RTCPeerConnection(c));
    const pc = factory({ iceServers: this.opts.iceServers });
    this.pc = pc;

    pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        // A track added while incoming video is off brings a transceiver that
        // would ask for the other side's video; the offer must not carry that.
        if (this.holdsIncomingVideo()) this.applyIncomingVideo();
        await pc.setLocalDescription();
        const sdp = pc.localDescription?.sdp ?? '';
        this.opts.sendSignal({ type: 'webrtc-offer', sdp, ...this.addr() });
      } catch (err) {
        // try/finally with no catch made a setLocalDescription failure an
        // unhandled rejection: negotiation stalls, no offer is ever sent, and
        // the call sits on "Connecting…" with nothing in the console but a
        // stack trace nobody is watching for.
        this.opts.onNegotiationError?.(err);
      } finally {
        this.makingOffer = false;
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.opts.sendSignal({
          type: 'ice-candidate',
          candidate: ev.candidate.toJSON() as IceCandidatePayload,
          ...this.addr(),
        });
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams[0];
      if (!stream) return;
      if (this.opts.screenOnly) {
        this.opts.onRemoteScreen?.(stream);
        const vt = stream.getVideoTracks()[0];
        if (vt) vt.addEventListener('ended', () => this.opts.onRemoteScreenEnded?.(stream));
        return;
      }
      // First remote stream (or any track of it) = camera.
      if (this.remoteCameraStreamId === null || stream.id === this.remoteCameraStreamId) {
        this.remoteCameraStreamId = stream.id;
        // The sound plays; the picture is not taken, so the far browser does not send it.
        if (this.opts.audioOnly && ev.track.kind === 'video') {
          this.cameraVideoOff.add(ev.transceiver);
          this.applyIncomingVideo();
        }
        this.opts.onRemoteStream(stream);
        return;
      }
      // A distinct stream id = the shared screen.
      this.opts.onRemoteScreen?.(stream);
      const vt = stream.getVideoTracks()[0];
      if (vt) vt.addEventListener('ended', () => this.opts.onRemoteScreenEnded?.(stream));
    };

    pc.ondatachannel = (ev) => {
      // Video and uncompressed audio arrive on separate channels so each carries
      // exactly one file. The consumer routes on label. A label may carry a
      // stable key after '#' (see recordingChannelKind) — filter on the base.
      // `backup` carries a leftover backup going back to the host.
      // A connection takes one received `control` channel; a page that opens
      // more would otherwise make this one hold any number of chat listeners.
      if (ev.channel.label === 'control') {
        if (this.tookReceivedControl) ev.channel.close();
        else {
          this.tookReceivedControl = true;
          this.takeControlChannel(ev.channel);
        }
        return;
      }
      const { base } = recordingChannelKind(ev.channel.label);
      if (
        base === DATA_CHANNEL_RECORDING ||
        base === DATA_CHANNEL_RECORDING_AUDIO ||
        base === DATA_CHANNEL_BACKUP ||
        ev.channel.label.startsWith(DATA_CHANNEL_RECORDING_SCREEN)
      ) {
        this.opts.onDataChannel?.(ev.channel);
      }
    };

    pc.onconnectionstatechange = () => {
      this.opts.onConnectionStateChange?.(pc.connectionState);
      if (pc.connectionState === 'connected') {
        this.resolveConnected?.();
        const listeners = this.connectedListeners;
        this.connectedListeners = [];
        for (const l of listeners) l();
      }
    };

    return pc;
  }

  /**
   * Ask ICE to gather fresh candidates and try again. Worth one attempt on
   * 'failed': it recovers a genuine network change (wifi -> cellular), though
   * it cannot conjure a relay path that was never available.
   */
  restartIce(): void {
    this.pc?.restartIce();
  }

  /** Escape hatch for callers that need sender-level access (track replacement). */
  get rawConnection(): RTCPeerConnection | null {
    return this.pc;
  }

  get connectionState(): RTCPeerConnectionState | null {
    return this.pc?.connectionState ?? null;
  }

  /**
   * Whether the browser reports an outbound video encoder on this connection as
   * held back by the processor. `qualityLimitationReason` is the browser's own
   * overuse verdict, and only outbound video carries it, so nothing here models
   * encode time or filters by stream. Reads the whole connection's report;
   * narrow it to the video sender if it shows in a profile.
   * Never rejects: a closed or failing connection reads as not limited.
   */
  async cpuLimited(): Promise<boolean> {
    const pc = this.pc;
    if (!pc) return false;
    try {
      let limited = false;
      (await pc.getStats()).forEach((s) => {
        if (s.qualityLimitationReason === 'cpu') limited = true;
      });
      return limited;
    } catch {
      return false;
    }
  }

  /**
   * Resolves once this connection first reaches 'connected' — immediately if
   * it already has. Rejects with ConnectionTimeoutError if timeoutMs elapses
   * before reaching 'connected'.
   */
  whenConnected(timeoutMs = 15_000): Promise<void> {
    if (this.connectionState === 'connected') return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;

      const onConnected = () => {
        if (timer) clearTimeout(timer);
        resolve();
      };

      this.connectedListeners.push(onConnected);

      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        timer = setTimeout(() => {
          this.connectedListeners = this.connectedListeners.filter((l) => l !== onConnected);
          reject(new ConnectionTimeoutError());
        }, timeoutMs);
        if (typeof timer === 'object' && 'unref' in timer) {
          timer.unref();
        }
      }
    });
  }

  /**
   * Stores the local stream to add right after answering the first remote offer.
   * Ensures existing peers never offer first to an incoming joiner.
   */
  setLocalStreamAfterFirstOffer(stream: MediaStream, screenStream?: MediaStream | null): void {
    this.pendingLocalStream = stream;
    this.pendingScreenStream = screenStream ?? null;
  }

  setLocalStream(stream: MediaStream): void {
    this.pendingLocalStream = null;
    const pc = this.requirePc();
    for (const track of stream.getTracks()) {
      // Tells the encoder what it is looking at. 'motion' biases toward
      // temporal smoothness, which is what a talking head wants.
      if (track.kind === 'video') track.contentHint = 'motion';
      pc.addTrack(track, stream);
    }
    this.applySendQuality();
  }

  /**
   * Swap what this connection sends as audio (the media board's mic+pads mix)
   * without renegotiating. A connection still waiting for its first offer has
   * no sender yet, so the swap goes into the stream it will add then.
   */
  replaceAudioTrack(track: MediaStreamTrack): void {
    const pending = this.pendingLocalStream;
    if (pending) this.pendingLocalStream = new MediaStream([...pending.getVideoTracks(), track]);
    const sender = this.pc?.getSenders().find((sn) => sn.track?.kind === 'audio');
    void sender?.replaceTrack(track);
  }

  /**
   * Swap what this connection sends as camera without renegotiating.
   * Finds the camera sender by its current track (never by kind, because screen share
   * adds a second video sender).
   */
  replaceCameraTrack(newTrack: MediaStreamTrack, oldTrack: MediaStreamTrack): void {
    const pending = this.pendingLocalStream;
    if (pending) {
      this.pendingLocalStream = new MediaStream(
        pending.getTracks().map((t) => (t === oldTrack ? newTrack : t))
      );
    }
    const sender = this.pc?.getSenders().find((sn) => sn.track === oldTrack);
    void sender?.replaceTrack(newTrack);
  }

  addTransceiver(
    trackOrKind: MediaStreamTrack | 'audio' | 'video',
    init?: RTCRtpTransceiverInit
  ): RTCRtpTransceiver {
    return this.requirePc().addTransceiver(trackOrKind, init);
  }

  addTrack(track: MediaStreamTrack, stream: MediaStream): void {
    // 'detail' is the screen-share hint: keep text sharp, sacrifice frame rate.
    // It also lets applySendQuality tell a screen sender from a camera one
    // without threading extra state through every call site. A track that
    // arrives with a hint of its own keeps it: a presented video is marked
    // 'motion' where it is made, and is sent the way a camera is.
    if (track.kind === 'video' && !track.contentHint) track.contentHint = 'detail';
    this.requirePc().addTrack(track, stream);
    this.applySendQuality();
  }

  /**
   * How many people are in the room, including you. Drives how the outbound
   * budget is divided; re-apply whenever it changes.
   */
  setPeerCount(n: number): void {
    if (n === this.peerCount) return;
    this.peerCount = n;
    this.applySendQuality();
  }

  /** Send a much smaller live picture so the recording gets the processor. */
  setLowPower(on: boolean): void {
    if (on === this.lowPower) return;
    this.lowPower = on;
    this.applySendQuality();
  }

  /**
   * Stop, or take again, the video this connection receives: the camera and any
   * shared screen. The far end's browser stops encoding and sending what the
   * negotiated direction does not ask for, so this frees the link itself, which
   * hiding a picture would not. Sound, and everything this side sends, go on.
   */
  setIncomingVideoOff(off: boolean): void {
    this.incomingVideoOff = off;
    this.applyIncomingVideo();
  }

  /** Something keeps incoming video off: the person's choice, or a microphone-only peer's camera. */
  private holdsIncomingVideo(): boolean {
    return this.incomingVideoOff || this.cameraVideoOff.size > 0;
  }

  /**
   * Set the receive half of every video transceiver and leave its send half
   * alone. A changed direction makes the browser ask for a negotiation, which
   * the handler in start() turns into an offer. A stopped transceiver throws
   * when its direction is set, and the other side's offer can stop one.
   */
  private applyIncomingVideo(): void {
    for (const t of this.pc?.getTransceivers() ?? []) {
      if (t.receiver.track.kind !== 'video' || t.direction === 'stopped') continue;
      const sends = t.direction === 'sendrecv' || t.direction === 'sendonly';
      // A browser may refuse this for one transceiver. The others, and the
      // offer or answer being made, must not be lost with it.
      try {
        if (this.incomingVideoOff || this.cameraVideoOff.has(t)) t.direction = sends ? 'sendonly' : 'inactive';
        else t.direction = sends ? 'sendrecv' : 'recvonly';
      } catch {
        // That transceiver keeps the direction it has.
      }
    }
  }

  /**
   * Cap every outbound video sender.
   *
   * Without this each sender encodes at whatever it likes, and in a mesh that
   * multiplies by the number of remotes — at four people with a screen share
   * roughly 16.5 Mbps up and six concurrent encodes, which is the jitter.
   *
   * Failures are ignored on purpose: this is an optimisation, and a browser
   * that rejects the parameters should still get a working call.
   */
  applySendQuality(): void {
    const pc = this.pc;
    if (!pc) return;
    for (const sender of pc.getSenders()) {
      const track = sender.track;
      if (!track || track.kind !== 'video') continue;
      const kind: SendKind = track.contentHint === 'detail' ? 'screen' : 'camera';
      const params = sender.getParameters();
      // Before the first negotiation `encodings` can be empty; setting it then
      // throws, so seed one entry rather than skipping the cap entirely.
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      const want = sendEncoding(this.peerCount, kind, this.lowPower);
      params.encodings[0] = { ...params.encodings[0], ...want };
      void sender.setParameters(params).catch(() => {
        /* unsupported here; the call still works, just uncapped */
      });
    }
  }

  // Remove a previously added track (e.g. stop screen share) and let perfect
  // negotiation renegotiate. No-op if the track has no sender.
  removeTrack(track: MediaStreamTrack): void {
    const pc = this.requirePc();
    const sender = pc.getSenders().find((s) => s.track === track);
    if (sender) pc.removeTrack(sender);
  }

  /**
   * Opens an initial data channel so the joiner's first offer carries the SCTP
   * m-line. Per JSEP, only the first data channel negotiates; every later channel
   * (e.g. recording) opens in-band via DCEP without triggering renegotiation.
   * Idempotent — a second call returns the existing channel.
   */
  createControlChannel(): RTCDataChannel {
    if (this.controlChannel) return this.controlChannel;
    const pc = this.requirePc();
    return this.takeControlChannel(pc.createDataChannel('control', { ordered: true }));
  }

  /**
   * Both ends' `control` channel carries chat. This connection takes the one it
   * created and one it received, and sends on the first it took. A page says
   * hello once its channel is open, and a line is sent only to a page that has
   * said it.
   */
  private takeControlChannel(channel: RTCDataChannel): RTCDataChannel {
    this.controlChannel ??= channel;
    channel.addEventListener('message', (ev) => {
      const frame = readPeerChat((ev as MessageEvent).data);
      if (frame?.type === 'hello') this.farReadsChat = true;
      else if (frame?.type === 'chat') {
        const now = Date.now();
        const taken = lastTenSeconds(this.chatTakenAt, now);
        if (taken.length >= MAX_CHAT_TAKEN) return;
        this.chatTakenAt = [...taken, now];
        this.opts.onChat?.({ text: frame.text, private: frame.private });
      }
    });
    const hello = () => {
      try {
        channel.send(PEER_CHAT_HELLO);
      } catch {
        // The channel closed meanwhile; there is nobody to greet.
      }
    };
    if (channel.readyState === 'open') hello();
    else channel.addEventListener('open', hello);
    return channel;
  }

  /**
   * Send a chat line to the page at the other end, for everyone or for that
   * person alone. False when nothing was sent: the channel is not open, the far
   * page has not said hello, MAX_CHAT_SENT lines went out in the last ten
   * seconds, or the send failed. A line is never held back.
   */
  sendChat(text: string, isPrivate: boolean): boolean {
    const channel = this.controlChannel;
    if (!channel || channel.readyState !== 'open' || !this.farReadsChat) return false;
    const now = Date.now();
    const sent = lastTenSeconds(this.chatSentAt, now);
    if (sent.length >= MAX_CHAT_SENT) return false;
    try {
      channel.send(encodePeerChat(text, isPrivate));
      this.chatSentAt = [...sent, now];
      return true;
    } catch {
      return false;
    }
  }

  /**
   * `key`, when given, is suffixed onto the label as `recording#<key>`. Passing
   * the same key across a channel rebind (e.g. the guest's own recordingId) is
   * what lets the host route the rebuilt channel back to the same slot/file
   * instead of by the DO's fresh-per-socket peerId. Omitted, the label is
   * unchanged from before.
   */
  createRecordingChannel(key?: string): RTCDataChannel {
    const pc = this.requirePc();
    const label = key ? `${DATA_CHANNEL_RECORDING}#${key}` : DATA_CHANNEL_RECORDING;
    return pc.createDataChannel(label, { ordered: true });
  }

  /** Separate channel for the uncompressed WAV master (see chunk-sender). */
  createRecordingAudioChannel(key?: string): RTCDataChannel {
    const pc = this.requirePc();
    const label = key ? `${DATA_CHANNEL_RECORDING_AUDIO}#${key}` : DATA_CHANNEL_RECORDING_AUDIO;
    return pc.createDataChannel(label, { ordered: true });
  }

  /** One channel per leftover backup sent back to the host, keyed by the backup's file name. */
  createBackupChannel(name: string): RTCDataChannel {
    return this.requirePc().createDataChannel(`${DATA_CHANNEL_BACKUP}#${name}`, { ordered: true });
  }

  /**
   * One channel per screen-share stretch. A label can only be used once per
   * connection, so segments are suffixed; the host matches on the prefix. A key
   * after `#` names the share, so the host can tell that a rebuilt
   * connection's channel carries the same file.
   */
  createRecordingScreenChannel(key?: string): RTCDataChannel {
    const pc = this.requirePc();
    const label = `${DATA_CHANNEL_RECORDING_SCREEN}-${++this.screenChannelSeq}${key ? `#${key}` : ''}`;
    return pc.createDataChannel(label, { ordered: true });
  }

  /**
   * Signals arrive over WS and useRoom relays them with a bare `void
   * handleSignal(...)` call, so two inbound messages can land back-to-back
   * with no guarantee the first has finished. An offer that arrives while a
   * prior answer's setRemoteDescription() is still resolving would then be
   * evaluated against the STALE signalingState and get misread as a glare
   * collision — dropped forever, deadlocking negotiation. Chaining through
   * `signalTail` processes one signal fully before the next one starts.
   * `.catch(() => {})` keeps the chain alive after a rejection so one bad
   * signal doesn't wedge every signal after it; the promise returned to the
   * caller still reflects this message's own outcome.
   */
  handleSignal(msg: InboundSignal): Promise<void> {
    const result = this.signalTail.then(() => this.process(msg));
    this.signalTail = result.catch(() => {});
    return result;
  }

  private async process(msg: InboundSignal): Promise<void> {
    const pc = this.requirePc();
    if (msg.type === 'ice-candidate') {
      // addIceCandidate() throws until a remote description exists. This used to
      // swallow that and DISCARD the candidate permanently, which broke the call
      // outright: on glare the impolite peer ignores the other's offer, so it has
      // no remote description while the other peer's trickled candidates are
      // already arriving. Every one of them was thrown away, and by the time the
      // answer landed there was nothing left to pair with — ICE sat in
      // 'checking' forever with an empty candidate pair and no media.
      if (!this.hasRemoteDescription) {
        this.pendingCandidates.push(msg.candidate as RTCIceCandidateInit);
        return;
      }
      try {
        await pc.addIceCandidate(msg.candidate as RTCIceCandidateInit);
      } catch {
        // A candidate genuinely obsoleted by rollback is safe to drop.
      }
      return;
    }

    const description = { type: msg.type === 'webrtc-offer' ? 'offer' : 'answer', sdp: msg.sdp };
    const offerCollision =
      description.type === 'offer' &&
      (this.makingOffer || pc.signalingState !== 'stable');
    this.ignoreOffer = !this.opts.polite && offerCollision;
    if (this.ignoreOffer) return;

    // An answer is only legal while a local offer is outstanding. setLocalStream
    // adds one track per kind, which can fire onnegotiationneeded more than once
    // and put two offers on the wire; both get answered. Applying the second
    // answer throws "Failed to set remote answer sdp: Called in wrong state:
    // stable", and because useRoom relayed with `void handleSignal(...)` the
    // rejection was invisible while the connection stayed broken.
    if (description.type === 'answer' && pc.signalingState !== 'have-local-offer') return;

    await pc.setRemoteDescription(description as RTCSessionDescriptionInit);
    await this.flushPendingCandidates();
    if (description.type === 'offer') {
      // The offer may have brought a new video (someone joined, or started to
      // share a screen). Turned down here, the answer itself says so and the
      // other side never starts sending it.
      if (this.holdsIncomingVideo()) this.applyIncomingVideo();
      await pc.setLocalDescription();
      const sdp = pc.localDescription?.sdp ?? '';
      this.opts.sendSignal({ type: 'webrtc-answer', sdp, ...this.addr() });
      if (this.pendingLocalStream) {
        const stream = this.pendingLocalStream;
        this.pendingLocalStream = null;
        this.setLocalStream(stream);
      }
      if (this.pendingScreenStream) {
        const screen = this.pendingScreenStream;
        this.pendingScreenStream = null;
        for (const track of screen.getTracks()) {
          this.addTrack(track, screen);
        }
      }
    }
  }

  /** Address every outbound signal, or omit `to` in the two-person case. */
  private addr(): { to?: string } {
    return this.opts.remotePeerId ? { to: this.opts.remotePeerId } : {};
  }

  /** Apply everything that arrived before we had a remote description. */
  private async flushPendingCandidates(): Promise<void> {
    this.hasRemoteDescription = true;
    if (this.pendingCandidates.length === 0) return;
    const queued = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const c of queued) {
      try {
        await this.requirePc().addIceCandidate(c);
      } catch {
        // Individual stale candidates are fine to drop; the rest still apply.
      }
    }
  }

  close(): void {
    this.pc?.close();
    this.pc = null;
    this.pendingCandidates = [];
    this.hasRemoteDescription = false;
    this.pendingLocalStream = null;
    this.connectedListeners = [];
    this.controlChannel = null;
    this.tookReceivedControl = false;
    this.farReadsChat = false;
    this.chatSentAt = [];
    this.chatTakenAt = [];
  }

  private requirePc(): RTCPeerConnection {
    if (!this.pc) throw new Error('PeerConnection not started');
    return this.pc;
  }
}

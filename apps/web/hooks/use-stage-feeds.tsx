'use client';

import { useState, type ReactNode } from 'react';
import type { BrowserNote, Listening, Role } from '@openmeet/protocol';
import type { StageFeed } from '@/components/Stage';
import { PresenceBadge } from '@/components/PresenceBadge';
import { ReactionBadge } from '@/components/ReactionBadge';
import { LaneChip, StoppedChip } from '@/components/RecordingHealth';
import type { RemotePeer, RoomState } from '@/hooks/useRoom';
import type { TrackHealth } from '@/hooks/use-track-health';
import { BROWSER_NOTE_TEXT } from '@/lib/browser-guidance';
import { LISTENING_TAG } from '@/lib/listening';
import { joinedTitle } from '@/lib/name-tag';
import { OWN_REACTION, type ShownReactions } from '@/lib/reactions';
import { screenLabelOf, type RemoteScreen } from '@/lib/remote-screens';
import { isStagePeer } from '@/lib/stage-peers';

type Capabilities = Record<string, { mp4: boolean; wav: boolean; note?: BrowserNote; listening?: Listening }>;

/**
 * Why a remote participant won't be fully captured, or null if they will be.
 * Shown only to the host, next to that participant's name tag, BEFORE Record
 * is pressed, not at playback.
 */
function capabilityNote(cap: { mp4: boolean; wav: boolean; note?: BrowserNote; listening?: Listening } | undefined): string | null {
  if (!cap) return null;
  const parts: string[] = [];
  if (!cap.mp4) parts.push("won't be recorded (browser can't record MP4)");
  if (cap.note) parts.push(BROWSER_NOTE_TEXT[cap.note]);
  if (!cap.wav) parts.push('no WAV master');
  if (cap.listening) parts.push(LISTENING_TAG[cap.listening]);
  return parts.length > 0 ? parts.join('; ') : null;
}

function nameWithCapability(
  name: string,
  peerId: string | undefined,
  isHost: boolean,
  capabilities: Capabilities
): string {
  if (!isHost || !peerId) return name;
  const note = capabilityNote(capabilities[peerId]);
  return note ? `${name} — ${note}` : name;
}

export interface StageFeedsInput {
  role: Role | null;
  companion: boolean | undefined;
  isHost: boolean;
  peerFallback: string;
  localStream: MediaStream | null;
  localName: string;
  camOn: boolean;
  rearCameraEndsFace: boolean;
  currentFacingMode: string | undefined;
  mirror: boolean;
  handRaised: boolean;
  reactions: ShownReactions | undefined;
  remoteStream: MediaStream | null;
  remotePeers: RemotePeer[];
  links: RoomState['links'];
  /** Who dropped out of the running take: a tile each, with no stream. */
  dropped: readonly { peerId: string; name: string }[];
  peerName: string | null | undefined;
  peerPresence: { micOn: boolean; camOn: boolean; screenSharing: boolean } | null | undefined;
  capabilities: Capabilities;
  incomingVideoOff: boolean;
  remoteScreens: RemoteScreen[] | undefined;
  remoteScreenStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  presentingRearCamera: boolean;
  /** Given to the host while a take runs: every recorded person's tile then says how their recording does. */
  health?: TrackHealth | undefined;
}

export interface StageFeeds {
  local: StageFeed;
  remote: StageFeed | null;
  others: StageFeed[];
  /** On the first shared screen of somebody else: that it is recorded. */
  screenChip: ReactNode;
  otherScreens: { stream: MediaStream; label: string; muted: boolean; own: boolean; chip?: ReactNode }[];
  screenLabel: string;
  /** Whose the first shared screen is, as a sentence; undefined while nobody else shares. */
  sharingNote: string | undefined;
  stagePeers: RemotePeer[];
  raisedNames: string[];
  volumes: ReadonlyMap<string, number>;
  onVolume(peerId: string, volume: number): void;
  turnedDown: boolean;
}

export function useStageFeeds({
  role,
  companion,
  isHost,
  peerFallback,
  localStream,
  localName,
  camOn,
  rearCameraEndsFace,
  currentFacingMode,
  mirror,
  handRaised,
  reactions,
  remoteStream,
  remotePeers,
  links,
  dropped,
  peerName,
  peerPresence,
  capabilities,
  incomingVideoOff,
  remoteScreens,
  remoteScreenStream,
  localScreenStream,
  presentingRearCamera,
  health,
}: StageFeedsInput): StageFeeds {
  const marks = (
    p: { camOn: boolean; screenSharing: boolean; handRaised?: boolean | undefined } | null | undefined,
    reactionKey: string
  ) => {
    const r = reactions?.get(reactionKey);
    return (
      <>
        {p && <PresenceBadge camOn={p.camOn} screenSharing={p.screenSharing} handRaised={p.handRaised} />}
        {/* Keyed by the time it was taken, so a second one from the same person is a new element and shows again. */}
        {r && <ReactionBadge key={r.at} reaction={r.reaction} at={r.at} />}
      </>
    );
  };

  // Who is not recorded has no chip: that place on their tile says so.
  const reconnecting = (p: RemotePeer) => (links[p.peerId]?.lostAt ?? null) !== null;
  const chip = (p: RemotePeer) => health && !p.notRecorded && <LaneChip health={health} peerId={p.peerId} />;
  // Only for who is known to share it: a guess at the name is no ground to say that it is recorded.
  // A file's row stays `ok` when its bytes stop, so the connection is asked too.
  const screenChipOf = (shared: RemoteScreen | undefined) =>
    health && shared && links[shared.peerId]?.up !== false && <LaneChip screen health={health} peerId={shared.peerId} />;

  const local: StageFeed = {
    id: 'local',
    stream: localStream,
    name: localName ? `${localName} (you)` : 'You',
    isHost: role === 'host',
    ...(joinedTitle() ? { title: joinedTitle() } : {}),
    muted: true,
    camOff: !camOn || rearCameraEndsFace,
    // A self-view reads mirrored, as in the lobby, unless its owner chose not to; a rear camera shows the world.
    mirror: currentFacingMode !== 'environment' && mirror,
    // The mark the others see on this tile, so a raised hand is not forgotten,
    // and this person's own reaction, so they see that it went out.
    presence: marks({ camOn: true, screenSharing: false, handRaised }, OWN_REACTION),
    laneChip: health && <LaneChip health={health} />,
  };
  const stagePeers = remotePeers.filter(isStagePeer);
  // Who has a hand raised, in tile order. Only people with a tile: a mark
  // nobody can see is not read out either.
  const raisedNames = stagePeers.filter((p) => p.presence?.handRaised).map((p) => p.name || 'A guest');
  // Levels: how loud this tab plays each other person, 0 to 1 by peerId. The
  // value goes to that person's <video> elements only, so nobody else hears
  // it and no recorder, backup or call-audio copy reads it.
  const [volumes, setVolumes] = useState<Map<string, number>>(() => new Map());
  const volumeOf = (peerId: string | undefined) => volumes.get(peerId ?? '') ?? 1;
  // Said on the button, because the panel is usually hidden: a person turned
  // down and forgotten looks like a dead microphone.
  const turnedDown = stagePeers.some((p) => volumeOf(p.peerId) !== 1);
  const firstRemote = stagePeers[0];
  const firstRemotePresence = firstRemote?.presence ?? peerPresence ?? null;
  // With one other person the stage stays on this camera until theirs arrives.
  // With more, everyone listed has a tile, the first one too: their initial
  // until their own camera arrives. A tile that was there stays while the connection is rebuilt.
  const remote: StageFeed | null = firstRemote && (remoteStream || stagePeers.length > 1 || reconnecting(firstRemote))
    ? {
        id: firstRemote.peerId,
        stream: remoteStream,
        volume: volumeOf(firstRemote.peerId),
        name: nameWithCapability(firstRemote.name ?? peerName ?? peerFallback, firstRemote.peerId, isHost, capabilities),
        ...(firstRemote.title ? { title: firstRemote.title } : {}),
        muted: companion ? true : false,
        camOff: incomingVideoOff || firstRemote.audioOnly === true || (firstRemotePresence ? !firstRemotePresence.camOn : false),
        isHost: firstRemote.role === 'host',
        micOff: firstRemotePresence?.micOn === false,
        notRecorded: firstRemote.notRecorded,
        laneChip: chip(firstRemote),
        reconnecting: reconnecting(firstRemote),
        presence: marks(firstRemotePresence, firstRemote.peerId),
      }
    : null;

  const others = stagePeers.slice(1).map((r): StageFeed => {
    const presence = r.presence;
    return {
      id: r.peerId,
      stream: r.stream,
      volume: volumeOf(r.peerId),
      name: nameWithCapability(r.name ?? 'Guest', r.peerId, isHost, capabilities),
      ...(r.title ? { title: r.title } : {}),
      muted: companion ? true : false,
      camOff: incomingVideoOff || r.audioOnly === true || (presence ? !presence.camOn : !r.stream),
      isHost: r.role === 'host',
      micOff: presence?.micOn === false,
      notRecorded: r.notRecorded,
      laneChip: chip(r),
      reconnecting: reconnecting(r),
      presence: marks(presence, r.peerId),
    };
  });
  for (const { peerId, name } of dropped) {
    others.push({
      id: peerId,
      stream: null,
      name: name || 'Guest',
      muted: true,
      camOff: true,
      reconnecting: true,
      laneChip: <StoppedChip />,
    });
  }
  const otherScreens = [
    ...(remoteScreens ?? []).slice(1).map((r) => {
      const peer = remotePeers.find((p) => p.peerId === r.peerId);
      return { stream: r.stream, label: peer ? screenLabelOf(peer) : 'Shared screen', muted: !!companion, own: false, chip: screenChipOf(r) };
    }),
    ...(remoteScreenStream && localScreenStream
      ? [
          {
            stream: localScreenStream,
            label: presentingRearCamera ? 'Your rear camera' : 'What you’re presenting',
            muted: true,
            own: true,
          },
        ]
      : []),
  ];
  const sharer =
    remotePeers.find((r) => r.peerId === remoteScreens?.[0]?.peerId) ??
    remotePeers.find((r) => r.presence?.screenSharing) ??
    remotePeers.find((r) => r.companion);
  const screenLabel = !remoteScreenStream
    ? presentingRearCamera
      ? 'Your rear camera'
      : 'What you’re presenting'
    : sharer
      ? screenLabelOf(sharer)
      : `${peerName ?? remotePeers[0]?.name ?? (role === 'host' ? 'Guest' : 'Host')}’s screen`;
  const sharingNote = (() => {
    if (!remoteScreenStream) return undefined;
    const name = (sharer ? sharer.name : (peerName ?? remotePeers[0]?.name))?.trim();
    const nobody = (sharer ? sharer.role === 'host' : role !== 'host') ? 'The host' : 'A guest';
    // A Present-only device is not a person, and its name is not a first name and a last one.
    return sharer?.companion
      ? `${name || nobody} is sharing a screen`
      : `${name?.split(/\s+/)[0] || nobody} is sharing their screen`;
  })();

  return {
    local,
    remote,
    others,
    screenChip: screenChipOf(remoteScreens?.[0]),
    otherScreens,
    screenLabel,
    sharingNote,
    stagePeers,
    raisedNames,
    volumes,
    onVolume: (peerId, v) => setVolumes((m) => new Map(m).set(peerId, v)),
    turnedDown,
  };
}

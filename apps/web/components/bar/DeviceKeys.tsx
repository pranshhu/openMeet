'use client';

import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { Role } from '@openmeet/protocol';
import type { CallPhase, PresentSource, RemotePeer } from '@/hooks/useRoom';
import { canPopOut } from '@/hooks/use-pop-out';
import { ControlButton, KeyChevron, SPLIT_KEY, type ControlVariant } from '../ControlButton';
import { Icon } from '../Icon';
import { SpeakerRow } from '../SpeakerRow';
import { Menu } from '../ui/Menu';
import type { MenuState } from '../ControlBar';

export interface DeviceKeysProps {
  role: Role | null;
  companion: boolean | undefined;
  phase: CallPhase;
  onDeviceError: (message: string | null) => void;
  mic: {
    micOn: boolean;
    setMicOn: Dispatch<SetStateAction<boolean>>;
    onToggleMic: (on: boolean) => void;
    micArrowRef: RefObject<HTMLButtonElement | null>;
    menu: MenuState;
    devices: MediaDeviceInfo[];
    showFallbackNotice: boolean;
    audioInputs: MediaDeviceInfo[];
    currentMicId: string | undefined;
    handleSwitchMic: (deviceId: string) => Promise<void>;
  };
  camera: {
    camOn: boolean;
    setCamOn: Dispatch<SetStateAction<boolean>>;
    onToggleCam: (on: boolean) => void;
    noCamera: boolean;
    camArrowRef: RefObject<HTMLButtonElement | null>;
    menu: MenuState;
    incomingVideoOff: boolean;
    onSetIncomingVideoOff: ((off: boolean) => void) | undefined;
    sendLater: boolean;
    sendLaterOffered: boolean;
    onSetSendLater: ((on: boolean) => void) | undefined;
    phone: boolean;
    stagePeers: RemotePeer[];
    popped: MediaStream | null;
    setPopped: (stream: MediaStream | null) => void;
    offersCameraSettings: boolean;
    setCameraSettingsOpen: Dispatch<SetStateAction<boolean>>;
    showFallbackNotice: boolean;
    hasFacingMode: boolean;
    currentFacingMode: string | undefined;
    handleSwitchCamera: (deviceIdOrFacing: string) => Promise<void>;
    videoInputs: MediaDeviceInfo[];
    currentCamId: string | undefined;
  };
  present: {
    screenSharing: boolean;
    screenShareSupported: boolean;
    onToggleScreen: (source?: PresentSource) => void | Promise<string | null>;
    menu: MenuState;
  };
}

export function DeviceKeys({ role, companion, phase, onDeviceError: setDeviceError, mic, camera, present }: DeviceKeysProps) {
  const { micOn, setMicOn, onToggleMic, micArrowRef, devices, audioInputs, currentMicId, handleSwitchMic } = mic;
  const {
    camOn,
    setCamOn,
    onToggleCam,
    noCamera,
    camArrowRef,
    incomingVideoOff,
    onSetIncomingVideoOff,
    sendLater,
    sendLaterOffered,
    onSetSendLater,
    phone,
    stagePeers,
    popped,
    setPopped,
    offersCameraSettings,
    setCameraSettingsOpen,
    hasFacingMode,
    currentFacingMode,
    handleSwitchCamera,
    videoInputs,
    currentCamId,
  } = camera;
  const { screenSharing, screenShareSupported, onToggleScreen } = present;
  // The word on a key, which starts its name and its chevron's, and the fill both share.
  const micWord = micOn ? 'Mic' : 'Muted';
  const micFill: ControlVariant = !micOn ? 'off' : mic.menu.open ? 'open' : 'default';
  const camWord = camOn && !noCamera ? 'Camera' : 'Camera off';
  const camFill: ControlVariant = camWord === 'Camera off' ? 'off' : camera.menu.open ? 'open' : 'default';
  const shareWord = screenSharing ? 'Stop' : 'Share';
  const shareFill: ControlVariant = screenSharing ? 'active' : present.menu.open ? 'open' : 'default';
  return (
    <>
      {/* A producer joins with no camera or mic, so these would only
          show red and do nothing. */}
      {!companion && role !== 'producer' && (
        <>
          {/* Mic key + device picker */}
          <div data-picker-container className={SPLIT_KEY}>
            <ControlButton
              icon={micOn ? 'mic' : 'mic_off'}
              text={micWord}
              label={micOn ? 'Mic, turn off microphone' : 'Muted, turn on microphone'}
              shortcut="A"
              variant={micFill}
              onClick={() => {
                const next = !micOn;
                setMicOn(next);
                onToggleMic(next);
              }}
            />
            <KeyChevron
              ref={micArrowRef}
              label={`${micWord} options`}
              open={mic.menu.open}
              variant={micFill}
              onClick={mic.menu.toggle}
            />
            <Menu
              open={mic.menu.open}
              onClose={mic.menu.close}
              className="absolute bottom-full mb-2 left-0 z-30 min-w-64 max-w-[calc(100vw-2rem)] max-h-60 overflow-y-auto rounded-xl bg-[#202124] p-1.5 text-white shadow-2xl ring-1 ring-white/10"
            >
              <SpeakerRow devices={devices} />
              <div className="px-3 py-1.5 text-xs font-semibold text-white/70 uppercase tracking-wider">
                Microphone
              </div>
              {mic.showFallbackNotice ? (
                <div className="px-3 py-2 text-xs font-medium text-[#fdd663]">
                  Switch after this take
                </div>
              ) : audioInputs.length === 0 ? (
                <div className="px-3 py-2 text-xs text-white/70">No microphones found</div>
              ) : (
                audioInputs.map((d, i) => {
                  const isSelected = d.deviceId === currentMicId || (!currentMicId && i === 0);
                  return (
                    <button
                      key={d.deviceId || i}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      onClick={() => void handleSwitchMic(d.deviceId)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-sm text-white hover:bg-white/10"
                    >
                      <span className="truncate">{d.label || `Microphone ${i + 1}`}</span>
                      {isSelected && <Icon name="check" size={16} className="text-[#8ab4f8] shrink-0" />}
                    </button>
                  );
                })
              )}
            </Menu>
          </div>

          {/* Camera key + device picker */}
          <div data-picker-container className={SPLIT_KEY}>
            <ControlButton
              icon={camWord === 'Camera' ? 'videocam' : 'videocam_off'}
              text={camWord}
              label={
                noCamera
                  ? 'Camera off, no camera in this call'
                  : camOn
                    ? 'Camera, turn off camera'
                    : 'Camera off, turn on camera'
              }
              shortcut="V"
              variant={camFill}
              disabled={noCamera}
              onClick={() => {
                const next = !camOn;
                setCamOn(next);
                onToggleCam(next);
              }}
            />
            <KeyChevron
              ref={camArrowRef}
              label={`${camWord} options`}
              open={camera.menu.open}
              variant={camFill}
              onClick={camera.menu.toggle}
            />
            <Menu
              open={camera.menu.open}
              onClose={camera.menu.close}
              className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 z-30 min-w-64 max-w-[calc(100vw-2rem)] max-h-60 overflow-y-auto rounded-xl bg-[#202124] p-1.5 text-white shadow-2xl ring-1 ring-white/10"
            >
              {onSetIncomingVideoOff && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={incomingVideoOff}
                  onClick={() => {
                    camera.menu.close();
                    onSetIncomingVideoOff(!incomingVideoOff);
                  }}
                  className="mb-1 flex w-full items-center justify-between gap-2 rounded-lg border-b border-white/10 px-3 py-2.5 text-left text-sm text-white hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8]"
                >
                  <span>Stop incoming video</span>
                  {incomingVideoOff && <Icon name="check" size={16} className="shrink-0 text-[#8ab4f8]" />}
                </button>
              )}
              {onSetSendLater && sendLaterOffered && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={sendLater}
                  // A take that was deferred cannot be streamed again, and the
                  // choice is not changed while a take is being saved.
                  disabled={phase === 'finalizing' || (sendLater && phase === 'recording')}
                  onClick={() => {
                    camera.menu.close();
                    onSetSendLater(!sendLater);
                  }}
                  className="mb-1 flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border-b border-white/10 px-3 py-2.5 text-left text-sm text-white hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span>Send my recording later</span>
                  {sendLater && <Icon name="check" size={16} className="shrink-0 text-[#8ab4f8]" />}
                </button>
              )}
              {!phone && !incomingVideoOff && canPopOut() &&
                stagePeers.map((p) =>
                  p.stream ? (
                    <button
                      key={p.peerId}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={popped === p.stream}
                      onClick={() => {
                        camera.menu.close();
                        setDeviceError(null);
                        setPopped(popped === p.stream ? null : p.stream);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-sm text-white hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8]"
                    >
                      <span className="max-w-48 truncate">{`Pop out ${p.name || 'Guest'}`}</span>
                      {popped === p.stream && <Icon name="check" size={16} className="shrink-0 text-[#8ab4f8]" />}
                    </button>
                  ) : null
                )}
              {offersCameraSettings && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    camera.menu.close();
                    setCameraSettingsOpen(true);
                  }}
                  className="mb-1 flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border-b border-white/10 px-3 py-2.5 text-left text-sm text-white hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8]"
                >
                  <span>Camera settings</span>
                </button>
              )}
              <div className="px-3 py-1.5 text-xs font-semibold text-white/70 uppercase tracking-wider">
                Camera
              </div>
              {noCamera ? (
                <div className="px-3 py-2 text-xs text-white/70">
                  You joined without a camera. To use one, leave and join again.
                </div>
              ) : camera.showFallbackNotice ? (
                <div className="px-3 py-2 text-xs font-medium text-[#fdd663]">
                  Switch after this take
                </div>
              ) : (
                <>
                  {hasFacingMode && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const nextFacing = currentFacingMode === 'user' ? 'environment' : 'user';
                        void handleSwitchCamera(nextFacing);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-[#8ab4f8] hover:bg-white/10 border-b border-white/10 mb-1"
                    >
                      <span>Flip camera</span>
                    </button>
                  )}
                  {videoInputs.length === 0 ? (
                    <div className="px-3 py-2 text-xs text-white/70">No cameras found</div>
                  ) : (
                    videoInputs.map((d, i) => {
                      const isSelected = d.deviceId === currentCamId || (!currentCamId && i === 0);
                      return (
                        <button
                          key={d.deviceId || i}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          onClick={() => void handleSwitchCamera(d.deviceId)}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-sm text-white hover:bg-white/10"
                        >
                          <span className="truncate">{d.label || `Camera ${i + 1}`}</span>
                          {isSelected && <Icon name="check" size={16} className="text-[#8ab4f8] shrink-0" />}
                        </button>
                      );
                    })
                  )}
                </>
              )}
            </Menu>
          </div>
        </>
      )}
      {/* Share key:
          With getDisplayMedia the key shares the screen in one click and the
          chevron beside it opens the menu.
          Without it (phones) the key itself opens the menu, which offers
          "Rear camera" as well.
          Where neither is possible, disabled with explanation. */}
      {(() => {
        const canPresentFile =
          typeof window !== 'undefined' &&
          typeof HTMLCanvasElement !== 'undefined' &&
          typeof MediaStream !== 'undefined';
        const fileArrow = screenShareSupported && canPresentFile;
        return (
          <div data-picker-container className={fileArrow ? SPLIT_KEY : 'relative inline-flex items-center'}>
            <ControlButton
              icon={screenSharing ? 'stop_screen_share' : 'present'}
              text={shareWord}
              label={
                screenSharing
                  ? 'Stop, stop sharing'
                  : screenShareSupported
                    ? 'Share, present your screen'
                    : canPresentFile
                      ? 'Share, present a photo, video or your rear camera'
                      : 'Screen sharing isn’t available in this browser — most mobile browsers can’t share a screen. Use a desktop browser.'
              }
              variant={shareFill}
              popup={!screenSharing && !screenShareSupported && canPresentFile ? { open: present.menu.open } : undefined}
              disabled={!screenSharing && !screenShareSupported && !canPresentFile}
              onClick={() => {
                if (screenSharing || screenShareSupported) {
                  present.menu.close();
                  onToggleScreen();
                } else if (canPresentFile) {
                  present.menu.toggle();
                }
              }}
            />
            {fileArrow && (
              <KeyChevron
                label={`${shareWord} options`}
                open={present.menu.open}
                variant={shareFill}
                disabled={screenSharing}
                onClick={present.menu.toggle}
              />
            )}
            <Menu
              open={!screenSharing && canPresentFile && present.menu.open}
              onClose={present.menu.close}
              label="Present options"
              className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 z-30 min-w-48 overflow-hidden rounded-xl bg-[#202124] p-1.5 text-white shadow-2xl ring-1 ring-white/10"
            >
              <label
                role="menuitem"
                className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-white hover:bg-white/10 focus-within:ring-2 focus-within:ring-[#8ab4f8]"
              >
                <span>A photo or video</span>
                <input
                  type="file"
                  accept="image/*,video/*"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    present.menu.close();
                    onToggleScreen(file);
                  }}
                />
              </label>
              <label
                role="menuitem"
                className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-white hover:bg-white/10 focus-within:ring-2 focus-within:ring-[#8ab4f8]"
              >
                <span>Slides (PDF or pictures)</span>
                <input
                  type="file"
                  accept="image/*,application/pdf,.pdf"
                  multiple
                  className="sr-only"
                  onChange={(e) => {
                    const files = e.target.files;
                    if (!files || files.length === 0) return;
                    present.menu.close();
                    setDeviceError(null);
                    void Promise.resolve(onToggleScreen(Array.from(files))).then((reason) => {
                      if (typeof reason === 'string') setDeviceError(reason);
                    });
                  }}
                />
              </label>
              {!screenShareSupported && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    present.menu.close();
                    onToggleScreen('rear-camera');
                  }}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-white hover:bg-white/10"
                >
                  <span>Rear camera</span>
                </button>
              )}
            </Menu>
          </div>
        );
      })()}
    </>
  );
}

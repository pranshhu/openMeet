'use client';

import { useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { Role } from '@openmeet/protocol';
import type { CallPhase, PresentSource, RemotePeer } from '@/hooks/useRoom';
import { canPopOut } from '@/hooks/use-pop-out';
import { ControlButton, KeyChevron, SPLIT_KEY, type ControlVariant } from '../ControlButton';
import { SpeakerRow } from '../SpeakerRow';
import { Menu } from '../ui/Menu';
import type { MenuState } from '../ControlBar';
import { MENU_GROUP, MENU_NOTE, MENU_PANEL, MenuRow, MenuSection } from './MenuRow';

export interface MicTestSlot {
  /** Somebody's mic is, or is about to be, recorded. */
  blocked: boolean;
  onOpen(): void;
}

export interface MirrorSlot {
  on: boolean;
  onChange(on: boolean): void;
}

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
    test: MicTestSlot;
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
    /** Whether your own tile is drawn mirrored. */
    mirror: MirrorSlot;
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
    mirror,
  } = camera;
  const { screenSharing, screenShareSupported, onToggleScreen } = present;
  const slidesInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  // Focus goes to the Share key, not to its chevron: sharing disables the chevron, and a button that is disabled
  // while it has focus drops the keyboard's place.
  const leaveShareMenu = (from: Element) => {
    from.closest('[data-picker-container]')?.querySelector('button')?.focus();
    present.menu.close();
  };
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
              label="Microphone and speaker"
              className={`${MENU_PANEL} left-0 w-80`}
            >
              <MenuSection title="Microphone">
                {mic.showFallbackNotice ? (
                  <div className={`${MENU_NOTE} text-warn`}>Switch after this take</div>
                ) : audioInputs.length === 0 ? (
                  <div className={`${MENU_NOTE} text-fg-2`}>No microphones found</div>
                ) : (
                  audioInputs.map((d, i) => (
                    <MenuRow
                      key={d.deviceId || i}
                      role="menuitemradio"
                      checked={d.deviceId === currentMicId || (!currentMicId && i === 0)}
                      onClick={() => void handleSwitchMic(d.deviceId)}
                    >
                      {d.label || `Microphone ${i + 1}`}
                    </MenuRow>
                  ))
                )}
              </MenuSection>
              <SpeakerRow devices={devices} />
              <div className={MENU_GROUP}>
                <MenuRow
                  icon="mic"
                  unavailable={mic.test.blocked ? 'Available between takes' : undefined}
                  onClick={() => {
                    mic.menu.close();
                    mic.test.onOpen();
                  }}
                >
                  Test your mic
                </MenuRow>
              </div>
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
              label="Camera"
              className={`${MENU_PANEL} w-70 left-1/2 -translate-x-1/2`}
            >
              {onSetIncomingVideoOff && (
                <MenuRow
                  role="menuitemcheckbox"
                  checked={incomingVideoOff}
                  onClick={() => {
                    camera.menu.close();
                    onSetIncomingVideoOff(!incomingVideoOff);
                  }}
                >
                  Stop incoming video
                </MenuRow>
              )}
              {onSetSendLater && sendLaterOffered && (
                <MenuRow
                  role="menuitemcheckbox"
                  checked={sendLater}
                  // A take that was deferred cannot be streamed again, and the
                  // choice is not changed while a take is being saved.
                  disabled={phase === 'finalizing' || (sendLater && phase === 'recording')}
                  onClick={() => {
                    camera.menu.close();
                    onSetSendLater(!sendLater);
                  }}
                >
                  Send my recording later
                </MenuRow>
              )}
              {!phone && !incomingVideoOff && canPopOut() &&
                stagePeers.map((p) =>
                  p.stream ? (
                    <MenuRow
                      key={p.peerId}
                      role="menuitemcheckbox"
                      checked={popped === p.stream}
                      onClick={() => {
                        camera.menu.close();
                        setDeviceError(null);
                        setPopped(popped === p.stream ? null : p.stream);
                      }}
                    >
                      {`Pop out ${p.name || 'Guest'}`}
                    </MenuRow>
                  ) : null
                )}
              <MenuSection title="Camera">
                {noCamera ? (
                  <div className={`${MENU_NOTE} text-fg-2`}>You joined without a camera. To use one, leave and join again.</div>
                ) : camera.showFallbackNotice ? (
                  <div className={`${MENU_NOTE} text-warn`}>Switch after this take</div>
                ) : (
                  <>
                    {hasFacingMode && (
                      <MenuRow
                        icon="refresh"
                        onClick={() => void handleSwitchCamera(currentFacingMode === 'user' ? 'environment' : 'user')}
                      >
                        Flip camera
                      </MenuRow>
                    )}
                    {videoInputs.length === 0 ? (
                      <div className={`${MENU_NOTE} text-fg-2`}>No cameras found</div>
                    ) : (
                      videoInputs.map((d, i) => (
                        <MenuRow
                          key={d.deviceId || i}
                          role="menuitemradio"
                          checked={d.deviceId === currentCamId || (!currentCamId && i === 0)}
                          onClick={() => void handleSwitchCamera(d.deviceId)}
                        >
                          {d.label || `Camera ${i + 1}`}
                        </MenuRow>
                      ))
                    )}
                  </>
                )}
              </MenuSection>
              {!noCamera && (
                <div className={MENU_GROUP}>
                  {offersCameraSettings && (
                    <MenuRow
                      icon="tune"
                      onClick={() => {
                        camera.menu.close();
                        setCameraSettingsOpen(true);
                      }}
                    >
                      Camera settings…
                    </MenuRow>
                  )}
                  <MenuRow
                    role="menuitemcheckbox"
                    checked={mirror.on}
                    icon="flip"
                    onClick={() => mirror.onChange(!mirror.on)}
                    // Drawn, not a Switch: a switch is not allowed inside a menu. The knob is a border, so forced
                    // colours keep it.
                    end={
                      <span
                        aria-hidden="true"
                        className={`relative h-6 w-11 shrink-0 rounded-full border-2 ${mirror.on ? 'border-fg bg-fg' : 'border-edge bg-hover'}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`absolute top-0.5 rounded-full border-8 ${mirror.on ? 'left-5.5 border-bg' : 'left-0.5 border-fg-2'}`}
                        />
                      </span>
                    }
                  >
                    Mirror my picture
                  </MenuRow>
                </div>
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
          <div
            data-picker-container
            // On a phone the menu is centred on the bar: centred on this key it would leave a 360 px screen.
            className={`${fileArrow ? SPLIT_KEY : 'relative inline-flex items-center'} max-sm:static`}
          >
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
              className={`${MENU_PANEL} w-70 left-1/2 -translate-x-1/2`}
            >
              {screenShareSupported && (
                <MenuRow
                  icon="screen_share"
                  onClick={(row) => {
                    leaveShareMenu(row);
                    onToggleScreen();
                  }}
                >
                  Share your screen
                </MenuRow>
              )}
              <MenuRow icon="slideshow" onClick={() => slidesInput.current?.click()}>
                Present slides (PDF or pictures)
              </MenuRow>
              <MenuRow icon="add_photo_alternate" onClick={() => photoInput.current?.click()}>
                A photo or video
              </MenuRow>
              {!screenShareSupported && (
                <MenuRow
                  icon="videocam"
                  onClick={(row) => {
                    leaveShareMenu(row);
                    onToggleScreen('rear-camera');
                  }}
                >
                  Rear camera
                </MenuRow>
              )}
              <input
                ref={slidesInput}
                hidden
                type="file"
                accept="image/*,application/pdf,.pdf"
                multiple
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length === 0) return;
                  leaveShareMenu(e.target);
                  setDeviceError(null);
                  void Promise.resolve(onToggleScreen(files)).then((reason) => {
                    if (typeof reason === 'string') setDeviceError(reason);
                  });
                }}
              />
              <input
                ref={photoInput}
                hidden
                type="file"
                accept="image/*,video/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  leaveShareMenu(e.target);
                  onToggleScreen(file);
                }}
              />
            </Menu>
          </div>
        );
      })()}
    </>
  );
}

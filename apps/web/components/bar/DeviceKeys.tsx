'use client';

import { useRef, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import type { Role } from '@openmeet/protocol';
import type { PresentSource } from '@/hooks/useRoom';
import { WRONG_CHOICE } from '@/lib/slides';
import { SWITCH_AFTER_TAKE } from '@/lib/switchable-media';
import { ControlButton, KeyChevron, SPLIT_KEY, type ControlVariant } from '../ControlButton';
import { SpeakerRow } from '../SpeakerRow';
import { Menu } from '../ui/Menu';
import { MenuSheet } from '../ui/Sheet';
import type { MenuState } from '../ControlBar';
import { DrawnSwitch, MENU_GROUP, MENU_NOTE, MENU_PANEL, MenuRow, MenuSection } from './MenuRow';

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
  onDeviceError: (error: { title: string; text: string } | null) => void;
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
  /** The bar has a guest's five keys: no arrow for the microphone and no Share key. More has both, and a producer's Share. */
  five?: boolean | undefined;
}

/** The ways to share, in the Share menu and in the More menu of a five-key bar. `onDone` closes that menu and gives the focus back. */
export function PresentRows({
  present: { screenShareSupported, onToggleScreen },
  onDeviceError: setDeviceError,
  onDone,
}: {
  present: DeviceKeysProps['present'];
  onDeviceError: DeviceKeysProps['onDeviceError'];
  onDone: () => void;
}): ReactNode {
  const slidesInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  return (
    <>
      {screenShareSupported && (
        <MenuRow
          icon="screen_share"
          onClick={() => {
            onDone();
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
          onClick={() => {
            onDone();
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
          onDone();
          setDeviceError(null);
          void Promise.resolve(onToggleScreen(files)).then((reason) => {
            if (typeof reason === 'string') {
              setDeviceError({ title: reason === WRONG_CHOICE ? 'Can’t present this' : 'Can’t present this PDF', text: reason });
            }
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
          onDone();
          onToggleScreen(file);
        }}
      />
    </>
  );
}

export function DeviceKeys({ role, companion, onDeviceError: setDeviceError, mic, camera, present, five }: DeviceKeysProps) {
  const { micOn, setMicOn, onToggleMic, micArrowRef, devices, audioInputs, currentMicId, handleSwitchMic } = mic;
  const {
    camOn,
    setCamOn,
    onToggleCam,
    noCamera,
    camArrowRef,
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
  const shareBox = useRef<HTMLDivElement>(null);
  // To the key, not its chevron: sharing disables the chevron, and a focused button that is disabled drops the keyboard's place.
  const leaveShareMenu = () => {
    shareBox.current?.querySelector('button')?.focus();
    present.menu.close();
  };
  const micWord = micOn ? 'Mic' : 'Muted';
  const micFill: ControlVariant = !micOn ? 'off' : mic.menu.open ? 'open' : 'default';
  const camWord = camOn && !noCamera ? 'Camera' : 'Camera off';
  const camFill: ControlVariant = camWord === 'Camera off' ? 'off' : camera.menu.open ? 'open' : 'default';
  const shareWord = screenSharing ? 'Stop' : 'Share';
  const shareFill: ControlVariant = screenSharing ? 'active' : present.menu.open ? 'open' : 'default';
  const micRows = (
    <>
      <MenuSection title="Microphone">
        {mic.showFallbackNotice ? (
          <div className={`${MENU_NOTE} text-warn`}>{SWITCH_AFTER_TAKE}</div>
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
    </>
  );
  // The cameras by name, or why there is none to pick.
  const cameraRows = noCamera ? (
    <MenuRow unavailable="You joined without a camera. To use one, leave and join again." onClick={() => {}}>
      No camera in this call
    </MenuRow>
  ) : camera.showFallbackNotice ? (
    <div className={`${MENU_NOTE} text-warn`}>{SWITCH_AFTER_TAKE}</div>
  ) : videoInputs.length === 0 ? (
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
  );
  const settingsRow = offersCameraSettings && (
    <MenuRow
      icon="tune"
      onClick={() => {
        camera.menu.close();
        setCameraSettingsOpen(true);
      }}
    >
      Camera settings…
    </MenuRow>
  );
  const mirrorRow = (
    <MenuRow
      role="menuitemcheckbox"
      checked={mirror.on}
      icon="flip"
      onClick={() => mirror.onChange(!mirror.on)}
      trailing={<DrawnSwitch on={mirror.on} />}
    >
      Mirror my picture
    </MenuRow>
  );
  return (
    <>
      {/* A producer joins with no camera or mic, so these would do nothing. */}
      {!companion && role !== 'producer' && (
        <>
          <div data-picker-container className={five ? 'contents' : SPLIT_KEY}>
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
            {!five && (
              <KeyChevron
                ref={micArrowRef}
                label={`${micWord} options`}
                open={mic.menu.open}
                variant={micFill}
                onClick={mic.menu.toggle}
              />
            )}
            {five ? (
              <MenuSheet open={mic.menu.open} onClose={mic.menu.close} title="Microphone and speaker">
                {micRows}
              </MenuSheet>
            ) : (
              <Menu
                open={mic.menu.open}
                onClose={mic.menu.close}
                label="Microphone and speaker"
                className={`${MENU_PANEL} left-0 w-80`}
              >
                {micRows}
              </Menu>
            )}
          </div>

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
            {five ? (
              <MenuSheet open={camera.menu.open} onClose={camera.menu.close} title="Camera">
                {hasFacingMode && !noCamera && !camera.showFallbackNotice ? (
                  <>
                    {([['user', 'Front camera'], ['environment', 'Back camera']] as const).map(([facing, name]) => (
                      <MenuRow
                        key={facing}
                        role="menuitemradio"
                        checked={currentFacingMode === facing}
                        onClick={() => void handleSwitchCamera(facing)}
                      >
                        {name}
                      </MenuRow>
                    ))}
                    {videoInputs.length > 2 && <MenuSection title="All cameras">{cameraRows}</MenuSection>}
                  </>
                ) : (
                  cameraRows
                )}
                {!noCamera && (
                  <div className={MENU_GROUP}>
                    {mirrorRow}
                    {settingsRow}
                  </div>
                )}
              </MenuSheet>
            ) : (
              <Menu
                open={camera.menu.open}
                onClose={camera.menu.close}
                label="Camera"
                className={`${MENU_PANEL} w-70 left-1/2 -translate-x-1/2`}
              >
                <MenuSection title="Camera">
                  {hasFacingMode && !noCamera && !camera.showFallbackNotice && (
                    <MenuRow
                      icon="refresh"
                      onClick={() => void handleSwitchCamera(currentFacingMode === 'user' ? 'environment' : 'user')}
                    >
                      Flip camera
                    </MenuRow>
                  )}
                  {cameraRows}
                </MenuSection>
                {!noCamera && (
                  <div className={MENU_GROUP}>
                    {settingsRow}
                    {mirrorRow}
                  </div>
                )}
              </Menu>
            )}
          </div>
        </>
      )}
      {!five && role !== 'producer' && (() => {
        const canPresentFile =
          typeof window !== 'undefined' &&
          typeof HTMLCanvasElement !== 'undefined' &&
          typeof MediaStream !== 'undefined';
        const fileArrow = screenShareSupported && canPresentFile;
        return (
          <div
            ref={shareBox}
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
              <PresentRows present={present} onDeviceError={setDeviceError} onDone={leaveShareMenu} />
            </Menu>
          </div>
        );
      })()}
    </>
  );
}

import { describe, it, expect, vi, afterEach } from 'vitest';
import { recordCapability } from '@/components/RoomView';
import {
  guestGuidance,
  hostTagNote,
  detectBrowserDevice,
  type GuestGuidance,
} from '@/lib/browser-guidance';
import { computeRecordingCapability } from '@/hooks/useRoom';

describe('host-block copy for Brave', () => {
  afterEach(() => {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    delete (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  });

  it('names only browsers that can save to a folder as they come, so not Brave', () => {
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = { isTypeSupported: () => true };
    delete (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker;

    const res = recordCapability('host');
    expect(res.canRecord).toBe(false);
    expect(res.blocked).toBe(true);
    expect(res.reason).toBe('To record, start a new room in Chrome, Edge or Arc on a computer.');
  });
});

describe('detectBrowserDevice and guestGuidance', () => {
  const SAFARI_MACOS_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
  const IPHONE_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
  const IPAD_UA =
    'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
  const ANDROID_UA =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36';
  const MOBILE_UA = 'Mozilla/5.0 (X11; Mobile; rv:124.0) Gecko/20100101 Firefox/124.0';
  const FIREFOX_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:124.0) Gecko/20100101 Firefox/124.0';
  const CHROME_MACOS_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

  const CANT_RECORD: GuestGuidance = {
    title: 'This browser can’t record you',
    text: 'You can still join the call. To be recorded, open the link in Chrome or Edge on a computer.',
    copyLink: true,
  };
  const SAFARI: GuestGuidance = {
    title: 'This browser can’t record studio audio',
    text: 'Your video and compressed sound are still recorded. For the best recording, open the link in Chrome or Edge.',
    copyLink: true,
  };
  const PHONE: GuestGuidance = {
    title: 'Keep this tab open and in front while recording',
    text: 'Phones can stop recording in the background.',
    copyLink: false,
  };

  it.each<[string, boolean, string, number | undefined, GuestGuidance | null]>([
    ['desktop Chromium (can record)', true, CHROME_MACOS_UA, undefined, null],
    ['desktop Chromium (cannot record)', false, CHROME_MACOS_UA, undefined, CANT_RECORD],
    ['desktop Safari (can record)', true, SAFARI_MACOS_UA, undefined, SAFARI],
    ['desktop Safari (cannot record)', false, SAFARI_MACOS_UA, undefined, CANT_RECORD],
    ['iPhone (can record)', true, IPHONE_UA, undefined, PHONE],
    ['iPhone (cannot record)', false, IPHONE_UA, undefined, CANT_RECORD],
    ['iPad (can record)', true, IPAD_UA, undefined, PHONE],
    ['iPad with MacIntel touch points (can record)', true, SAFARI_MACOS_UA, 5, PHONE],
    ['Android (can record)', true, ANDROID_UA, undefined, PHONE],
    ['other mobile (can record)', true, MOBILE_UA, undefined, PHONE],
    ['desktop Firefox (cannot record)', false, FIREFOX_UA, undefined, CANT_RECORD],
    ['desktop Firefox (can record)', true, FIREFOX_UA, undefined, null],
  ])('%s', (_label, canRecord, ua, touchPoints, expected) => {
    expect(guestGuidance(canRecord, ua, touchPoints)).toEqual(expected);
  });

  it('classifies browsers and devices', () => {
    expect(detectBrowserDevice(SAFARI_MACOS_UA)).toMatchObject({ isSafari: true, isMobile: false });
    expect(detectBrowserDevice(IPHONE_UA)).toMatchObject({ isIOS: true, isMobile: true });
    expect(detectBrowserDevice(IPAD_UA)).toMatchObject({ isIOS: true, isMobile: true });
    expect(detectBrowserDevice(SAFARI_MACOS_UA, 5).isIOS).toBe(true);
    expect(detectBrowserDevice(FIREFOX_UA).isFirefox).toBe(true);
    expect(detectBrowserDevice(ANDROID_UA).isAndroid).toBe(true);
    expect(detectBrowserDevice(CHROME_MACOS_UA)).toMatchObject({ isChromium: true, isMobile: false });
  });
});

describe('hostTagNote', () => {
  it('returns short note for Safari guest', () => {
    expect(hostTagNote('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15')).toBe('safari');
  });

  it('returns short note for iPhone/iPad guest', () => {
    expect(hostTagNote('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1')).toBe('ios');
  });

  it('returns short note for Android guest', () => {
    expect(hostTagNote('Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/123.0 Safari/537.36')).toBe('android');
  });

  it('returns null for desktop Chromium guest', () => {
    expect(hostTagNote('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/123.0 Safari/537.36')).toBeNull();
  });
});

describe('computeRecordingCapability with note', () => {
  afterEach(() => {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
  });

  it('includes note for Safari guest', () => {
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = { isTypeSupported: () => true };
    const safariUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15';
    const cap = computeRecordingCapability(safariUa);
    expect(cap).toEqual({
      mp4: true,
      wav: false,
      note: 'safari',
    });
  });

  it('includes note for iPhone guest', () => {
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = { isTypeSupported: () => true };
    const iphoneUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';
    const cap = computeRecordingCapability(iphoneUa);
    expect(cap).toEqual({
      mp4: true,
      wav: false,
      note: 'ios',
    });
  });
});

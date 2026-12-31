import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Lobby } from '@/components/Lobby';
import { chooseTitle, titleField } from '@/lib/name-tag';
import type { TakeJournal } from '@/lib/take-journal';
import { axe } from './helpers/axe';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const ANDROID_PHONE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36';
const ANDROID_TABLET_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-X910) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';
const IPAD_DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const ANDROID_DESKTOP_MODE_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

const EARLY_LINE =
  'Open this link early to test. You join the call only when you press Join now.';
const GUEST_CAN_RECORD =
  'The host may record this call. Your camera, mic, chat and any screen you share are saved on the host’s computer, not on a server. When it can, this browser also keeps a safety copy, which you can delete. You’ll see a red REC badge while recording.';
const GUEST_CANT_RECORD =
  'The host may record this call. This browser can’t record, so your camera, mic and any screen you share are not saved. Your chat is saved on the host’s computer, not on a server. You’ll see a red REC badge while recording.';

const DEVICES = [
  { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
  { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
];

function fakeStream(video = true): MediaStream {
  const tracks = [
    { kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ sampleRate: 48000 }) },
    ...(video
      ? [
          {
            kind: 'video',
            enabled: true,
            stop: vi.fn(),
            getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
            getCapabilities: () => ({ width: { max: 1280 }, height: { max: 720 } }),
          },
        ]
      : []),
  ];
  return Object.assign(new EventTarget(), {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  }) as unknown as MediaStream;
}

function stubBrowser({
  userAgent,
  maxTouchPoints = 0,
  canRecord = true,
  displayMedia = false,
  devices = [],
  lowStorage = false,
  getUserMedia = vi.fn().mockImplementation((constraints?: MediaStreamConstraints) =>
    Promise.resolve(fakeStream(constraints?.video !== false))
  ),
}: {
  userAgent: string;
  maxTouchPoints?: number;
  canRecord?: boolean;
  displayMedia?: boolean;
  devices?: { kind: string; deviceId: string; label: string }[];
  lowStorage?: boolean;
  getUserMedia?: ReturnType<typeof vi.fn>;
}) {
  class FakeMediaStream {
    tracks: unknown[];
    constructor(tracks: unknown[] = []) {
      this.tracks = tracks;
    }
    getTracks() {
      return this.tracks;
    }
    getAudioTracks() {
      return (this.tracks as { kind: string }[]).filter((t) => t.kind === 'audio');
    }
    getVideoTracks() {
      return (this.tracks as { kind: string }[]).filter((t) => t.kind === 'video');
    }
  }
  vi.stubGlobal('MediaStream', FakeMediaStream);
  vi.stubGlobal('navigator', {
    userAgent,
    maxTouchPoints,
    ...(lowStorage
      ? { storage: { estimate: vi.fn().mockResolvedValue({ quota: 100_000_000, usage: 99_000_000 }) } }
      : {}),
    mediaDevices: {
      getUserMedia,
      enumerateDevices: vi.fn().mockResolvedValue(devices),
      ...(displayMedia ? { getDisplayMedia: vi.fn() } : {}),
    },
  });
  if (canRecord) {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
  }
  return getUserMedia;
}

function expectOrder(...elements: Element[]) {
  for (let i = 0; i < elements.length - 1; i++) {
    expect(
      elements[i]!.compareDocumentPosition(elements[i + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      `expected "${elements[i]!.textContent?.slice(0, 40)}" before "${elements[i + 1]!.textContent?.slice(0, 40)}"`
    ).toBeTruthy();
  }
}

function openRow(title: string) {
  const summary = screen.getByText(title).closest('summary')!;
  const details = summary.closest('details')!;
  if (!details.open) fireEvent.click(summary);
  return details;
}

describe('GuestLobby on a phone', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn().mockImplementation((file: File) => `blob:http://localhost/${file.name}`);
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    chooseTitle('');
  });

  it('orders the iPhone guest lobby with Join now first and consent once right after it, and links the title field with form="join"', async () => {
    stubBrowser({ userAgent: IPHONE_UA, maxTouchPoints: 5, canRecord: true, displayMedia: false });
    const onJoin = vi.fn();
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);

    const joinButton = await screen.findByRole('button', { name: 'Join now' });
    await screen.findByRole('button', { name: /turn off microphone/i });
    const nameInput = screen.getByLabelText('Your name') as HTMLInputElement;
    const titleInput = screen.getByLabelText('Your title, optional') as HTMLInputElement;
    const earlyLine = screen.getByText(EARLY_LINE);
    const consentAll = screen.getAllByText(/The host may record this call\./);
    expect(consentAll).toHaveLength(1);
    const consent = consentAll[0]!;
    expect(consent).toHaveTextContent(GUEST_CAN_RECORD);
    expect(consent).toHaveTextContent('any screen you share');
    const hiddenSample = screen.getByText('00:12:31').closest('[aria-hidden="true"]')!;
    expect(hiddenSample).toHaveTextContent('REC');
    expect(hiddenSample.textContent).not.toContain('Take');

    const noteTitle = screen.getByText('Keep this tab open and in front while recording');
    expect(screen.getByText('Phones can stop recording in the background.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy link to open in Chrome' })).toBeNull();
    const trouble = screen.getByText('Trouble with camera or mic?');
    const beforeHeading = screen.getByRole('heading', { level: 2, name: 'Before you join' });
    expect(screen.queryByText('Use Chrome or Edge on a computer.')).toBeNull();
    expect(beforeHeading.parentElement).toHaveTextContent('Wear headphones.');
    expect(beforeHeading.parentElement).toHaveTextContent('Sit in a quiet room.');
    expect(beforeHeading.parentElement!.querySelectorAll('p')).toHaveLength(2);
    const hostHint = screen.getByText(
      'Did you create this room? You can host it only in the browser where you made it.'
    );
    const invite = screen.getByRole('button', { name: 'Copy invite link' });
    const singleKeys = screen.getByRole('switch', { name: /Single-key shortcuts/i });
    const footer = screen.getByRole('link', { name: /Privacy/i });

    expect(screen.queryByText('More ways to join')).toBeNull();
    expectOrder(
      joinButton,
      titleInput,
      earlyLine,
      consent,
      noteTitle,
      trouble,
      beforeHeading,
      hostHint,
      invite,
      singleKeys,
      footer
    );

    // Title stays linked to form#join even though it sits outside the form.
    const form = document.getElementById('join')!;
    expect(form.contains(titleInput)).toBe(false);
    expect(titleInput.form).toBe(form);
    expect(nameInput.form).toBe(form);

    fireEvent.change(titleInput, { target: { value: '  Founder, Acme ' } });
    fireEvent.submit(titleInput.form!);
    expect(screen.getByRole('alert')).toHaveTextContent('Add your name to join.');
    expect(nameInput).toHaveFocus();
    expect(onJoin).not.toHaveBeenCalled();

    fireEvent.change(nameInput, { target: { value: 'Alice' } });
    fireEvent.submit(titleInput.form!);
    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
    expect(titleField()).toEqual({ title: 'Founder, Acme' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('uses the phone order and two-line Before you join on an Android phone', async () => {
    stubBrowser({ userAgent: ANDROID_PHONE_UA, maxTouchPoints: 5, canRecord: true, displayMedia: false });
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    const joinButton = await screen.findByRole('button', { name: 'Join now' });
    await screen.findByRole('button', { name: /turn off microphone/i });
    const consentAll = screen.getAllByText(/The host may record this call\./);
    expect(consentAll).toHaveLength(1);
    const noteTitle = screen.getByText('Keep this tab open and in front while recording');
    expect(screen.getByText('Phones can stop recording in the background.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy link to open in Chrome' })).toBeNull();
    const beforeHeading = screen.getByRole('heading', { level: 2, name: 'Before you join' });
    expect(screen.queryByText('Use Chrome or Edge on a computer.')).toBeNull();
    expect(beforeHeading.parentElement!.querySelectorAll('p')).toHaveLength(2);
    expectOrder(joinButton, consentAll[0]!, noteTitle, beforeHeading);
    expect(await axe(container)).toHaveNoViolations();
  });

  describe('keeps consent once after earlyLine across phone states', () => {
    it('while getUserMedia is pending', async () => {
      stubBrowser({
        userAgent: IPHONE_UA,
        maxTouchPoints: 5,
        canRecord: true,
        getUserMedia: vi.fn().mockReturnValue(new Promise<MediaStream>(() => {})),
      });
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const joinButton = screen.getByRole('button', { name: 'Join now' });
      const earlyLine = screen.getByText(EARLY_LINE);
      const consentAll = screen.getAllByText(GUEST_CAN_RECORD);
      expect(consentAll).toHaveLength(1);
      expectOrder(joinButton, earlyLine, consentAll[0]!);
      const heading = screen.getByText('Allow camera and microphone');
      const overlay = heading.parentElement!;
      const statusStrip = screen.getByText('Waiting for permission').parentElement!;
      const frame = overlay.parentElement!;
      expect(frame).toHaveClass('@container');
      expect(overlay).toHaveClass(
        'absolute',
        'inset-0',
        'pb-14',
        'sm:pb-12',
        '@max-[16rem]:relative',
        '@max-[16rem]:inset-auto',
        '@max-[16rem]:col-start-1',
        '@max-[16rem]:row-start-1',
        '@max-[16rem]:rounded-b-none',
        '@max-[16rem]:py-3'
      );
      expect(statusStrip).toHaveClass(
        'absolute',
        'inset-x-0',
        'bottom-0',
        '@max-[16rem]:relative',
        '@max-[16rem]:inset-auto',
        '@max-[16rem]:col-start-1',
        '@max-[16rem]:row-start-2',
        '@max-[16rem]:flex-wrap'
      );
      expect(frame.firstElementChild).toHaveClass('@max-[16rem]:row-span-2');
      expect(await axe(container)).toHaveNoViolations();
    });

    it('when camera and mic are blocked', async () => {
      const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
      stubBrowser({
        userAgent: IPHONE_UA,
        maxTouchPoints: 5,
        canRecord: true,
        getUserMedia: vi.fn().mockRejectedValue(denied),
      });
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await screen.findByText('Camera or microphone is blocked');
      const joinButton = screen.getByRole('button', { name: 'Join now' });
      const earlyLine = screen.getByText(EARLY_LINE);
      const consentAll = screen.getAllByText(GUEST_CAN_RECORD);
      expect(consentAll).toHaveLength(1);
      expectOrder(joinButton, earlyLine, consentAll[0]!);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('when opening in microphone-only mode', async () => {
      stubBrowser({ userAgent: IPHONE_UA, maxTouchPoints: 5, canRecord: true });
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} audio />);
      await screen.findByText('Microphone only');
      const joinButton = screen.getByRole('button', { name: 'Join now' });
      const earlyLine = screen.getByText(EARLY_LINE);
      const consentAll = screen.getAllByText(GUEST_CAN_RECORD);
      expect(consentAll).toHaveLength(1);
      expectOrder(joinButton, earlyLine, consentAll[0]!);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('when the browser cannot record (shows copy link)', async () => {
      stubBrowser({ userAgent: IPHONE_UA, maxTouchPoints: 5, canRecord: false });
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const joinButton = await screen.findByRole('button', { name: 'Join now' });
      await screen.findByRole('button', { name: /turn off microphone/i });
      const earlyLine = screen.getByText(EARLY_LINE);
      const consentAll = screen.getAllByText(GUEST_CANT_RECORD);
      expect(consentAll).toHaveLength(1);
      const noteTitle = screen.getByText('This browser can’t record you');
      expect(screen.getByRole('button', { name: 'Copy link to open in Chrome' })).toBeInTheDocument();
      expectOrder(joinButton, earlyLine, consentAll[0]!, noteTitle);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('keeps the #preflight link visible at wide phone/tablet widths when a check fails', async () => {
      stubBrowser({ userAgent: IPHONE_UA, maxTouchPoints: 5, canRecord: true, lowStorage: true });
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const checkLink = await screen.findByRole('link', { name: /Fix before recording/i });
      expect(checkLink).not.toHaveClass('lg:hidden');
      expect(await axe(container)).toHaveNoViolations();
    });

    it('for a returning guest with an unsaved recording and a backup copy', async () => {
      const backupMod = await import('@/lib/backup-recorder');
      const journalMod = await import('@/lib/take-journal');
      const lockMod = await import('@/lib/take-lock');
      vi.spyOn(backupMod, 'findBackups').mockResolvedValue([
        new File(['data'], 'openmeet-backup-1700000000000-xyz-abcd-pqr.mp4', { lastModified: 1700000000000 }),
      ]);
      const journal = {
        dirName: 'openmeet-take-1759824000000-xyz-abcd-pqr',
        bytes: 2_000_000,
        ended: false,
        notesOk: true,
        notes: {
          room: 'xyz-abcd-pqr',
          recordingId: 'rec-seed-1',
          take: 1,
          hostStartMs: 1759824000000,
          files: [],
          backups: [],
          markers: [],
        },
      } as unknown as TakeJournal;
      vi.spyOn(journalMod, 'findTakeJournals').mockResolvedValue([journal]);
      vi.spyOn(journalMod, 'findFinishedTakeJournals').mockResolvedValue([]);
      vi.spyOn(lockMod, 'isTakeLockHeld').mockResolvedValue(false);

      stubBrowser({ userAgent: IPHONE_UA, maxTouchPoints: 5, canRecord: true });
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

      const unsaved = await screen.findByText('Your last recording wasn’t saved');
      const backups = await screen.findByText('Part of your last recording may not have reached the host');
      const form = document.getElementById('join')!;
      const joinButton = screen.getByRole('button', { name: 'Join now' });
      const earlyLine = screen.getByText(EARLY_LINE);
      const consentAll = screen.getAllByText(GUEST_CAN_RECORD);
      expect(consentAll).toHaveLength(1);
      expectOrder(unsaved, backups, form, joinButton, earlyLine, consentAll[0]!);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  describe('stricter order when isPhone() is false, and phone order on Android tablet', () => {
    it.each([
      ['desktop UA', 'test', 0, false],
      ['iPadOS desktop-mode UA', IPAD_DESKTOP_UA, 5, true],
      ['phone in desktop site mode', ANDROID_DESKTOP_MODE_UA, 5, false],
    ])('keeps consent and BrowserNote above Your name with 3 lines on %s', async (_label, ua, touchPoints, canRecord) => {
      stubBrowser({ userAgent: ua, maxTouchPoints: touchPoints, canRecord, lowStorage: canRecord });
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await screen.findByRole('button', { name: /turn off microphone/i });

      const earlyLine = screen.getByText(EARLY_LINE);
      const consent = screen.getByText(canRecord ? GUEST_CAN_RECORD : GUEST_CANT_RECORD);
      const noteTitle = screen.getByText(
        canRecord ? 'Keep this tab open and in front while recording' : 'This browser can’t record you'
      );
      const form = document.getElementById('join')!;
      const nameInput = screen.getByLabelText('Your name');
      const titleInput = screen.getByLabelText('Your title, optional');
      const beforeHeading = screen.getByRole('heading', { level: 2, name: 'Before you join' });
      expect(form.contains(titleInput)).toBe(true);
      expect(screen.getByText('Use Chrome or Edge on a computer.')).toBeInTheDocument();
      expect(beforeHeading.parentElement!.querySelectorAll('p')).toHaveLength(3);
      expectOrder(earlyLine, consent, noteTitle, form, nameInput, titleInput);
      if (canRecord) {
        const checkLink = await screen.findByRole('link', { name: /Fix before recording/i });
        expect(checkLink).toHaveClass('lg:hidden');
      }
      expect(await axe(container)).toHaveNoViolations();
    });

    it('uses phone order on an Android tablet UA (matches isPhone())', async () => {
      stubBrowser({ userAgent: ANDROID_TABLET_UA, maxTouchPoints: 5, canRecord: true });
      const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      const joinButton = await screen.findByRole('button', { name: 'Join now' });
      await screen.findByRole('button', { name: /turn off microphone/i });
      const consentAll = screen.getAllByText(GUEST_CAN_RECORD);
      expect(consentAll).toHaveLength(1);
      const beforeHeading = screen.getByRole('heading', { level: 2, name: 'Before you join' });
      expect(screen.queryByText('Use Chrome or Edge on a computer.')).toBeNull();
      expect(screen.getByText('Phones can stop recording in the background.')).toBeInTheDocument();
      expectOrder(joinButton, consentAll[0]!, beforeHeading);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  it('keeps control parity on a phone, wraps device pickers by space, and omits Shape', async () => {
    stubBrowser({
      userAgent: IPHONE_UA,
      maxTouchPoints: 5,
      canRecord: true,
      displayMedia: true,
      devices: DEVICES,
    });
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('button', { name: /turn off microphone/i });

    openRow('Trouble with camera or mic?');
    openRow('Advanced');
    openRow('More ways to join');

    const cameraSelect = await screen.findByLabelText('Camera');
    const micSelect = screen.getByLabelText('Microphone');
    const pickerRow = cameraSelect.closest('label')!.parentElement!;
    expect(pickerRow).toHaveClass('flex-wrap');
    expect(pickerRow).not.toHaveClass('sm:flex-row');
    expect(cameraSelect.closest('label')).toHaveClass('grow', 'basis-44');
    expect(cameraSelect.closest('label')).not.toHaveClass('flex-1');
    expect(micSelect.closest('label')).toHaveClass('grow', 'basis-44');

    expect(screen.getByRole('button', { name: 'Test mic' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use microphone only' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Quality' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Frame rate' })).toBeInTheDocument();
    expect(screen.getByLabelText('Recording bitrate')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy result' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Present only' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy invite link' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /Single-key shortcuts/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Your title, optional')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'I’m on speakers (reduce echo)' })).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Shape' })).toBeNull();

    const more = screen.getByText('More ways to join');
    const trouble = screen.getByText('Trouble with camera or mic?');
    const beforeHeading = screen.getByRole('heading', { level: 2, name: 'Before you join' });
    expectOrder(trouble, more, beforeHeading);

    const { queryByText } = within(beforeHeading.parentElement!);
    expect(queryByText('Use Chrome or Edge on a computer.')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });
});

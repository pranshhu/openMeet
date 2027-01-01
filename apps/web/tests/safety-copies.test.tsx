import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Lobby } from '@/components/Lobby';
import { lastUndelivered } from '@/components/lobby/SafetyCopies';
import type { BackupItem } from '@/components/lobby/types';
import { MAX_BACKUP_OFFERS_PER_PEER } from '@/hooks/backup-return';
import * as backupRecorder from '@/lib/backup-recorder';
import { axe } from './helpers/axe';

const ROOM = 'xyz-abcd-pqr';
const T = 1700000000000;
const cam = (ms = T, room = ROOM) => `openmeet-backup-${ms}-${room}.mp4`;
const wav = (ms = T, room = ROOM) => `openmeet-backup-audio-${ms}-${room}.wav`;
const scr = (ms = T, room = ROOM) => `openmeet-backup-screen-${ms}-${room}.mp4`;
const solo = (ms = T, room = ROOM) => `openmeet-backup-solo-${ms}-${room}.mp4`;
const soloWav = (ms = T, room = ROOM) => `openmeet-backup-solo-audio-${ms}-${room}.wav`;
const hostCam = (ms = T, room = ROOM) => `openmeet-backup-host-${ms}-${room}.mp4`;
const OLD = 'openmeet-backup-1690000000000.mp4';
/** When the last piece of each file was written, which is not when its take began. */
const FILE_TIME = T + 5_400_000;
/** As the page writes a day and a time. */
const when = (ms = T) =>
  new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const CALLOUT = 'Part of your last recording may not have reached the host';
const BOX = 'Send it to the host when I join';
const DIALOG = 'Safety copies in this browser';
const SENDING =
  'Sent to the host after you join, once they’re in the room and accept. Keep the tab open until it finishes.';
const FAILED = 'Couldn’t delete this copy. Reload the page and try again.';

describe('lastUndelivered', () => {
  const items = (...names: (string | [string, 'delivered'])[]): BackupItem[] =>
    names.map((n) => {
      const [name, mark] = typeof n === 'string' ? [n] : n;
      return { file: new File(['a'], name), url: 'blob:x', delivered: mark === 'delivered', finalized: false };
    });
  const names = (list: BackupItem[]) => lastUndelivered(list, ROOM).map((b) => b.file.name);

  it('is the newest take’s copies: the camera’s, the studio audio’s, and the screen’s however late it began', () => {
    const list = items(scr(T + 30_000), wav(T + 4_000), cam(T), cam(T - 60_000), scr(T - 50_000));
    expect(names(list)).toEqual([cam(T), wav(T + 4_000), scr(T + 30_000)]);
  });

  it('leaves out what the host has', () => {
    expect(names(items([cam(), 'delivered'], wav(T + 1)))).toEqual([wav(T + 1)]);
    // The newest take that is not confirmed, also behind one that is.
    expect(names(items([cam(T + 60_000), 'delivered'], cam()))).toEqual([cam()]);
  });

  it('leaves out the screen a take of this browser as the host made', () => {
    const list = items(cam(), scr(T + 1));
    list[1]!.finalized = true;
    expect(names(list)).toEqual([cam()]);
  });

  it('is nothing for a shared screen alone, whose copy is never confirmed during a take', () => {
    expect(names(items(scr(), [cam(), 'delivered']))).toEqual([]);
  });

  describe('goes by when a copy was last written', () => {
    const DAY = 86_400_000;
    const written = (name: string, ms: number, delivered = false): BackupItem => ({
      file: new File(['a'], name, { lastModified: ms }),
      url: 'blob:x',
      delivered,
      finalized: false,
    });

    it.each([1, 8])('so it leaves out the shared screens of a later take that the host has (%i of them)', (count) => {
      const later = Array.from({ length: count }, (_, i) => written(scr(T + DAY + 60_000 + i), T + DAY + 3_600_000));
      const list = [
        ...later,
        written(cam(T + DAY), T + DAY + 3_600_000, true),
        written(scr(T + 3_500_000), T + 3_600_000),
        written(scr(T + 60_000), T + 120_000),
        written(wav(T + 500), T + 3_599_000),
        written(cam(T), T + 3_600_000),
      ];
      expect(names(list)).toEqual([cam(T), wav(T + 500), scr(T + 3_500_000), scr(T + 60_000)]);
      // Also when the later take's own copies are deleted.
      expect(names(list.filter((b) => !b.delivered))).toEqual([cam(T), wav(T + 500), scr(T + 3_500_000), scr(T + 60_000)]);
    });

    it('for screens only: the camera’s copy stays when the clock was set back during the take', () => {
      expect(names([written(cam(T), T - 3_600_000)])).toEqual([cam(T)]);
    });
  });

  it('is nothing of another room, of the host’s own, of an old name, and of a take recorded alone, however new', () => {
    const others = [cam(T + 9_000, 'abc-defg-hij'), hostCam(T + 9_000), OLD, solo(T + 9_000), soloWav(T + 9_000)];
    expect(names(items(...others))).toEqual([]);
    expect(names(items(...others, cam()))).toEqual([cam()]);
  });

  it('is never more than one person may offer at a time', () => {
    const list = items(...Array.from({ length: 12 }, (_, i) => scr(T + i)), cam());
    expect(names(list)).toHaveLength(MAX_BACKUP_OFFERS_PER_PEER);
    expect(names(list)[0]).toBe(cam());
  });
});

describe('the guest’s safety copies in the lobby', () => {
  const track = (kind: string) => ({ kind, enabled: true, stop: vi.fn() });
  const tracks = [track('audio'), track('video')];
  const remove = vi.spyOn(backupRecorder, 'deleteBackup');
  const onJoin = vi.fn();
  const onSendBackups = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(
          Object.assign(new EventTarget(), {
            getTracks: () => tracks,
            getAudioTracks: () => [tracks[0]],
            getVideoTracks: () => [tracks[1]],
          })
        ),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    let urls = 0;
    URL.createObjectURL = vi.fn(() => `blob:${++urls}`);
    URL.revokeObjectURL = vi.fn();
    remove.mockReset().mockResolvedValue(undefined);
    onJoin.mockReset();
    onSendBackups.mockReset();
  });
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  /** This browser's copies, newest first, and the lobby that lists them. Two kB each. */
  async function lobby(
    names: string[],
    delivered: string[] = [],
    page: Partial<Parameters<typeof Lobby>[0]> = {},
    finalized: string[] = []
  ) {
    const files = names.map((name) => new File([new Uint8Array(2000)], name, { lastModified: FILE_TIME }));
    vi.spyOn(backupRecorder, 'findBackups').mockResolvedValue(files);
    vi.spyOn(backupRecorder, 'isDelivered').mockImplementation(async (name) => delivered.includes(name));
    vi.spyOn(backupRecorder, 'isFinalized').mockImplementation(async (name) => finalized.includes(name));
    const view = render(<Lobby slug={ROOM} onJoin={onJoin} onSendBackups={onSendBackups} {...page} />);
    await act(async () => {});
    return { ...view, files };
  }
  const box = () => screen.queryByRole('checkbox', { name: BOX }) as HTMLInputElement | null;
  const openCopies = () => {
    const link = screen.getByRole('button', { name: /^Safety copies in this browser \(\d+\)$/ });
    link.focus();
    fireEvent.click(link);
    return screen.getByRole('dialog', { name: DIALOG });
  };
  const rows = () => within(screen.getByRole('dialog', { name: DIALOG })).queryAllByRole('listitem');
  const button = (name: string | RegExp) => screen.getByRole('button', { name });
  const answer = async (title: string, choice: string) => {
    fireEvent.click(within(screen.getByRole('alertdialog', { name: title })).getByRole('button', { name: choice }));
    await act(async () => {});
  };
  const join = async () => {
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Ana' } });
    await waitFor(() => expect(button('Join now')).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(button('Join now'));
    await waitFor(() => expect(onJoin).toHaveBeenCalled());
  };
  /** The line that says what will be sent, wherever it stands. */
  const sending = () =>
    [...document.querySelectorAll('[role="status"]')].filter((el) => el.textContent?.startsWith('Sent to the host after'));

  describe('the callout', () => {
    it('names the take that was not confirmed, with its box ticked, and says once what will happen', async () => {
      const { container } = await lobby([wav(T + 500), cam()]);
      expect(screen.getByText(CALLOUT)).toBeInTheDocument();
      expect(screen.getByText(/^Take from /).textContent).toBe(`Take from ${when()} · video and studio audio · 4 kB`);
      expect(box()).toBeChecked();
      expect(sending().map((el) => el.textContent)).toEqual([SENDING]);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('names the screen as well, by the start of the camera', async () => {
      await lobby([scr(T + 90_000), wav(), cam()]);
      expect(screen.getByText(/^Take from /).textContent).toBe(`Take from ${when()} · video, studio audio and screen · 6 kB`);
    });

    it('sends the ticked copies, just before joining', async () => {
      const { files } = await lobby([wav(), cam()]);
      await join();
      expect(onSendBackups).toHaveBeenCalledWith(files);
      expect(onSendBackups.mock.invocationCallOrder[0]!).toBeLessThan(onJoin.mock.invocationCallOrder[0]!);
    });

    it('sends nothing once the box is unticked, and takes all of them again when it is ticked', async () => {
      await lobby([wav(), cam()]);
      fireEvent.click(box()!);
      expect(box()).not.toBeChecked();
      expect(sending()).toEqual([]);
      fireEvent.click(box()!);
      expect(box()).toBeChecked();
      fireEvent.click(box()!);
      await join();
      expect(onSendBackups).not.toHaveBeenCalled();
    });

    it('adds only the copy that is missing from a group chosen in part', async () => {
      const { files } = await lobby([wav(), cam()]);
      openCopies();
      fireEvent.click(button(`Send to host: video from ${when()}`));
      fireEvent.click(button('Done'));
      expect(box()).not.toBeChecked();
      fireEvent.click(box()!);
      expect(box()).toBeChecked();
      await join();
      expect(onSendBackups).toHaveBeenCalledWith(files);
    });

    it('is off while eight older copies leave no room for it', async () => {
      const older = Array.from({ length: 8 }, (_, i) => cam(T - (i + 1) * 3_600_000));
      await lobby([cam(), ...older]);
      fireEvent.click(box()!);
      openCopies();
      for (const send of screen.getAllByRole('button', { name: /^Send to host: / }).slice(1)) fireEvent.click(send);
      fireEvent.click(button('Done'));
      expect(box()).toBeDisabled();
      expect(sending().map((el) => el.textContent)).toEqual([`${SENDING} You can send 8 at a time.`]);
    });

    it('stays away when the host has everything, and when only a shared screen is not confirmed', async () => {
      await lobby([scr(), cam()], [cam()]);
      expect(screen.queryByText(CALLOUT)).toBeNull();
      expect(sending()).toEqual([]);
      expect(button(`${DIALOG} (2)`)).toBeInTheDocument();
    });

    it('is no part of a lobby without copies', async () => {
      await lobby([]);
      expect(screen.queryByRole('button', { name: /^Safety copies/ })).toBeNull();
    });
  });

  // Present only sends whatever is chosen, so a choice made for a page that shows none would go out unseen.
  describe('chooses nothing by itself', () => {
    it('on the Present only link', async () => {
      const screenTrack = { kind: 'video', stop: vi.fn() };
      navigator.mediaDevices.getDisplayMedia = vi
        .fn()
        .mockResolvedValue({ getTracks: () => [screenTrack], getVideoTracks: () => [screenTrack], getAudioTracks: () => [] });
      const { container } = await lobby([cam()], [], { present: true });
      expect(await axe(container)).toHaveNoViolations();
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Ana' } });
      fireEvent.click(button('Join and share screen'));
      await waitFor(() => expect(onJoin).toHaveBeenCalled());
      expect(onSendBackups).not.toHaveBeenCalled();
    });

    it.each([
      ['a producer’s', { producer: true }],
      ['the check', { checkOnly: true }],
      ['the record-alone', { checkOnly: true, solo: true }],
    ])('on %s page, which shows no copies to send', async (_page, props) => {
      await lobby([cam()], [], props);
      expect(screen.queryByRole('button', { name: /^Safety copies/ })).toBeNull();
      expect(screen.queryByText(CALLOUT)).toBeNull();
      expect(sending()).toEqual([]);
    });

    it.each([
      ['localStorage', () => localStorage],
      ['sessionStorage alone', () => sessionStorage],
    ])('for a host, whose token is in %s', async (_where, storage) => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      vi.stubGlobal('showDirectoryPicker', vi.fn());
      storage().setItem(`om_host_${ROOM}`, 'host-tok');
      await lobby([cam()]);
      expect(screen.getByRole('heading', { name: 'Backups on this device' })).toBeInTheDocument();
      expect(screen.queryByText(CALLOUT)).toBeNull();
      await join();
      expect(onSendBackups).not.toHaveBeenCalled();
    });
  });

  describe('the dialog', () => {
    it('says that openMeet deletes copies too, when one of a take this browser hosted is in the list', async () => {
      const hosted = `openmeet-backup-host-${T}-abc-defg-hij.mp4`;
      await lobby([cam(), hosted], [], {}, [hosted]);
      expect(
        within(openCopies()).getByText(
          'This browser keeps safety copies of your takes. openMeet or the browser can delete them, so download what you need soon. Sending a copy puts it on the host’s computer, not on a server.'
        )
      ).toBeInTheDocument();
    });

    it('says what the copies are, and lists each file with what is known of it', async () => {
      const { container } = await lobby(
        [cam(), wav(), scr(), cam(T - 7_200_000), cam(T, 'abc-defg-hij'), solo(), soloWav(), OLD],
        [cam(T - 7_200_000)]
      );
      const dialog = openCopies();
      // jsdom lays nothing out: without this the list has no height in a low window or with large text.
      expect(dialog.querySelector('[tabindex="-1"]')).toHaveClass('max-h-[50dvh]', 'shrink-0', 'overflow-y-auto');
      expect(
        within(dialog).getByText(
          'This browser keeps safety copies of your takes until you delete them. A browser can also clear them by itself when space runs low, so download a copy you need. Sending a copy puts it on the host’s computer, not on a server.'
        )
      ).toBeInTheDocument();
      expect(within(dialog).getByText('Copies you send go to the host after you join and they accept them.')).toBeInTheDocument();
      expect(rows().map((li) => li.querySelector('p')!.textContent)).toEqual([
        `Video from ${when()} · 2 kB`,
        `Studio audio from ${when()} · 2 kB`,
        `Screen from ${when()} · 2 kB`,
        `Video from ${when(T - 7_200_000)} · 2 kB`,
        `Video from ${when()} in room abc-defg-hij · 2 kB`,
        `Recorded alone, video from ${when()} · 2 kB`,
        `Recorded alone, studio audio from ${when()} · 2 kB`,
        // A name that says no time: the file's own.
        `Video from ${when(FILE_TIME)} · 2 kB`,
      ]);
      const chips = rows().map((li) => (within(li).queryByText('Delivered') ? 'Delivered' : within(li).getByText('Not confirmed').textContent));
      expect(chips.map((c, i) => (c === 'Delivered' ? i : -1)).filter((i) => i >= 0)).toEqual([3]);
      // Sent only what the host may lack, and only in the room it was made in. Kept to download all the same.
      expect(rows().map((li) => within(li).queryByRole('button', { name: /^Send to host: / }) !== null)).toEqual([
        true, true, true, false, false, true, true, false,
      ]);
      expect(within(rows()[3]!).getByRole('link', { name: `Download video from ${when(T - 7_200_000)}` })).toHaveAttribute(
        'download',
        cam(T - 7_200_000)
      );
      expect(within(rows()[4]!).getByRole('button', { name: `Delete video from ${when()} in room abc-defg-hij` })).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('says nothing about the host of a copy that this browser made well as the host, and does not offer to send it', async () => {
      const { container } = await lobby([hostCam(), scr(), cam()], [], {}, [hostCam(), scr()]);
      openCopies();
      expect(rows().map((li) => within(li).queryByText('Not confirmed') !== null)).toEqual([false, false, true]);
      expect(rows().map((li) => li.classList.contains('bg-warn-tint'))).toEqual([false, false, true]);
      expect(rows().map((li) => within(li).queryByRole('button', { name: /^Send to host: / }) !== null)).toEqual([
        false, false, true,
      ]);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('says once what will be sent, inside while it is open and outside when it is not, also without a callout', async () => {
      const { container } = await lobby([solo()]);
      expect(sending()).toEqual([]);
      const dialog = openCopies();
      const send = button(`Send to host: recorded alone, video from ${when()}`);
      expect(send).toHaveTextContent(/^Send to host$/);
      expect(send).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(send);
      expect(send).toHaveTextContent(/^Will send to host$/);
      expect(send).toHaveAttribute('aria-pressed', 'true');
      expect(sending()).toHaveLength(1);
      expect(dialog).toContainElement(sending()[0] as HTMLElement);
      fireEvent.click(button('Done'));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(sending().map((el) => el.textContent)).toEqual([SENDING]);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('stops at eight copies, and frees the ninth when one is taken back', async () => {
      await lobby(Array.from({ length: 9 }, (_, i) => cam(T - i)));
      openCopies();
      const sends = screen.getAllByRole('button', { name: /^Send to host: / });
      expect(sends.map((b) => b.getAttribute('aria-pressed'))).toEqual([...Array(8).fill('true'), 'false']);
      expect(sends[8]).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(sends[8]!);
      expect(sends[8]).toHaveAttribute('aria-pressed', 'false');
      expect(sending().map((el) => el.textContent)).toEqual([`${SENDING} You can send 8 at a time.`]);
      fireEvent.click(sends[0]!);
      expect(sends[8]).not.toHaveAttribute('aria-disabled');
    });
  });

  describe('deleting', () => {
    const ONE = 'Delete this safety copy?';
    const ALL = 'Delete delivered copies?';

    it.each([
      ['a copy the host may lack', cam(), [], ONE, 'The host may not have this one.You can’t get it back.'],
      [
        'a copy the host received',
        cam(),
        [cam()],
        ONE,
        'The host received this one. If their file is lost, this is the only copy left.You can’t get it back.',
      ],
      // Made here as the host of a room: no host may lack it.
      ['a copy this browser made as a host', hostCam(), [], 'Delete this backup?', 'It can’t be recovered.'],
      ['the screen of a take saved well as a host', scr(), [], 'Delete this backup?', 'It can’t be recovered.', [scr()]],
    ])('asks first about %s, and does nothing on Cancel', async (_what, name, delivered, title, body, finalized = []) => {
      const { container } = await lobby([name], delivered, {}, finalized);
      openCopies();
      fireEvent.click(button(/^Delete (video|screen) from /));
      const question = screen.getByRole('alertdialog', { name: title });
      expect(within(question).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
      expect(question).toHaveTextContent(body);
      expect(await axe(container)).toHaveNoViolations();
      await answer(title, 'Cancel');
      expect(remove).not.toHaveBeenCalled();
      expect(rows()).toHaveLength(1);
    });

    it('takes the row away only once the copy is gone, gives its address back, and moves the focus to the list', async () => {
      let done!: () => void;
      remove.mockReturnValue(new Promise<void>((resolve) => (done = resolve)));
      await lobby([cam(), wav()]);
      openCopies();
      fireEvent.click(button(`Delete video from ${when()}`));
      await answer(ONE, 'Delete');
      expect(remove).toHaveBeenCalledWith(cam());
      expect(rows()).toHaveLength(2);
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      await act(async () => done());
      expect(rows()).toHaveLength(1);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
      expect(document.activeElement).toContainElement(rows()[0]!);
      expect(document.activeElement).not.toBe(document.body);
    });

    it('keeps the row and says so when the copy could not be deleted, until the next delete begins', async () => {
      remove.mockRejectedValueOnce(new Error('NotAllowedError'));
      const { container } = await lobby([cam(), wav()]);
      const dialog = openCopies();
      const press = () => button(`Delete video from ${when()}`);
      press().focus();
      fireEvent.click(press());
      await answer(ONE, 'Delete');
      expect(rows()).toHaveLength(2);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(FAILED);
      // In view whatever the list is scrolled to.
      expect(dialog).toContainElement(alert);
      const list = within(dialog).getByRole('list');
      expect(alert.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(list.parentElement).not.toContainElement(alert);
      expect(document.activeElement).not.toBe(list.parentElement);
      expect(await axe(container)).toHaveNoViolations();

      remove.mockReturnValueOnce(new Promise(() => {}));
      fireEvent.click(press());
      await answer(ONE, 'Delete');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(rows()).toHaveLength(2);
    });

    it('deletes only delivered copies in one go, keeps the one that could not be deleted, and says so', async () => {
      const gone = cam(T - 3_600_000);
      const stuck = cam(T - 7_200_000);
      const last = cam(T - 10_800_000);
      remove.mockImplementation(async (name) => {
        if (name === stuck) throw new Error('NotAllowedError');
      });
      const { container } = await lobby([cam(), gone, stuck, last], [gone, stuck, last]);
      openCopies();
      fireEvent.click(button('Delete delivered copies'));
      const question = screen.getByRole('alertdialog', { name: ALL });
      expect(question).toHaveTextContent(
        'The host received these. If their file is lost, this is the only copy left.You can’t get it back.'
      );
      expect(await axe(container)).toHaveNoViolations();
      await answer(ALL, 'Cancel');
      expect(remove).not.toHaveBeenCalled();

      fireEvent.click(button('Delete delivered copies'));
      await answer(ALL, 'Delete');
      expect(remove.mock.calls.map(([name]) => name)).toEqual([gone, stuck, last]);
      expect(rows().map((li) => within(li).getByRole('link').getAttribute('download'))).toEqual([cam(), stuck]);
      // A later delete that worked does not take back what an earlier one has to say.
      expect(screen.getByRole('alert')).toHaveTextContent(FAILED);
    });

    it('offers to delete delivered copies only while there is one', async () => {
      await lobby([cam()]);
      openCopies();
      expect(screen.queryByRole('button', { name: 'Delete delivered copies' })).toBeNull();
    });

    it('keeps the dialog, empty, after the last copy, and leads to the name field when that is closed', async () => {
      const { container } = await lobby([cam()]);
      const dialog = openCopies();
      fireEvent.click(button(`Delete video from ${when()}`));
      await answer(ONE, 'Delete');
      const empty = within(dialog).getByText('No safety copies in this browser.');
      expect(document.activeElement).toContainElement(empty);
      expect(document.activeElement).not.toBe(document.body);
      expect(await axe(container)).toHaveNoViolations();
      fireEvent.click(button('Done'));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('button', { name: /^Safety copies/ })).toBeNull();
      await waitFor(() => expect(screen.getByLabelText('Your name')).toHaveFocus());
      await join();
      expect(onSendBackups).not.toHaveBeenCalled();
    });
  });

  it('gives no address to a file whose lobby closed while its mark was still being read', async () => {
    let answerMark!: (yes: boolean) => void;
    vi.spyOn(backupRecorder, 'findBackups').mockResolvedValue([new File(['a'], cam())]);
    vi.spyOn(backupRecorder, 'isDelivered').mockReturnValue(new Promise((resolve) => (answerMark = resolve)));
    const { unmount } = render(<Lobby slug={ROOM} onJoin={onJoin} />);
    await act(async () => {});
    unmount();
    await act(async () => answerMark(false));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

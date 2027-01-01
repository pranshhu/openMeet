import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { Announcer } from '@/components/Announcer';
import { CallStage } from '@/components/CallStage';
import { EARLIER_SCREEN_NOT_SAVED, type ProblemReason } from '@/lib/problem';
import type { BackupTransfer } from '@/hooks/backup-return';
import { baseProps, guestFile } from './helpers/call-stage';
import { laterTick, liveRegion, spoken } from './helpers/announce';
import { notice, notices } from './helpers/notices';
import { axe } from './helpers/axe';

type Props = Partial<ComponentProps<typeof CallStage>>;
const maya = { peerId: 'p-maya', name: 'Maya Chen', stream: null, role: 'host' as const };
const sam = { peerId: 'p-sam', name: 'Sam Rivera', stream: null, role: 'guest' as const };
const RAW = 'Recording failed: EncodingError at 0x3f';
const guest = { ...baseProps, role: 'guest' as const, localName: 'Sam', hostName: 'Maya', remotePeers: [maya] };
const host = { ...baseProps, folderName: 'Podcast', remotePeers: [sam] };
const gone = (reason: ProblemReason, raw = RAW, who: string | null = null) => ({
  recordingError: raw,
  recordingReason: reason,
  recordingWho: who,
});
/** The words of a notice, without its buttons. */
const wordsOf = (el: HTMLElement) =>
  Array.from(el.querySelector('.font-semibold')!.parentElement!.children, (part) => part.textContent);
const words = () => notices('alert').map(wordsOf);
const button = (name: string) => within(notice('alert')).getByRole('button', { name });
const actionsOf = (el: HTMLElement) => within(el).queryAllByRole('button').concat(within(el).queryAllByRole('link')).map((b) => b.textContent);
const actions = () => actionsOf(notice('alert'));

const writeText = vi.fn<(text: string) => Promise<void>>();
beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  window.history.replaceState({}, '', '/r/abc-defg-hij/?t=private#k=private');
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  window.history.replaceState({}, '', '/');
});
const LINK = `${location.origin}/r/abc-defg-hij/`;

describe('a recording that a guest can still save', () => {
  it.each([
    ['disconnected', 'You were disconnected from the room'],
    ['removed', 'The host removed you from this call'],
  ] as const)('gives the step as a button while the take runs here: %s', (reason, title) => {
    const onEnd = vi.fn();
    const { rerender } = render(<CallStage {...guest} {...gone(reason)} phase="recording" onEnd={onEnd} safeCopy />);
    expect(words()).toEqual([[title, expect.stringContaining('A safety copy stays in this browser.')]]);
    // The key in the bar stays.
    expect(screen.getByRole('button', { name: 'Stop and save my recording' })).toBeInTheDocument();
    fireEvent.click(button('Save my recording'));
    expect(onEnd).toHaveBeenCalledTimes(1);

    // Pressed: there is nothing left to press.
    rerender(<CallStage {...guest} {...gone(reason)} phase="finalizing" onEnd={onEnd} safeCopy />);
    expect(words()).toEqual([[title]]);
    expect(actions()).toEqual([]);
  });

  describe('after a send that failed', () => {
    const failed = { ...guest, ...gone('send-failed'), phase: 'done' as const, safeCopy: true, lastTakeRecorded: true, backupUnsent: true };
    const TITLE = 'Part of your recording may not have reached Maya';

    it.each<[string, Props, string, string]>([
      ['the camera, also with others', { backupUrl: 'blob:cam', wavBackupUrl: 'blob:wav', lastTakeBackups: [guestFile()] }, 'blob:cam', '.mp4'],
      ['the camera alone', { backupUrl: 'blob:cam' }, 'blob:cam', '.mp4'],
      ['the audio alone', { wavBackupUrl: 'blob:wav' }, 'blob:wav', '.wav'],
      ['a shared screen alone', { lastTakeBackups: [guestFile()] }, 'blob:screen', '.mp4'],
    ])('downloads the first copy: %s', (_, held, url, ext) => {
      const onBackupDownloaded = vi.fn();
      render(<CallStage {...failed} {...held} onBackupDownloaded={onBackupDownloaded} />);
      expect(words()).toEqual([[TITLE, 'Your safety copy is kept in this browser. Download it, or send it next time you open the room.']]);
      const link = within(notice('alert')).getByRole('link', { name: 'Download my copy' });
      expect(link).toHaveAttribute('href', url);
      // The name its link in "Your safety copy" has.
      fireEvent.click(screen.getByRole('button', { name: 'Your recording may not have reached Maya' }));
      const inDialog = within(screen.getByRole('dialog', { name: 'Your safety copy' })).getAllByRole('link').find((a) => a.getAttribute('href') === url)!;
      expect(link.getAttribute('download')).toBe(inDialog.getAttribute('download'));
      expect(link.getAttribute('download')!.endsWith(ext)).toBe(true);
      fireEvent.click(link);
      expect(onBackupDownloaded.mock.calls).toEqual([[url]]);
    });

    it('is said once, without the line of a take whose end nobody confirmed', () => {
      const { rerender } = render(<CallStage {...failed} backupUrl="blob:cam" />);
      expect(words().map(([title]) => title)).toEqual([TITLE]);
      expect(notices('warn')).toEqual([]);
      rerender(<CallStage {...failed} backupUrl="blob:cam" recordingError={null} recordingReason={null} />);
      expect(notices('alert')).toEqual([]);
      expect(notice('warn')).toHaveTextContent(TITLE);
    });

    it.each([true, false])('is amber by itself when the only problem was a share that was never recorded, here or elsewhere (recorded otherwise: %s)', (lastTakeRecorded) => {
      render(<CallStage {...failed} {...{ recordingError: null, recordingReason: null, lastTakeRecorded }} />);
      expect(notices('alert')).toEqual([]);
      expect(wordsOf(notice('warn'))).toEqual([TITLE]);
      expect(actionsOf(notice('warn'))).not.toContain('Download my copy');
    });

    it('says the title alone when this tab holds no copy', () => {
      render(<CallStage {...failed} />);
      expect(words()).toEqual([[TITLE]]);
      expect(actions()).toEqual([]);
    });
  });
});

describe('a Present-only device that the room let go', () => {
  const present = { ...guest, companion: true, phase: 'recording' as const, safeCopy: true };
  const share = () => [{ key: 'own:screen:0', track: 'screen' as const, bytes: 9 }];

  it.each([
    ['disconnected', 'You were disconnected from the room'],
    ['removed', 'The host removed you from this call'],
  ] as const)('is asked to save only what it has: %s', (reason, title) => {
    const { unmount } = render(<CallStage {...present} {...gone(reason)} />);
    expect(words()).toEqual([[title]]);
    expect(actions()).toEqual([]);
    unmount();

    // A share that is over is still in this device's recording.
    let rows: ReturnType<typeof share> = share();
    const page = (over = {}) => <CallStage {...present} readTrackHealth={() => rows} {...over} />;
    const { rerender } = render(page());
    rows = [];
    rerender(page(gone(reason)));
    expect(words()).toEqual([[title, expect.stringContaining('A safety copy stays in this browser.')]]);
    expect(actions()).toEqual(['Save my recording']);
  });
});

describe('a recording that did not reach the host in the take', () => {
  const copy = (id: string, status: BackupTransfer['status']): BackupTransfer => ({ id, kind: 'camera', size: 9, percent: 100, status });
  const after = { ...guest, phase: 'done' as const, safeCopy: true, lastTakeRecorded: true, backupUrl: 'blob:cam' };

  it.each([
    ['not-reaching-host', 'Your recording isn’t reaching Maya'],
    ['send-failed', 'Part of your recording may not have reached Maya'],
  ] as const)('is red until every copy is saved on the host’s computer: %s', (reason, title) => {
    const page = (transfers: BackupTransfer[], over: Props = {}) => <CallStage {...after} {...gone(reason)} backupTransfers={transfers} {...over} />;
    const titles = () => words().map(([first]) => first);
    const { rerender } = render(page([copy('a', 'offered'), copy('b', 'offered')]));
    expect(titles()).toEqual([title]);
    rerender(page([copy('a', 'saved'), copy('b', 'active')]));
    expect(titles()).toEqual([title]);
    rerender(page([copy('a', 'saved'), copy('b', 'saved')], { backupUnsent: true }));
    expect(titles()).toEqual([title]);
    rerender(page([copy('a', 'saved'), copy('b', 'saved')]));
    expect(notices('alert')).toEqual([]);
    // In a take a copy of an earlier one says nothing about this recording.
    rerender(page([copy('a', 'saved')], { phase: 'recording' }));
    expect(titles()).toEqual([title]);
  });
});

describe('what a browser says about an error', () => {
  it('reaches a guest’s clipboard on a press, and never the screen', async () => {
    render(<CallStage {...guest} {...gone('failed')} phase="recording" />);
    expect(words()).toEqual([['Something went wrong with your recording', 'Keep this tab open and tell Maya.']]);
    expect(document.body).not.toHaveTextContent('EncodingError');
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(button('Copy a message for Maya'));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(writeText.mock.calls).toEqual([
      [`Hi, I’m Sam. Something went wrong with my recording in ${LINK} (EncodingError at 0x3f). I’m keeping my tab open.`],
    ]);
    expect(document.body).not.toHaveTextContent('EncodingError');
  });

  it('says so when the browser refuses the copy, and names nobody it does not know', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<CallStage {...guest} {...gone('failed')} hostName={null} remotePeers={[]} />);
    fireEvent.click(button('Copy a message for the host'));
    expect(await screen.findByRole('button', { name: 'Couldn’t copy' })).toBeInTheDocument();
  });

  it('is not on a guest’s screen after a send that failed', () => {
    render(<CallStage {...guest} {...gone('send-failed', 'Sending your recording didn’t finish (EncodingError).')} phase="done" backupUrl="blob:c" backupUnsent />);
    expect(notices('alert')).toHaveLength(1);
    expect(document.body).not.toHaveTextContent('EncodingError');
  });

  it.each([
    ['failed', 'recording', ['Something went wrong with your recording', 'Press End & save to keep what was recorded.'], ['End & save', 'Show details']],
    ['failed', 'done', ['Something went wrong with your recording'], ['Show details']],
    ['guest-failed', 'recording', ['Something went wrong with Sam Rivera’s recording', 'Your own recording is not affected.'], ['Show details']],
  ] as const)('opens for the host on a press (%s, %s)', async (reason, phase, said, buttons) => {
    const { container, rerender } = render(<CallStage {...host} {...gone(reason, RAW, 'Sam Rivera')} phase={phase} />);
    expect(words()).toEqual([said]);
    expect(actions()).toEqual(buttons);
    expect(document.body).not.toHaveTextContent('EncodingError');
    fireEvent.click(button('Show details'));
    expect(notice('alert')).toHaveTextContent(RAW);
    expect(await axe(container)).toHaveNoViolations();
    // Another error is not open because the last one was.
    rerender(<CallStage {...host} {...gone(reason, 'Recording failed: another')} phase={phase} />);
    expect(notice('alert')).not.toHaveTextContent('another');
    rerender(<CallStage {...host} {...gone(reason, RAW, 'Sam Rivera')} phase={phase} />);
    fireEvent.click(button('Hide details'));
    expect(notice('alert')).not.toHaveTextContent('EncodingError');
  });
});

describe('a guest’s browser that cannot record', () => {
  const blocked = { canRecord: false, recordBlocked: true, recordUnavailableReason: 'This browser can’t record MP4.' };
  const WORDS = ['You’re not being recorded', 'This browser can’t record video. Open the link in Chrome or Edge to be recorded.'];

  it.each<[string, Props]>([
    ['by what it can do', blocked],
    ['by its error', gone('cannot-record')],
    ['by both', { ...blocked, ...gone('cannot-record') }],
  ])('reads the same, once: %s', async (_, props) => {
    const { container } = render(<CallStage {...guest} {...props} />);
    expect(words()).toEqual([WORDS]);
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(button('Copy link'));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(writeText.mock.calls).toEqual([[LINK]]);
  });
});

describe('the host’s own recording at risk', () => {
  it.each([
    ['disconnected', ['You were disconnected from the room', 'Your recording is still running. Press End & save to keep it.']],
    ['own-tracks', ['Your camera and microphone aren’t being recorded', 'The resume couldn’t restart them. The guests’ files are not affected.']],
  ] as const)('ends and saves from the notice: %s', (reason, said) => {
    const onEnd = vi.fn();
    const { rerender } = render(<CallStage {...host} {...gone(reason)} phase="recording" onEnd={onEnd} />);
    expect(words()).toEqual([said]);
    const end = button('End & save');
    fireEvent.click(end);
    expect(onEnd).toHaveBeenCalledTimes(1);
    rerender(<CallStage {...host} {...gone(reason)} phase="finalizing" onEnd={onEnd} />);
    expect(actions()).toEqual([]);
  });

  it('speaks of the guests’ files only with a guest in the take', () => {
    render(<CallStage {...host} {...gone('own-tracks')} phase="recording" remotePeers={[{ ...sam, notRecorded: true }]} />);
    expect(words()).toEqual([['Your camera and microphone aren’t being recorded', 'The resume couldn’t restart them.']]);
  });
});

describe('a take saved from inside the call', () => {
  const facts = { take: 3, saved: 4, total: 4, missing: [], syncSaved: true };
  const some = { ...facts, saved: 3, missing: ['guest_sam_rec.wav'] };
  const offer = { take: 3, canResume: true };
  const SAVE = 'Save what was recorded';

  it('is green only when nothing is missing', async () => {
    const { container, rerender } = render(<CallStage {...host} takeNotice={facts} />);
    expect(wordsOf(notice('toast'))).toEqual(['Saved 4 files to your folder.']);
    expect(notice('toast').querySelector('.text-ok')).not.toBeNull();
    expect(await axe(container)).toHaveNoViolations();
    rerender(<CallStage {...host} takeNotice={{ ...facts, saved: 1, total: 1 }} />);
    expect(wordsOf(notice('toast'))).toEqual(['Saved 1 file to your folder.']);
  });

  it.each<[string, Props, string[], string[]]>([
    ['a file, the offer stands', { takeNotice: some, resumeOffer: offer }, ['Saved 3 of 4 files', 'guest_sam_rec.wav wasn’t saved. This browser still has Take 3. Record is off until you choose.'], ['Resume recording', SAVE]],
    ['a file, nothing is left', { takeNotice: some }, ['Saved 3 of 4 files', 'guest_sam_rec.wav wasn’t saved.'], []],
    ['the sync file', { takeNotice: { ...facts, syncSaved: false }, resumeOffer: { ...offer, canResume: false } }, ['Saved 4 of 4 files', 'The sync file wasn’t saved. This browser still has Take 3. Record is off until you choose.'], [SAVE]],
    [
      'two files and the sync file, after a save that failed',
      { takeNotice: { ...facts, saved: 0, total: 2, missing: ['a.mp4', 'b.mp4'], syncSaved: false }, resumeOffer: { ...offer, canResume: false, failed: 'Error: gone' } },
      ['Saved 0 of 2 files', 'a.mp4 wasn’t saved. b.mp4 wasn’t saved. The sync file wasn’t saved. This browser still has Take 3. Record is off until you choose.'],
      [SAVE, 'Leave it for later'],
    ],
  ])('is one red notice when something is missing: %s', async (_, props, said, buttons) => {
    const { container } = render(<CallStage {...host} {...props} />);
    expect(words()).toEqual([said]);
    expect(actions()).toEqual(buttons);
    expect(notices('toast')).toEqual([]);
    expect(await axe(container)).toHaveNoViolations();
    if (!props.resumeOffer) return;
    // Record says why it is off with these words.
    const why = document.getElementById('take-offer-text')!;
    expect(notice('alert')).toContainElement(why);
  });

  it('says that this tab has the only copy, as long as it does', () => {
    render(<CallStage {...host} takeNotice={some} resumeOffer={{ take: some.take, canResume: false, failed: 'Error: gone', tabOnly: true }} />);
    expect(words()[0]![1]).toMatch(/Some of your recording exists only in this tab\. Keep this tab open\. Record is off until you choose\.$/);
  });

  it('does not say of one take that another is still here', () => {
    render(<CallStage {...host} takeNotice={some} resumeOffer={{ take: 4, canResume: false }} />);
    expect(words()).toEqual([
      ['Recording was interrupted', 'This browser still has Take 4. Record is off until you choose.'],
      ['Saved 3 of 4 files', 'guest_sam_rec.wav wasn’t saved.'],
    ]);
  });
});

describe('a silent microphone', () => {
  const HELP = 'Check it’s plugged in and not muted, or choose another one.';

  it.each([
    ['in-call', HELP],
    ['recording', `Your recording has no sound. ${HELP}`],
  ] as const)('speaks of the recording only while there is one: %s', (phase, text) => {
    render(<CallStage {...guest} phase={phase} micWarning="silent" />);
    expect(words()).toEqual([['Your microphone has been silent for 10 seconds', text]]);
    expect(actions()).toEqual(['Choose microphone', 'Dismiss']);
  });

  it('opens the list of microphones, and stays until it is dismissed', () => {
    render(<CallStage {...guest} micWarning="silent" onSwitchMic={vi.fn()} />);
    const choose = button('Choose microphone');
    // A press in it is not a click outside the menus: that would close the list again.
    fireEvent.pointerDown(choose);
    fireEvent.click(choose);
    expect(screen.getByLabelText('Mic options')).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(button('Dismiss'));
    expect(notices()).toEqual([]);
  });
});

describe('a person who cannot be reached', () => {
  const link = (blocked: 'relay' | 'no-relay' | 'negotiation') => ({ up: false, lostAt: 1, blocked });
  const NETWORK = 'This often happens on work or school Wi-Fi. Try a phone hotspot or another network.';
  const STAYS = 'Keep this tab open. This browser isn’t keeping a copy that survives a crash.';

  it.each([
    ['relay', NETWORK, NETWORK],
    ['no-relay', `${NETWORK} This server has no relay (TURN).`, NETWORK],
    ['negotiation', 'Press Try again.', 'Press Try again.'],
  ] as const)('says why and what to try, to the host and to a guest: %s', (cause, toHost, toGuest) => {
    const { unmount } = render(<CallStage {...host} links={{ 'p-sam': link(cause) }} onRestartConnection={vi.fn()} />);
    expect(words()).toEqual([['Can’t connect to Sam Rivera', toHost]]);
    unmount();
    render(<CallStage {...guest} links={{ 'p-maya': link(cause) }} onRestartConnection={vi.fn()} />);
    expect(words()).toEqual([['Can’t connect to Maya Chen', toGuest]]);
  });

  it('has a notice for each of them, and tries again only on a press', async () => {
    vi.useFakeTimers();
    try {
      const onRestartConnection = vi.fn();
      const ana = { ...sam, peerId: 'p-ana', name: null };
      render(<CallStage {...host} remotePeers={[sam, ana]} links={{ 'p-sam': link('relay'), 'p-ana': link('relay') }} onRestartConnection={onRestartConnection} />);
      expect(words().map(([title]) => title)).toEqual(['Can’t connect to Sam Rivera', 'Can’t connect to a guest']);
      act(() => void vi.advanceTimersByTime(600_000));
      expect(onRestartConnection).not.toHaveBeenCalled();
      fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]!);
      expect(onRestartConnection).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['disconnected', 'removed'] as const)('says nothing of it once the room has closed this tab, where trying again does nothing: %s', (reason) => {
    render(<CallStage {...guest} {...gone(reason)} phase="recording" links={{ 'p-maya': link('negotiation') }} onRestartConnection={vi.fn()} />);
    expect(words()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('keeps, for a guest who is recorded, what becomes of the recording, beside no other line about the host', () => {
    const { rerender } = render(<CallStage {...guest} phase="recording" links={{ 'p-maya': link('relay') }} />);
    expect(words()).toEqual([['Can’t connect to Maya Chen', `${NETWORK} ${STAYS}`]]);
    expect(notices('warn')).toEqual([]);
    // Another guest’s has nothing to do with this recording.
    rerender(<CallStage {...guest} phase="recording" remotePeers={[maya, sam]} links={{ 'p-maya': { up: true, lostAt: null }, 'p-sam': link('relay') }} />);
    expect(words()).toEqual([['Can’t connect to Sam Rivera', NETWORK]]);
  });
});

describe('every red notice', () => {
  const link = { up: false, lostAt: null, blocked: 'no-relay' as const };
  it.each<[string, Props]>([
    ['a guest who was removed', { ...guest, ...gone('removed'), phase: 'recording' }],
    ['a guest who was disconnected', { ...guest, ...gone('disconnected'), phase: 'recording' }],
    ['a send that failed', { ...guest, ...gone('send-failed'), phase: 'done', backupUrl: 'blob:c', backupUnsent: true }],
    ['a recording that does not reach the host', { ...guest, ...gone('not-reaching-host'), phase: 'recording' }],
    ['a guest’s share', { ...guest, ...gone('own-screen', EARLIER_SCREEN_NOT_SAVED), phase: 'recording' }],
    ['a guest’s error', { ...guest, ...gone('failed'), phase: 'recording' }],
    ['a host who was disconnected', { ...host, ...gone('disconnected'), phase: 'recording' }],
    ['a resume without the host’s tracks', { ...host, ...gone('own-tracks'), phase: 'recording' }],
    ['the host’s error', { ...host, ...gone('failed'), phase: 'recording' }],
    ['a part of a guest', { ...host, ...gone('guest-part', RAW, 'Sam Rivera'), phase: 'recording' }],
    ['a guest’s share without a name', { ...host, ...gone('guest-screen-name', RAW, 'Sam Rivera'), phase: 'recording' }],
    ['shares a resume left out', { ...host, unrecordedScreens: ['Sam Rivera', 'Ana'], phase: 'recording' }],
    ['a silent microphone', { ...host, micWarning: 'silent', phase: 'recording' }],
    ['a person who cannot be reached', { ...host, links: { 'p-sam': link }, onRestartConnection: vi.fn() }],
  ])('passes the accessibility check: %s', async (_, props) => {
    const { container } = render(<CallStage {...baseProps} {...props} />);
    expect(notices('alert')).toHaveLength(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('writes a name in its own direction', () => {
    render(<CallStage {...host} {...gone('guest-part', RAW, 'דנה לוי')} phase="recording" />);
    expect(Array.from(notice('alert').querySelectorAll('bdi'), (b) => b.textContent)).toEqual(['דנה לוי', 'דנה', 'דנה']);
  });

  it('writes each name of several shares in its own direction, and tells two of one first name apart', () => {
    const { rerender } = render(<CallStage {...host} unrecordedScreens={['דנה לוי', 'Ana Ortiz']} phase="recording" />);
    const names = () => Array.from(notice('alert').querySelectorAll('bdi'), (b) => b.textContent);
    expect(names()).toEqual(['דנה', 'Ana']);
    rerender(<CallStage {...host} unrecordedScreens={['Sam Rivera', 'Sam Lee']} phase="recording" />);
    expect(names()).toEqual(['Sam Rivera', 'Sam Lee']);
    rerender(<CallStage {...host} unrecordedScreens={['Sam Rivera']} phase="recording" />);
    expect(names()).toEqual(['Sam Rivera', 'Sam']);
  });

  it('names everybody whose files have a part missing, each in its own direction', () => {
    render(<CallStage {...host} {...gone('guest-part')} recordingWho={['Sam Rivera', 'Ana Lee']} phase="done" />);
    expect(words()).toEqual([
      ['Part of Sam Rivera’s and Ana Lee’s recordings wasn’t saved', 'After the take, ask them to send the copies from their browsers, if they kept one.'],
    ]);
    expect(Array.from(notice('alert').querySelectorAll('bdi'), (b) => b.textContent)).toEqual(['Sam Rivera', 'Ana Lee']);
  });

  it.each([
    ['failed', false],
    ['failed', true],
    ['disconnected', false],
  ] as const)('is not said again when the press on End & save takes its advice away: %s, details open: %s', async (reason, details) => {
    const page = (phase: 'recording' | 'finalizing') => (<><Announcer /><CallStage {...host} {...gone(reason)} phase={phase} /></>);
    const { rerender } = render(page('recording'));
    if (details) fireEvent.click(button('Show details'));
    await laterTick();
    const said = spoken('assertive');
    rerender(page('finalizing'));
    await laterTick();
    expect(said()).toEqual([]);
  });

  describe('gives the focus to the stage as its button goes', () => {
    const press = (name: string) => {
      const key = button(name);
      key.focus();
      expect(key).toHaveFocus();
      fireEvent.click(key);
    };
    const stage = () => screen.getByTestId('stage-main');

    it('Save my recording', () => {
      const page = (phase: 'recording' | 'finalizing') => <CallStage {...guest} {...gone('disconnected')} phase={phase} safeCopy />;
      const { rerender } = render(page('recording'));
      press('Save my recording');
      rerender(page('finalizing'));
      expect(stage()).toHaveFocus();
    });

    it('End & save, to the key of the bar that says it is saving, also from beside Show details', () => {
      const page = (phase: 'recording' | 'finalizing') => <CallStage {...host} {...gone('failed')} phase={phase} />;
      const { rerender } = render(page('recording'));
      press('End & save');
      rerender(page('finalizing'));
      expect(document.body).not.toHaveFocus();
    });

    it.each<[string, Props]>([
      ['a silent microphone', { micWarning: 'silent' }],
      ['a copy that failed', { backupTransfers: [{ id: 'a', kind: 'camera', size: 9, percent: 0, status: 'failed', from: 'Sam Rivera' }] }],
      ['a file that failed', { backupTransfers: [{ id: 'a', kind: 'file', size: 9, percent: 0, status: 'failed', from: 'Sam Rivera' }] }],
      ['a guest who dropped', { phase: 'recording', leftInTake: [{ peerId: 'p-ana', name: 'Ana', recorded: true, lost: true }] }],
    ])('Dismiss, of %s', (_, props) => {
      render(<CallStage {...host} {...props} />);
      press('Dismiss');
      expect(notices('alert')).toEqual([]);
      expect(stage()).toHaveFocus();
    });

    it('and leaves it where it is when it is somewhere else', () => {
      const { rerender } = render(<CallStage {...host} {...gone('disconnected')} phase="recording" />);
      const chat = screen.getByRole('button', { name: /^Chat/ });
      chat.focus();
      rerender(<CallStage {...host} phase="recording" />);
      expect(notices('alert')).toEqual([]);
      expect(chat).toHaveFocus();
    });
  });

  it('is said once, and not again when the page is drawn again', async () => {
    const props = { ...host, ...gone('guest-part', RAW, 'Sam Rivera'), phase: 'recording' as const };
    const page = (over = {}) => (<><Announcer /><CallStage {...props} {...over} /></>);
    const { rerender } = render(page());
    await laterTick();
    const said = liveRegion('assertive').firstChild;
    expect(said).toHaveTextContent('Part of Sam Rivera’s recording wasn’t saved After the take, ask Sam');
    rerender(page({ markerCount: 1 }));
    await laterTick();
    expect(liveRegion('assertive').firstChild).toBe(said);
  });
});

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { BackupNotice } from '@/components/BackupNotice';
import { formatBytes } from '@/lib/sync-report';
import type { BackupTransfer } from '@/hooks/backup-return';
import type { TakeEntry } from '@/lib/take-words';
import { notice, notices } from './helpers/notices';
import { axe } from './helpers/axe';
import { takeEntry } from './helpers/call-stage';

const BACKUP = 'backup_asha_camera_20231114T221320000Z.mp4';
const BACKUP_2 = 'backup_bo_camera_20231114T221421000Z.mp4';

const item = (over: Partial<BackupTransfer> = {}): BackupTransfer => ({
  id: BACKUP,
  kind: 'camera',
  size: 1_500_000_000,
  status: 'offered',
  percent: 0,
  from: 'Asha',
  ...over,
});

/** An item that arrived without a usable sender name. */
function nameless(over: Partial<BackupTransfer> = {}): BackupTransfer {
  const { from: _from, ...rest } = item(over);
  return rest;
}

const plain = { hostName: null, folderName: null, takes: [], copyOf: () => null };

function show(props: {
  role?: 'host' | 'guest' | null;
  transfers: BackupTransfer[];
  takeActive?: boolean;
  unsent?: boolean;
  tabOnlyIds?: string[];
  downloadsHidden?: boolean;
  hostName?: string;
  folderName?: string;
  takes?: TakeEntry[];
  onDownload?: () => void;
  copyOf?: (id: string) => { url: string; name: string } | null;
  onBackupDownloaded?: (url: string) => void;
  onAccept?: () => void;
  onDecline?: () => void;
  onDismiss?: (id: string) => void;
  onStop?: (id: string) => void;
}) {
  return render(
    <BackupNotice
      hostName={props.hostName ?? null}
      copyOf={props.copyOf ?? (() => null)}
      onBackupDownloaded={props.onBackupDownloaded}
      role={props.role === undefined ? 'host' : props.role}
      transfers={props.transfers}
      takeActive={props.takeActive ?? false}
      unsent={props.unsent ?? false}
      tabOnlyIds={props.tabOnlyIds}
      downloadsHidden={props.downloadsHidden ?? false}
      folderName={props.folderName ?? null}
      takes={props.takes ?? []}
      onDownload={props.onDownload}
      onAccept={props.onAccept}
      onDecline={props.onDecline}
      onDismiss={props.onDismiss}
      onStop={props.onStop}
    />
  );
}

describe('BackupNotice', () => {
  it('renders nothing for an empty list', () => {
    const { container } = show({ transfers: [] });
    expect(container.innerHTML).toBe('');
  });

  it('offers two files from one guest with their summed size and answers both ways', () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    show({
      transfers: [item({ id: 'a' }), item({ id: 'b', size: 500_000_000 })],
      onAccept,
      onDecline,
    });

    expect(
      screen.getByText(
        'Asha offers a safety copy (2.0 GB)'
      )
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save to folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it('names two guests who offer, by first name', () => {
    show({
      transfers: [
        item({ id: 'a', from: 'Asha Rao' }),
        item({ id: 'b', from: 'Ben' }),
      ],
    });
    expect(
      screen.getByText(
        `Asha and Ben offer safety copies (${formatBytes(3_000_000_000)})`
      )
    ).toBeTruthy();
  });

  it('holds the offer back while a take is recording or saving', () => {
    show({ transfers: [item()], takeActive: true });
    expect(screen.queryByText(/offers a safety copy/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
  });

  it('weights the percent of the active row by size', () => {
    show({
      transfers: [
        item({ id: 'a', status: 'active', percent: 40 }),
        item({ id: 'b', status: 'active', percent: 0 }),
      ],
    });
    expect(notice('toast').textContent).toBe(
      'Receiving Asha’s safety copy: 20%. Keep this tab open.Stop'
    );
  });

  it('weighs a bigger active file more than a smaller one', () => {
    show({
      transfers: [
        item({ id: 'a', status: 'active', percent: 50, size: 3_000_000_000 }),
        item({ id: 'b', status: 'active', percent: 0, size: 1_000_000_000 }),
      ],
    });
    expect(notice('toast').textContent).toBe(
      'Receiving Asha’s safety copy: 37%. Keep this tab open.Stop'
    );
  });

  it('counts only what is arriving, and tells a stalled transfer apart from it', () => {
    show({
      transfers: [
        item({ id: BACKUP, status: 'stalled', percent: 40, from: 'Asha' }),
        item({ id: BACKUP_2, status: 'active', percent: 50, from: 'Bo' }),
      ],
    });
    expect(notice('toast').textContent).toBe('Receiving Bo’s safety copy: 50%. Keep this tab open.Stop');
    expect(notice('warn').textContent).toBe('Asha’s safety copy stopped at 40%It goes on when Asha is back.Dismiss');
  });

  it('a stalled transfer keeps its line and its Dismiss while another transfer is moving', () => {
    const onDismiss = vi.fn();
    show({
      transfers: [
        item({ id: BACKUP, status: 'stalled', percent: 40, from: 'Asha' }),
        item({ id: BACKUP_2, status: 'active', from: 'Bo' }),
      ],
      onDismiss,
    });
    expect(notice('warn')).toHaveTextContent('It goes on when Asha is back.');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledWith(BACKUP);
  });

  it('lets the host stop every running transfer, and only tells the engine', () => {
    const onStop = vi.fn();
    show({
      transfers: [
        item({ id: BACKUP, status: 'active', percent: 40, from: 'Asha' }),
        item({ id: BACKUP_2, status: 'active', percent: 10, from: 'Bo' }),
      ],
      onStop,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(2);
    expect(onStop).toHaveBeenCalledWith(BACKUP);
    expect(onStop).toHaveBeenCalledWith(BACKUP_2);
    // The row waits for the engine's verdict: stopping here would take the
    // failed row and its own way out with it.
    expect(notice('toast').textContent).toBe(
      'Receiving safety copies from Asha and Bo: 25%.Stop'
    );
  });

  it('stops only what is arriving and leaves a stalled transfer to its own Dismiss', () => {
    const onStop = vi.fn();
    show({
      transfers: [
        item({ id: BACKUP, status: 'stalled', percent: 40, from: 'Asha' }),
        item({ id: BACKUP_2, status: 'active', percent: 50, from: 'Bo' }),
      ],
      onStop,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith(BACKUP_2);
  });

  it('keeps the Stop button safe to press with no handler', () => {
    // A throw out of a React event handler is reported on window, not out of
    // fireEvent, so the window listener is what catches it.
    const onError = vi.fn((e: ErrorEvent) => e.preventDefault());
    window.addEventListener('error', onError);
    try {
      show({ transfers: [item({ status: 'active', percent: 40 })] });
      const stopButton = screen.getByRole('button', { name: 'Stop' });
      expect(() => fireEvent.click(stopButton)).not.toThrow();
      expect(onError).not.toHaveBeenCalled();
      expect(notice('toast').textContent).toBe(
        'Receiving Asha’s safety copy: 40%. Keep this tab open.Stop'
      );
    } finally {
      window.removeEventListener('error', onError);
    }
  });

  it('keeps the moving percent out of the spoken row', () => {
    const cases = [
      { role: 'host' as const, status: 'active' as const, percent: 40 },
      { role: 'host' as const, status: 'stalled' as const, percent: 30 },
      { role: 'guest' as const, status: 'active' as const, percent: 60 },
      { role: 'guest' as const, status: 'stalled' as const, percent: 15 },
    ];
    for (const c of cases) {
      const view = show({ role: c.role, transfers: [item({ status: c.status, percent: c.percent })] });
      const pct = view.container.querySelector('.tabular-nums');
      expect(pct?.textContent).toBe(`${c.percent}%`);
      expect(pct?.getAttribute('aria-hidden')).toBe('true');
      view.unmount();
    }
  });

  it('shows the saved row even while an offer waits', () => {
    show({
      transfers: [
        item({ id: 'offered' }),
        item({ id: 'saved', status: 'saved', percent: 100 }),
      ],
    });
    expect(notice('toast')).toHaveTextContent('Asha’s safety copy saved and checked.It’s in your recording folder.');
    expect(screen.getByRole('button', { name: 'Save to folder' })).toBeTruthy();
  });

  it('names the folder on a saved backup and separates two folders so dismissing one leaves the other', () => {
    show({
      transfers: [
        item({ id: 'a', status: 'saved', percent: 100, folderName: 'Folder A' }),
        item({ id: 'b', status: 'saved', percent: 100, folderName: 'Folder B' }),
      ],
    });
    expect(screen.getByText('It’s in Folder A.')).toBeTruthy();
    expect(screen.getByText('It’s in Folder B.')).toBeTruthy();

    const firstRow = screen.getByText('It’s in Folder A.').closest('[data-kind="toast"]')!;
    fireEvent.click(firstRow.querySelector('button')!);
    expect(screen.queryByText('It’s in Folder A.')).toBeNull();
    expect(screen.getByText('It’s in Folder B.')).toBeTruthy();
  });

  it('names the sender of a stalled row and lets the host dismiss it', () => {
    const transfer = item({ status: 'stalled', percent: 30 });
    const { container } = show({ transfers: [transfer] });

    expect(notice('warn').textContent).toContain(
      'Asha’s safety copy stopped at 30%It goes on when Asha is back.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(container.innerHTML).toBe('');
  });

  it.each<[string, BackupTransfer[], string, string]>([
    ['one person, by first name', [item({ id: 'a', from: 'Sam Rivera' }), item({ id: 'b', from: 'Sam Rivera' })], 'Sam’s safety copy stopped at 40%', 'It goes on when Sam is back.'],
    ['several', [item({ id: 'a', from: 'Sam Rivera' }), item({ id: 'b', from: 'Ana' })], 'Safety copies from Sam and Ana stopped at 40%', 'They go on when they are back.'],
    ['nobody known', [nameless()], 'A guest’s safety copy stopped at 40%', 'It goes on when they are back.'],
  ])('says whose copy stopped, and what it waits for: %s', async (_, transfers, title, text) => {
    const { container } = show({ transfers: transfers.map((t) => ({ ...t, status: 'stalled' as const, percent: 40 })) });
    expect(notice('warn').textContent).toBe(`${title}${text}Dismiss`);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('calls a sender without a name a guest inside a sentence too', () => {
    show({ transfers: [nameless({ status: 'active', percent: 40 })] });
    expect(notice('toast')).toHaveTextContent('Receiving a guest’s safety copy: 40%.');
  });

  it('names the host in every line about a guest’s copy, set apart from the words', () => {
    const view = show({ role: 'guest', hostName: 'Maya', transfers: [nameless()] });
    const lines: string[] = [];
    for (const over of [{}, { status: 'active', percent: 40 }, { status: 'stalled', percent: 40 }, { status: 'saved', percent: 100 }] as const) {
      view.rerender(
        <BackupNotice role="guest" transfers={[nameless(over)]} takeActive={false} unsent={false} downloadsHidden={false} {...plain} hostName="Maya" />
      );
      const [line] = notices();
      expect(line!.querySelector('bdi')).toHaveTextContent('Maya');
      lines.push(line!.textContent!);
    }
    expect(lines).toEqual([
      'Waiting for Maya to accept your safety copy. Keep this tab open.',
      'Sending your safety copy to Maya: 40%. Keep this tab open.',
      'Lost the connection to Maya at 40%Sending goes on when it’s back.Dismiss',
      'Maya saved your safety copy and checked it. You can delete it from this device in the lobby.Dismiss',
    ]);
  });

  it('cuts a long folder name on the button, and says it whole', () => {
    const onAccept = vi.fn();
    show({ transfers: [item()], folderName: 'Podcast season three, raw recordings', onAccept });
    const save = screen.getByRole('button', { name: 'Save to Podcast season three, raw recordings' });
    expect(save.textContent).toBe('Save to Podcast season three…');
    fireEvent.click(save);
    expect(onAccept).toHaveBeenCalledTimes(1);
  });

  it('hands a stalled host transfer to the engine when the host dismisses the row', () => {
    const onDismiss = vi.fn();
    const transfer = item({ status: 'stalled', percent: 30 });
    const { container } = show({ transfers: [transfer], onDismiss });

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledWith(transfer.id);
    expect(container.innerHTML).toBe('');
  });

  it('hands a failed host transfer to the engine when the host dismisses the row', () => {
    const onDismiss = vi.fn();
    const transfer = item({ status: 'failed', percent: 10 });
    show({ transfers: [transfer], onDismiss });

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledWith(transfer.id);
  });

  it('keeps a saved row’s dismissal on this screen', () => {
    const onDismiss = vi.fn();
    const transfer = item({ status: 'saved', percent: 100 });
    show({ transfers: [transfer], onDismiss });

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('leaves a guest’s stalled transfer to this screen', () => {
    const onDismiss = vi.fn();
    show({ role: 'guest', transfers: [item({ status: 'stalled', percent: 30 })], onDismiss });

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(notices()).toEqual([]);
  });

  it('leaves a guest’s failed transfer to this screen', () => {
    const onDismiss = vi.fn();
    show({ role: 'guest', transfers: [item({ status: 'failed', percent: 10 })], onDismiss });

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(notices()).toEqual([]);
  });

  it('gives a receiving row no dismiss button', () => {
    show({ transfers: [item({ status: 'active', percent: 40 })] });
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it('shows a saved line, dismisses it, and shows a re-sent backup again', () => {
    const saved = item({ status: 'saved', percent: 100 });
    const view = show({ transfers: [saved] });

    const line = 'Asha’s safety copy saved and checked.It’s in your recording folder.';
    expect(notice('toast').textContent).toContain(line);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(notices()).toEqual([]);

    view.rerender(
      <BackupNotice
        role="host"
        transfers={[item({ id: saved.id, status: 'saved', percent: 100 })]}
        takeActive={false}
        unsent={false}
        downloadsHidden={false}
        {...plain}
      />
    );
    expect(notice('toast').textContent).toContain(line);
  });

  it('drops a saved line when a newer offer arrives, so it is not read as part of it', () => {
    const saved = item({ id: 'saved', status: 'saved', percent: 100 });
    const view = show({ transfers: [saved] });
    expect(notice('toast').textContent).toContain('safety copy saved');

    view.rerender(
      <BackupNotice role="host" transfers={[saved, item({ id: 'next' })]} takeActive={false} unsent={false} downloadsHidden={false} {...plain} />
    );
    expect(screen.queryByText(/safety copy saved/)).toBeNull();
    expect(screen.getByText(/offers a safety copy/)).toBeTruthy();
  });

  it('drops a guest’s saved line when the next take starts', () => {
    const saved = item({ status: 'saved', percent: 100 });
    const view = show({ role: 'guest', transfers: [saved] });
    expect(notice('toast').textContent).toContain('The host saved your safety copy');

    view.rerender(<BackupNotice role="guest" transfers={[saved]} takeActive={true} unsent={false} downloadsHidden={false} {...plain} />);
    view.rerender(<BackupNotice role="guest" transfers={[saved]} takeActive={false} unsent={false} downloadsHidden={false} {...plain} />);
    expect(notices()).toEqual([]);
  });

  it('reports a failed arrival, and a full disk in its own words', () => {
    const view = show({ transfers: [item({ status: 'failed', percent: 10 })] });
    expect(notice('alert').textContent).toContain(
      'Asha’s safety copy didn’t arrive intactAsk Asha to send it again.'
    );

    view.rerender(
      <BackupNotice
        role="host"
        transfers={[item({ status: 'failed', percent: 10, diskFull: true })]}
        takeActive={false}
        unsent={false}
        downloadsHidden={false}
        {...plain}
      />
    );
    expect(notice('alert').textContent).toContain(
      'Asha’s safety copy wasn’t savedYour disk is full. Free up space, then ask Asha to send it again.'
    );
  });

  it('tells a guest what its own transfer is doing', () => {
    const view = show({
      role: 'guest',
      transfers: [nameless({ id: 'a' }), nameless({ id: 'b', size: 500_000_000 })],
    });
    expect(
      screen.getByText('Waiting for the host to accept your safety copy. Keep this tab open.')
    ).toBeTruthy();

    view.rerender(
      <BackupNotice
        role="guest"
        transfers={[item({ status: 'active', percent: 60 })]}
        takeActive={false}
        unsent={false}
        downloadsHidden={false}
        {...plain}
      />
    );
    expect(notice('toast').textContent).toBe(
      'Sending your safety copy to the host: 60%. Keep this tab open.'
    );

    view.rerender(
      <BackupNotice role="guest" transfers={[item({ status: 'active', percent: 60 })]} takeActive unsent={false} downloadsHidden={false} {...plain} />
    );
    expect(screen.getByText('Sending is paused while this take records.')).toBeTruthy();

    view.rerender(
      <BackupNotice role="guest" transfers={[item({ status: 'stalled', percent: 15 })]} takeActive={false} unsent={false} downloadsHidden={false} {...plain} />
    );
    expect(notice('warn').textContent).toContain(
      'Lost the connection to the host at 15%Sending goes on when it’s back.'
    );

    view.rerender(
      <BackupNotice role="guest" transfers={[item({ status: 'saved', percent: 100 })]} takeActive={false} unsent={false} downloadsHidden={false} {...plain} />
    );
    expect(
      screen.getByText(
        'The host saved your safety copy and checked it. You can delete it from this device in the lobby.'
      )
    ).toBeTruthy();

    view.rerender(
      <BackupNotice role="guest" transfers={[item({ status: 'failed', percent: 15 })]} takeActive={false} unsent={false} downloadsHidden={false} {...plain} />
    );
    expect(notice('alert').textContent).toContain(
      'Your safety copy wasn’t saved on the host’s computerIt’s still on this device.'
    );
  });

  describe('a guest’s backup that was not saved and is whole only in this tab', () => {
    const failed = item({ status: 'failed', percent: 15 });
    const VISIBLE =
      'Your safety copy wasn’t saved on the host’s computerIt exists only in this tab. Download it before you close the tab.';
    const HIDDEN =
      'Your safety copy wasn’t saved on the host’s computerIt exists only in this tab. Keep the tab open; you can download it after the take.';
    const REJOIN =
      'Your safety copy wasn’t saved on the host’s computerIt’s still on this device.';

    it.each([
      ['is to be downloaded, never sent again after a rejoin', { tabOnlyIds: [BACKUP] }, VISIBLE],
      ['is to be kept until the links are there', { tabOnlyIds: [BACKUP], downloadsHidden: true }, HIDDEN],
      ['counts beside one that is whole in the browser', { tabOnlyIds: [BACKUP_2], also: true }, VISIBLE],
      ['is not one that this tab does not hold alone', { tabOnlyIds: [BACKUP_2] }, REJOIN],
    ])('%s', async (_what, { also, ...props }: { also?: boolean; tabOnlyIds: string[]; downloadsHidden?: boolean }, line) => {
      const { container } = show({
        role: 'guest',
        transfers: also ? [failed, item({ id: BACKUP_2, status: 'failed', percent: 0 })] : [failed],
        ...props,
      });
      expect(notices('alert')).toHaveLength(1);
      expect(notice('alert').textContent).toContain(line);
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  describe('the failed row', () => {
    const lost = (id: string, from?: string, over: Partial<BackupTransfer> = {}) =>
      from === undefined ? nameless({ id, status: 'failed', ...over }) : item({ id, from, status: 'failed', ...over });
    const buttons = () => Array.from(notice('alert').querySelectorAll('button, a'), (b) => b.textContent);

    it.each<[string, BackupTransfer[], string, string]>([
      ['one person, by first name', [lost('a', 'Sam Rivera'), lost('b', 'Sam Rivera')], 'Sam’s safety copy didn’t arrive intact', 'Ask Sam to send it again.'],
      ['several', [lost('a', 'Sam Rivera'), lost('b', 'Ana')], 'Safety copies from Sam and Ana didn’t arrive intact', 'Ask them to send it again.'],
      ['two people of one first name', [lost('a', 'Sam Rivera'), lost('b', 'Sam Lee')], 'Safety copies from Sam Rivera and Sam Lee didn’t arrive intact', 'Ask them to send it again.'],
      ['two of one first name and another', [lost('a', 'Sam Rivera'), lost('b', 'Ana Ortiz'), lost('c', 'Sam Lee')], 'Safety copies from Sam Rivera, Ana and Sam Lee didn’t arrive intact', 'Ask them to send it again.'],
      ['nobody known', [lost('a')], 'A guest’s safety copy didn’t arrive intact', 'Ask them to send it again.'],
      ['one known, one not', [lost('a', 'Sam'), lost('b')], 'Safety copies from Sam and a guest didn’t arrive intact', 'Ask them to send it again.'],
      [
        'several on a full disk',
        [lost('a', 'Sam', { diskFull: true }), lost('b', 'Ana')],
        'Safety copies from Sam and Ana weren’t saved',
        'Your disk is full. Free up space, then ask them to send it again.',
      ],
    ])('names whose copy it was, and whom to ask: %s', async (_, transfers, title, text) => {
      const onDismiss = vi.fn();
      const { container } = show({ transfers, onDismiss });
      expect(notice('alert').textContent).toBe(`${title}${text}Dismiss`);
      expect(await axe(container)).toHaveNoViolations();
      // The engine hears of each, which frees its name.
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(onDismiss.mock.calls).toEqual(transfers.map((t) => [t.id]));
    });

    const url = (id: string) => ({ url: `blob:${id}`, name: `${id}.mp4` });

    it.each<[string, { tabOnlyIds?: string[]; copyOf?: (id: string) => { url: string; name: string } | null; downloadsHidden?: boolean }, string | null]>([
      ['the first', { copyOf: url }, 'blob:cam'],
      ['the one that is only in this tab', { tabOnlyIds: ['wav'], copyOf: url }, 'blob:wav'],
      ['the first that this tab holds', { copyOf: (id) => (id === 'wav' ? url(id) : null) }, 'blob:wav'],
      ['none that was sent from the lobby', { copyOf: () => null }, null],
      ['none while a take records or saves', { tabOnlyIds: ['wav'], copyOf: url, downloadsHidden: true }, null],
    ])('gives a guest one failed file to download: %s', async (_, props, href) => {
      const onBackupDownloaded = vi.fn();
      const onDismiss = vi.fn();
      const { container } = show({
        role: 'guest',
        hostName: 'Maya',
        transfers: [lost('cam'), lost('wav')],
        onBackupDownloaded,
        onDismiss,
        ...props,
      });
      expect(notice('alert')).toHaveTextContent('Your safety copy wasn’t saved on Maya’s computer');
      expect(buttons()).toEqual(href ? ['Download my copy', 'Dismiss'] : ['Dismiss']);
      expect(await axe(container)).toHaveNoViolations();
      if (href) {
        const link = screen.getByRole('link', { name: 'Download my copy' });
        expect([link.getAttribute('href'), link.getAttribute('download')]).toEqual([href, `${href.slice(5)}.mp4`]);
        fireEvent.click(link);
        expect(onBackupDownloaded.mock.calls).toEqual([[href]]);
      }
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(notices()).toEqual([]);
      expect(onDismiss).not.toHaveBeenCalled();
    });
  });

  it('treats a missing role as a guest, not a host', () => {
    show({ role: null, transfers: [item({ status: 'offered' })] });
    expect(
      screen.getByText(
        'Waiting for the host to accept your safety copy. Keep this tab open.'
      )
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
  });

  it('keeps the waiting and saved lines off a guest’s screen while bytes move', () => {
    const view = show({
      role: 'guest',
      transfers: [
        item({ id: 'a', status: 'offered' }),
        item({ id: 'b', status: 'active', percent: 60 }),
      ],
    });
    expect(notice('toast').textContent).toBe(
      'Sending your safety copy to the host: 60%. Keep this tab open.'
    );

    view.rerender(
      <BackupNotice
        role="guest"
        transfers={[
          item({ id: 'c', status: 'offered' }),
          item({ id: 'd', status: 'saved', percent: 100 }),
        ]}
        takeActive={false}
        unsent={false}
        downloadsHidden={false}
        {...plain}
      />
    );
    expect(notice('toast').textContent).toBe(
      'Waiting for the host to accept your safety copy. Keep this tab open.'
    );
  });

  it('calls the disk full when any failed file ran out of space', () => {
    show({
      transfers: [
        item({ id: 'a', status: 'failed', percent: 10 }),
        item({ id: 'b', status: 'failed', percent: 10, diskFull: true }),
      ],
    });
    expect(notice('alert').textContent).toContain(
      'Asha’s safety copy wasn’t savedYour disk is full. Free up space, then ask Asha to send it again.'
    );
  });

  it('pins a failure as an alert, asks with an offer, warns of a stall, and tells the rest as toasts', async () => {
    const { container } = show({
      transfers: [
        item({ id: 'failed', status: 'failed' }),
        item({ id: 'offered' }),
        item({ id: 'active', status: 'active', percent: 40 }),
        item({ id: 'stalled', status: 'stalled', percent: 10 }),
        item({ id: 'saved', status: 'saved', percent: 100 }),
      ],
    });
    expect(notices().map((n) => n.dataset.kind)).toEqual(['alert', 'offer', 'toast', 'warn', 'toast']);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Dismiss', 'Save to folder', 'Not now', 'Stop', 'Dismiss', 'Dismiss']);
    for (const button of buttons) expect(button).toHaveAttribute('type', 'button');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps a failure alert up while a take records', () => {
    show({ transfers: [item({ status: 'failed', percent: 10 })], takeActive: true });
    expect(notice('alert').textContent).toContain(
      'Asha’s safety copy didn’t arrive intactAsk Asha to send it again.'
    );
  });

  it('calls a row without a sender name "A guest"', () => {
    const view = show({ transfers: [nameless()] });
    expect(
      screen.getByText('A guest offers a safety copy (1.5 GB)')
    ).toBeTruthy();

    view.rerender(
      <BackupNotice
        role="host"
        transfers={[nameless({ status: 'stalled', percent: 30 })]}
        takeActive={false}
        unsent={false}
        downloadsHidden={false}
        {...plain}
      />
    );
    expect(notice('warn').textContent).toContain(
      'A guest’s safety copy stopped at 30%It goes on when they are back.'
    );
  });

  it('tells a guest whose copy did not get through, in words that stay true', () => {
    show({ role: 'guest', transfers: [item({ status: 'failed', percent: 10 })] });
    expect(notice('alert').textContent).toContain(
      'Your safety copy wasn’t saved on the host’s computerIt’s still on this device.'
    );
    expect(screen.queryByText(/The host didn’t get your backup/)).toBeNull();
  });

  it('tells a tab with no role yet that the backup was not saved', () => {
    show({ role: null, transfers: [item({ status: 'failed', percent: 10 })] });
    expect(notice('alert').textContent).toContain(
      'Your safety copy wasn’t saved on the host’s computerIt’s still on this device.'
    );
  });

  it('announces a saved backup while another is still arriving', () => {
    show({
      transfers: [
        item({ id: 'a', status: 'active', percent: 40 }),
        item({ id: 'b', status: 'saved', percent: 100 }),
      ],
    });
    expect(notices().map((row) => row.textContent)).toEqual([
      'Receiving Asha’s safety copy: 40%. Keep this tab open.Stop',
      'Asha’s safety copy saved and checked.It’s in your recording folder.Dismiss',
    ]);
  });

  it('announces a saved backup while another transfer is stalled', () => {
    show({
      transfers: [
        item({ id: BACKUP, status: 'stalled', percent: 40, from: 'Asha' }),
        item({ id: BACKUP_2, status: 'saved', percent: 100, from: 'Bo' }),
      ],
    });
    expect(notices().map((row) => row.textContent)).toEqual([
      'Asha’s safety copy stopped at 40%It goes on when Asha is back.Dismiss',
      'Bo’s safety copy saved and checked.It’s in your recording folder.Dismiss',
    ]);
  });

  it('holds the guest’s saved line back while bytes are moving', () => {
    show({
      role: 'guest',
      transfers: [
        item({ id: 'a', status: 'active', percent: 60 }),
        item({ id: 'b', status: 'saved', percent: 100 }),
      ],
    });
    expect(notices().map((row) => row.textContent)).toEqual([
      'Sending your safety copy to the host: 60%. Keep this tab open.',
    ]);
  });
});

describe('BackupNotice offering a take recorded alone', () => {
  const SOLO = 'openmeet-backup-solo-1700000000000-abc-defg-hij.mp4';
  const SOLO_WAV = 'openmeet-backup-solo-audio-1700000000000-abc-defg-hij.wav';
  const CALL = 'openmeet-backup-1700000000000-abc-defg-hij.mp4';

  it('says the files were recorded on their own when every one was', () => {
    show({
      transfers: [item({ id: SOLO }), item({ id: SOLO_WAV, kind: 'audio', size: 500_000_000 })],
    });
    expect(
      screen.getByText('Asha offers a recording made alone (2.0 GB)')
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save to folder' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
  });

  it('names several senders', () => {
    show({ transfers: [item({ id: SOLO, from: 'Asha' }), item({ id: SOLO_WAV, from: 'Ben' })] });
    expect(
      screen.getByText(`Asha and Ben offer recordings made alone (${formatBytes(3_000_000_000)})`)
    ).toBeTruthy();
  });

  it('keeps the usual sentence when a call backup is offered with them', () => {
    show({ transfers: [item({ id: SOLO }), item({ id: CALL })] });
    expect(
      screen.getByText('Asha offers a safety copy (3.0 GB)')
    ).toBeTruthy();
  });
});

describe('a safety copy and the take it is of', () => {
  const MB = 1_000_000;
  const start = 1_700_000_000_000;
  const takes = [
    takeEntry({ take: 3, startedAt: start - 600_000 }),
    takeEntry({ take: 4, startedAt: start }),
  ];
  const copy = (at: number, over: Partial<BackupTransfer> = {}) =>
    item({ id: `openmeet-backup-${at}-abc-defg-hij.mp4`, size: 3 * MB, from: 'Sam Rivera', ...over });
  const sam = [copy(start + 200), copy(start + 201, { id: `openmeet-backup-audio-${start + 201}-abc-defg-hij.wav`, kind: 'audio' })];

  it('is offered with its take, the sender’s initials and the folder, in one row for all of its files', async () => {
    const onAccept = vi.fn();
    const { container } = show({ transfers: sam, takes, folderName: 'Podcast', onAccept });
    expect(notice('offer')).toHaveTextContent(
      'SRSam offers a safety copy of Take 4 (6 MB)It’s checked and saved in Podcast.Save to PodcastNot now'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save to Podcast' }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['no take fits', [copy(start + 90_000)], 'Sam offers a safety copy (3 MB)'],
    ['the files are of two takes', [copy(start), copy(start - 600_000)], 'Sam offers a safety copy (6 MB)'],
    ['one of the files fits none', [copy(start), copy(start + 90_000)], 'Sam offers a safety copy (6 MB)'],
    ['two people send', [copy(start), copy(start + 1, { from: 'Ana' })], 'Sam and Ana offer safety copies (6 MB)'],
    ['two people of one first name send', [copy(start, { from: 'Sam Rivera' }), copy(start + 1, { from: 'Sam Lee' })], 'Sam Rivera and Sam Lee offer safety copies (6 MB)'],
  ])('is offered without a number when %s', (_when, transfers, title) => {
    show({ transfers, takes });
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByText('It’s checked and saved in the folder you choose.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save to folder' })).toBeInTheDocument();
  });

  it.each([
    ['its take', sam, 'Sam’s copy of Take 4 saved and checked.'],
    ['no take when none fits', [copy(start + 90_000)], 'Sam’s safety copy saved and checked.'],
    ['two people', [copy(start), copy(start + 1, { from: 'Ana' })], 'Sam’s and Ana’s safety copies saved and checked.'],
  ])('is said to be saved with %s and the folder', (_what, transfers, title) => {
    show({ transfers: transfers.map((t) => ({ ...t, status: 'saved' as const, folderName: 'Podcast' })), takes });
    expect(notice('toast')).toHaveTextContent(`${title}It’s in Podcast.`);
  });
});

describe('a guest whose copy the host put off', () => {
  const later = item({ status: 'failed', declined: true });

  it('reads that the host takes it later, and nothing red', async () => {
    const { container } = show({ role: 'guest', transfers: [later], hostName: 'Maya', onDownload: vi.fn() });
    expect(notices().map((n) => n.textContent)).toEqual([
      'Maya will take it laterYour safety copy stays in this browser. To offer it again, open the room link and press Send to host.Dismiss',
    ]);
    expect(notice('toast')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(notices()).toEqual([]);
  });

  it('is asked to download one that is only in this tab, as long as the links are there', () => {
    const onDownload = vi.fn();
    const only = { role: 'guest' as const, transfers: [later], tabOnlyIds: [BACKUP], onDownload };
    const { unmount } = show(only);
    expect(notice('toast')).toHaveTextContent('The host will take it laterIt’s only in this tab. Download it before you close it.');
    fireEvent.click(screen.getByRole('button', { name: 'Download my copy' }));
    expect(onDownload).toHaveBeenCalledTimes(1);
    unmount();
    show({ ...only, downloadsHidden: true });
    expect(screen.queryByRole('button', { name: 'Download my copy' })).toBeNull();
  });

  it('still reads the red words about another copy that did not get through', () => {
    show({ role: 'guest', transfers: [later, item({ id: BACKUP_2, status: 'failed' })], tabOnlyIds: [BACKUP] });
    expect(notices().map((n) => n.dataset.kind)).toEqual(['alert', 'toast']);
    expect(notice('alert')).toHaveTextContent('Your safety copy wasn’t saved on the host’s computerIt’s still on this device.');
  });
});

describe('the guest may delete the backup', () => {
  const SAVED = 'The host saved your safety copy and checked it. You can delete it from this device in the lobby.';
  const done = item({ id: 'a', status: 'saved', percent: 100 });
  const lost = item({ id: 'b', status: 'failed', percent: 15 });

  it('only when every one was saved, and Dismiss on a failed one does not change that', () => {
    show({ role: 'guest', transfers: [done, lost] });
    expect(notice('alert').textContent).toContain('It’s still on this device');
    expect(screen.queryByText(SAVED)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(notices()).toEqual([]);
  });

  it('when the one that failed was sent again and saved', () => {
    const again = item({ id: 'b', status: 'saved', percent: 100 });
    show({ role: 'guest', transfers: [done, lost, again] });
    expect(screen.getByText(SAVED)).toBeTruthy();
  });

  it('not when the one that was saved failed when it was sent again', () => {
    show({ role: 'guest', transfers: [item({ id: 'b', status: 'saved', percent: 100 }), lost] });
    expect(screen.queryByText(SAVED)).toBeNull();
  });

  it('whatever became of a file that is no backup', () => {
    show({ role: 'guest', transfers: [done, item({ id: 'c', kind: 'file', status: 'failed' })] });
    expect(screen.getByText(SAVED)).toBeTruthy();
  });

  it('not while one could not be offered at all', () => {
    show({ role: 'guest', transfers: [done], unsent: true });
    expect(notices()).toEqual([]);
  });
});

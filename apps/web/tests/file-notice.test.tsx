import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { FileNotice } from '@/components/FileNotice';
import { BackupNotice } from '@/components/BackupNotice';
import type { BackupTransfer } from '@/hooks/backup-return';
import { notice, notices } from './helpers/notices';
import { axe } from './helpers/axe';

const file = (over: Partial<BackupTransfer> = {}): BackupTransfer => ({
  id: 'file-1',
  kind: 'file',
  size: 1_200_000,
  status: 'offered',
  percent: 0,
  from: 'Asha',
  name: 'shared_asha_headshot.jpg',
  ...over,
});

const backup: BackupTransfer = {
  id: 'openmeet-backup-1700000000000-abc-defg-hij.mp4',
  kind: 'camera',
  size: 5_000_000,
  status: 'offered',
  percent: 0,
  from: 'Asha',
};

/** The same file as its sender's page holds it: its own name, and no sender. */
function mine(over: Partial<BackupTransfer> = {}): BackupTransfer {
  const { from: _from, ...rest } = file({ name: 'Headshot.JPG', ...over });
  return rest;
}

function show(props: {
  role?: 'host' | 'guest';
  transfers: BackupTransfer[];
  takeActive?: boolean;
  onAccept?: (shown: BackupTransfer[]) => void;
  onDecline?: (shown: BackupTransfer[]) => void;
  onDismiss?: (id: string) => void;
  onStop?: (id: string) => void;
  folderName?: string;
  hostName?: string;
}) {
  return render(
    <FileNotice
      hostName={props.hostName ?? null}
      folderName={props.folderName ?? null}
      role={props.role ?? 'host'}
      transfers={props.transfers}
      takeActive={props.takeActive ?? false}
      onAccept={props.onAccept}
      onDecline={props.onDecline}
      onDismiss={props.onDismiss}
      onStop={props.onStop}
    />
  );
}

describe('FileNotice, on the host', () => {
  it('asks about the offered files by name and size, and hands each answer the files it showed', () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    const a = file();
    const b = file({ id: 'file-2', name: 'shared_asha_bio.txt', size: 800_000 });
    show({ transfers: [a, backup, b], onAccept, onDecline });

    expect(notice('offer')).toHaveTextContent(
      'Asha wants to send you 2 filesshared_asha_headshot.jpg, shared_asha_bio.txt · 2 MB'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save to folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onAccept.mock.calls).toEqual([[[a, b]]]);
    expect(onDecline.mock.calls).toEqual([[[a, b]]]);
    // The objects the list holds, not copies: the engine compares by identity.
    expect(onAccept.mock.calls[0]![0][0]).toBe(a);
    expect(onDecline.mock.calls[0]![0][1]).toBe(b);
  });

  it('names every sender when the files come from more than one person', () => {
    show({
      transfers: [file(), file({ id: 'file-2', from: 'Bo', name: 'shared_bo_bio.txt', size: 800_000 })],
    });
    expect(notice('offer')).toHaveTextContent(
      'Asha and Bo want to send you 2 filesshared_asha_headshot.jpg, shared_bo_bio.txt · 2 MB'
    );
    // No one face stands for both.
    expect(notice('offer')).toHaveTextContent(/^Asha/);
  });

  it('shows the face and the full name of one sender, and sets names of people and files apart', async () => {
    const { container } = show({ transfers: [file({ from: 'Sam Rivera', name: 'notes.pdf', size: 2_000_000 })] });
    expect(notice('offer').textContent).toBe('SRSam Rivera wants to send you a filenotes.pdf · 2 MBSave to folderNot now');
    expect(Array.from(notice('offer').querySelectorAll('bdi'), (b) => b.textContent)).toEqual(['Sam Rivera', 'notes.pdf']);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('names the folder on its button, cut when it is long', () => {
    const { rerender } = show({ transfers: [file()], folderName: 'Podcast' });
    expect(screen.getByRole('button', { name: 'Save to Podcast' })).toHaveTextContent('Save to Podcast');
    rerender(<FileNotice hostName={null} folderName="Podcast season three, raw recordings" role="host" transfers={[file()]} takeActive={false} />);
    expect(screen.getByRole('button', { name: 'Save to Podcast season three, raw recordings' }).textContent).toBe(
      'Save to Podcast season three…'
    );
  });

  it('asks about an offer that came in a take only once it is saved', () => {
    const during = [file({ from: 'Sam' })];
    const { rerender } = show({ transfers: during, takeActive: true });
    expect(notices()).toEqual([]);
    rerender(<FileNotice hostName={null} folderName={null} role="host" transfers={during} takeActive={false} />);
    expect(notice('offer')).toHaveTextContent('Sam wants to send you a file');
  });

  it('shows a picked file here and not among the backups, and a backup the other way round', () => {
    const { container, unmount } = show({ transfers: [backup] });
    expect(container.innerHTML).toBe('');
    unmount();

    const among = render(<BackupNotice role="host" transfers={[file()]} takeActive={false} unsent={false} downloadsHidden={false} hostName={null} copyOf={() => null} folderName={null} takes={[]} />);
    expect(among.container.innerHTML).toBe('');
  });

  it('does not ask while a take records or saves', () => {
    show({ transfers: [file()], takeActive: true });
    expect(screen.queryByText(/wants to send you/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
  });

  it('shows a file that is arriving with Stop, and one that stopped with a Dismiss that reaches the engine', () => {
    const onStop = vi.fn();
    const onDismiss = vi.fn();
    show({
      transfers: [
        file({ status: 'active', percent: 40 }),
        file({ id: 'file-2', status: 'stalled', percent: 10 }),
      ],
      onStop,
      onDismiss,
    });

    expect(notice('toast').textContent).toBe('Receiving Asha’s file: 40%. Keep this tab open.Stop');
    expect(notice('warn').textContent).toBe(
      'Asha’s file stopped at 10%It goes on if Asha’s connection comes back.Dismiss'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop.mock.calls).toEqual([['file-1']]);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss.mock.calls).toEqual([['file-2']]);
    expect(notices()).toHaveLength(1);
  });

  it('keeps the percent out of the screen reader, so a live region is not read for every point', () => {
    show({ transfers: [file({ status: 'active', percent: 40 })], onStop: vi.fn() });
    expect(screen.getByText('40%')).toHaveAttribute('aria-hidden', 'true');
  });

  it('says whose saved file it is and where, and says of one that was not saved that nothing was kept', () => {
    const onDismiss = vi.fn();
    show({
      transfers: [
        file({ status: 'saved', percent: 100, name: 'shared_asha_headshot_2.jpg' }),
        file({ id: 'file-2', status: 'failed' }),
      ],
      onDismiss,
    });

    expect(notice('toast').textContent).toBe(
      'Asha’s file saved and checked.It’s in your recording folder.Dismiss'
    );
    const alert = notice('alert');
    expect(alert.textContent).toBe(
      'Asha’s file wasn’t savedNothing of it was kept, so ask Asha to send it again.Dismiss'
    );
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss.mock.calls).toEqual([['file-2']]);
    expect(notices('alert')).toEqual([]);
  });

  it('names the folder on saved files and separates two folders so dismissing one leaves the other', () => {
    show({
      transfers: [
        file({ id: 'a', status: 'saved', percent: 100, name: 'one.jpg', folderName: 'Folder A' }),
        file({ id: 'b', status: 'saved', percent: 100, name: 'two.jpg', folderName: 'Folder B' }),
      ],
    });
    const rowA = screen.getByText('It’s in Folder A.').closest<HTMLElement>('[data-kind="toast"]')!;
    expect(screen.getByText('It’s in Folder B.')).toBeInTheDocument();
    fireEvent.click(within(rowA).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('It’s in Folder A.')).toBeNull();
    expect(screen.getByText('It’s in Folder B.')).toBeInTheDocument();
  });

  it('asks with an offer, and passes axe with a notice in every state', async () => {
    const { container } = show({
      transfers: (['failed', 'offered', 'active', 'stalled', 'saved'] as const).map((status) => file({ id: status, status })),
    });
    expect(notices().map((n) => n.dataset.kind)).toEqual(['alert', 'offer', 'toast', 'warn', 'toast']);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each<[string, (string | undefined)[], string, string, string]>([
    ['two of one person', ['Sam Rivera', 'Sam Rivera'], '2 files from Sam saved and checked.They’re in your recording folder.', 'Receiving 2 files from Sam: 40%. Keep this tab open.', '2 files from Sam stopped at 40%They go on if Sam’s connection comes back.'],
    ['of two people of one first name', ['Sam Rivera', 'Sam Lee'], '2 files from Sam Rivera and Sam Lee saved and checked.They’re in your recording folder.', 'Receiving 2 files from Sam Rivera and Sam Lee: 40%. Keep this tab open.', '2 files from Sam Rivera and Sam Lee stopped at 40%They go on if their connections come back.'],
    ['of two people', ['Sam', 'Ana'], '2 files from Sam and Ana saved and checked.They’re in your recording folder.', 'Receiving 2 files from Sam and Ana: 40%. Keep this tab open.', '2 files from Sam and Ana stopped at 40%They go on if their connections come back.'],
    ['of nobody known', [undefined], 'A guest’s file saved and checked.It’s in your recording folder.', 'Receiving a guest’s file: 40%. Keep this tab open.', 'A guest’s file stopped at 40%It goes on if their connection comes back.'],
  ])('says whose files they are: %s', (_, from, saved, active, stalled) => {
    for (const [status, words, button] of [['saved', saved, 'Dismiss'], ['active', active, 'Stop'], ['stalled', stalled, 'Dismiss']] as const) {
      const { unmount } = show({
        transfers: from.map((name, i) => ({ ...mine({ id: `f${i}`, status, percent: 40 }), ...(name && { from: name }) })),
      });
      expect(notices()[0]!.textContent).toBe(words + button);
      unmount();
    }
  });

  it('names a full disk as the reason', () => {
    show({ transfers: [file({ status: 'failed', diskFull: true })] });
    expect(notice('alert').textContent).toBe(
      'Asha’s file wasn’t savedYour disk is full. Free up space, then ask Asha to send it again.Dismiss'
    );
  });

  it.each<[string, (string | undefined)[], string]>([
    ['two of one person', ['Asha Rao', 'Asha Rao'], 'Asha’s files weren’t savedNothing of them was kept, so ask Asha to send them again.Dismiss'],
    ['of two people', ['Asha', 'Bo'], 'Files from Asha and Bo weren’t savedNothing of them was kept, so ask them to send them again.Dismiss'],
    ['of nobody known', [undefined], 'A guest’s file wasn’t savedNothing of it was kept, so ask them to send it again.Dismiss'],
  ])('says whose files were not saved: %s', (_, from, words) => {
    show({ transfers: from.map((name, i) => ({ ...mine({ id: `f${i}`, status: 'failed' }), ...(name && { from: name }) })) });
    expect(notice('alert').textContent).toBe(words);
  });
});

describe('FileNotice, for the person who sent the file', () => {
  it('says the file waits for the host, during a take as well, and offers no answer', () => {
    const { rerender } = show({ role: 'guest', transfers: [mine()] });
    const waiting =
      'Waiting for the host to acceptHeadshot.JPG · 1 MB If a take is running, the host sees this when it ends. Keep this tab open.';
    expect(notice('toast').textContent).toBe(waiting);
    expect(notice('toast').querySelector('.animate-spin')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('button')).toBeNull();

    rerender(<FileNotice hostName={null} folderName={null} role="guest" transfers={[mine()]} takeActive />);
    expect(notice('toast').textContent).toBe(waiting);
  });

  it('names the host while the file waits, and passes axe', async () => {
    const { container } = show({ role: 'guest', hostName: 'Maya', transfers: [mine({ name: 'notes.pdf', size: 2_000_000 })] });
    expect(notice('toast').textContent).toBe(
      'Waiting for Maya to acceptnotes.pdf · 2 MB If a take is running, Maya sees this when it ends. Keep this tab open.'
    );
    expect(Array.from(notice('toast').querySelectorAll('bdi'), (b) => b.textContent)).toEqual(['Maya', 'notes.pdf', 'Maya']);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the percent while it sends, and that it is paused while a take records here', () => {
    const sending = [mine({ status: 'active', percent: 40 })];
    const { rerender } = show({ role: 'guest', transfers: sending });
    expect(notice('toast').textContent).toBe(
      'Sending your file to the host: 40%. Keep this tab open.'
    );
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();

    rerender(<FileNotice hostName={null} folderName={null} role="guest" transfers={sending} takeActive />);
    expect(notice('toast').textContent).toBe(
      'Sending is paused while this take records.'
    );
  });

  it('says how each file ended, and tells the engine nothing when a row is sent away', () => {
    const onDismiss = vi.fn();
    show({
      role: 'guest',
      transfers: [
        mine({ status: 'saved', percent: 100 }),
        mine({ id: 'file-2', status: 'failed', name: 'bio.txt' }),
        mine({ id: 'file-3', status: 'stalled', percent: 30, name: 'slides.pdf' }),
      ],
      onDismiss,
    });

    expect(notices('alert')).toEqual([]);
    const [refused, lost] = notices('warn') as [HTMLElement, HTMLElement];
    expect(refused.textContent).toBe('The host didn’t save your fileYou can send it again.Dismiss');
    expect(lost.textContent).toBe(
      'Sending your file stopped at 30%It goes on when the connection to the host is back.Dismiss'
    );
    expect(notice('toast').textContent).toBe('The host saved your file.Dismiss');
    fireEvent.click(within(refused).getByRole('button', { name: 'Dismiss' }));
    fireEvent.click(within(lost).getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(notices()).toHaveLength(1);
  });

  it('names the host who did not save it', () => {
    show({ role: 'guest', hostName: 'Maya', transfers: [mine({ status: 'failed' })] });
    expect(notice('warn').textContent).toBe('Maya didn’t save your fileYou can send it again.Dismiss');
  });
});

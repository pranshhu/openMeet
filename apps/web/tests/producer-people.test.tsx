import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { axe } from './helpers/axe';
import { baseProps, bobPeer, patPeer } from './helpers/call-stage';

const on = { micOn: true, camOn: true, screenSharing: false };
const maya = { peerId: 'p-maya', name: 'Maya Chen', stream: null, role: 'host' as const, presence: on };
const bob = { ...bobPeer, presence: { ...on, micOn: false } };
const left = { peerId: 'p-ana', name: 'Ana', stream: null, role: 'guest' as const, presence: { ...on, camOn: false }, notRecorded: true };
const pad = { peerId: 'p-pad', name: 'Maya’s laptop', stream: null, role: 'guest' as const, companion: true };
// As RoomView draws it: the host's handlers are on every page.
const producer = {
  ...baseProps,
  role: 'producer' as const,
  canRecord: false,
  remotePeers: [maya, bob, patPeer, pad, left],
  onMutePeer: vi.fn(),
  onAskPeer: vi.fn(() => true),
  onRemovePeer: vi.fn(),
  onAdmit: vi.fn(),
};
const key = () => screen.queryByRole('button', { name: 'People' });
const rows = () => within(screen.getByRole('list')).getAllByRole('group').map((g) => g.getAttribute('aria-label'));

afterEach(() => vi.unstubAllGlobals());

describe('the People list of a producer', () => {
  it('names everybody else with their role and what they send, and offers nothing to do', async () => {
    const { container } = render(<CallStage {...producer} />);
    fireEvent.click(key()!);
    const panel = within(screen.getByRole('tabpanel', { name: 'People' }));
    expect(rows()).toEqual([
      'Maya Chen, Host: microphone on, camera on',
      'Bob, Guest 1: microphone off, camera on',
      'Pat, Producer 2: no microphone, no camera, not recorded',
      'Maya’s laptop, Present only: no microphone, no camera',
      'Ana, Guest 3: microphone on, camera off, not recorded',
    ]);
    // Counted as the status bar does: with the producer, and without the second device.
    expect(panel.getByRole('heading', { name: 'In the call · 5' })).toBeInTheDocument();
    expect(within(screen.getByTestId('status-bar')).getByText(/people in the call$/).parentElement).toHaveTextContent(/^5 /);
    expect(panel.queryByRole('button')).toBeNull();
    expect(panel.queryByText(/Waiting|Room access|recorded in takes|\(you\)/i)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('puts the focus on the selected tab, and can be scrolled with the keyboard', () => {
    render(<CallStage {...producer} />);
    fireEvent.click(key()!);
    expect(screen.getByRole('tab', { name: 'People' })).toHaveFocus();
    expect(screen.getByRole('list').closest('[tabindex="0"]')).not.toBeNull();
  });

  it('says nothing of being recorded while a take runs either', () => {
    render(<CallStage {...producer} roomRecording />);
    fireEvent.click(key()!);
    expect(rows()[0]).toBe('Maya Chen, Host: microphone on, camera on');
    expect(screen.queryByText(/recorded in takes/i)).toBeNull();
  });

  it('is there only while somebody else is', () => {
    const { rerender } = render(<CallStage {...producer} remotePeers={[]} />);
    expect(key()).toBeNull();
    rerender(<CallStage {...producer} remotePeers={[pad]} />);
    expect(key()).toBeInTheDocument();
    fireEvent.click(key()!);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Chat', 'People', 'Show']);
    rerender(<CallStage {...producer} remotePeers={[]} />);
    expect(screen.queryByRole('tabpanel', { name: 'People' })).toBeNull();
  });

  it('is not given to a guest or a Present-only device', () => {
    const { rerender } = render(<CallStage {...producer} role="guest" />);
    expect(key()).toBeNull();
    rerender(<CallStage {...producer} role="guest" companion />);
    expect(key()).toBeNull();
  });

  it('is a sheet on a phone, with the same list', async () => {
    vi.stubGlobal('matchMedia', (query: string) =>
      Object.assign(new EventTarget(), { matches: query === '(max-width: 639px)', media: query })
    );
    const { container } = render(<CallStage {...producer} />);
    fireEvent.click(key()!);
    expect(within(screen.getByRole('dialog', { name: 'People' })).getAllByRole('group')).toHaveLength(5);
    expect(screen.queryByRole('button', { name: /^More for/ })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });
});

it('tells a producer who shares a screen that it is not recorded, in a take too', () => {
  const { rerender } = render(<CallStage {...producer} screenSharing />);
  expect(screen.getByText('Your screen isn’t recorded.')).toBeInTheDocument();
  rerender(<CallStage {...producer} screenSharing roomRecording />);
  expect(screen.getByText('Your screen isn’t recorded.')).toBeInTheDocument();
  expect(screen.queryByText(/screen is (recorded|saved)/)).toBeNull();
});

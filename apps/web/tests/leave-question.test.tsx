import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { baseProps } from './helpers/call-stage';
import { axe } from './helpers/axe';

const leaveKey = () => screen.getByRole('button', { name: 'Leave call' });
const question = () => screen.queryByRole('alertdialog');
const answer = (name: string) =>
  act(async () => void fireEvent.click(within(question()!).getByRole('button', { name })));

describe('CallStage: Leave asks first while a take runs', () => {
  it.each([
    [
      'the host',
      { role: 'host' as const, take: 2 },
      ['End Take 2 and leave?', 'Everyone stops recording, and Take 2 is saved first.', 'End & leave'],
    ],
    [
      'the host of a take with no number',
      { role: 'host' as const },
      ['End the take and leave?', 'Everyone stops recording, and the take is saved first.', 'End & leave'],
    ],
    ['a guest', { role: 'guest' as const }, ['Leave the call?', 'Your recording stops now.', 'Leave']],
  ])('asks %s, stays on Stay and on Escape, and leaves once on yes', async (_who, props, [title, body, yes]) => {
    const onLeave = vi.fn();
    const { container } = render(<CallStage {...baseProps} {...props} phase="recording" onLeave={onLeave} />);
    leaveKey().focus();
    fireEvent.click(leaveKey());
    expect(question()).toHaveAccessibleName(title);
    expect(question()!.style.width).toBe('480px');
    expect(within(question()!).getByText(body!)).toBeInTheDocument();
    expect(within(question()!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Stay', yes]);
    expect(within(question()!).getByRole('button', { name: 'Stay' })).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
    await answer('Stay');
    expect(question()).toBeNull();

    fireEvent.click(leaveKey());
    await act(async () => void fireEvent.keyDown(document.activeElement!, { key: 'Escape' }));
    expect(question()).toBeNull();
    expect(onLeave).not.toHaveBeenCalled();

    fireEvent.click(leaveKey());
    await answer(yes!);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  // A second save would tear down the connections the last seconds come on.
  it('closes the question and leaves nobody when the take ends behind it', async () => {
    const onLeave = vi.fn();
    const { rerender } = render(<CallStage {...baseProps} phase="recording" onLeave={onLeave} />);
    fireEvent.click(leaveKey());
    await act(async () => rerender(<CallStage {...baseProps} phase="finalizing" onLeave={onLeave} />));
    expect(question()).toBeNull();
    expect(onLeave).not.toHaveBeenCalled();
  });

  it('does not leave on a yes that comes in once the take is being saved', async () => {
    const onLeave = vi.fn();
    const { rerender } = render(<CallStage {...baseProps} phase="recording" onLeave={onLeave} />);
    fireEvent.click(leaveKey());
    await act(async () => {
      fireEvent.click(within(question()!).getByRole('button', { name: 'End & leave' }));
      rerender(<CallStage {...baseProps} phase="finalizing" onLeave={onLeave} />);
    });
    expect(onLeave).not.toHaveBeenCalled();
  });

  it('asks a Present-only device only while its screen is shared', () => {
    const onLeave = vi.fn();
    const deck = { ...baseProps, role: 'guest' as const, companion: true, phase: 'recording' as const, onLeave };
    const { rerender } = render(<CallStage {...deck} screenSharing />);
    fireEvent.click(leaveKey());
    expect(question()).toHaveAccessibleName('Leave the call?');
    fireEvent.click(within(question()!).getByRole('button', { name: 'Stay' }));
    rerender(<CallStage {...deck} />);
    fireEvent.click(leaveKey());
    expect(question()).toBeNull();
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['before a take', { phase: 'in-call' as const }],
    ['after a take', { phase: 'done' as const }],
    ['in a take that leaves this person out', { role: 'guest' as const, phase: 'in-call' as const, roomRecording: true, notRecorded: true }],
  ])('leaves at once %s', (_when, props) => {
    const onLeave = vi.fn();
    render(<CallStage {...baseProps} {...props} onLeave={onLeave} />);
    fireEvent.click(leaveKey());
    expect(question()).toBeNull();
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('leaves the folder question of the next take open when the phase changes under it', async () => {
    const props = { ...baseProps, folderName: null, onChooseFolder: vi.fn() };
    const { rerender } = render(<CallStage {...props} phase="done" />);
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    await act(async () => rerender(<CallStage {...props} phase="in-call" />));
    expect(question()).toHaveAccessibleName('Choose where to save this recording');
  });
});

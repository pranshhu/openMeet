import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { MediaBoardPanel } from '@/components/MediaBoardPanel';
import { fakeBoard } from './board-fakes';
import { axe } from './helpers/axe';

const intro = { id: 'pad-1', name: 'intro.wav', durationMs: 2500 };
const bed = { id: 'pad-1', name: 'bed.wav', durationMs: 2500 };
const pad = (name: string) => screen.getByTitle(name);
const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');
const INTO_VIDEO = 'Sounds mix into your video’s audio, not into your studio audio.';
const ADDS_MARKER = 'Each sound you play adds a marker during a take.';

describe('MediaBoardPanel', () => {
  it('clears the decode error once a valid file loads', async () => {
    const board = fakeBoard();
    render(<MediaBoardPanel board={board} marks onFire={() => {}} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;

    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'fake-audio.bad')] } });
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not decode fake-audio.bad. Use WAV, MP3, or M4A.');

    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'sting.wav')] } });
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('sting.wav')).toBeInTheDocument();
  });

  it('opens the system’s picker from Add a sound, for several audio files', () => {
    render(<MediaBoardPanel board={fakeBoard()} marks onFire={() => {}} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const opened = vi.spyOn(input, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Add a sound' }));
    expect(opened).toHaveBeenCalledTimes(1);
    expect(input).toHaveAttribute('accept', 'audio/*');
    expect(input.multiple).toBe(true);
  });

  it('has no frame, title or close button of its own', () => {
    render(<MediaBoardPanel board={fakeBoard([intro])} marks onFire={() => {}} />);
    expect(screen.queryByText('Media board')).toBeNull();
    expect(screen.queryByRole('button', { name: /close/i })).toBeNull();
  });

  it('still shows a pad as playing after close and reopen, clears it when the pad ends, and gives its listener back', () => {
    const board = fakeBoard([intro]);
    const first = render(<MediaBoardPanel board={board} marks onFire={() => {}} />);
    fireEvent.click(pad('intro.wav'));
    expect(pad('intro.wav')).toHaveTextContent('Playing');

    first.unmount();
    expect(board.listeners.size).toBe(0);
    render(<MediaBoardPanel board={board} marks onFire={() => {}} />);
    expect(pad('intro.wav')).toHaveTextContent('Playing');

    act(() => board.finish('pad-1'));
    expect(pad('intro.wav')).not.toHaveTextContent('Playing');
  });

  it('says "Playing" in the place of the length on a white pad with another icon', () => {
    render(<MediaBoardPanel board={fakeBoard([intro])} marks onFire={() => {}} />);
    const icon = () => pad('intro.wav').querySelector('svg')!.innerHTML;
    const idle = icon();
    expect(pad('intro.wav')).toHaveTextContent('2.5 s');
    expect(pad('intro.wav')).toHaveClass('bg-control');
    fireEvent.click(pad('intro.wav'));
    expect(pad('intro.wav')).toHaveTextContent('Playing');
    expect(pad('intro.wav')).not.toHaveTextContent('2.5 s');
    expect(pad('intro.wav')).toHaveClass('bg-primary');
    expect(icon()).not.toBe(idle);
  });

  it('fires a pad on click and stops it on the next click', () => {
    const board = fakeBoard([intro]);
    const fired: string[] = [];
    render(<MediaBoardPanel board={board} marks onFire={(n) => fired.push(n)} />);

    fireEvent.click(pad('intro.wav'));
    expect(board.isPlaying('pad-1')).toBe(true);
    expect(fired).toEqual(['intro.wav']);

    fireEvent.click(pad('intro.wav'));
    expect(board.isPlaying('pad-1')).toBe(false);
    expect(pad('intro.wav')).toHaveTextContent('2.5 s');
    expect(fired).toEqual(['intro.wav']);
  });

  it.each([
    ['Loop', 'Repeat until stopped', 'loop'],
    ['Fade', 'Fade in when fired, fade out when stopped', 'fade'],
  ] as const)('sets a pad to %s without firing it, and keeps it after close and reopen', (word, title, key) => {
    const board = fakeBoard([bed]);
    const fired: string[] = [];
    const name = `${word} bed.wav`;
    const first = render(<MediaBoardPanel board={board} marks onFire={(n) => fired.push(n)} />);
    const toggle = screen.getByRole('button', { name });
    expect(toggle).toHaveTextContent(word);
    expect(toggle).toHaveAttribute('title', title);
    expect(pressed(name)).toBe('false');

    fireEvent.click(toggle);
    expect(board.pads[0]?.[key]).toBe(true);
    expect(pressed(name)).toBe('true');
    // Lit white, as a pad that plays is.
    expect(screen.getByRole('button', { name })).toHaveClass('bg-primary');
    expect(board.isPlaying('pad-1')).toBe(false);
    expect(fired).toEqual([]);

    first.unmount();
    render(<MediaBoardPanel board={board} marks onFire={() => {}} />);
    expect(pressed(name)).toBe('true');
    fireEvent.click(screen.getByRole('button', { name }));
    expect(board.pads[0]?.[key]).toBe(false);
    expect(pressed(name)).toBe('false');
    expect(screen.getByRole('button', { name })).not.toHaveClass('bg-primary');
  });

  // Lit or not was colour alone; a screen reader couldn't tell a pad was playing.
  it('tells assistive tech whether a pad is playing', () => {
    render(<MediaBoardPanel board={fakeBoard([intro])} marks onFire={() => {}} />);
    expect(pad('intro.wav')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pad('intro.wav'));
    expect(pad('intro.wav')).toHaveAttribute('aria-pressed', 'true');
  });

  it('cuts a long name short beside a whole "Playing", and keeps the whole name in its title', () => {
    const name = `${'a'.repeat(200)}.wav`;
    render(<MediaBoardPanel board={fakeBoard([{ ...intro, name }])} marks onFire={() => {}} />);
    fireEvent.click(pad(name));
    expect(screen.getByText(name)).toHaveClass('truncate');
    expect(screen.getByText('Playing')).toHaveClass('whitespace-nowrap');
  });

  it('puts the pads first, then Add a sound, the ready sounds and the notes', () => {
    render(<MediaBoardPanel board={fakeBoard([intro])} marks midTake onFire={() => {}} />);
    const order = [
      screen.getByRole('group', { name: 'Sounds' }),
      screen.getByRole('button', { name: 'Add a sound' }),
      screen.getByRole('group', { name: 'Ready sounds' }),
      screen.getByText(INTO_VIDEO),
      screen.getByText(ADDS_MARKER),
    ];
    order.slice(1).forEach((el, i) =>
      expect(order[i]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    );
    expect(within(order[0]!).getByTitle('intro.wav')).toBeInTheDocument();
  });

  it('says nothing about markers to a person whose markers the host drops', () => {
    render(<MediaBoardPanel board={fakeBoard()} marks={false} onFire={() => {}} />);
    expect(screen.getByText(INTO_VIDEO)).toBeInTheDocument();
    expect(screen.queryByText(ADDS_MARKER)).toBeNull();
  });

  it('says that there are no sounds where no board could be made, and nothing else', () => {
    const { container } = render(<MediaBoardPanel board={null} marks midTake micOffInTake onFire={() => {}} />);
    expect(container).toHaveTextContent(/^Sounds aren’t available in this call\.$/);
    expect(container.querySelector('button, input')).toBeNull();
  });

  it('passes axe empty, and with a pad that plays', async () => {
    const { container, rerender } = render(<MediaBoardPanel key="empty" board={fakeBoard()} marks onFire={() => {}} />);
    expect(await axe(container)).toHaveNoViolations();
    rerender(<MediaBoardPanel key="pads" board={fakeBoard([intro])} marks onFire={() => {}} />);
    fireEvent.click(pad('intro.wav'));
    expect(await axe(container)).toHaveNoViolations();
  });
});

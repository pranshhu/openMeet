import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Segmented } from '@/components/ui/Segmented';
import { axe } from './helpers/axe';

const QUALITY = [
  { value: '720p', label: '720p' },
  { value: '1080p', label: '1080p' },
  { value: '1440p', label: '1440p' },
  { value: '4k', label: '4K' },
];

const RATES = [
  { value: '24', label: '24 fps' },
  { value: '25', label: '25 fps' },
  { value: '29.97', label: '29.97 fps' },
  { value: '30', label: '30 fps' },
  { value: '50', label: '50 fps' },
  { value: '60', label: '60 fps' },
];

describe('Segmented', () => {
  it('renders a named radiogroup of native radios sharing one name, with distinct names across groups', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <div className="theme-dark">
        <Segmented label="Quality" options={QUALITY} value="1080p" onChange={onChange} />
        <Segmented
          label="Shape"
          options={[
            { value: 'landscape', label: 'Landscape' },
            { value: 'portrait', label: 'Portrait' },
          ]}
          value="landscape"
          onChange={vi.fn()}
        />
      </div>
    );

    const quality = screen.getByRole('radiogroup', { name: 'Quality' });
    const shape = screen.getByRole('radiogroup', { name: 'Shape' });
    const qRadios = within(quality).getAllByRole('radio') as HTMLInputElement[];
    const sRadios = within(shape).getAllByRole('radio') as HTMLInputElement[];

    expect(quality).toHaveClass('ds-seg');
    expect(quality).not.toHaveClass('grid-cols-3');
    expect(qRadios).toHaveLength(4);
    expect(new Set(qRadios.map((r) => r.name)).size).toBe(1);
    expect(qRadios[0]!.name).not.toBe('');
    expect(qRadios[0]!.name).not.toBe(sRadios[0]!.name);
    expect(within(quality).getByRole('radio', { name: '1080p' })).toBeChecked();

    fireEvent.click(within(quality).getByRole('radio', { name: '720p' }));
    expect(onChange).toHaveBeenCalledWith('720p');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('disables every radio and styles the group when disabled', () => {
    const onChange = vi.fn();
    render(<Segmented label="Quality" options={QUALITY} value="1080p" onChange={onChange} disabled />);

    const group = screen.getByRole('radiogroup', { name: 'Quality' });
    expect(group).toHaveClass('opacity-40');
    for (const radio of within(group).getAllByRole('radio')) {
      expect(radio).toBeDisabled();
      expect(radio).toHaveClass('cursor-not-allowed');
      expect(radio.closest('label')).toHaveClass('cursor-not-allowed');
    }
  });

  it('puts the focus back on the choice in force when the value changes under it', async () => {
    const group = (value: string) => (
      <div className="theme-dark">
        <Segmented label="Quality" options={QUALITY} value={value} onChange={vi.fn()} />
      </div>
    );
    const { container, rerender } = render(group('1080p'));
    screen.getByRole('radio', { name: '4K' }).focus();
    rerender(group('1440p'));
    expect(screen.getByRole('radio', { name: '1440p' })).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('leaves the focus alone when it is outside the group', async () => {
    const page = (value: string) => (
      <div className="theme-dark">
        <button type="button">Join now</button>
        <Segmented label="Quality" options={QUALITY} value={value} onChange={vi.fn()} />
      </div>
    );
    const { container, rerender } = render(page('1080p'));
    screen.getByRole('button', { name: 'Join now' }).focus();
    rerender(page('1440p'));
    expect(screen.getByRole('button', { name: 'Join now' })).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('uses a three-column grid with top dividers on row two when given more than four options', async () => {
    const { container } = render(
      <div className="theme-dark">
        <Segmented label="Frame rate" options={RATES} value="30" onChange={vi.fn()} />
      </div>
    );

    const group = screen.getByRole('radiogroup', { name: 'Frame rate' });
    expect(group).toHaveClass('ds-seg', 'grid', 'grid-cols-3');
    const labels = Array.from(group.querySelectorAll('label'));
    expect(labels).toHaveLength(6);
    for (let i = 0; i < labels.length; i++) {
      expect(labels[i]).toHaveClass('min-h-10', 'min-w-6', '[&:nth-child(3n+1)]:border-s-0');
      if (i < 3) expect(labels[i]).not.toHaveClass('border-t');
      else expect(labels[i]).toHaveClass('border-t', 'border-hairline');
    }
    expect(await axe(container)).toHaveNoViolations();
  });
});

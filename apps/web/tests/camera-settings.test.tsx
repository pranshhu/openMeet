import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { CameraSettings } from '@/components/CameraSettings';
import { axe } from './helpers/axe';

const caps = {
  exposureMode: ['continuous', 'manual'],
  exposureTime: { min: 10, max: 1000, step: 10 },
  whiteBalanceMode: ['continuous', 'manual'],
  colorTemperature: { min: 2000, max: 8000, step: 100 },
  zoom: { min: 1, max: 5, step: 1 },
};

function fakeTrack(capabilities: Record<string, unknown>, settings: Record<string, unknown>) {
  const track = {
    settings,
    getCapabilities: () => capabilities,
    getSettings: () => track.settings,
    getConstraints: () => ({}),
    applyConstraints: vi.fn().mockResolvedValue(undefined),
  };
  return track as typeof track & MediaStreamTrack;
}

const slider = (name: string) => screen.getByRole('slider', { name }) as HTMLInputElement;
const calls = (track: { applyConstraints: ReturnType<typeof vi.fn> }) =>
  track.applyConstraints.mock.calls.map((c) => c[0].advanced);

describe('CameraSettings', () => {
  it('draws a dark dialog named by its heading, with a row for each control the camera offers', async () => {
    const track = fakeTrack(caps, { exposureMode: 'manual', zoom: 2 });
    const { container } = render(<CameraSettings track={track} onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog', { name: 'Camera settings' });
    expect(dialog.className).toMatch(/\btheme-dark\b/);
    expect(within(dialog).getByRole('heading', { name: 'Camera settings' })).toBeInTheDocument();
    expect(within(dialog).getByText('Changes your picture in the call and in your recording.')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('slider').map((s) => s.getAttribute('min') + '..' + s.getAttribute('max'))).toEqual([
      '10..1000',
      '2000..8000',
      '1..5',
    ]);
    for (const s of within(dialog).getAllByRole('slider')) expect(s.className).toMatch(/\bds-range\b/);
    expect(slider('Zoom').value).toBe('2');
    expect(slider('Zoom').getAttribute('step')).toBe('1');
    expect(within(dialog).getAllByRole('switch').map((c) => (c as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      'Auto exposure',
      'Auto white balance',
    ]);
    expect(screen.getByRole('switch', { name: 'Auto exposure' })).not.toBeChecked();
    expect(dialog.className).toMatch(/max-h-\[40dvh\].*overflow-y-auto.*overflow-x-hidden/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has the framing guide’s switch only for a caller that owns the guide, and not on a phone', async () => {
    const name = 'Framing guide (only you see it)';
    const track = fakeTrack({}, {});
    const onChange = vi.fn();
    const { container, rerender } = render(<CameraSettings track={track} onClose={vi.fn()} />);
    expect(screen.queryByRole('switch')).toBeNull();

    rerender(<CameraSettings track={track} onClose={vi.fn()} framingGuide={{ on: false, onChange }} />);
    expect(screen.getByRole('switch', { name })).not.toBeChecked();
    fireEvent.click(screen.getByRole('switch', { name }));
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<CameraSettings track={track} onClose={vi.fn()} framingGuide={{ on: true, onChange }} />);
    expect(screen.getByRole('switch', { name })).toBeChecked();
    expect(await axe(container)).toHaveNoViolations();

    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 8)');
    try {
      rerender(<CameraSettings track={track} onClose={vi.fn()} framingGuide={{ on: true, onChange }} />);
      expect(screen.queryByRole('switch')).toBeNull();
    } finally {
      userAgent.mockRestore();
    }
  });

  it('shows each value beside its slider and says the same in aria-valuetext: Brightness signed, Zoom with ×', async () => {
    const track = fakeTrack(
      { exposureCompensation: { min: -2, max: 2, step: 0.5 }, zoom: { min: 1, max: 3, step: 0.1 }, exposureTime: caps.exposureTime },
      { exposureCompensation: 0, zoom: 1.4, exposureTime: 250 }
    );
    const { container } = render(<CameraSettings track={track} onClose={vi.fn()} />);
    const shown = (name: string) => [slider(name).getAttribute('aria-valuetext'), screen.getByText(slider(name).getAttribute('aria-valuetext')!)];

    expect(shown('Brightness')[0]).toBe('0');
    expect(shown('Zoom')[0]).toBe('1.4×');
    expect(shown('Exposure time')[0]).toBe('250');

    fireEvent.change(slider('Brightness'), { target: { value: '0.5' } });
    expect(shown('Brightness')[0]).toBe('+0.5');
    fireEvent.change(slider('Brightness'), { target: { value: '-1.5' } });
    expect(shown('Brightness')[0]).toBe('-1.5');
    fireEvent.change(slider('Zoom'), { target: { value: '1.5' } });
    expect(shown('Zoom')[0]).toBe('1.5×');
    expect(slider('Zoom').style.getPropertyValue('--p')).toBe('25%');
    await waitFor(() => expect(calls(track).at(-1)).toEqual([{ zoom: 1.5 }]));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('draws Auto focus as a switch where the camera lists it, and sends it', async () => {
    const track = fakeTrack({ focusMode: ['manual', 'continuous'] }, { focusMode: 'manual' });
    render(<CameraSettings track={track} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Auto focus' }));
    expect(screen.getByRole('switch', { name: 'Auto focus' })).toBeChecked();
    await waitFor(() => expect(calls(track)).toEqual([[{ focusMode: 'continuous' }]]));
  });

  it('sends a moved slider to the camera, by its key', async () => {
    const track = fakeTrack(caps, {});
    render(<CameraSettings track={track} onClose={vi.fn()} />);
    fireEvent.change(slider('Zoom'), { target: { value: '3' } });
    expect(slider('Zoom').value).toBe('3');
    await waitFor(() => expect(calls(track)).toEqual([[{ zoom: 3 }]]));
  });

  it('sends a switch as continuous or manual', async () => {
    const track = fakeTrack(caps, { exposureMode: 'continuous' });
    render(<CameraSettings track={track} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Auto exposure' }));
    await waitFor(() => expect(calls(track)).toEqual([[{ exposureMode: 'manual' }]]));
  });

  it('keeps one request in flight and sends only the newest value that arrived meanwhile', async () => {
    const track = fakeTrack(caps, {});
    let finish!: () => void;
    track.applyConstraints.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    render(<CameraSettings track={track} onClose={vi.fn()} />);

    fireEvent.change(slider('Zoom'), { target: { value: '2' } });
    fireEvent.change(slider('Zoom'), { target: { value: '3' } });
    fireEvent.change(slider('Zoom'), { target: { value: '4' } });
    expect(slider('Zoom').value).toBe('4');
    expect(calls(track)).toEqual([[{ zoom: 2 }]]);

    await act(async () => finish());
    await waitFor(() => expect(calls(track)).toEqual([[{ zoom: 2 }], [{ zoom: 4 }]]));
  });

  it('says so, shows what the camera has, and clears the line on the next success', async () => {
    const track = fakeTrack(caps, { zoom: 1 });
    track.applyConstraints.mockRejectedValueOnce(new Error('refused'));
    render(<CameraSettings track={track} onClose={vi.fn()} />);

    track.settings = { zoom: 2 };
    fireEvent.change(slider('Zoom'), { target: { value: '5' } });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your camera did not take that setting.');
    expect(screen.getByRole('dialog', { name: 'Camera settings' }).contains(alert)).toBe(true);
    expect(slider('Zoom').value).toBe('2');

    fireEvent.change(slider('Zoom'), { target: { value: '3' } });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('drops what was waiting behind a refused request, and shows what the camera has', async () => {
    const track = fakeTrack(caps, { zoom: 1, exposureTime: 100 });
    let refuse!: () => void;
    track.applyConstraints.mockImplementationOnce(() => new Promise<void>((_, reject) => (refuse = () => reject(new Error('no')))));
    render(<CameraSettings track={track} onClose={vi.fn()} />);

    fireEvent.change(slider('Zoom'), { target: { value: '4' } });
    fireEvent.change(slider('Exposure time'), { target: { value: '500' } });
    await act(async () => refuse());

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(slider('Exposure time').value).toBe('100');
    expect(calls(track)).toEqual([[{ zoom: 4 }]]);
  });

  it('survives a camera that throws at once', async () => {
    const track = fakeTrack(caps, {});
    track.applyConstraints.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    render(<CameraSettings track={track} onClose={vi.fn()} />);
    fireEvent.change(slider('Zoom'), { target: { value: '3' } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('disables Exposure time and Colour temperature while their automatic switch is on', async () => {
    const track = fakeTrack(caps, { exposureMode: 'continuous', whiteBalanceMode: 'continuous' });
    render(<CameraSettings track={track} onClose={vi.fn()} />);
    expect(slider('Exposure time')).toBeDisabled();
    expect(slider('Colour temperature')).toBeDisabled();
    expect(slider('Zoom')).not.toBeDisabled();

    fireEvent.click(screen.getByRole('switch', { name: 'Auto exposure' }));
    expect(slider('Exposure time')).not.toBeDisabled();
    expect(slider('Colour temperature')).toBeDisabled();
    await waitFor(() => expect(calls(track)).toHaveLength(1));
  });

  it('never disables a slider whose switch the camera does not offer', () => {
    const track = fakeTrack({ exposureTime: caps.exposureTime, colorTemperature: caps.colorTemperature }, {});
    render(<CameraSettings track={track} onClose={vi.fn()} />);
    expect(slider('Exposure time')).not.toBeDisabled();
    expect(slider('Colour temperature')).not.toBeDisabled();
  });

  it('puts every control back to what it was when the panel opened, switches first', async () => {
    const track = fakeTrack(caps, { exposureMode: 'manual', exposureTime: 200, zoom: 2 });
    render(<CameraSettings track={track} onClose={vi.fn()} />);

    fireEvent.change(slider('Zoom'), { target: { value: '4' } });
    fireEvent.change(slider('Exposure time'), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Auto exposure' }));
    await waitFor(() => expect(calls(track)).toHaveLength(3));
    track.applyConstraints.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(slider('Zoom').value).toBe('2');
    expect(slider('Exposure time').value).toBe('200');
    expect((screen.getByRole('switch', { name: 'Auto exposure' }) as HTMLInputElement).checked).toBe(false);
    await waitFor(() => expect(calls(track)).toHaveLength(5));
    expect(calls(track)).toEqual([
      [{ exposureMode: 'manual' }],
      [{ whiteBalanceMode: 'manual' }],
      [{ exposureTime: 200 }],
      [{ colorTemperature: 2000 }],
      [{ zoom: 2 }],
    ]);
  });

  it('calls onClose from Close', () => {
    const onClose = vi.fn();
    render(<CameraSettings track={fakeTrack(caps, {})} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('CameraSettings: background blur', () => {
  const blurCaps = { backgroundBlur: [false, true], zoom: caps.zoom };
  const box = () => screen.getByRole('switch', { name: 'Background blur' }) as HTMLInputElement;

  it('sends the boolean when the switch is turned on', async () => {
    const track = fakeTrack(blurCaps, { backgroundBlur: false });
    render(<CameraSettings track={track} onClose={vi.fn()} />);
    expect(box().checked).toBe(false);
    fireEvent.click(box());
    expect(box().checked).toBe(true);
    await waitFor(() => expect(calls(track)).toEqual([[{ backgroundBlur: true }]]));
  });

  it('says so and shows the camera setting again when the request is refused', async () => {
    const track = fakeTrack(blurCaps, { backgroundBlur: false });
    track.applyConstraints.mockRejectedValueOnce(new Error('refused'));
    render(<CameraSettings track={track} onClose={vi.fn()} />);
    fireEvent.click(box());
    expect(await screen.findByRole('alert')).toHaveTextContent('Your camera did not take that setting.');
    expect(box().checked).toBe(false);
  });

  it('sends the value the panel opened with when Reset is pressed after the switch was turned', async () => {
    const track = fakeTrack(blurCaps, { backgroundBlur: false, zoom: 1 });
    render(<CameraSettings track={track} onClose={vi.fn()} />);
    fireEvent.click(box());
    await waitFor(() => expect(calls(track)).toHaveLength(1));
    track.applyConstraints.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(box().checked).toBe(false);
    await waitFor(() => expect(calls(track)).toEqual([[{ backgroundBlur: false }], [{ zoom: 1 }]]));
  });
});

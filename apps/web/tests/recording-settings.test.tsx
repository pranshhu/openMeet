import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { RecordingControls, RecordingSettings } from '@/components/lobby/RecordingSettings';
import { DevicePickers } from '@/components/lobby/DevicePickers';
import type { LobbyCapture } from '@/components/lobby/types';
import { BITRATE_LEVELS, FRAME_RATES, QUALITY_PRESETS, bitrateLevels, presetById } from '@/lib/quality';
import { axe } from './helpers/axe';

function fakeCapture(overrides: Partial<LobbyCapture> = {}): LobbyCapture {
  const shownPreset = overrides.shownPreset ?? presetById('1080p');
  return {
    stream: {} as MediaStream,
    previewError: null,
    error: null,
    micOn: true,
    camOn: true,
    devices: {
      videoInputs: [{ deviceId: 'cam1', label: 'Cam 1' }],
      audioInputs: [{ deviceId: 'mic1', label: 'Mic 1' }],
    },
    speakers: [{ deviceId: 'spk1', label: 'Speaker 1', kind: 'audiooutput', groupId: '', toJSON: () => ({}) }],
    micId: 'mic1',
    camId: 'cam1',
    pendingCam: null,
    reopening: false,
    live: false,
    qualityId: shownPreset.id,
    portrait: false,
    bitrateId: 'standard',
    frameRate: 30,
    stereo: false,
    listening: '',
    actual: '1920x1080 @ 30fps',
    presets: QUALITY_PRESETS,
    shownQuality: shownPreset.id,
    shownPreset,
    levels: bitrateLevels(shownPreset),
    shownBitrate: 'standard',
    rates: FRAME_RATES,
    shownFrameRate: 30,
    micOnly: false,
    rearCamera: false,
    deliveredFps: 30,
    otherFps: null,
    wideForPortrait: false,
    canStereo: false,
    channels: 1,
    echoOn: false,
    shownListening: '',
    toggleMic: vi.fn(),
    toggleCam: vi.fn(),
    chooseMicOnly: vi.fn().mockResolvedValue(undefined),
    retryPreview: vi.fn(),
    changeDevice: vi.fn().mockResolvedValue(undefined),
    changeQuality: vi.fn().mockResolvedValue(undefined),
    changeFrameRate: vi.fn().mockResolvedValue(undefined),
    changePortrait: vi.fn().mockResolvedValue(undefined),
    changeBitrate: vi.fn(),
    changeStereo: vi.fn(),
    changeListening: vi.fn(),
    setError: vi.fn(),
    markLive: vi.fn(),
    ...overrides,
  };
}

describe('RecordingSettings', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('summarises default 1080p mono capture and starts closed, passing axe closed and open', async () => {
    const capture = fakeCapture();
    const { container } = render(
      <div className="theme-dark">
        <RecordingSettings capture={capture} />
      </div>
    );
    const details = container.querySelector('details')!;
    const summary = details.querySelector('summary')!;
    expect(details.open).toBe(false);
    expect(summary).toHaveTextContent('Recording settings');
    expect(summary).toHaveTextContent('1080p · 30 fps · about 2.8 GB an hour');
    expect(
      screen.getByText('Your recording takes about 2.8 GB an hour. Each guest sets their own quality.')
    ).toBeInTheDocument();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByText(/^Capturing 1920x1080 @ 30fps/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(summary);
    expect(details.open).toBe(true);
    const adv = details.querySelector('details')!;
    expect(adv.open).toBe(false);
    expect(adv.querySelector('summary')).toHaveTextContent('Advanced');
    const bitrate = screen.getByLabelText('Recording bitrate') as HTMLSelectElement;
    expect(Array.from(bitrate.options).map((o) => o.textContent)).toEqual([
      'Standard · up to 5 Mbps',
      'High · up to 7.5 Mbps',
      'Maximum · up to 10 Mbps',
    ]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('updates summary for 720p, stereo, otherFps, and micOnly', () => {
    const { container, rerender } = render(
      <RecordingSettings
        capture={fakeCapture({
          shownQuality: '720p',
          shownPreset: presetById('720p'),
          levels: bitrateLevels(presetById('720p')),
        })}
      />
    );
    expect(container.querySelector('summary')).toHaveTextContent('720p · 30 fps · about 1.7 GB an hour');

    rerender(
      <RecordingSettings
        capture={fakeCapture({
          canStereo: true,
          stereo: true,
          channels: 2,
        })}
      />
    );
    expect(container.querySelector('summary')).toHaveTextContent('1080p · 30 fps · about 3.4 GB an hour');
    expect(screen.getByRole('radiogroup', { name: 'Audio' })).toBeInTheDocument();

    rerender(
      <RecordingSettings
        capture={fakeCapture({
          frameRate: 60,
          shownFrameRate: 60,
          deliveredFps: 30,
          otherFps: 30,
        })}
      />
    );
    expect(container.querySelector('summary')).toHaveTextContent('1080p · 30 fps · about 2.8 GB an hour');
    expect(screen.getByRole('status')).toHaveTextContent(
      'This camera gives 30 fps at this quality, not 60.'
    );

    rerender(
      <RecordingSettings
        capture={fakeCapture({
          micOnly: true,
          actual: null,
        })}
      />
    );
    expect(container.querySelector('summary')).toHaveTextContent('Microphone only · about 590 MB an hour');
    expect(screen.queryByRole('radiogroup', { name: 'Quality' })).toBeNull();
    expect(screen.queryByLabelText('Recording bitrate')).toBeNull();
  });

  it('shows the guest foot wording and hides Audio when solo in RecordingControls', async () => {
    const { container, rerender } = render(
      <div className="theme-dark">
        <RecordingControls capture={fakeCapture({ canStereo: true, deliveredFps: 60, wideForPortrait: true })} />
      </div>
    );
    expect(screen.getByText('About 4.0 GB an hour.')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Audio' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'This camera gave a wide picture, not a portrait one.'
    );
    expect(screen.getByRole('status')).toHaveTextContent('50 and 60 fps need a faster computer');
    expect(await axe(container)).toHaveNoViolations();

    rerender(
      <div className="theme-dark">
        <RecordingControls capture={fakeCapture({ canStereo: true, levels: BITRATE_LEVELS })} solo />
      </div>
    );
    expect(screen.queryByRole('radiogroup', { name: 'Audio' })).toBeNull();
  });

  it('forwards changes to capture callbacks and disables controls without stream or when live', async () => {
    const capture = fakeCapture({ canStereo: true });
    const page = (c: LobbyCapture) => (
      <div className="theme-dark">
        <RecordingControls capture={c} isHost />
      </div>
    );
    const allOff = () => {
      for (const group of ['Quality', 'Frame rate', 'Shape']) {
        for (const radio of within(screen.getByRole('radiogroup', { name: group })).getAllByRole('radio')) {
          expect(radio).toBeDisabled();
        }
      }
    };
    const { container, rerender } = render(page(capture));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Quality' })).getByRole('radio', { name: '720p' }));
    expect(capture.changeQuality).toHaveBeenCalledWith('720p');
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Frame rate' })).getByRole('radio', { name: '60 fps' }));
    expect(capture.changeFrameRate).toHaveBeenCalledWith(60);
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Shape' })).getByRole('radio', { name: 'Portrait' }));
    expect(capture.changePortrait).toHaveBeenCalledWith(true);
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Audio' })).getByRole('radio', { name: 'Stereo' }));
    expect(capture.changeStereo).toHaveBeenCalledWith(true);
    fireEvent.change(screen.getByLabelText('Recording bitrate'), { target: { value: 'high' } });
    expect(capture.changeBitrate).toHaveBeenCalledWith('high');

    rerender(page(fakeCapture({ stream: null })));
    allOff();
    expect(screen.getByLabelText('Recording bitrate')).not.toBeDisabled();

    rerender(page(fakeCapture({ live: true })));
    allOff();
    expect(screen.getByLabelText('Recording bitrate')).toBeDisabled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no Shape on a phone, where the way it is held decides it', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' });
    const { container } = render(
      <div className="theme-dark">
        <RecordingControls capture={fakeCapture()} isHost />
      </div>
    );
    expect(screen.getByRole('radiogroup', { name: 'Quality' })).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Shape' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('DevicePickers with recordingSelects=false', () => {
  it('shows only Camera, Microphone, Speaker and micTest', () => {
    render(
      <DevicePickers
        solo={false}
        capture={fakeCapture({ canStereo: true })}
        recordingSelects={false}
        micTest={<p>Mic test slot</p>}
      />
    );
    expect(screen.getByLabelText('Camera')).toBeInTheDocument();
    expect(screen.getByLabelText('Microphone')).toBeInTheDocument();
    expect(screen.getByLabelText('Speaker')).toBeInTheDocument();
    expect(screen.getByText('Mic test slot')).toBeInTheDocument();
    expect(screen.queryByLabelText('Audio channels')).toBeNull();
    expect(screen.queryByLabelText('Recording quality')).toBeNull();
    expect(screen.queryByLabelText('Picture shape')).toBeNull();
    expect(screen.queryByLabelText('Recording bitrate')).toBeNull();
    expect(screen.queryByLabelText('Frame rate')).toBeNull();
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, fireEvent, act } from '@testing-library/react';
import { useProblemAlert, requestProblemNotifications, useChime, useLongerThan } from '@/hooks/use-problem-alert';
import { CallStage } from '@/components/CallStage';
import { HOST_GONE_STILL_RECORDING } from '@/lib/problem';

class FakeGainNode {
  gain = {
    value: 1,
    setValueAtTime: vi.fn(),
  };
  connect = vi.fn();
}

class FakeOscillatorNode {
  type = 'sine';
  frequency = { value: 440 };
  connect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

class FakeAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  destination = {};
  createOscillator = vi.fn(() => new FakeOscillatorNode());
  createGain = vi.fn(() => new FakeGainNode());
  resume = vi.fn().mockResolvedValue(undefined);
  close = vi.fn().mockResolvedValue(undefined);
}

class FakeNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn().mockResolvedValue('granted');
  static instances: FakeNotification[] = [];

  title: string;
  options?: NotificationOptions | undefined;
  onclick: ((this: Notification, ev: Event) => any) | null = null;
  close = vi.fn();

  constructor(title: string, options?: NotificationOptions | undefined) {
    this.title = title;
    this.options = options;
    FakeNotification.instances.push(this);
  }
}

describe('useProblemAlert and requestProblemNotifications', () => {
  let originalAudioContext: unknown;
  let originalNotification: unknown;
  let originalHidden: PropertyDescriptor | undefined;

  beforeEach(() => {
    FakeNotification.instances = [];
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission = vi.fn().mockResolvedValue('granted');

    originalAudioContext = (globalThis as unknown as { AudioContext?: unknown }).AudioContext ?? window.AudioContext;
    originalNotification = (window as unknown as { Notification?: unknown }).Notification;
    originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');

    (window as unknown as { AudioContext: typeof FakeAudioContext }).AudioContext = FakeAudioContext;
    (globalThis as unknown as { AudioContext: typeof FakeAudioContext }).AudioContext = FakeAudioContext;
    (window as unknown as { Notification: typeof FakeNotification }).Notification = FakeNotification;
    (globalThis as unknown as { Notification: typeof FakeNotification }).Notification = FakeNotification;

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => true,
    });
  });

  afterEach(() => {
    if (originalAudioContext !== undefined) {
      window.AudioContext = originalAudioContext as typeof AudioContext;
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = originalAudioContext;
    } else {
      delete (window as unknown as { AudioContext?: unknown }).AudioContext;
      delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
    }

    if (originalNotification !== undefined) {
      (window as unknown as { Notification: unknown }).Notification = originalNotification;
      (globalThis as unknown as { Notification: unknown }).Notification = originalNotification;
    } else {
      delete (window as unknown as { Notification?: unknown }).Notification;
      delete (globalThis as unknown as { Notification?: unknown }).Notification;
    }

    if (originalHidden) {
      Object.defineProperty(document, 'hidden', originalHidden);
    } else {
      delete (document as unknown as { hidden?: unknown }).hidden;
    }
  });

  describe('alert firing conditions', () => {
    it('fires once for a new message while active; not while inactive; not again on a re-render with the same message; again for a different message; once when active turns true with a message already present', async () => {
      FakeNotification.permission = 'granted';

      // 1. Not while inactive
      const { rerender } = renderHook(
        ({ active, messages }: { active: boolean; messages: string[] }) =>
          useProblemAlert({ active, messages }),
        { initialProps: { active: false, messages: ['Disk is full'] } }
      );
      expect(FakeNotification.instances).toHaveLength(0);

      // 2. Once when active turns true with a message already present
      rerender({ active: true, messages: ['Disk is full'] });
      expect(FakeNotification.instances).toHaveLength(1);
      expect(FakeNotification.instances[0]?.options?.body).toBe('Disk is full');

      // 3. Not again on a re-render with the same message
      rerender({ active: true, messages: ['Disk is full'] });
      expect(FakeNotification.instances).toHaveLength(1);

      // 4. Again for a different message
      rerender({ active: true, messages: ['Connection lost'] });
      expect(FakeNotification.instances).toHaveLength(2);
      expect(FakeNotification.instances[1]?.options?.body).toBe('Connection lost');

      // 5. Fires once for a new message while active (transitioning from none to one)
      rerender({ active: true, messages: [] });
      expect(FakeNotification.instances).toHaveLength(2);
      rerender({ active: true, messages: ['Stalled track'] });
      expect(FakeNotification.instances).toHaveLength(3);
      expect(FakeNotification.instances[2]?.options?.body).toBe('Stalled track');
    });

    it('rings only for a sentence that was not there before, and says all of them', () => {
      FakeNotification.permission = 'granted';
      const bodies = () => FakeNotification.instances.map((n) => n.options?.body);
      const messages = ['Disk is full.', 'Sam is not recorded.'];
      const both = 'Disk is full. Sam is not recorded.';
      const { rerender } = renderHook(
        (props: { active: boolean; messages: string[] }) => useProblemAlert(props),
        { initialProps: { active: true, messages } }
      );
      expect(bodies()).toEqual([both]);

      // One goes: the one that stays is no news.
      rerender({ active: true, messages: ['Sam is not recorded.'] });
      expect(bodies()).toEqual([both]);

      // It comes back.
      rerender({ active: true, messages });
      expect(bodies()).toEqual([both, both]);

      // Off forgets what was told, so on tells it again.
      rerender({ active: false, messages });
      expect(bodies()).toEqual([both, both]);
      rerender({ active: true, messages });
      expect(bodies()).toEqual([both, both, both]);
    });
  });

  describe('sound and notification behavior', () => {
    it('creates a notification only when the page is hidden and permission is granted', () => {
      FakeNotification.permission = 'default';
      const { rerender } = renderHook(
        ({ active, messages }: { active: boolean; messages: string[] }) =>
          useProblemAlert({ active, messages }),
        { initialProps: { active: true, messages: ['First error'] } }
      );
      // Not granted -> no notification
      expect(FakeNotification.instances).toHaveLength(0);

      // Hidden = false (tab visible) -> no notification even when granted
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => false,
      });
      FakeNotification.permission = 'granted';
      rerender({ active: true, messages: ['Second error'] });
      expect(FakeNotification.instances).toHaveLength(0);

      // Hidden = true and granted -> notification created
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => true,
      });
      rerender({ active: true, messages: ['Third error'] });
      expect(FakeNotification.instances).toHaveLength(1);
      const notif = FakeNotification.instances[0]!;
      expect(notif.title).toBe('openMeet: recording needs attention');
      expect(notif.options).toEqual({
        body: 'Third error',
        tag: 'openmeet-recording',
      });

      // Clicking focuses the window and closes the notification
      const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {});
      notif.onclick?.call(notif as unknown as Notification, new Event('click'));
      expect(focusSpy).toHaveBeenCalled();
      expect(notif.close).toHaveBeenCalled();
      focusSpy.mockRestore();
    });

    it('does not throw when Notification or AudioContext is missing', () => {
      delete (window as unknown as { AudioContext?: unknown }).AudioContext;
      delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
      delete (window as unknown as { Notification?: unknown }).Notification;
      delete (globalThis as unknown as { Notification?: unknown }).Notification;

      expect(() => {
        renderHook(() => useProblemAlert({ active: true, messages: ['Problem occurred'] }));
      }).not.toThrow();
    });

    it('plays sound through AudioContext, reuses context and closes it on unmount', async () => {
      let createdContext: FakeAudioContext | null = null;
      class TrackingAudioContext extends FakeAudioContext {
        constructor() {
          super();
          createdContext = this;
        }
      }
      (window as unknown as { AudioContext: typeof TrackingAudioContext }).AudioContext = TrackingAudioContext;
      (globalThis as unknown as { AudioContext: typeof TrackingAudioContext }).AudioContext = TrackingAudioContext;

      const { rerender, unmount } = renderHook(
        ({ active, messages }: { active: boolean; messages: string[] }) =>
          useProblemAlert({ active, messages }),
        { initialProps: { active: true, messages: ['Error 1'] } }
      );

      await Promise.resolve();
      expect(createdContext).not.toBeNull();
      const ctx = createdContext!;
      expect(ctx.createOscillator).toHaveBeenCalled();
      expect(ctx.createGain).toHaveBeenCalled();

      // Second alert reuses the same context
      rerender({ active: true, messages: ['Error 2'] });
      await Promise.resolve();
      expect(createdContext).toBe(ctx);

      // Unmount closes context
      unmount();
      expect(ctx.close).toHaveBeenCalled();
    });

    it('plays the alarm as two 880 Hz beeps on one oscillator', async () => {
      let ctx: FakeAudioContext | null = null;
      class TrackingAudioContext extends FakeAudioContext {
        constructor() {
          super();
          ctx = this;
        }
      }
      (globalThis as unknown as { AudioContext: typeof TrackingAudioContext }).AudioContext = TrackingAudioContext;

      renderHook(() => useProblemAlert({ active: true, messages: ['Disk is full'] }));
      await act(async () => {});

      expect(ctx!.createOscillator).toHaveBeenCalledTimes(1);
      const osc = ctx!.createOscillator.mock.results[0]!.value as FakeOscillatorNode;
      const gain = ctx!.createGain.mock.results[0]!.value as FakeGainNode;
      expect(osc.frequency.value).toBe(880);
      expect(gain.gain.setValueAtTime.mock.calls).toEqual([
        [0.15, 0],
        [0, 0.12],
        [0.15, 0.22],
        [0, 0.34],
      ]);
      expect(osc.start).toHaveBeenCalledWith(0);
      expect(osc.stop).toHaveBeenCalledWith(0.35);
    });

    it('skips sound silently when resume() rejects', async () => {
      class RejectingAudioContext extends FakeAudioContext {
        override resume = vi.fn().mockRejectedValue(new Error('Autoplay blocked'));
      }
      (window as unknown as { AudioContext: typeof RejectingAudioContext }).AudioContext = RejectingAudioContext;
      (globalThis as unknown as { AudioContext: typeof RejectingAudioContext }).AudioContext = RejectingAudioContext;

      expect(() => {
        renderHook(() => useProblemAlert({ active: true, messages: ['Error'] }));
      }).not.toThrow();
    });
  });

  describe('useChime', () => {
    let made: FakeAudioContext[];
    beforeEach(() => {
      made = [];
      class TrackingAudioContext extends FakeAudioContext {
        constructor() {
          super();
          made.push(this);
        }
      }
      (globalThis as unknown as { AudioContext: typeof TrackingAudioContext }).AudioContext = TrackingAudioContext;
    });

    it('plays one 660 Hz tone of a quarter second at the alarm’s gain', async () => {
      const { result } = renderHook(() => useChime());
      expect(made).toHaveLength(0);

      await act(async () => result.current());

      expect(made).toHaveLength(1);
      const ctx = made[0]!;
      expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
      const osc = ctx.createOscillator.mock.results[0]!.value as FakeOscillatorNode;
      const gain = ctx.createGain.mock.results[0]!.value as FakeGainNode;
      expect(osc.frequency.value).toBe(660);
      expect(gain.gain.setValueAtTime.mock.calls).toEqual([
        [0.15, 0],
        [0, 0.25],
      ]);
      expect(osc.start).toHaveBeenCalledWith(0);
      expect(osc.stop).toHaveBeenCalledWith(0.26);
    });

    it('is one function for the life of the component, on one context of its own, closed on unmount', async () => {
      const { result, rerender, unmount } = renderHook(() => useChime());
      const chime = result.current;
      rerender();
      expect(result.current).toBe(chime);

      await act(async () => chime());
      await act(async () => chime());
      expect(made).toHaveLength(1);
      expect(made[0]!.createOscillator).toHaveBeenCalledTimes(2);

      unmount();
      expect(made[0]!.close).toHaveBeenCalledTimes(1);
    });

    it('opens no context when it never plays', () => {
      const { unmount } = renderHook(() => useChime());
      unmount();
      expect(made).toHaveLength(0);
    });

    it('does nothing and never throws without AudioContext', async () => {
      delete (window as unknown as { AudioContext?: unknown }).AudioContext;
      delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
      const { result, unmount } = renderHook(() => useChime());
      await act(async () => expect(() => result.current()).not.toThrow());
      expect(() => unmount()).not.toThrow();
    });

    it('stays silent when resume() rejects', async () => {
      class RejectingAudioContext extends FakeAudioContext {
        override resume = vi.fn().mockRejectedValue(new Error('Autoplay blocked'));
        constructor() {
          super();
          made.push(this);
        }
      }
      (globalThis as unknown as { AudioContext: typeof RejectingAudioContext }).AudioContext = RejectingAudioContext;
      const { result } = renderHook(() => useChime());
      await act(async () => result.current());
      expect(made[0]!.createOscillator).not.toHaveBeenCalled();
    });
  });

  describe('requestProblemNotifications', () => {
    it('asks only when the permission is default', () => {
      FakeNotification.permission = 'granted';
      requestProblemNotifications();
      expect(FakeNotification.requestPermission).not.toHaveBeenCalled();

      FakeNotification.permission = 'denied';
      requestProblemNotifications();
      expect(FakeNotification.requestPermission).not.toHaveBeenCalled();

      FakeNotification.permission = 'default';
      requestProblemNotifications();
      expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    });

    it('ignores rejections and throws without breaking', () => {
      FakeNotification.permission = 'default';
      FakeNotification.requestPermission = vi.fn().mockRejectedValue(new Error('User dismissed'));
      expect(() => requestProblemNotifications()).not.toThrow();

      FakeNotification.requestPermission = vi.fn().mockImplementation(() => {
        throw new Error('Sync throw');
      });
      expect(() => requestProblemNotifications()).not.toThrow();
    });
  });

  describe('CallStage integration', () => {
    const baseCallStageProps = {
      role: 'host' as const,
      phase: 'in-call' as const,
      localStream: null,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      localName: 'Alice',
      peerName: 'Bob',
    hostName: null,
      screenSharing: false,
      canRecord: true,
      roomRecording: false,
      recordBlocked: false,
      messages: [],
      peerPresence: null,
      screenShareSupported: true,
      backupUrl: null,
      wavBackupUrl: null,
      syncReportUrl: null,
      recordingError: null,
      recordingReason: null,
      recordingWho: null,
      recordUnavailableReason: null,
      onToggleMic: vi.fn(),
      onToggleCam: vi.fn(),
      onRecord: vi.fn(),
      onEnd: vi.fn(),
      onLeave: vi.fn(),
      onSendChat: vi.fn(),
      slug: 'abc-defg-hij',
      onMark: vi.fn(),
      markerCount: 0,
      chaptersUrl: null,
      summary: null,
      takes: [],
      onNewTake: vi.fn(),
      onDiscardTake: vi.fn(),
      onOpenMediaBoard: vi.fn(() => null),
      onToggleScreen: vi.fn(),
      capabilities: {},
    };

    it('calls requestProblemNotifications on Record click, and recording still starts when requestPermission rejects or throws', () => {
      FakeNotification.permission = 'default';
      FakeNotification.requestPermission = vi.fn().mockRejectedValue(new Error('Denied'));

      const onRecord = vi.fn();
      render(<CallStage {...baseCallStageProps} onRecord={onRecord} />);

      const recordBtn = screen.getByRole('button', { name: 'Start recording' });
      fireEvent.click(recordBtn);

      expect(FakeNotification.requestPermission).toHaveBeenCalled();
      expect(onRecord).toHaveBeenCalledTimes(1);
    });

    it('alerts on recording problems during active recording in CallStage', () => {
      FakeNotification.permission = 'granted';
      render(
        <CallStage
          {...baseCallStageProps}
          phase="recording"
          recordingError="Disk is full"
        />
      );
      expect(FakeNotification.instances).toHaveLength(1);
      expect(FakeNotification.instances[0]?.options?.body).toBe('Disk is full');
    });

    it.each(['no-crash-copy', 'no-wav', 'send-later-refused'] as const)('is silent about %s: the take goes on', (recordingReason) => {
      FakeNotification.permission = 'granted';
      render(<CallStage {...baseCallStageProps} phase="recording" recordingError="Something." recordingReason={recordingReason} unprotectedRecording />);
      expect(FakeNotification.instances).toHaveLength(0);
    });

    it('alerts once when everyone else left the take, and names another problem first', () => {
      FakeNotification.permission = 'granted';
      const left = { phase: 'recording' as const, leftInTake: [{ peerId: 'p1', name: 'Sam', recorded: true, lost: true }] };
      const { rerender } = render(<CallStage {...baseCallStageProps} {...left} />);
      rerender(<CallStage {...baseCallStageProps} {...left} />);
      expect(FakeNotification.instances.map((n) => n.options?.body)).toEqual(['Everyone else left. Your recording is still running.']);
      rerender(<CallStage {...baseCallStageProps} {...left} recordingError="Disk is full" />);
      expect(FakeNotification.instances.at(-1)?.options?.body).toBe(
        'Disk is full Everyone else left. Your recording is still running.'
      );
      rerender(<CallStage {...baseCallStageProps} {...left} />);
      expect(FakeNotification.instances).toHaveLength(2);
    });

    it('does not alert again that everyone else left after Keep recording alone, when another problem comes and clears', () => {
      FakeNotification.permission = 'granted';
      const left = { phase: 'recording' as const, leftInTake: [{ peerId: 'p1', name: 'Sam', recorded: true, lost: true }] };
      const { rerender } = render(<CallStage {...baseCallStageProps} {...left} />);
      fireEvent.click(screen.getByRole('button', { name: 'Keep recording alone' }));
      rerender(<CallStage {...baseCallStageProps} {...left} recordingError="Disk is full" />);
      rerender(<CallStage {...baseCallStageProps} {...left} />);
      expect(FakeNotification.instances.map((n) => n.options?.body)).toEqual([
        'Everyone else left. Your recording is still running.',
        'Disk is full',
      ]);
    });

    it('sounds once for a problem and the screen shares that are not recorded, and says both', () => {
      FakeNotification.permission = 'granted';
      const line = 'Sam’s screen isn’t being recorded Ask Sam to stop sharing, then share again.';
      const props = { ...baseCallStageProps, phase: 'recording' as const, unrecordedScreens: ['Sam'] };
      const { rerender } = render(<CallStage {...props} recordingError="Disk is full" />);
      expect(FakeNotification.instances.map((n) => n.options?.body)).toEqual([`Disk is full ${line}`]);
      rerender(<CallStage {...props} recordingError="Disk is full" unrecordedScreens={['Sam']} />);
      expect(FakeNotification.instances).toHaveLength(1);
      rerender(<CallStage {...props} />);
      // The line that stays is not told a second time.
      expect(FakeNotification.instances).toHaveLength(1);
    });

    it('says a failed save with the words on the screen, once, and asks for no End & save after it was pressed', () => {
      FakeNotification.permission = 'granted';
      const props = { ...baseCallStageProps, folderName: 'Podcast' };
      const disk = { recordingError: 'Disk full — recording stopped. Free up space.', recordingReason: 'disk-full' as const };
      const { rerender } = render(<CallStage {...props} {...disk} phase="recording" />);
      rerender(<CallStage {...props} {...disk} phase="finalizing" />);
      const failed = { recordingError: 'Saving didn’t finish (gone).', recordingReason: 'save-failed' as const, phase: 'done' as const };
      const offer = { take: 1, canResume: false, failed: 'Error: gone', lengthMs: 1 };
      rerender(<CallStage {...props} {...failed} resumeOffer={offer} />);
      rerender(<CallStage {...props} {...failed} resumeOffer={offer} recoveryBusy />);
      rerender(<CallStage {...props} {...failed} resumeOffer={null} />);
      expect(FakeNotification.instances.map((n) => n.options?.body)).toEqual([
        'Disk full: some files have stopped Free up space, then press End & save to keep what was recorded.',
        'Saving stopped part-way Your recording is still kept in this browser. Record is off until you choose.',
      ]);
    });

    it('does not sound again when the host opens the details of an error', () => {
      FakeNotification.permission = 'granted';
      const failed = { recordingError: 'Recording failed: gone', recordingReason: 'failed' as const };
      render(<CallStage {...baseCallStageProps} {...failed} phase="recording" />);
      fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
      fireEvent.click(screen.getByRole('button', { name: 'Hide details' }));
      expect(FakeNotification.instances.map((n) => n.options?.body)).toEqual(['Something went wrong with your recording']);
    });

    it.each([
      ['failed', 'Something went wrong with your recording'],
      ['disconnected', 'You were disconnected from the room'],
    ] as const)('sounds once for the host, not again at the End & save that the notice asks for: %s', (recordingReason, title) => {
      FakeNotification.permission = 'granted';
      const props = { ...baseCallStageProps, recordingError: 'Recording failed: gone', recordingReason };
      const { rerender } = render(<CallStage {...props} phase="recording" />);
      rerender(<CallStage {...props} phase="finalizing" />);
      expect(FakeNotification.instances.map((n) => n.options?.body)).toEqual([title]);
    });

    it('sounds for one more screen share that is not recorded, not for one less', () => {
      FakeNotification.permission = 'granted';
      const line = (name: string) => `${name}’s screen isn’t being recorded Ask ${name} to stop sharing, then share again.`;
      const props = { ...baseCallStageProps, phase: 'recording' as const };
      const { rerender } = render(<CallStage {...props} unrecordedScreens={['Sam']} />);
      rerender(<CallStage {...props} unrecordedScreens={['Sam', 'Ana']} />);
      rerender(<CallStage {...props} unrecordedScreens={['Ana']} />);
      expect(FakeNotification.instances.map((n) => n.options?.body)).toEqual([line('Sam'), `${line('Sam')} ${line('Ana')}`]);
    });

    it('sounds once for a guest, also when the copy on disk falls behind and catches up', () => {
      FakeNotification.permission = 'granted';
      const removed = { recordingError: 'x', recordingReason: 'removed' as const, role: 'guest' as const, phase: 'recording' as const };
      const { rerender } = render(<CallStage {...baseCallStageProps} {...removed} safeCopy />);
      rerender(<CallStage {...baseCallStageProps} {...removed} safeCopy={false} />);
      rerender(<CallStage {...baseCallStageProps} {...removed} safeCopy />);
      expect(FakeNotification.instances.map((n) => n.options?.body)).toEqual(['The host removed you from this call']);
    });

    describe('a connection that is lost', () => {
      const maya = { peerId: 'p-maya', name: 'Maya Chen', stream: null, role: 'host' as const };
      const sam = { peerId: 'p-sam', name: 'Sam Rivera', stream: null, role: 'guest' as const };
      const bodies = () => FakeNotification.instances.map((n) => n.options?.body);
      beforeEach(() => {
        vi.useFakeTimers({ now: 1_000_000 });
        FakeNotification.permission = 'granted';
      });
      afterEach(() => void vi.useRealTimers());

      it('is silent on a guest’s page while it is probably coming back, and sounds once when it is lost', () => {
        const props = { ...baseCallStageProps, role: 'guest' as const, phase: 'recording' as const, remotePeers: [maya] };
        const { rerender } = render(<CallStage {...props} links={{ 'p-maya': { up: false, lostAt: 1_000_000 } }} />);
        act(() => void vi.advanceTimersByTime(59_000));
        expect(bodies()).toEqual([]);
        act(() => void vi.advanceTimersByTime(1_000));
        expect(bodies()).toEqual(['Connection lost']);
        rerender(<CallStage {...props} links={{ 'p-maya': { up: false, lostAt: 1_000_000 } }} />);
        act(() => void vi.advanceTimersByTime(60_000));
        expect(bodies()).toEqual(['Connection lost']);
      });

      it('sounds for the host’s connection too when another guest’s cannot be made', () => {
        const props = { ...baseCallStageProps, role: 'guest' as const, phase: 'recording' as const, remotePeers: [maya, sam] };
        const links = { 'p-maya': { up: false, lostAt: 1_000_000 }, 'p-sam': { up: false, lostAt: null, blocked: 'relay' as const } };
        render(<CallStage {...props} links={links} />);
        act(() => void vi.advanceTimersByTime(59_000));
        expect(bodies()).toEqual(['Can’t connect to Sam Rivera']);
        act(() => void vi.advanceTimersByTime(1_000));
        expect(bodies()).toEqual(['Can’t connect to Sam Rivera', 'Can’t connect to Sam Rivera Connection lost']);
      });

      it('sounds once for a person who cannot be reached, by name', () => {
        const blocked = { up: false, lostAt: null, blocked: 'relay' as const };
        const props = { ...baseCallStageProps, phase: 'recording' as const, remotePeers: [sam] };
        const { rerender } = render(<CallStage {...props} links={{ 'p-sam': blocked }} />);
        rerender(<CallStage {...props} links={{ 'p-sam': { ...blocked } }} />);
        expect(bodies()).toEqual(['Can’t connect to Sam Rivera']);
      });

      it('sounds once with the title alone for a guest whose host left', () => {
        const props = { ...baseCallStageProps, role: 'guest' as const, phase: 'recording' as const };
        render(<CallStage {...props} recordingReason="host-gone" recordingError={HOST_GONE_STILL_RECORDING} />);
        expect(bodies()).toEqual(['The host is no longer connected']);
      });

      it('sounds once on the host’s page for a recording that does not arrive, not again as the seconds count', () => {
        const read = () => [{ key: 'g', track: 'camera' as const, who: 'Sam Rivera', peerId: 'p-sam', bytes: 9 }];
        render(<CallStage {...baseCallStageProps} phase="recording" remotePeers={[sam]} readTrackHealth={read} />);
        act(() => void vi.advanceTimersByTime(14_000));
        expect(bodies()).toEqual([]);
        for (let s = 0; s < 6; s++) act(() => void vi.advanceTimersByTime(1_000));
        expect(screen.getByText('(20 s)')).toBeInTheDocument();
        expect(bodies()).toEqual(['Sam Rivera’s recording isn’t reaching you']);
      });

      it('sounds on the host’s page for a guest who dropped, beside an older problem too', () => {
        const props = { ...baseCallStageProps, phase: 'recording' as const, remotePeers: [sam], recordingError: 'Disk is full' };
        const { rerender } = render(<CallStage {...props} />);
        rerender(<CallStage {...props} leftInTake={[{ peerId: 'p-ana', name: 'Ana Ortiz', recorded: true, lost: true }]} />);
        expect(bodies()).toEqual(['Disk is full', 'Disk is full Ana Ortiz lost connection']);
      });

      it('does not sound again when one of two who dropped is back', () => {
        const props = { ...baseCallStageProps, phase: 'recording' as const, remotePeers: [sam] };
        const gone = (name: string) => ({ peerId: name, name, recorded: true, lost: true });
        const { rerender } = render(<CallStage {...props} leftInTake={[gone('Ana Ortiz'), gone('Leo')]} />);
        rerender(<CallStage {...props} leftInTake={[gone('Leo')]} />);
        expect(bodies()).toEqual(['Ana Ortiz lost connection Leo lost connection']);
      });
    });

    it('does not sound or raise system notification for silent mic', () => {
      FakeNotification.permission = 'granted';
      render(
        <CallStage
          {...baseCallStageProps}
          phase="recording"
          micWarning="silent"
          recordingError={null}
        />
      );
      expect(FakeNotification.instances).toHaveLength(0);
    });

    it('still starts recording when requestPermission throws synchronously', () => {
      FakeNotification.permission = 'default';
      FakeNotification.requestPermission = vi.fn().mockImplementation(() => {
        throw new Error('Explosion');
      });

      const onRecord = vi.fn();
      render(<CallStage {...baseCallStageProps} onRecord={onRecord} />);

      const recordBtn = screen.getByRole('button', { name: 'Start recording' });
      expect(() => fireEvent.click(recordBtn)).not.toThrow();
      expect(onRecord).toHaveBeenCalledTimes(1);
    });
  });
});

describe('useLongerThan', () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it('is true once `since` is that long ago, on one timer', () => {
    const { result, rerender } = renderHook(({ since }) => useLongerThan(since, 60_000), {
      initialProps: { since: 990_000 as number | null },
    });
    expect(vi.getTimerCount()).toBe(1);
    rerender({ since: 990_000 });
    expect(vi.getTimerCount()).toBe(1);
    pass(49_999);
    expect(result.current).toBe(false);
    pass(1);
    expect(result.current).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts again with null and with another time', () => {
    const { result, rerender, unmount } = renderHook(({ since }) => useLongerThan(since, 60_000), {
      initialProps: { since: null as number | null },
    });
    pass(70_000);
    expect(result.current).toBe(false);
    rerender({ since: Date.now() });
    pass(60_000);
    expect(result.current).toBe(true);
    rerender({ since: null });
    expect(result.current).toBe(false);
    rerender({ since: Date.now() });
    expect(result.current).toBe(false);
    pass(59_999);
    expect(result.current).toBe(false);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

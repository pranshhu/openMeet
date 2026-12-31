'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Requests browser permission for problem notifications if Notification exists
 * and permission is still in the 'default' state. Never called on mount.
 */
export function requestProblemNotifications(): void {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission().catch(() => {});
    }
  } catch {
    // Alert failures must never break the call.
  }
}

/** True once `since` is `ms` ago; null starts again. */
export function useLongerThan(since: number | null, ms: number): boolean {
  const [passed, setPassed] = useState<number | null>(null);
  useEffect(() => {
    if (since === null) return;
    const timer = setTimeout(() => setPassed(since), since + ms - Date.now());
    return () => clearTimeout(timer);
  }, [since, ms]);
  return since !== null && passed === since;
}

function useOwnAudioContext(): React.MutableRefObject<AudioContext | null> {
  const audioCtxRef = useRef<AudioContext | null>(null);
  useEffect(() => {
    return () => {
      const ctx = audioCtxRef.current;
      if (ctx) {
        try {
          void ctx.close().catch(() => {});
        } catch {
          // Alert failures must never break the call.
        }
        audioCtxRef.current = null;
      }
    };
  }, []);
  return audioCtxRef;
}

/**
 * Alerts the user with a sound and, when the tab is hidden, a system notification
 * whenever a sentence that was not there before appears during an active take.
 */
export function useProblemAlert(opts: { active: boolean; messages: readonly string[] }): void {
  const { active, messages } = opts;
  const toldRef = useRef<readonly string[]>([]);
  const audioCtxRef = useOwnAudioContext();

  useEffect(() => {
    const told = toldRef.current;
    toldRef.current = active ? messages : [];
    if (!active || messages.every((m) => told.includes(m))) {
      return;
    }

    playTones(audioCtxRef, ALARM);
    showProblemNotification(messages.join(' '));
  }, [active, messages, audioCtxRef]);
}

// shortcut: the context starts at the first knock, so a browser that wants a gesture to start one (Safari) may stay silent; start it on the Join click if that proves real.
export function useChime(): () => void {
  const audioCtxRef = useOwnAudioContext();
  return useCallback(() => playTones(audioCtxRef, CHIME), [audioCtxRef]);
}

// beeps: when the gain goes up and when it goes back to 0; end: when the oscillator stops. Seconds from now.
type Tones = { frequency: number; beeps: readonly (readonly [on: number, off: number])[]; end: number };
const ALARM: Tones = { frequency: 880, beeps: [[0, 0.12], [0.22, 0.34]], end: 0.35 };
const CHIME: Tones = { frequency: 660, beeps: [[0, 0.25]], end: 0.26 };

function playTones(audioCtxRef: React.MutableRefObject<AudioContext | null>, tones: Tones): void {
  try {
    if (typeof AudioContext === 'undefined') {
      return;
    }

    let ctx = audioCtxRef.current;
    if (!ctx) {
      ctx = new AudioContext();
      audioCtxRef.current = ctx;
    }

    void ctx.resume().then(() => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.value = tones.frequency;
      gain.gain.value = 0.15;

      const now = ctx.currentTime;
      for (const [on, off] of tones.beeps) {
        gain.gain.setValueAtTime(0.15, now + on);
        gain.gain.setValueAtTime(0, now + off);
      }

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + tones.end);
    }).catch(() => {});
  } catch {
    // Alert failures must never break the call.
  }
}

function showProblemNotification(message: string): void {
  try {
    if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const notification = new Notification('openMeet: recording needs attention', {
        body: message,
        tag: 'openmeet-recording',
      });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    }
  } catch {
    // Alert failures must never break the call.
  }
}

'use client';

import { memo, useEffect, useRef, useState } from 'react';
import { MIC_TEST_MS, recordMicSample } from '@/lib/mic-test';
import { Icon } from '@/components/Icon';
import { Button } from '@/components/ui/Button';

type Step = 'idle' | 'recording' | 'playing' | 'done' | 'off' | 'failed';

const NOTE: Record<Step, string> = {
  idle: '',
  recording: `Recording ${MIC_TEST_MS / 1000} s… then you’ll hear it back`,
  playing: 'Playing it back. This is how your mic sounds.',
  done: 'Test deleted. It never left this browser.',
  off: 'Your microphone is off. Turn it on, then test again.',
  failed: 'This browser could not record a test.',
};

/**
 * Lets a person hear their own microphone before a call: a few seconds are
 * recorded in this tab, played back once and dropped. Memoized because the
 * page around it renders on every key typed in the name field.
 */
export const MicTest = memo(function MicTest({ stream, inCall = false }: { stream: MediaStream | null; inCall?: boolean | undefined }) {
  const [step, setStep] = useState<Step>('idle');
  const [clip, setClip] = useState<string | null>(null);
  const run = useRef<AbortController | null>(null);
  const track = stream?.getAudioTracks()[0];

  // The clip is dropped as soon as it is replaced, played to the end or left behind.
  useEffect(() => {
    if (!clip) return;
    return () => URL.revokeObjectURL(clip);
  }, [clip]);

  // Without a microphone this renders nothing but stays mounted, so a kept clip would play again with the next one.
  useEffect(
    () => () => {
      run.current?.abort();
      setClip(null);
      setStep('idle');
    },
    [track]
  );

  async function start(mic: MediaStreamTrack) {
    setClip(null);
    // Read at the click: the lobby's mic button switches the track itself off.
    if (!mic.enabled) {
      setStep('off');
      return;
    }
    const controller = new AbortController();
    run.current = controller;
    setStep('recording');
    try {
      const blob = await recordMicSample(mic, MIC_TEST_MS, controller.signal);
      if (controller.signal.aborted) return;
      if (blob.size === 0) {
        setStep('failed');
        return;
      }
      setClip(URL.createObjectURL(blob));
      setStep('playing');
    } catch {
      if (!controller.signal.aborted) setStep('failed');
    }
  }

  if (!track) return null;
  const note = inCall && step === 'done' ? 'Test deleted.' : NOTE[step];

  return (
    <div className="flex flex-col items-start gap-2">
      <Button kind="secondary" disabled={step === 'recording'} onClick={() => void start(track)}>
        Test mic
      </Button>
      {clip && (
        <audio
          src={clip}
          autoPlay
          controls
          aria-label="Your microphone test"
          onEnded={() => {
            setClip(null);
            setStep('done');
          }}
          className="block h-11 w-full"
        />
      )}
      {/* Room for the longest line, so what is below does not move. */}
      <div className="min-h-10 sm:min-h-6">
        {/* Inserted on the first press, not rendered empty: a screen reader announces it. */}
        {note && (
          <p role="status" className="flex items-center gap-2 text-sm/5 text-fg-2">
            {step === 'done' && <Icon name="check_circle" size={20} className="shrink-0 text-ok" />}
            {note}
          </p>
        )}
      </div>
    </div>
  );
});

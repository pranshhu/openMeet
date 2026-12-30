'use client';

import { resultText, type Check } from '@/lib/preflight';
import { describeTrack } from '@/lib/quality';
import { useCopy } from '@/hooks/use-copy';
import { Button } from './ui/Button';

const COPIED =
  'Result copied: your setup checks and the names of your camera and microphone. Paste it into a message to send it.';
const FAILED = 'Couldn’t copy. Press Copy result to try again.';

/**
 * Copies every setup check as plain text, the passing ones too, for a guest to
 * paste into a message to the host. The text goes to the clipboard and nowhere else.
 */
export function CopyCheckResult({ checks, stream }: { checks: Check[]; stream: MediaStream | null }) {
  // The line stays until the next press: it says what the last copy did.
  const { state, copy } = useCopy({ persist: true, say: { copied: COPIED, failed: FAILED } });

  // Built at the click, so the text holds the checks as they are at that moment.
  function copyResult() {
    const mic = stream?.getAudioTracks()[0];
    const cam = stream?.getVideoTracks()[0];
    const camera = [cam?.label, describeTrack(cam)].filter(Boolean).join(', ');
    const text = resultText(checks, [
      ...(mic?.label ? [`Microphone: ${mic.label}`] : []),
      ...(camera ? [`Camera: ${camera}`] : []),
    ]);
    void copy(text);
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button kind="ghost" icon="copy" onClick={copyResult}>
        Copy result
      </Button>
      {state !== 'idle' && (
        <p className={state === 'failed' ? 'text-rec' : 'text-fg-2'}>{state === 'failed' ? FAILED : COPIED}</p>
      )}
    </div>
  );
}

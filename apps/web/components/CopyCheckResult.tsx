'use client';

import { resultText, type Check } from '@/lib/preflight';
import { describeTrack } from '@/lib/quality';
import { useCopy } from '@/hooks/use-copy';
import { Icon } from './Icon';

// The line's two sentences, which the announcer speaks as they are written.
const COPIED =
  'Result copied: the checks above and the names of your camera and microphone. Paste it into a message to send it.';
const FAILED = 'Couldn’t copy. Select the checks above and copy them by hand.';

/**
 * Copies what the readiness panel shows as plain text, for a guest to paste
 * into a message to the host. The text goes to the clipboard and nowhere else.
 */
export function CopyCheckResult({ checks, stream }: { checks: Check[]; stream: MediaStream | null }) {
  // The line stays until the next press: it says what the last copy did.
  const { state, copy } = useCopy({ persist: true, say: { copied: COPIED, failed: FAILED } });

  // Built at the click, so the text is what the panel shows at that moment.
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
    <div className="mt-2">
      <button
        type="button"
        onClick={copyResult}
        className="-ml-3 inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0b57d0]"
      >
        <Icon name="copy" size={18} />
        Copy result
      </button>
      {/* Inserted by the press with its text, so it has no live role: `useCopy` speaks it. */}
      {state !== 'idle' && (
        <p className={state === 'failed' ? 'text-[#b3261e]' : 'text-[#5f6368]'}>
          {state === 'failed' ? FAILED : COPIED}
        </p>
      )}
    </div>
  );
}

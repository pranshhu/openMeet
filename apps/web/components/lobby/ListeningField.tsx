import type { ReactNode } from 'react';
import { LISTENING_CHOICES } from '@openmeet/protocol';
import { LISTENING_HINT, LISTENING_LABEL } from '@/lib/listening';
import { picker, select } from './classes';
import type { LobbyCapture } from './types';

// Asked above Join, where a phone still shows it. Off until the preview is up:
// echo cancellation is a property of the open microphone, and before that there
// is none to open again.
export function ListeningField({ isHost, capture }: { isHost: boolean; capture: LobbyCapture }): ReactNode {
  const { shownListening, stream, changeListening } = capture;
  return (
    <div className="flex w-full flex-col gap-1.5 text-left">
      <label className={`${picker} min-h-11`}>
        <select
          aria-label="Headphones or speakers"
          aria-describedby="listening-hint"
          value={shownListening}
          disabled={!stream}
          onChange={(e) => changeListening(e.target.value)}
          className={select}
        >
          {(['', ...LISTENING_CHOICES] as const).map((v) => (
            <option key={v} value={v}>
              {LISTENING_LABEL[v]}
            </option>
          ))}
        </select>
      </label>
      {/* A host is not told the host sees it: nobody is shown the host's own answer. */}
      <p id="listening-hint" className="px-1 text-xs leading-relaxed text-[#5f6368]">
        {[!isHost && 'The host sees your answer.', LISTENING_HINT[shownListening]].filter(Boolean).join(' ')}
      </p>
    </div>
  );
}

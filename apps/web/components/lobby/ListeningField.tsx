import type { ReactNode } from 'react';
import { LISTENING_HINT } from '@/lib/listening';
import type { LobbyCapture } from './types';

// Asked above Join, where a phone still shows it. Off until the preview is up:
// echo cancellation is a property of the open microphone, and before that there
// is none to open again. Off is `aria-disabled`, as in Button: ticking the box takes
// the preview down, and a `disabled` box would lose the keyboard's focus.
export function ListeningField({ isHost, capture }: { isHost: boolean; capture: LobbyCapture }): ReactNode {
  const { shownListening, stream, changeListening } = capture;
  return (
    <div className="flex w-full flex-col text-left">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base">
        <input
          type="checkbox"
          className="ds-check"
          aria-describedby="listening-hint"
          checked={shownListening !== ''}
          aria-disabled={!stream}
          onChange={(e) => stream && changeListening(e.target.checked ? 'speakers-ec' : '')}
        />
        I’m on speakers (reduce echo)
      </label>
      {/* A host is not told the host sees it: nobody is shown the host's own answer. */}
      <p id="listening-hint" className="text-xs leading-relaxed text-fg-2">
        {[!isHost && 'The host sees your answer.', LISTENING_HINT[shownListening]].filter(Boolean).join(' ')}
      </p>
    </div>
  );
}

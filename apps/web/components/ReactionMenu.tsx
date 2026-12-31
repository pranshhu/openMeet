'use client';

import type { ReactNode } from 'react';
import { REACTIONS } from '@openmeet/protocol';
import { REACTION_FACE } from './ReactionBadge';
import type { Reaction } from '@/lib/reactions';

/** The four reactions as one row of items of the menu it sits in, which owns its keys. `onReact` closes that menu. */
export function ReactionMenu({ onReact }: { onReact: (reaction: Reaction) => void }): ReactNode {
  return (
    <div className="flex gap-1 px-2 py-1">
      {REACTIONS.map((r) => (
        <button
          key={r}
          type="button"
          role="menuitem"
          aria-label={REACTION_FACE[r].label}
          title={REACTION_FACE[r].label}
          onClick={() => onReact(r)}
          className="inline-flex h-12 min-w-0 flex-1 items-center justify-center rounded-lg border border-hairline text-xl leading-none transition-colors hover:bg-hover focus-visible:-outline-offset-2 sm:h-11 sm:w-11 sm:flex-none sm:border-0"
        >
          <span aria-hidden="true">{REACTION_FACE[r].emoji}</span>
        </button>
      ))}
    </div>
  );
}

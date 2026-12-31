'use client';

import { useId, type ReactNode } from 'react';
import { Icon } from '@/components/Icon';
import { Button } from '@/components/ui/Button';
import type { LobbyFolder } from './types';

export function FolderRow({ folder }: { folder: LobbyFolder }): ReactNode {
  const id = useId();
  const labelId = `${id}-label`;
  const statusId = `${id}-status`;
  const noteId = `${id}-note`;
  const chosen = folder.name !== null;
  const showHint = !chosen && !folder.refused;
  const describedBy = [statusId, showHint || folder.refused ? noteId : null].filter(Boolean).join(' ');

  return (
    <div role="group" aria-labelledby={labelId} className="flex w-full flex-col gap-2 text-left">
      <span id={labelId} className="text-sm/5 font-semibold text-fg">
        Recordings save to
      </span>
      <div
        className={`flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-control py-1.5 pr-2 pl-4 ${folder.refused ? 'border-rec' : 'border-hairline'}`}
      >
        <div id={statusId} role="status" className="flex min-w-[min(11rem,100%)] flex-1 flex-wrap items-center gap-2 text-sm/5">
          <Icon name="folder" size={20} className="shrink-0 text-fg-2" />
          {chosen ? (
            <>
              <span className="min-w-0 truncate font-semibold text-fg max-[20rem]:wrap-anywhere max-[20rem]:whitespace-normal">{folder.name}</span>{' '}
              <span className="inline-flex shrink-0 items-center gap-1 font-normal text-ok">
                <Icon name="check" size={16} />
                <span>ready</span>
              </span>
            </>
          ) : (
            <span className="font-normal text-fg-2">Not chosen yet</span>
          )}
        </div>
        <Button
          kind={chosen ? 'ghost' : 'secondary'}
          size="sm"
          aria-describedby={describedBy}
          onClick={() => void folder.choose()}
        >
          {chosen ? 'Change' : 'Choose folder'}
        </Button>
      </div>
      {showHint && (
        <p id={noteId} className="text-sm/5 text-fg-2">
          Make a new folder, for example Podcast. Chrome won’t save into Desktop, Documents or Downloads themselves.
        </p>
      )}
      {/* Separate from the hint, with its own key, so a refusal mounts a fresh alert that screen readers announce. */}
      {folder.refused && (
        <p key="refused" id={noteId} role="alert" className="flex items-start gap-2 text-sm/5 text-rec">
          <Icon name="error" size={16} className="mt-0.5 shrink-0" />
          <span>
            {chosen
              ? `Permission to write to that folder was denied. Still using ${folder.name}.`
              : 'openMeet can’t save into that folder. Make a new folder, for example Podcast, and choose that one.'}
          </span>
        </p>
      )}
    </div>
  );
}

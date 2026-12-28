import type { ReactNode } from 'react';
import { focusRing } from './classes';
import type { LobbyBackups } from './types';

function formatSize(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

export function UnsavedRecordings({ kept }: { kept: LobbyBackups }): ReactNode {
  const { journals, saving, saveNote, saveUnsaved, removeUnsaved } = kept;
  return (
    <>
      {/* Beside Join, like the backups: a host back after a browser crash
          has to see the interrupted take without scrolling, and only when
          no tab here still records this room — a live take is not unsaved. */}
      {journals.length > 0 && (
        <section
          aria-labelledby="unsaved-title"
          className="w-full rounded-3xl border border-[#e1e5ea] bg-[#f8fafd] px-5 py-4 text-left"
        >
          <h2 id="unsaved-title" className="text-sm font-medium text-[#202124]">
            Unsaved recording
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-[#5f6368]">
            A recording made in this browser was interrupted before it was saved to a folder.
          </p>
          <ul className="mt-3 divide-y divide-[#e1e5ea]">
            {journals.map((j) => (
              <li key={j.dirName} className="flex flex-col gap-1 py-2.5 text-[13px] text-[#202124]">
                <p className="min-w-0">
                  <span>Recording from {new Date(j.notes.hostStartMs).toLocaleString()}</span>
                  <span className="whitespace-nowrap text-[#5f6368]"> · {formatSize(j.bytes)}</span>
                </p>
                <div className="-ml-4 flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void saveUnsaved(j)}
                    disabled={saving}
                    aria-label={`Save the unsaved recording from ${new Date(j.notes.hostStartMs).toLocaleString()} to a folder`}
                    className={`inline-flex min-h-11 items-center rounded-full px-4 font-medium text-[#0b57d0] transition-colors enabled:hover:bg-[#0b57d0]/10 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9 ${focusRing}`}
                  >
                    Save to folder
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeUnsaved(j)}
                    disabled={saving}
                    aria-label={`Delete unsaved recording from ${new Date(j.notes.hostStartMs).toLocaleString()}`}
                    className={`inline-flex min-h-11 items-center rounded-full px-4 font-medium text-[#b3261e] transition-colors enabled:hover:bg-[#b3261e]/10 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9 ${focusRing}`}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {saving && (
        <p role="status" className="w-full text-left text-[13px] leading-relaxed text-[#5f6368]">
          Saving the recording to your folder. Keep this tab open until it finishes.
        </p>
      )}
      {/* Outside the section: a successful save removes the last row, and the
          line it leaves behind has to outlive it. A problem is an alert, so
          it is read out even when the host has looked away. */}
      {saveNote && (
        <p
          role={saveNote.problem ? 'alert' : 'status'}
          className={`w-full text-left text-[13px] leading-relaxed break-words ${saveNote.problem ? 'text-[#b3261e]' : 'text-[#5f6368]'}`}
        >
          {saveNote.text}
        </p>
      )}
    </>
  );
}

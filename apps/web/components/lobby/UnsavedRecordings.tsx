import { useEffect, type ReactNode } from 'react';
import { announce } from '@/lib/announce';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import type { LobbyBackups } from './types';

function formatSize(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

export function UnsavedRecordings({ kept }: { kept: LobbyBackups }): ReactNode {
  const { journals, finishedJournals, saving, saveNote, saveUnsaved, removeUnsaved, removeFinished } = kept;
  const unsaved = journals.filter((j) => !j.ended);
  const short = journals.filter((j) => j.ended);
  const title =
    unsaved.length === 1 ? 'Your last recording wasn’t saved' : `${unsaved.length} recordings weren’t saved`;
  const any = unsaved.length > 0;
  const shortTitle = "This take was saved, but part of a guest's recording is missing in your folder.";
  const anyShort = short.length > 0;
  const finishedTitle = 'openMeet no longer needs this copy, but the browser could not delete it.';
  const anyFinished = finishedJournals.length > 0;
  // Said once: a live region around the rows would read every button again after each change.
  useEffect(() => {
    if (any) announce(title);
  }, [any]);
  useEffect(() => {
    if (anyShort) announce(shortTitle);
  }, [anyShort]);
  useEffect(() => {
    if (anyFinished) announce(finishedTitle);
  }, [anyFinished]);
  return (
    <>
      {/* A host back after a browser crash has to see the interrupted take without scrolling, and only when
          no tab here still records this room — a live take is not unsaved. */}
      {any && (
        <Callout kind="warn" title={title}>
          <ul className="flex flex-col gap-4">
            {unsaved.map((j) => {
              const when = new Date(j.notes.hostStartMs).toLocaleString();
              return (
                <li key={j.dirName}>
                  {/* Notes that could not be read, or were never written, hold a made-up take number. */}
                  <p className="font-mono text-sm/5">
                    {j.notesOk && j.notes.recordingId ? `Take ${j.notes.take} · ` : ''}
                    {when} · {formatSize(j.bytes)}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button
                      kind="secondary"
                      disabled={saving}
                      onClick={() => void saveUnsaved(j)}
                      aria-label={`Save to folder: unsaved recording from ${when}`}
                    >
                      Save to folder
                    </Button>
                    <Button
                      kind="ghost"
                      disabled={saving}
                      onClick={() => void removeUnsaved(j)}
                      aria-label={`Delete unsaved recording from ${when}`}
                    >
                      Delete
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </Callout>
      )}
      {anyShort && (
        <Callout kind="warn" title={shortTitle}>
          <p>This browser may still have it.</p>
          <ul className="mt-3 flex flex-col gap-4">
            {short.map((j) => {
              const when = new Date(j.notes.hostStartMs).toLocaleString();
              return (
                <li key={j.dirName}>
                  <p className="font-mono text-sm/5">
                    {j.notesOk && j.notes.recordingId ? `Take ${j.notes.take} · ` : ''}
                    {when} · {formatSize(j.bytes)}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button
                      kind="secondary"
                      disabled={saving}
                      onClick={() => void saveUnsaved(j)}
                      aria-label={`Save to folder: unsaved recording from ${when}`}
                    >
                      Save to folder
                    </Button>
                    <Button
                      kind="ghost"
                      disabled={saving}
                      onClick={() => void removeUnsaved(j)}
                      aria-label={`Delete unsaved recording from ${when}`}
                    >
                      Delete
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </Callout>
      )}
      {anyFinished && (
        <Callout kind="warn" title={finishedTitle}>
          <ul className="flex flex-col gap-4">
            {finishedJournals.map((j) => {
              const when = new Date(j.startedMs).toLocaleString();
              return (
                <li key={j.dirName}>
                  <p className="font-mono text-sm/5">
                    {when} · {formatSize(j.bytes)}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button
                      kind="ghost"
                      disabled={saving}
                      onClick={() => void removeFinished(j)}
                      aria-label={`Delete copy from ${when}`}
                    >
                      Delete
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </Callout>
      )}
      {saving && (
        <p role="status" className="w-full text-left text-[13px] leading-relaxed text-fg-2">
          Saving the recording to your folder. Keep this tab open until it finishes.
        </p>
      )}
      {/* Outside the callout: a successful save removes the last row, and the
          line it leaves behind has to outlive it. A problem is an alert, so
          it is read out even when the host has looked away. */}
      {saveNote && (
        <p
          role={saveNote.problem ? 'alert' : 'status'}
          className={`w-full text-left text-[13px] leading-relaxed break-words ${saveNote.problem ? 'text-rec' : 'text-fg-2'}`}
        >
          {saveNote.text}
        </p>
      )}
    </>
  );
}

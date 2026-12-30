'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { isRoomName, isRoomSlug, MAX_ROOM_NAME_LENGTH } from '@openmeet/protocol';
import { NOT_A_SLUG } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';

const LOOKS_RANDOM = 'That looks like a random room link. Choose another name.';

/** Typed text as a link name: what a person types as "My Show" is meant as `my-show`. */
const toName = (typed: string) => typed.trim().toLowerCase().replace(/ +/g, '-');

/** The home page's inline form to make a room whose link the host chose. */
export function NamedRoom({
  busy,
  error,
  onError,
  onCreate,
  onCancel,
}: {
  busy: boolean;
  error: string | null;
  onError: (line: string | null) => void;
  onCreate: (name: string) => void;
  onCancel: () => void;
}): ReactNode {
  const [typed, setTyped] = useState('');

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const name = toName(typed);
    if (!isRoomSlug(name)) {
      onError(NOT_A_SLUG);
      return;
    }
    if (!isRoomName(name)) {
      onError(LOOKS_RANDOM);
      return;
    }
    onCreate(name);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <Field
        label="Choose your own link"
        error={error ?? undefined}
        start={
          <span
            aria-hidden="true"
            className="flex h-full max-w-[60%] shrink-0 items-center border-r border-hairline bg-surface pr-3 pl-4 font-mono text-sm/5 text-fg-2"
          >
            <span className="truncate">{window.location.host ? `${window.location.host}/r/` : '/r/'}</span>
          </span>
        }
        hint={
          <>
            {!error && (
              <p className="font-semibold text-fg">Use it at least once every 30 days, or the name is gone for good.</p>
            )}
            <p>Guests wait until you let them in.</p>
            <p>Lowercase letters, digits and hyphens, 3 to 32.</p>
          </>
        }
      >
        {(control) => (
          <input
            {...control}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              onError(null);
            }}
            placeholder="my-show"
            maxLength={MAX_ROOM_NAME_LENGTH}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            readOnly={busy}
            className="h-full min-w-0 flex-1 bg-transparent font-mono outline-hidden"
          />
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="lg" loading={busy} loadingLabel="Creating your room…">
          Create link
        </Button>
        <Button kind="ghost" size="lg" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

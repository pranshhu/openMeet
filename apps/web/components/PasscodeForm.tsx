'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_PASSCODE_LENGTH } from '@openmeet/protocol';
import { Button } from './ui/Button';
import { Field } from './ui/Field';

/**
 * The one field of the screen a room with a passcode shows a person before
 * they are in. What was typed is sent and the field is emptied, so a wrong
 * passcode is never left to be edited into a guess and the next try starts
 * clean, with the focus back in the field. It stays hidden until Show.
 */
export function PasscodeForm({ wrong, onSubmit }: { wrong: boolean; onSubmit: (code: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [shown, setShown] = useState(false);
  useEffect(() => input.current?.focus(), []);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (code === '') return;
    onSubmit(code);
    setCode('');
    input.current?.focus();
  }

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-6">
      <Field
        label="Passcode"
        error={wrong ? 'That passcode didn’t work. Try again.' : undefined}
        end={
          <Button
            kind="ghost"
            size="sm"
            icon={shown ? 'visibility_off' : 'visibility'}
            aria-label={shown ? 'Hide passcode' : 'Show passcode'}
            onClick={() => setShown(!shown)}
          >
            {/* In rem: on a phone with large text the word left no room to type. */}
            <span className="max-[20rem]:hidden">{shown ? 'Hide' : 'Show'}</span>
          </Button>
        }
      >
        {(control) => (
          <input
            {...control}
            ref={input}
            type={shown ? 'text' : 'password'}
            autoComplete="off"
            maxLength={MAX_PASSCODE_LENGTH}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="h-full min-w-0 flex-1 bg-transparent font-mono outline-hidden"
          />
        )}
      </Field>
      <Button type="submit" size="lg" block disabled={code === ''}>
        Join
      </Button>
    </form>
  );
}

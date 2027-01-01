import type { ReactNode, RefObject } from 'react';
import { Field } from '@/components/ui/Field';

interface NameFieldProps {
  name: string;
  onName(value: string): void;
  error?: ReactNode;
  autoFocus?: boolean | undefined;
  inputRef?: RefObject<HTMLInputElement | null> | undefined;
  label?: string | undefined;
  hint?: ReactNode;
}

/** A person's name, or with `label` the name of something else. The caller keeps the name and remembers it. */
export function NameField({ name, onName, error, autoFocus, inputRef, label, hint }: NameFieldProps): ReactNode {
  return (
    <Field label={label ?? 'Your name'} error={error} hint={hint}>
      {(control) => (
        <input
          {...control}
          ref={inputRef}
          autoFocus={autoFocus}
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder={label ? undefined : 'What’s your name?'}
          autoComplete={label ? 'off' : 'name'}
          enterKeyHint="go"
          className="h-full min-w-0 flex-1 bg-transparent outline-hidden"
        />
      )}
    </Field>
  );
}

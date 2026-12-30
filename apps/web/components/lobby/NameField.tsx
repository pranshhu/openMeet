import type { ReactNode, RefObject } from 'react';
import { Field } from '@/components/ui/Field';

/** The caller keeps the name and remembers it. */
export function NameField({
  name,
  onName,
  error,
  autoFocus,
  inputRef,
}: {
  name: string;
  onName(value: string): void;
  error?: ReactNode;
  autoFocus?: boolean | undefined;
  inputRef?: RefObject<HTMLInputElement | null> | undefined;
}): ReactNode {
  return (
    <Field label="Your name" error={error}>
      {(control) => (
        <input
          {...control}
          ref={inputRef}
          autoFocus={autoFocus}
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder="What’s your name?"
          autoComplete="name"
          enterKeyHint="go"
          className="h-full min-w-0 flex-1 bg-transparent outline-hidden"
        />
      )}
    </Field>
  );
}

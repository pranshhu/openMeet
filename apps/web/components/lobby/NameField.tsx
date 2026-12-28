import type { ReactNode } from 'react';
import { textInput } from './classes';

/** The caller keeps the name and remembers it. */
export function NameField({ name, onName }: { name: string; onName(value: string): void }): ReactNode {
  return (
    <>
      <label htmlFor="lobby-name" className="sr-only">
        Your name
      </label>
      <input
        id="lobby-name"
        value={name}
        onChange={(e) => onName(e.target.value)}
        placeholder="What’s your name?"
        autoComplete="name"
        enterKeyHint="go"
        className={textInput}
      />
    </>
  );
}

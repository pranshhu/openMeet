import { Fragment, type ReactElement, type ReactNode } from 'react';

/** The same words, each name in a direction of its own: one that is written right to left moves nothing around it. */
export function isolate(text: string, names: readonly (string | null | undefined)[]): ReactNode {
  let parts: (string | ReactElement)[] = [text];
  for (const name of names) {
    if (!name) continue;
    parts = parts.flatMap((part) =>
      typeof part === 'string' ? part.split(name).flatMap((s, i) => (i > 0 ? [<bdi key={i}>{name}</bdi>, s] : [s])) : [part]
    );
  }
  return parts.map((part, i) => <Fragment key={i}>{part}</Fragment>);
}

// What leaves the browser when an operator turns on error reporting or analytics. A room
// link is the key to its room and a view link carries a person's name (`?name=`), so every
// string in an outgoing event loses its room slug and the query string of any URL or path.
const QUERY = /(\/[^\s?#"']*)\?[^\s#"']*/g;
// `[slug]` and its encoded form are the route's own name in a stack frame, not a room.
const ROOM = /\/(r|rooms)\/(?!\[slug\]|%5Bslug%5D)[^/?#\s"']+/g;

function isPlain(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return Array.isArray(value) || proto === Object.prototype || proto === null;
}

/** Scrubs every string inside `value` in place and returns it. */
export function scrub<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === 'string') {
    return value.replace(QUERY, '$1').replace(ROOM, '/$1/[slug]') as T;
  }
  // An SDK event can hold class instances that point back at themselves; only data is walked.
  if (value && typeof value === 'object' && isPlain(value) && !seen.has(value)) {
    seen.add(value);
    const bag = value as Record<string, unknown>;
    for (const key of Object.keys(bag)) bag[key] = scrub(bag[key], seen);
  }
  return value;
}

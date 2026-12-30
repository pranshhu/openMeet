// What leaves the browser when an operator turns on error reporting or analytics. A room
// link is the key to its room and a view link carries a person's name (`?name=`), so every
// string in an outgoing event loses its room slug and the query string of any URL or path.
const QUERY = /(\/[^\s?#"']*)\?[^\s#"']*/g;
// Static files are matched first and left alone so that Sentry's source maps still match. A room code
// can sit in any later segment, so everything up to the end of the path goes.
const ROOM = /\/_next\/static\/[^\s?#"',;<>]*|\/+(r|rooms)\/+([^\s?#"'<>]+)/gi;
// The closing slash and punctuation that are put back. The look-behind keeps a long run of
// punctuation linear.
const TAIL = /\/?(?<![),;.])[),;.]*$/;
// Unknown paths on this site go: they can hold a room code typed without `/r/`, or a recording's id.
// All closing slashes are taken so that a second scrub changes nothing.
const UNKNOWN_PAGE =
  /^(?!(?:(?:r|rooms)\/\[slug\]|api\/(?:rooms(?:\/\[slug\])?|turn-cred|sponsors|health)|ws\/r\/\[slug\])\/?["'(),;<>.:!]*(?:$|[\s?#"])|_next\/static\/)[^\s?#"]*\w\]?\/*/;
// Sentry describes a clicked or shifting element by these attributes, and here they can hold a
// guest's name ("Let Asha in") or the room's name, in breadcrumbs and web-vital spans alike.
// `s`: a video tile's title is the name, a line break, then the name-tag title.
const LABEL = /\[(aria-label|name|title|alt)=".*?"\]/gs;

function isPlain(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return Array.isArray(value) || proto === Object.prototype || proto === null;
}

/** Scrubs every string value inside `value` in place and returns it. Object keys are left alone. */
export function scrub<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === 'string') {
    const site = `${window.location.origin}/`;
    return value
      .replace(QUERY, '$1')
      .replace(ROOM, (match, route: string | undefined, path: string) =>
        route ? `/${route.toLowerCase()}/[slug]${path.match(TAIL)![0]}` : match,
      )
      .split(site)
      .map((rest, i) => (i ? rest.replace(UNKNOWN_PAGE, '[page]') : rest))
      .join(site)
      .replace(LABEL, '[$1]') as T;
  }
  // An SDK event can hold class instances that point back at themselves; only data is walked.
  if (value && typeof value === 'object' && isPlain(value) && !seen.has(value)) {
    seen.add(value);
    const bag = value as Record<string, unknown>;
    for (const key of Object.keys(bag)) bag[key] = scrub(bag[key], seen);
  }
  return value;
}

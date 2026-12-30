// What leaves the browser when an operator turns on error reporting or analytics. A room
// link is the key to its room and a view link carries a person's name (`?name=`), so every
// string in an outgoing event loses its room slug and the query string of any URL or path.
const QUERY = /(\/[^\s?#"']*)\?[^\s#"']*/g;
// `/_next/static/` is matched first and left alone so Sentry source maps still match. `[slug]` and
// its encoded form are the route's own name in a stack frame, not a room, unless more path follows
// them. Any case, repeated slashes, stacked route segments (`/R/r/<slug>`) and extra segments
// after `/r/` or `/rooms/` are swallowed into `/[slug]`; trailing punctuation is put back.
const ROOM =
  /\/_next\/static\/[^\s?#"',;<>]*|\/+(r|rooms)(?:\/+(?:r|rooms)(?=\/))*\/+(?:(?!(?:\[slug\]|%5Bslug%5D)(?:[/?#\s"'(),;<>]|$))([^\s?#"'<>]+)|(?:\[slug\]|%5Bslug%5D)(\/+[^\s?#"'<>]+))/gi;
// The path after this site's origin when it is not one of the site's own exact routes (with an
// optional trailing `/`) or `_next/static/`. It ends at the last letter, digit or underscore, with
// a `]` or `/` right behind it, so a second scrub adds no second `]` and surrounding punctuation stays.
const UNKNOWN_PAGE =
  /^(?!(?:(?:r|rooms)\/\[slug\]|api\/(?:rooms(?:\/\[slug\])?|turn-cred|sponsors|health)|ws\/r\/\[slug\])\/?(?:$|[\s?#]|["'(),;<>](?:$|[\s?#"'(),;<>.:!]))|_next\/static\/)[^\s?#"]*\w\]?\/*/;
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
      .replace(ROOM, (match, route: string | undefined, plain: string | undefined, afterSlug: string | undefined) => {
        if (!route) return match;
        const body = plain ?? afterSlug ?? '';
        const punct = body.match(/[),;.]+$/)?.[0] ?? '';
        const path = punct ? body.slice(0, -punct.length) : body;
        return `/${route.toLowerCase()}/[slug]${path.endsWith('/') ? '/' : ''}${punct}`;
      })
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

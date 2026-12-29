# Data map

One row per personal data field the product collects, stores or shares.

## Error reporting and analytics

Collected only on an instance whose operator set `NEXT_PUBLIC_SENTRY_DSN` or `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` at build time. A build without them collects none of this. The operator of that instance is the controller; Sentry and PostHog are its processors.

| Field | Whose | Purpose | Lawful basis / consent | Stored where | Retention | Shared with | Deletion path |
|---|---|---|---|---|---|---|---|
| IP address | Anyone who opens the instance | None in Sentry: `dataCollection.userInfo` is off. PostHog receives it with every event | Operator's legitimate interest in running the service; no consent is asked | Not stored by Sentry. PostHog, in the operator's project and region | PostHog project setting | PostHog | Turn on "Discard client IP data" in PostHog; delete the person in PostHog |
| Browser, operating system, screen size, language, time zone | Anyone who opens the instance | Reproduce an error; count visits by browser | As above | Sentry and PostHog, operator's projects | Each project's retention setting | Sentry, PostHog | Delete the issue or the person in the tool |
| Anonymous visitor id (PostHog, kept in the browser's local storage; no cookie in a browser that has local storage) | Anyone who opens the instance | Count one visitor once across page views | As above | The visitor's browser; PostHog | PostHog project setting | PostHog | Clear site data in the browser; delete the person in PostHog |
| Pages visited and the referring page, with the room slug replaced by `[slug]` and the query string dropped. The page "This page doesn’t exist" reports nothing, and in any address on this site everything up to the last letter, digit or underscore of the path becomes `[page]`, unless the path starts with `r`, `rooms`, `api`, `ws` or `_next`: there only the one part right after `r` or `rooms` is replaced, up to the next `/` | Anyone who opens the instance | Page-view counts; where an error happened | As above | Sentry and PostHog | Each project's retention setting | Sentry, PostHog | Delete the issue or the events in the tool |
| Error message, stack trace, console, navigation and click breadcrumbs | Anyone whose browser hits an error | Find and fix the fault | As above | Sentry | Sentry project retention | Sentry | Delete the issue in Sentry |
| Page-load, navigation and click timings, and the timings of requests to this site's server (1 page load in 10) | Anyone who opens the instance | Find slow pages | As above | Sentry | Sentry project retention | Sentry | Delete the trace in Sentry |
| One session record per page load (release, environment, browser), for crash-free rates | Anyone who opens the instance | See whether a release crashes | As above | Sentry | Sentry project retention | Sentry | Delete the release's sessions in Sentry |

Never sent to either: audio, video, screen shares, recordings, chat, files, display names, room slugs, page titles (they name the room, and in a host's hidden tab a guest at the door), the host token. Sentry describes a clicked or shifting element by its `aria-label`, `title`, `name` and `alt`, which can hold a guest's name or the room's name; `scrub` blanks those values in breadcrumbs and spans. PostHog's heatmaps and feature-flag requests are off, because both carry the page address before it is scrubbed. PostHog's local storage also holds the first address of the visit (the room link, with any query string) and the page that referred it; both leave the browser only inside events, where they are scrubbed.

The tab title holds the room's name for everyone and, in the host's hidden tab, the display name of a guest who is knocking. openMeet writes the title only in the browser: it does not store the title or send it to Sentry or PostHog. The tab strip, the system's window list, the browser's history, session sync (which can copy it to the person's other devices) and a share of that window can show it. The title is rewritten when the tab is visible again; the browser's history is cleared in the browser. The owner approved a knocking guest's name in the title with the design (2026-12-10). This is about the title alone: the server does store display names and room names (see [SECURITY.md](../../SECURITY.md)).

## Findings open for the human

- **Notice, but no consent.** With either key set, the lobby and the home page footer say what is reported and link here. Nothing asks for consent or offers an opt-out: Sentry stores nothing in the browser, but PostHog keeps an anonymous id in local storage, which some jurisdictions treat as needing consent.
- **PostHog keeps IP addresses by default.** The product cannot turn that off from the browser; it is a PostHog project setting.
- **An error message is free text.** `scrub` removes room links and query strings from it, but a future error that puts a display name or chat text in its message would send it. Nothing checks for that.
- **No data processing agreement or region is recorded** for the maintainers' own Sentry and PostHog projects. Sentry's DSN is on the EU (`de`) ingest host; PostHog's region is not chosen yet.

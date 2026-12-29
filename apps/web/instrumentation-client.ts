// Error reporting (Sentry) and page-view analytics (PostHog). Both are off unless the build
// sets their variable, so an instance sends nothing to anyone until its operator opts in.
// See "Error reporting and analytics" in the README.
// Each tool is loaded only when it is used, after the page: an error before Sentry has loaded is not
// reported, and a tool that fails to load stays off without a word.
import { scrub } from '@/lib/telemetry';

// Any other address shows "This page doesn’t exist" and can hold a room code typed in the wrong
// place, so nothing starts there. Its links load the next page anew, which starts the tools itself.
const isPage = /^\/(r\/[^/].*)?$/.test(window.location.pathname);

let captureTransition: typeof onRouterTransitionStart | undefined;

const sentryDsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (isPage && sentryDsn) {
  import('@sentry/nextjs')
    .then(({ init, captureRouterTransitionStart }) => {
      init({
        dsn: sentryDsn,
        tracesSampleRate: process.env.NODE_ENV === 'development' ? 1.0 : 0.1,
        // Nobody signs in to openMeet, so there is no user to attach, and no IP address is kept.
        // A view link carries a name in its query string, so no query string is collected at all.
        dataCollection: { userInfo: false, urlQueryParams: false },
        beforeSend: (event) => scrub(event),
        beforeSendSpan: (span) => scrub(span),
        beforeBreadcrumb: (breadcrumb) => scrub(breadcrumb),
      });
      captureTransition = captureRouterTransitionStart;
    })
    .catch(() => {});
}

const posthogToken = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
if (isPage && posthogToken) {
  import('posthog-js')
    .then(({ default: posthog }) => {
      posthog.init(posthogToken, {
        // Left unset, posthog-js uses its US host.
        ...(process.env.NEXT_PUBLIC_POSTHOG_HOST ? { api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST } : {}),
        defaults: '2026-08-30',
        // Page views only. A call shows names, chat and faces, so nothing drawn on the page is
        // captured: no click capture and no session replay.
        autocapture: false,
        disable_session_recording: true,
        // Heatmap data is keyed by the raw page address, and scrub rewrites values, not keys. The
        // feature-flags request skips before_send altogether, and the app uses no flags.
        capture_heatmaps: false,
        advanced_disable_flags: true,
        // No cookie. PostHog always stores the session's entry page (the room link) next to its
        // anonymous id; local storage keeps both in this browser, where a cookie would send them
        // back with every request to this site.
        persistence: 'localStorage',
        save_referrer: false,
        save_campaign_params: false,
        // The page's Content-Security-Policy runs scripts from this site only.
        disable_external_dependency_loading: true,
        // A page view carries the tab title, which names the room.
        before_send: (event) => {
          if (!event) return event;
          delete event.properties.title;
          return scrub(event);
        },
      });
    })
    .catch(() => {});
}

// Next reads this export when the page starts, before Sentry has loaded.
export function onRouterTransitionStart(href: string, navigationType: string): void {
  captureTransition?.(href, navigationType);
}

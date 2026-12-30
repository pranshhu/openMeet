// Error reporting (Sentry) and page-view analytics (PostHog). Both are off unless the build
// sets their variable, so an instance sends nothing to anyone until its operator opts in.
// See "Error reporting and analytics" in the README.
// An error or a call to the API before Sentry has loaded is not reported: accepted, so that a site
// without a key downloads neither tool.
import { scrub } from '@/lib/telemetry';

// Any other address can hold a room code typed in the wrong place, so nothing starts there. Its
// links load the next page anew, which starts the tools itself.
const isPage = /^\/(?:r\/[A-Za-z0-9-]+\/?)?$/.test(window.location.pathname);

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
        // Page views are all the operator needs.
        capture_pageleave: false,
        disableDeviceModel: true,
        // No visitor id is kept in the browser. PostHog drops the events unless "cookieless
        // tracking" is on in the project.
        cookieless_mode: 'always',
        save_referrer: false,
        save_campaign_params: false,
        // The page's Content-Security-Policy runs scripts from this site only.
        disable_external_dependency_loading: true,
        // A page view carries the tab title, which names the room. posthog-js also takes the search
        // engine and the search words from the referring page, whatever its options say.
        before_send: (event) => {
          if (!event) return event;
          delete event.properties.title;
          delete event.properties.$search_engine;
          delete event.properties.ph_keyword;
          return scrub(event);
        },
      });
    })
    .catch(() => {});
}

export function onRouterTransitionStart(href: string, navigationType: string): void {
  captureTransition?.(href, navigationType);
}

export const DATA_MAP_URL = 'https://github.com/pranshhu/openMeet/blob/main/docs/privacy/data-map.md';

/**
 * Tells visitors what this build reports, if anything. The keys are inlined at
 * build time, so a build without them renders nothing.
 */
export function TelemetryNotice({
  short = false,
  className = 'text-[13px] leading-relaxed text-[#5f6368]',
}: {
  short?: boolean;
  className?: string;
}) {
  const sentry = Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN);
  const posthog = Boolean(process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN);
  if (!sentry && !posthog) return null;

  const text = (
    short
      ? [
          sentry && 'Error reports and page-load timings go to Sentry.',
          posthog && 'Page views go to PostHog, which keeps an anonymous id in this browser.',
          'No room links or media are sent.',
        ]
      : [
          sentry && 'This site sends error reports and page-load timings to Sentry so problems can be fixed.',
          posthog &&
            `${sentry ? 'It also counts' : 'This site counts'} page views with PostHog, which keeps an anonymous visitor id in this browser.`,
          'Room links are removed first, and no audio, video, chat or files are sent.',
        ]
  )
    .filter(Boolean)
    .join(' ');
  const tools = sentry && posthog ? 'Sentry and PostHog' : sentry ? 'Sentry' : 'PostHog';

  return (
    <p className={className}>
      {text}{' '}
      <a href={DATA_MAP_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
        What is sent to {tools}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </p>
  );
}

const DATA_MAP_URL = 'https://github.com/pranshhu/openMeet/blob/main/docs/privacy/data-map.md';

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

  const text = short
    ? `${sentry && posthog ? 'Error reports go to Sentry and page views to PostHog' : sentry ? 'Error reports go to Sentry' : 'Page views go to PostHog'}, without room links or media.`
    : `${sentry && posthog ? 'This site sends error reports to Sentry so problems can be fixed, and counts page views with PostHog.' : sentry ? 'This site sends error reports to Sentry so problems can be fixed.' : 'This site counts page views with PostHog.'} Room links are removed first, and audio, video, chat and files are never included.`;

  return (
    <p className={className}>
      {text}{' '}
      <a href={DATA_MAP_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
        What is sent
      </a>
    </p>
  );
}

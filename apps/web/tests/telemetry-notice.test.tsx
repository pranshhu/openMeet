import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TelemetryNotice } from '@/components/TelemetryNotice';

const DSN = 'https://key@o1.ingest.sentry.io/1';

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('TelemetryNotice', () => {
  it('renders nothing on a build with no telemetry keys', () => {
    const { container } = render(<TelemetryNotice />);
    expect(container).toBeEmptyDOMElement();
  });

  it('tells the visitor about Sentry, and what is not sent, when the DSN is set', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    render(<TelemetryNotice />);
    expect(screen.getByText(/sends error reports and page-load timings to Sentry/)).toHaveTextContent(
      'Room links are removed first, and no audio, video, chat or files are sent.',
    );
    expect(screen.queryByText(/PostHog/)).toBeNull();
    expect(screen.getByRole('link', { name: 'What is sent to Sentry (opens in a new tab)' })).toHaveAttribute(
      'href',
      'https://github.com/pranshhu/openMeet/blob/main/docs/privacy/data-map.md',
    );
  });

  it('names PostHog alone when only the PostHog token is set', () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    render(<TelemetryNotice />);
    expect(screen.getByText(/This site counts page views with PostHog, which keeps an anonymous visitor id in this browser\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^What is sent to PostHog/ })).toBeInTheDocument();
    expect(screen.queryByText(/Sentry/)).toBeNull();
  });

  it('names both when both are set', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    render(<TelemetryNotice />);
    expect(
      screen.getByText(/to Sentry so problems can be fixed\. It also counts page views with PostHog, which keeps an anonymous visitor id in this browser\. Room links are removed first/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^What is sent to Sentry and PostHog/ })).toBeInTheDocument();
  });

  it('has a one-line form for the footer', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    render(<TelemetryNotice short />);
    expect(screen.getByText(/Error reports and page-load timings go to Sentry\. No room links or media are sent\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^What is sent to Sentry/ })).toBeInTheDocument();
  });

  it('has a one-line form naming PostHog when only the token is set', () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    render(<TelemetryNotice short />);
    expect(
      screen.getByText(/Page views go to PostHog, which keeps an anonymous id in this browser\. No room links or media are sent\./),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^What is sent to PostHog/ })).toBeInTheDocument();
  });
});

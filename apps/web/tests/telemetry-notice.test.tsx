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

  it('tells the visitor about Sentry, and what it never gets, when the DSN is set', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    render(<TelemetryNotice />);
    expect(screen.getByText(/sends error reports to Sentry/)).toHaveTextContent(
      'Room links are removed first, and audio, video, chat and files are never included.',
    );
    expect(screen.queryByText(/PostHog/)).toBeNull();
    expect(screen.getByRole('link', { name: 'What is sent' })).toHaveAttribute(
      'href',
      'https://github.com/pranshhu/openMeet/blob/main/docs/privacy/data-map.md',
    );
  });

  it('names PostHog alone when only the PostHog token is set', () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    render(<TelemetryNotice />);
    expect(screen.getByText(/counts page views with PostHog/)).toBeInTheDocument();
    expect(screen.queryByText(/Sentry/)).toBeNull();
  });

  it('names both when both are set', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    render(<TelemetryNotice />);
    expect(
      screen.getByText(/sends error reports to Sentry so problems can be fixed, and counts page views with PostHog\./),
    ).toBeInTheDocument();
  });

  it('has a one-line form for the footer', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    render(<TelemetryNotice short />);
    expect(screen.getByText(/Error reports go to Sentry, without room links or media\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'What is sent' })).toBeInTheDocument();
  });
});

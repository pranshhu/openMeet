import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { NameField } from '@/components/lobby/NameField';
import { PresentLobby } from '@/components/lobby/PresentLobby';
import { ProducerLobby } from '@/components/lobby/ProducerLobby';
import { DATA_MAP_URL } from '@/components/TelemetryNotice';
import { axe } from './helpers/axe';

const SLUG = 'xyz-abcd-pqr';
const getUserMedia = vi.fn();

function stubBrowser({ canShare = true, canRecord = true } = {}) {
  vi.stubGlobal('navigator', {
    userAgent: 'test',
    mediaDevices: { getUserMedia, ...(canShare ? { getDisplayMedia: vi.fn() } : {}) },
  });
  vi.stubGlobal('MediaRecorder', canRecord ? { isTypeSupported: () => true } : undefined);
}

beforeEach(() => {
  sessionStorage.removeItem('om_name');
  getUserMedia.mockClear();
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  sessionStorage.removeItem('om_name');
});

const type = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });
const badge = () => within(screen.getByRole('banner'));

/** What Enter in the field does: a browser presses the form's submit button, and sends the form itself when it has none. */
async function pressEnter() {
  await act(async () => {
    const submit = screen.getByRole('textbox').closest('form')!.querySelector<HTMLElement>('button[type="submit"]');
    if (submit) submit.click();
    else fireEvent.submit(screen.getByRole('textbox').closest('form')!);
  });
}

describe('ProducerLobby', () => {
  it('says what happens and what is saved, and asks for no camera or microphone', async () => {
    const { container } = render(<ProducerLobby slug={SLUG} isHost={false} onJoin={vi.fn()} />);

    expect(badge().getByText('You’re watching · camera and voice not recorded')).toBeInTheDocument();
    expect(screen.getByText('Producer · camera and voice not recorded')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Join to watch' })).toBeInTheDocument();
    for (const line of [
      'You’ll see and hear the call and can chat.',
      'Your camera and microphone stay off.',
      'Only your name and chat are saved, with the take.',
    ]) {
      expect(screen.getByText(line)).toBeInTheDocument();
    }
    expect(screen.getByRole('textbox', { name: 'Your name' })).toHaveAttribute('placeholder', 'What’s your name?');
    expect(screen.getByRole('button', { name: 'Copy invite link' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Single-key shortcuts' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveClass('theme-dark');
    expect(container.querySelector('video')).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('joins with the name typed, without its spaces, and never with an empty one', async () => {
    const onJoin = vi.fn();
    render(<ProducerLobby slug={SLUG} isHost={false} onJoin={onJoin} />);
    const join = screen.getByRole('button', { name: 'Join to watch' });
    for (const empty of ['', '   ']) {
      type(empty);
      expect(join).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(join);
      await pressEnter();
    }
    expect(onJoin).not.toHaveBeenCalled();

    type(' Lee Park ');
    expect(join).not.toHaveAttribute('aria-disabled');
    await pressEnter();
    expect(onJoin.mock.calls).toEqual([['Lee Park']]);
  });

  it('opens with the name this tab remembers', () => {
    sessionStorage.setItem('om_name', 'Lee Park');
    render(<ProducerLobby slug={SLUG} isHost={false} onJoin={vi.fn()} />);
    expect(screen.getByRole('textbox')).toHaveValue('Lee Park');
  });
});

describe('PresentLobby', () => {
  const open = (props: Partial<Parameters<typeof PresentLobby>[0]> = {}) => {
    const onPresentOnly = vi.fn().mockResolvedValue(undefined);
    const view = render(<PresentLobby slug={SLUG} isHost={false} error={null} onPresentOnly={onPresentOnly} {...props} />);
    return { ...view, onPresentOnly };
  };
  const RECORDED = 'Only your shared screen and chat are recorded.';
  const share = () => screen.getByRole('button', { name: 'Join and share screen' });

  it('says what happens and what is recorded, and asks for no camera or microphone', async () => {
    const { container } = open();

    expect(badge().getByText('The host may record this call')).toBeInTheDocument();
    expect(screen.getByText('Present only')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Share a screen from this device$/);
    expect(screen.getByText('This device joins without camera or microphone.')).toBeInTheDocument();
    expect(screen.getByText(RECORDED)).toBeInTheDocument();
    expect(screen.getByText(/When it can, this browser also keeps a safety copy, which you can delete\./)).toBeInTheDocument();
    expect(share()).toBeInTheDocument();
    expect(screen.getByText('To be on camera, open the invite link on your main device.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy invite link' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Single-key shortcuts' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveClass('theme-dark');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('names the device in its field, and shows the name as the others will see it', async () => {
    const { container } = open();
    const field = screen.getByRole('textbox', { name: 'Name this device' });
    expect(field).not.toHaveAttribute('placeholder');
    expect(field).toHaveAttribute('autocomplete', 'off');
    for (const empty of ['', '  ']) {
      type(empty);
      expect(field).toHaveAccessibleDescription('Others see this name on your screen.');
    }
    type(' Maya’s laptop ');
    expect(field).toHaveAccessibleDescription('Your screen appears as “Maya’s laptop · Present only”.');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('draws no guest badge in a browser that holds the host’s key, and says that it can record', async () => {
    const { container } = open({ isHost: true });
    expect(screen.queryByText('The host may record this call')).toBeNull();
    expect(screen.getByText(/^You can record this call\./)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('does not say that the screen is recorded in a browser that cannot record', async () => {
    stubBrowser({ canRecord: false });
    const { container } = open();
    expect(screen.queryByText(RECORDED)).toBeNull();
    expect(screen.getByText(/This browser can’t record, so your shared screen is not saved\./)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says what to do where a screen cannot be shared, and Enter shares nothing', async () => {
    stubBrowser({ canShare: false });
    const { container, onPresentOnly } = open();
    expect(screen.getByText('This device can’t share its screen. Open this link on a computer.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join and share screen' })).toBeNull();
    type('Maya’s laptop');
    await pressEnter();
    expect(onPresentOnly).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shares in the press itself, by click and by Enter, once each', async () => {
    const { onPresentOnly } = open();
    type('Maya’s laptop');
    fireEvent.click(share());
    expect(onPresentOnly.mock.calls).toEqual([['Maya’s laptop']]);
    await pressEnter();
    expect(onPresentOnly.mock.calls).toEqual([['Maya’s laptop'], ['Maya’s laptop']]);
  });

  it('shares nothing with an empty name', async () => {
    const { onPresentOnly } = open();
    for (const empty of ['', '  ']) {
      type(empty);
      expect(share()).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(share());
      await pressEnter();
      // A form can also be sent past its button, by a script or a password manager.
      fireEvent.submit(screen.getByRole('textbox').closest('form')!);
    }
    expect(onPresentOnly).not.toHaveBeenCalled();
  });

  it('says why a screen could not be shared', async () => {
    const { container } = open({ error: 'No screen to share' });
    expect(screen.getByRole('alert')).toHaveTextContent('No screen to share');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('the foot of both lobbies', () => {
  it.each([
    ['producer', <ProducerLobby key="p" slug={SLUG} isHost={false} onJoin={vi.fn()} />],
    ['Present only', <PresentLobby key="s" slug={SLUG} isHost={false} error={null} onPresentOnly={vi.fn()} />],
  ])('%s: says what is sent to Sentry and PostHog, and only links to Privacy when neither is set', async (_page, lobby) => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    const first = render(lobby);
    const notice = screen.getByText(
      /Error reports and page-load timings go to Sentry\. Page views go to PostHog, which stores nothing in this browser\. No room links or media are sent\./
    );
    expect(screen.getByRole('main').lastElementChild).toBe(notice);
    expect(within(notice).getByRole('link', { name: /^What is sent to Sentry and PostHog/ })).toHaveAttribute('href', DATA_MAP_URL);
    expect(await axe(first.container)).toHaveNoViolations();
    first.unmount();

    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
    render(lobby);
    expect(screen.queryByText(/Sentry|PostHog/)).toBeNull();
    expect(screen.getAllByRole('link', { name: /^Privacy/ })).toHaveLength(1);
  });
});

describe('NameField', () => {
  it('without a label is the field for a person’s name', async () => {
    const { container } = render(<NameField name="" onName={vi.fn()} />);
    const field = screen.getByRole('textbox', { name: 'Your name' });
    expect(field).toHaveAttribute('placeholder', 'What’s your name?');
    expect(field).toHaveAttribute('autocomplete', 'name');
    expect(field).not.toHaveAttribute('aria-describedby');
    expect(await axe(container)).toHaveNoViolations();
  });
});

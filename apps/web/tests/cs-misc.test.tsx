import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { CallStage } from '@/components/CallStage';
import { baseProps, doneProps, takeSummary } from './helpers/call-stage';
import { liveRegion } from './helpers/announce';
import { axe } from './helpers/axe';

describe('CallStage layout', () => {
  afterEach(() => vi.unstubAllGlobals());

  // A bar floating over the stage covered the PiP, name tags, the bottom of a
  // shared screen and the summary's last links at one width or another. In the
  // flow, the stage simply ends where the bar begins, at every width.
  it('lays the control bar out below the stage instead of floating it over the stage', () => {
    render(<CallStage {...baseProps} />);
    const body = screen.getByTestId('stage-column').parentElement!;
    const main = screen.getByTestId('stage-main');
    const bar = Array.from(body.parentElement!.children).find((c) => c.contains(screen.getByLabelText('Leave call')))!;

    expect(body.nextElementSibling).toBe(bar);
    expect(bar.className).not.toMatch(/\babsolute\b/);
    expect(main.className).not.toMatch(/(^|\s)pb-\d+/);
  });

  // Without it the column grows to the summary's min-content width (719px at a
  // 390px viewport) and the root's overflow-hidden clips the right half.
  it('lets the stage column shrink below its content width', () => {
    render(<CallStage {...baseProps} />);
    expect(screen.getByTestId('stage-column').className).toMatch(/\bmin-w-0\b/);
  });

  // jsdom lays nothing out: at 400 % zoom the bars alone are taller than the window, and Record and More were cut off.
  it('scrolls when the window is too low for the bars, and keeps room for the stage there', () => {
    render(<CallStage {...baseProps} />);
    const statusBar = screen.getByTestId('status-bar');
    expect(statusBar.parentElement).toHaveClass('overflow-hidden', 'overflow-y-auto');
    expect(statusBar).toHaveClass('shrink-0');
    expect(screen.getByTestId('stage-main')).toHaveClass('max-sm:[@media(max-height:20rem)]:min-h-32');
    expect(screen.getByTestId('stage-column').parentElement).toHaveClass('max-sm:[@media(max-height:20rem)]:min-h-32');
  });

  // The bars grow with the text, so at 200 % they left the stage no height and hid Cancel. At normal size this is 0.
  // The box around it is as high at least, or the bar under both would lie over the stage.
  it.each([
    ['nobody shares', {}, 'min-h-[max(0px,35rem_-_560px)]'],
    ['somebody shares', { remoteScreenStream: new EventTarget() as unknown as MediaStream }, 'min-h-[max(14rem,35rem_-_560px)]'],
    ['this page shares', { screenSharing: true }, 'min-h-[max(18rem,52rem_-_832px)]'],
  ])('keeps the stage a height that grows with larger text while %s', (_when, props, height) => {
    render(<CallStage {...baseProps} {...props} />);
    expect(screen.getByTestId('stage-main')).toHaveClass(height);
    expect(screen.getByTestId('stage-column').parentElement).toHaveClass(height);
  });

  it('does not push the summary down by that height where it stands under the stage', () => {
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    render(<CallStage {...doneProps} />);
    expect(screen.getByTestId('stage-main')).toHaveClass('min-h-0');
    expect(screen.getByTestId('stage-main')).not.toHaveClass('min-h-[max(0px,35rem_-_560px)]');
    fireEvent.click(screen.getByRole('button', { name: 'Back to the call' }));
    expect(screen.getByTestId('stage-main')).toHaveClass('min-h-[max(0px,35rem_-_560px)]');
  });

  // Laid over the stage, its buttons were under the notices, which stay there while what they say is true.
  it('stands the summary under the stage in a narrow window, so no notice lies over its buttons', () => {
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    render(<CallStage {...doneProps} lowPower incomingVideoOff />);
    const summary = screen.getByTestId('summary-column');
    const body = screen.getByTestId('stage-column').parentElement!;
    expect(body).toContainElement(summary);
    expect(body).toHaveClass('flex-col');
    expect(summary).not.toHaveClass('absolute');
    expect(summary).toHaveClass('min-h-0', 'shrink-0', 'basis-3/5');
    // Or the stage would run on under the summary in a very low window.
    expect(screen.getByTestId('stage-column')).toHaveClass('max-sm:[@media(max-height:20rem)]:min-h-[max(8rem,var(--least,0px))]');
    expect(screen.getByTestId('stage-main')).toContainElement(screen.getByTestId('notice-tray'));

    fireEvent.click(screen.getByRole('button', { name: 'Back to the call' }));
    expect(body).not.toHaveClass('flex-col');
  });

  it('gives the chat sheet a whole window under the status bar when the window is that low', () => {
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    render(<CallStage {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    expect(screen.getByRole('dialog', { name: 'Chat' })).toBeInTheDocument();
    const body = screen.getByTestId('stage-column').parentElement!;
    expect(body).toHaveClass('[@media(max-height:20rem)]:min-h-[calc(100dvh+8rem)]');
    expect(body).not.toHaveClass('max-sm:[@media(max-height:20rem)]:min-h-32');
  });

  // The waiting room was the only place with the invite link, and the host
  // leaves it as soon as the first guest arrives.
  it('gives the host a Copy invite link in the call, and not a guest', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      render(
        <>
          <CallStage {...baseProps} role="host" />
          <Announcer />
        </>
      );
      const invite = screen.getByRole('button', { name: 'Copy invite link' });
      expect(screen.getByTestId('status-bar').contains(invite)).toBe(true);
      await act(async () => {
        fireEvent.click(invite);
      });
      expect(writeText).toHaveBeenCalledWith(`${location.origin}${location.pathname}`);
      expect(screen.getByText('Link copied')).toBeInTheDocument();
      // The status bar is a live region and says the new label: the announcer must not say it again.
      expect(liveRegion()).toBeEmptyDOMElement();
      expect(liveRegion('assertive')).toBeEmptyDOMElement();

      cleanup();
      render(<CallStage {...baseProps} role="guest" canRecord={false} />);
      expect(screen.queryByText('Copy invite link')).toBeNull();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  // Plain-http self-hosts have no clipboard, and a denied permission rejects:
  // either way the click must say something instead of doing nothing.
  it('tells the host when the invite link could not be copied', async () => {
    render(
      <>
        <CallStage {...baseProps} role="host" />
        <Announcer />
      </>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }));
    expect(await screen.findByText('Couldn’t copy — use the address bar')).toBeInTheDocument();
    expect(liveRegion()).toBeEmptyDOMElement();
    expect(liveRegion('assertive')).toBeEmptyDOMElement();

    cleanup();
    const writeText = vi.fn(() => Promise.reject(new Error('denied')));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      render(
        <>
          <CallStage {...baseProps} role="host" />
          <Announcer />
        </>
      );
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }));
      });
      expect(screen.getByText('Couldn’t copy — use the address bar')).toBeInTheDocument();
      expect(liveRegion('assertive')).toBeEmptyDOMElement();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});

describe('Record before a folder is chosen', () => {
  const TITLE = 'Choose where to save this recording';
  const pressRecord = () => fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
  function setup(props: Partial<Parameters<typeof CallStage>[0]>) {
    const onRecord = vi.fn();
    const onChooseFolder = vi.fn(async () => {});
    const view = render(<CallStage {...baseProps} onRecord={onRecord} onChooseFolder={onChooseFolder} {...props} />);
    return { ...view, onRecord, onChooseFolder };
  }

  it('asks where to save first, with Cancel focused and nothing started', async () => {
    const { container, onRecord, onChooseFolder } = setup({ folderName: null });
    pressRecord();
    const dialog = screen.getByRole('alertdialog', { name: TITLE });
    expect(within(dialog).getByText('Pick a folder on this computer. openMeet uploads nothing.')).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'Make a new folder, for example Podcast. Chrome won’t save into Desktop, Documents or Downloads themselves.'
      )
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
    expect(onChooseFolder).not.toHaveBeenCalled();
    expect(onRecord).not.toHaveBeenCalled();
  });

  it.each(['Cancel', 'Escape'])('starts nothing on %s', async (way) => {
    const { onRecord, onChooseFolder } = setup({ folderName: null });
    pressRecord();
    const cancel = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' });
    await act(async () => {
      if (way === 'Cancel') fireEvent.click(cancel);
      else fireEvent.keyDown(cancel, { key: 'Escape' });
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onChooseFolder).not.toHaveBeenCalled();
    expect(onRecord).not.toHaveBeenCalled();
  });

  it('chooses the folder, and only then records', async () => {
    let chosen = () => {};
    const onChooseFolder = vi.fn(() => new Promise<void>((resolve) => { chosen = resolve; }));
    const { onRecord } = setup({ folderName: null, onChooseFolder });
    pressRecord();
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Choose folder' }));
    });
    expect(onChooseFolder).toHaveBeenCalledTimes(1);
    expect(onRecord).not.toHaveBeenCalled();
    await act(async () => chosen());
    expect(onRecord).toHaveBeenCalledTimes(1);
    expect(onChooseFolder.mock.invocationCallOrder[0]!).toBeLessThan(onRecord.mock.invocationCallOrder[0]!);
  });

  // The dialog hands the focus back to Record before the picker is up, so a second Enter lands on it.
  it('takes no second press of Record until the first is answered', async () => {
    let chosen = () => {};
    const onChooseFolder = vi.fn(() => new Promise<void>((resolve) => { chosen = resolve; }));
    const { container, onRecord } = setup({ folderName: null, onChooseFolder });
    const answer = (name: string) =>
      act(async () => {
        fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name }));
      });
    pressRecord();
    await answer('Cancel');

    pressRecord();
    await answer('Choose folder');
    pressRecord();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
    await act(async () => chosen());
    expect(onChooseFolder).toHaveBeenCalledTimes(1);
    expect(onRecord).toHaveBeenCalledTimes(1);

    pressRecord();
    expect(screen.getByRole('alertdialog', { name: TITLE })).toBeInTheDocument();
  });

  it('asks before Record another take too', async () => {
    const { container, onRecord, onChooseFolder } = setup({
      folderName: null,
      phase: 'done',
      summary: takeSummary,
      takes: [{ take: 1, durationMs: 60_000, discarded: false }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record another take' }));
    const dialog = screen.getByRole('alertdialog', { name: TITLE });
    expect(await axe(container)).toHaveNoViolations();
    expect(onRecord).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Choose folder' }));
    });
    expect(onChooseFolder).toHaveBeenCalledTimes(1);
    expect(onRecord).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the folder is chosen', { folderName: 'Podcast' }],
    ['the page says nothing about a folder', { folderName: undefined }],
    ['the page gives no way to choose one', { folderName: null, onChooseFolder: undefined }],
  ])('records at once when %s', (_, props) => {
    const { onRecord, onChooseFolder } = setup(props);
    pressRecord();
    expect(onRecord).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onChooseFolder).not.toHaveBeenCalled();
  });
});

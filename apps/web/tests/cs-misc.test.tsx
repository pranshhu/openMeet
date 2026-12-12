import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { CallStage } from '@/components/CallStage';
import { baseProps } from './helpers/call-stage';
import { liveRegion } from './helpers/announce';

describe('CallStage layout', () => {
  // A bar floating over the stage covered the PiP, name tags, the bottom of a
  // shared screen and the summary's last links at one width or another. In the
  // flow, the stage simply ends where the bar begins, at every width.
  it('lays the control bar out below the stage instead of floating it over the stage', () => {
    render(<CallStage {...baseProps} />);
    const column = screen.getByTestId('stage-column');
    const main = screen.getByTestId('stage-main');
    const bar = Array.from(column.children).find((c) => c.contains(screen.getByLabelText('Leave call')))!;

    expect(main.contains(bar)).toBe(false);
    expect(main.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.className).not.toMatch(/\babsolute\b/);
    expect(main.className).not.toMatch(/(^|\s)pb-\d+/);
  });

  // Without it the column grows to the summary's min-content width (719px at a
  // 390px viewport) and the root's overflow-hidden clips the right half.
  it('lets the stage column shrink below its content width', () => {
    render(<CallStage {...baseProps} />);
    expect(screen.getByTestId('stage-column').className).toMatch(/\bmin-w-0\b/);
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
      // The status bar around the button is a live region, so the label change is already spoken:
      // the announcer must not say it a second time.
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
    // Again the status bar says it, not the announcer.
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

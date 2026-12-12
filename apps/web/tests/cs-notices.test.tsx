import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { Announcer } from '@/components/Announcer';
import { CallStage } from '@/components/CallStage';
import { MIC_WARNING_TEXT } from '@/lib/mic-watch';
import { baseProps, remoteMsg, bobPeer, patPeer, fromPat, LOGO, logoImgs } from './helpers/call-stage';
import { liveRegion } from './helpers/announce';

// The call beside the page's two live regions, as the layout draws them: the chat pop-up is spoken through them.
const withRegions = (props: Partial<ComponentProps<typeof CallStage>> = {}) => (
  <>
    <CallStage {...baseProps} {...props} />
    <Announcer />
  </>
);
// The pop-up is the button that holds the message; its box is the button's parent.
const popupOf = (text: string) => screen.getByText(text).closest('button')!;

describe('CallStage layout', () => {
  // In the flow, the toast pushed the stage down when a take started and back
  // up seven seconds later. It floats over the stage column instead, which
  // still keeps it off the Recording pill in the status bar.
  it('shows the consent toast over the stage column, below the status bar and its Recording pill', () => {
    render(<CallStage {...baseProps} role="guest" roomRecording />);
    const toast = screen.getByText('This call and chat are now being recorded');
    const pill = screen.getByText('Recording');
    const column = screen.getByTestId('stage-column');
    expect(pill.compareDocumentPosition(toast) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(column.contains(toast)).toBe(true);
    expect(column.contains(pill)).toBe(false);
    expect(column.className).toMatch(/\brelative\b/);
  });

  it('keeps a real recording problem as a yellow line of its own under the status bar', () => {
    render(
      <CallStage
        {...baseProps}
        canRecord={false}
        recordBlocked
        recordUnavailableReason="This browser can’t record MP4."
      />
    );
    const warning = screen.getByText('This browser can’t record MP4.');
    expect(screen.getByTestId('status-bar').contains(warning)).toBe(false);
    expect(warning.className).toMatch(/text-\[#fdd663\]/);
  });
});

// The host can't tell who is actually being captured until it's too
// late (playback). This label is that warning, shown before Record is pressed.
describe('CallStage recording-capability labels', () => {
  it('repeats that warning on its own line, since name tags truncate', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null }]}
        capabilities={{ p1: { mp4: false, wav: true } }}
      />
    );
    expect(screen.getByText('Bob won’t be recorded — their browser can’t record MP4.')).toBeInTheDocument();
  });

  // The line is said to everyone: a guest set as not recorded can be heard
  // through someone else's microphone, so it is a state of the room, not a
  // private setting.
  it('tells every viewer which guest is not being recorded', () => {
    const peers = [
      { peerId: 'p-carol', name: 'Carol', stream: null, notRecorded: true },
      { peerId: 'p-dan', name: 'Dan', stream: null },
    ];
    const { unmount } = render(<CallStage {...baseProps} role="guest" remotePeers={peers} />);
    expect(screen.getByRole('status')).toHaveTextContent('Carol is not being recorded.');
    unmount();

    render(<CallStage {...baseProps} role="host" remotePeers={peers} />);
    expect(screen.getByRole('status')).toHaveTextContent('Carol is not being recorded.');
  });

  it('lists two guests who are not being recorded as a plural', () => {
    render(
      <CallStage
        {...baseProps}
        role="guest"
        remotePeers={[
          { peerId: 'p-carol', name: 'Carol', stream: null, notRecorded: true },
          { peerId: 'p-dan', name: 'Dan', stream: null, notRecorded: true },
        ]}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Carol, Dan are not being recorded.');
  });

  it('calls a guest who joined with no name A guest', () => {
    render(
      <CallStage
        {...baseProps}
        role="guest"
        remotePeers={[{ peerId: 'p-carol', name: null, stream: null, notRecorded: true }]}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('A guest is not being recorded.');
  });

  it('says nothing about not being recorded when nobody is set', () => {
    render(<CallStage {...baseProps} role="guest" remotePeers={[{ peerId: 'p-dan', name: 'Dan', stream: null }]} />);
    expect(screen.queryByText(/not being recorded|set you as not recorded/)).toBeNull();
    // No empty line and no blank row either.
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('tells the viewer the host set as not recorded exactly what is left out', () => {
    const copy =
      'The host has set you as not recorded — your camera, microphone, screen and chat messages are left out of the recording.';
    const { unmount } = render(<CallStage {...baseProps} role="guest" notRecorded />);
    expect(screen.getByRole('status')).toHaveTextContent(copy);
    unmount();

    // After a take it was recorded in: its own capture is off, and the take
    // that is running now leaves it out.
    render(<CallStage {...baseProps} role="guest" phase="done" roomRecording notRecorded />);
    expect(screen.getByRole('status')).toHaveTextContent(copy);
  });

  it('puts the viewer’s sentence and the others’ in one line, one space apart', () => {
    render(
      <CallStage
        {...baseProps}
        role="guest"
        notRecorded
        remotePeers={[{ peerId: 'p-carol', name: 'Carol', stream: null, notRecorded: true }]}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'left out of the recording. Carol is not being recorded.'
    );
  });

  it('tells the viewer set as not recorded what the running recording leaves out', () => {
    render(<CallStage {...baseProps} role="guest" roomRecording notRecorded />);
    expect(
      screen.getByText('This call is now being recorded. Your camera, microphone, screen and chat are left out.')
    ).toBeInTheDocument();
  });

  it('keeps the consent toast as it was for a recorded guest and for the host', () => {
    const { unmount } = render(<CallStage {...baseProps} role="guest" roomRecording />);
    expect(screen.getByText('This call and chat are now being recorded')).toBeInTheDocument();
    unmount();

    render(<CallStage {...baseProps} role="host" roomRecording />);
    expect(screen.getByText('Recording started')).toBeInTheDocument();
  });

  // The added sentence is longer than a phone's width, so the pill has to
  // become the same soft card the finalizing toast uses.
  it('lets the longer consent toast wrap as a card, not a pill', () => {
    render(<CallStage {...baseProps} role="guest" roomRecording notRecorded />);
    const alert = screen.getByRole('alert');
    expect(alert.className).toMatch(/\bmax-w-md\b/);
    expect(alert.className).toMatch(/\brounded-3xl\b/);
    expect(alert.className).not.toMatch(/\brounded-full\b/);
  });

  it('does not warn the host about a guest they chose not to record', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p1', name: 'Bob', stream: null, notRecorded: true }]}
        capabilities={{ p1: { mp4: false, wav: true } }}
      />
    );
    expect(screen.getByText('Bob is not being recorded.')).toBeInTheDocument();
    expect(screen.queryByText('Bob won’t be recorded — their browser can’t record MP4.')).toBeNull();
  });

  // A state, not a problem: neutral colour, and after the yellow line a host
  // must not miss.
  it('keeps the not-recorded line neutral and after the capability warning', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[
          { peerId: 'p1', name: 'Bob', stream: null },
          { peerId: 'p2', name: 'Carol', stream: null, notRecorded: true },
        ]}
        capabilities={{ p1: { mp4: false, wav: true } }}
      />
    );
    const warning = screen.getByText('Bob won’t be recorded — their browser can’t record MP4.');
    const line = screen.getByText('Carol is not being recorded.');
    expect(line.className).toMatch(/text-white\/80/);
    expect(line.className).not.toMatch(/text-\[#fdd663\]/);
    expect(warning.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('never shows the disconnect banner on the saved summary', () => {
    render(
      <CallStage
        {...baseProps}
        role="host"
        phase="done"
        recordingError="The other person disconnected. Press End & save to keep this recording."
      />
    );
    expect(
      screen.queryByText('The other person disconnected. Press End & save to keep this recording.')
    ).toBeNull();
  });
});

describe('CallStage chat preview pop-up and title updates', () => {
  const selfMsg = (text: string) => ({
    from: 'host' as const,
    text,
    ts: 1,
    self: true,
  });

  it('shows the sender and text when a remote message arrives with chat closed, and speaks them politely', () => {
    const { rerender } = render(withRegions());
    expect(screen.queryByRole('button', { name: /Hello world/ })).toBeNull();
    expect(liveRegion()).toBeEmptyDOMElement();

    rerender(withRegions({ messages: [remoteMsg('Hello world', 'Bob')] }));
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Hello world')).toBeInTheDocument();
    // The pop-up is not a live region of its own: the page says it once, in the order the page reads it.
    const box = popupOf('Hello world').parentElement!;
    expect(box).not.toHaveAttribute('role');
    expect(box).not.toHaveAttribute('aria-live');
    expect(liveRegion().textContent).toBe('To everyone: Bob: Hello world');
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
  });

  it('shows nothing and says nothing when a self message arrives', () => {
    const { rerender } = render(withRegions());
    rerender(withRegions({ messages: [selfMsg('My own message')] }));
    expect(screen.queryByText('My own message')).toBeNull();
    expect(liveRegion()).toBeEmptyDOMElement();
  });

  it('shows nothing and says nothing when a message arrives with chat open: the chat list is the log', () => {
    const { rerender } = render(withRegions());
    fireEvent.click(screen.getByLabelText('Chat'));
    expect(screen.getByTestId('chat-column')).toBeInTheDocument();

    rerender(withRegions({ messages: [remoteMsg('Hello there', 'Bob')] }));
    expect(screen.queryByRole('button', { name: /Hello there/ })).toBeNull();
    expect(within(screen.getByRole('log')).getByText('Hello there')).toBeInTheDocument();
    expect(liveRegion()).toBeEmptyDOMElement();
  });

  it('opens chat when the pop-up is clicked and dismisses the pop-up', () => {
    const { rerender } = render(withRegions());
    rerender(withRegions({ messages: [remoteMsg('Click me', 'Bob')] }));

    fireEvent.click(screen.getByRole('button', { name: /Bob.*Click me/ }));

    expect(screen.getByTestId('chat-column')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Bob.*Click me/ })).toBeNull();
  });

  it('disappears after the timeout (fake timers), and the region is empty again before it', () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(withRegions());
      rerender(withRegions({ messages: [remoteMsg('Expiring soon', 'Bob')] }));
      expect(screen.getByRole('button', { name: /Expiring soon/ })).toBeInTheDocument();
      expect(liveRegion().textContent).toBe('To everyone: Bob: Expiring soon');

      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(liveRegion()).toBeEmptyDOMElement();
      expect(screen.getByRole('button', { name: /Expiring soon/ })).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(screen.queryByRole('button', { name: /Expiring soon/ })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('truncates a long message with an ellipsis, in what is spoken too', () => {
    const { rerender } = render(withRegions());
    const longText = 'x'.repeat(150);
    rerender(withRegions({ messages: [remoteMsg(longText, 'Bob')] }));

    const expected = `${'x'.repeat(120)}…`;
    expect(liveRegion().textContent).toBe(`To everyone: Bob: ${expected}`);
    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(longText)).toBeNull();
  });

  it('shows background and battery notes with role status, and dismiss button works', async () => {
    class FakeBattery extends EventTarget {
      charging = false;
      level = 0.08;
    }
    const fakeBattery = new FakeBattery();
    Object.defineProperty(navigator, 'getBattery', {
      value: vi.fn().mockResolvedValue(fakeBattery),
      configurable: true,
      writable: true,
    });
    let hidden = false;
    Object.defineProperty(document, 'hidden', {
      get: () => hidden,
      configurable: true,
    });

    try {
      vi.useFakeTimers();
      render(<CallStage {...baseProps} phase="recording" />);
      await act(async () => {});

      // Battery note is shown with role status
      const batteryNotice = screen
        .getByText(/Battery at 8% and not charging/)
        .closest('[role="status"]')!;
      expect(batteryNotice).toBeInTheDocument();
      expect(batteryNotice.className).toMatch(/text-\[#fdd663\]/);
      expect(batteryNotice.getAttribute('role')).toBe('status');

      // Hide tab for 5s
      act(() => {
        hidden = true;
        document.dispatchEvent(new Event('visibilitychange'));
        vi.advanceTimersByTime(5000);
        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
      });

      const bgNotice = screen
        .getByText(/This tab was in the background for 5 s/)
        .closest('[role="status"]')!;
      expect(bgNotice).toBeInTheDocument();
      expect(bgNotice.className).toMatch(/text-\[#fdd663\]/);
      expect(bgNotice.getAttribute('role')).toBe('status');


      // Dismiss button removes background note
      const dismissBtn = screen.getByRole('button', { name: 'Dismiss' });
      act(() => {
        fireEvent.click(dismissBtn);
      });
      expect(screen.queryByText(/This tab was in the background/)).toBeNull();
      // Battery note still present
      expect(screen.getByText(/Battery at 8% and not charging/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(navigator, 'getBattery');
    }
  });

  it('shows no pop-up for messages that were already there on mount, and says nothing', () => {
    render(withRegions({ messages: [remoteMsg('Old message', 'Bob')] }));
    expect(screen.queryByRole('button', { name: /Old message/ })).toBeNull();
    expect(liveRegion()).toBeEmptyDOMElement();
  });

  it('says each message that arrives, one after the other, and the pop-up shows the newest', () => {
    const { rerender } = render(withRegions());
    rerender(withRegions({ messages: [remoteMsg('first', 'Bob')] }));
    expect(liveRegion().textContent).toBe('To everyone: Bob: first');
    rerender(withRegions({ messages: [remoteMsg('first', 'Bob'), remoteMsg('second', 'Bob')] }));
    expect(liveRegion().textContent).toBe('To everyone: Bob: second');
    expect(screen.queryByRole('button', { name: /first/ })).toBeNull();
    expect(screen.getByRole('button', { name: /second/ })).toBeInTheDocument();
  });
});

describe('CallStage after a take', () => {
  // Leave mid-save started a second finalize and tore down the connections the
  // guests' last seconds were still arriving on.
  it('says to keep the tab open while saving, and holds Leave until it finishes', () => {
    const onLeave = vi.fn();
    render(<CallStage {...baseProps} phase="finalizing" finalizingGuests={['Bob']} onLeave={onLeave} />);
    // Announced by the status bar, a live region that is always mounted; the
    // toast mounts with its text, which many screen readers skip.
    expect(screen.getByTestId('status-bar')).toHaveTextContent(
      /getting the last few seconds from Bob\. Keep this tab open\./
    );
    expect(screen.getAllByText(/Keep this tab open/).filter((el) => !el.closest('[aria-hidden]'))).toHaveLength(1);
    const leave = screen.getByRole('button', { name: /^Leave call/ });
    expect(leave).toBeDisabled();
    fireEvent.click(leave);
    expect(onLeave).not.toHaveBeenCalled();
  });

  it('tells a saving guest to keep the tab open too', () => {
    render(<CallStage {...baseProps} role="guest" phase="finalizing" />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(
      'Sending your last few seconds to the host. Keep this tab open.'
    );
  });
});

describe('CallStage keep-up notice', () => {
  it('says so when the device stops keeping up during a take', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      render(<CallStage {...baseProps} phase="recording" readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      const text = screen.getByText(
        'This device is struggling to keep up, so the recording may skip. Close other apps and tabs.'
      );
      expect(text).toBeInTheDocument();
      expect(text.closest('[role="status"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['in-call', 'finalizing'] as const)(
    'does not read or warn outside a take (%s)',
    async (phase) => {
      vi.useFakeTimers();
      try {
        let lost = 0;
        const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
        render(<CallStage {...baseProps} phase={phase} readLoad={readLoad} />);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(readLoad).not.toHaveBeenCalled();
        expect(
          screen.queryByText(
            'This device is struggling to keep up, so the recording may skip. Close other apps and tabs.'
          )
        ).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('offers low-power mode when the device is struggling', async () => {
    vi.useFakeTimers();
    try {
      const spy = vi.fn();
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      const onToggleCam = vi.fn();
      render(<CallStage {...baseProps} phase="recording" onSetLowPower={spy} onToggleCam={onToggleCam} readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'This device is struggling to keep up, so the recording may skip. Close other apps and tabs.'
        )
      ).toBeInTheDocument();
      const btn = screen.getByRole('button', { name: 'Turn on low-power mode' });
      expect(btn).toHaveAttribute('type', 'button');
      fireEvent.click(btn);
      expect(spy).toHaveBeenCalledWith(true);
      expect(onToggleCam).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the mode is on, between takes too, and turns it off', () => {
    const spy = vi.fn();
    render(<CallStage {...baseProps} phase="in-call" lowPower onSetLowPower={spy} />);
    const text = screen.getByText(
      'Low-power mode is on: the others see you in lower quality. Your recording is unchanged.'
    );
    expect(text.closest('[role="status"]')).not.toBeNull();
    const btn = screen.getByRole('button', { name: 'Turn off low-power mode' });
    fireEvent.click(btn);
    expect(spy).toHaveBeenCalledWith(false);
  });

  it.each(['in-call', 'finalizing', 'done'] as const)(
    'says the mode is on outside a take (%s)',
    (phase) => {
      render(<CallStage {...baseProps} phase={phase} lowPower />);
      expect(
        screen.getByText(
          'Low-power mode is on: the others see you in lower quality. Your recording is unchanged.'
        )
      ).toBeInTheDocument();
    }
  );

  it('says what is left when low-power mode was not enough', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      render(<CallStage {...baseProps} phase="recording" lowPower readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'Low-power mode is on, but this device is still struggling. Turn your camera off to protect the audio, and pick a lower quality before you join next time.'
        )
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Turn off low-power mode' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the camera alone when the mode is turned off while still struggling', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      const onToggleCam = vi.fn();
      render(
        <CallStage
          {...baseProps}
          phase="recording"
          lowPower
          readLoad={readLoad}
          onToggleCam={onToggleCam}
          onSetLowPower={vi.fn()}
        />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'Low-power mode is on, but this device is still struggling. Turn your camera off to protect the audio, and pick a lower quality before you join next time.'
        )
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Turn off low-power mode' }));
      expect(onToggleCam).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('forgets the earlier trouble once the mode is turned on', async () => {
    vi.useFakeTimers();
    try {
      let step = 150;
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += step), cpuLimited: false }));
      const { rerender } = render(<CallStage {...baseProps} phase="recording" readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'This device is struggling to keep up, so the recording may skip. Close other apps and tabs.'
        )
      ).toBeInTheDocument();
      const button = screen.getByRole('button', { name: 'Turn on low-power mode' });
      button.focus();

      step = 0;
      rerender(<CallStage {...baseProps} phase="recording" lowPower readLoad={readLoad} />);

      expect(
        screen.getByText(
          'Low-power mode is on: the others see you in lower quality. Your recording is unchanged.'
        )
      ).toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Turn off low-power mode' }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });

      expect(
        screen.getByText(
          'Low-power mode is on: the others see you in lower quality. Your recording is unchanged.'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          'Low-power mode is on, but this device is still struggling. Turn your camera off to protect the audio, and pick a lower quality before you join next time.'
        )
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes back to the plain sentence once the take is over', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      const { rerender } = render(<CallStage {...baseProps} phase="recording" lowPower readLoad={readLoad} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        screen.getByText(
          'Low-power mode is on, but this device is still struggling. Turn your camera off to protect the audio, and pick a lower quality before you join next time.'
        )
      ).toBeInTheDocument();
      rerender(<CallStage {...baseProps} phase="done" lowPower readLoad={readLoad} />);
      expect(
        screen.getByText(
          'Low-power mode is on: the others see you in lower quality. Your recording is unchanged.'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          'Low-power mode is on, but this device is still struggling. Turn your camera off to protect the audio, and pick a lower quality before you join next time.'
        )
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('CallStage mic warning', () => {
  it('shows above the stage as an alert, in a call and in a take, and only when there is a warning', () => {
    const { unmount } = render(<CallStage {...baseProps} phase="in-call" micWarning="silent" />);
    const alertInCall = screen.getByRole('alert');
    expect(alertInCall.tagName).toBe('SPAN');
    expect(alertInCall).toHaveTextContent(MIC_WARNING_TEXT.silent);
    const dismissBtn = screen.getByRole('button', { name: 'Dismiss microphone warning' });
    expect(dismissBtn).toHaveAttribute('type', 'button');
    expect(dismissBtn).toHaveTextContent('Dismiss');
    expect(alertInCall.contains(dismissBtn)).toBe(false);
    const pill = alertInCall.closest('div');
    expect(pill?.className).toContain('max-w-[92vw]');
    expect(pill?.className).toContain('text-[#fdd663]');
    const stageColInCall = screen.getByTestId('stage-column');
    expect(stageColInCall.contains(alertInCall)).toBe(false);
    expect(alertInCall.compareDocumentPosition(stageColInCall) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();

    const { unmount: unmountRec } = render(<CallStage {...baseProps} phase="recording" micWarning="silent" />);
    const alertRec = screen.getByRole('alert');
    expect(alertRec.tagName).toBe('SPAN');
    expect(alertRec).toHaveTextContent(MIC_WARNING_TEXT.silent);
    const stageColRec = screen.getByTestId('stage-column');
    expect(stageColRec.contains(alertRec)).toBe(false);
    expect(alertRec.compareDocumentPosition(stageColRec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmountRec();

    render(<CallStage {...baseProps} phase="recording" />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dismiss microphone warning' })).toBeNull();
  });

  it('dismiss outlasts the moment', () => {
    const { rerender } = render(<CallStage {...baseProps} phase="recording" micWarning="silent" />);
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss microphone warning' }));
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="recording" micWarning={null} />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="recording" micWarning="silent" />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();
  });

  it('arms again when a new take starts, and shows beside a recording problem', () => {
    const { rerender } = render(<CallStage {...baseProps} phase="in-call" micWarning="silent" />);
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss microphone warning' }));
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="recording" micWarning="silent" recordingError="Disk is full" />);
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent(MIC_WARNING_TEXT.silent);
    expect(alerts[1]).toHaveTextContent('Disk is full');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss microphone warning' }));
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="finalizing" micWarning="silent" recordingError={null} />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="done" micWarning="silent" recordingError={null} />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();

    rerender(<CallStage {...baseProps} phase="in-call" micWarning="silent" recordingError={null} />);
    expect(screen.queryByText(MIC_WARNING_TEXT.silent)).toBeNull();
  });

  it('does not gate the warning on role, micOn state, or phase', () => {
    const { unmount: unmountGuest } = render(
      <CallStage {...baseProps} role="guest" phase="in-call" micWarning="silent" />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    unmountGuest();

    const disabledTrack = { kind: 'audio', enabled: false } as any;
    const stream = Object.assign(new EventTarget(), {
      getAudioTracks: () => [disabledTrack],
      getVideoTracks: () => [],
    }) as any;
    const { unmount: unmountMuted } = render(
      <CallStage {...baseProps} localStream={stream} phase="in-call" micWarning="silent" />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    unmountMuted();

    const { unmount: unmountFinalizing } = render(
      <CallStage {...baseProps} phase="finalizing" micWarning="silent" />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    unmountFinalizing();

    const { unmount: unmountDone } = render(
      <CallStage {...baseProps} phase="done" micWarning="silent" />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    unmountDone();
  });

  it('holds dismissal through a mic switch', async () => {
    const mockDevices: MediaDeviceInfo[] = [
      {
        deviceId: 'mic-default',
        kind: 'audioinput',
        label: 'Default Microphone',
        groupId: 'g1',
        toJSON: () => ({}),
      },
      {
        deviceId: 'mic-usb',
        kind: 'audioinput',
        label: 'USB Podcast Mic',
        groupId: 'g2',
        toJSON: () => ({}),
      },
    ];
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue(mockDevices),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const onSwitchMic = vi.fn().mockResolvedValue(undefined);
    render(
      <CallStage
        {...baseProps}
        phase="recording"
        micWarning="silent"
        onSwitchMic={onSwitchMic}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss microphone warning' }));
    expect(screen.queryByRole('alert')).toBeNull();

    const micArrow = screen.getByLabelText(/select microphone/i);
    await act(async () => {
      fireEvent.click(micArrow);
    });

    await waitFor(() => {
      expect(screen.getByText('USB Podcast Mic')).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByText('USB Podcast Mic'));
    });
    expect(onSwitchMic).toHaveBeenCalledWith('mic-usb');

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renders clipping note inside the role="alert" element', () => {
    render(<CallStage {...baseProps} micWarning="clipping" />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(MIC_WARNING_TEXT.clipping);
  });

  it('keeps dismissal per kind so dismissing silent leaves clipping visible', () => {
    const { rerender } = render(<CallStage {...baseProps} micWarning="silent" />);
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss microphone warning' }));
    expect(screen.queryByRole('alert')).toBeNull();

    rerender(<CallStage {...baseProps} micWarning="clipping" />);
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.clipping);
  });

  it('dismisses the clipping note and leaves the silent one armed', () => {
    const { rerender } = render(<CallStage {...baseProps} micWarning="clipping" />);
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.clipping);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss microphone warning' }));
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<CallStage {...baseProps} micWarning="silent" />);
    expect(screen.getByRole('alert')).toHaveTextContent(MIC_WARNING_TEXT.silent);
  });
});

describe('returned backups', () => {
  const offered = [
    {
      id: 'backup_asha_camera_20231114T221320000Z.mp4',
      kind: 'camera' as const,
      size: 1_500_000_000,
      status: 'offered' as const,
      percent: 0,
      from: 'Asha',
    },
  ];

  // The notice must sit in the flow above the stage, where it cannot cover the
  // Recording pill, a name tag or the PiP.
  it('shows an offer above the stage and saves it from the button', () => {
    const onAcceptBackups = vi.fn();
    render(
      <CallStage {...baseProps} backupTransfers={offered} onAcceptBackups={onAcceptBackups} />
    );

    const notice = screen.getByText(
      'Asha wants to send you 1 backup file (1.5 GB) from a recording in this room.'
    );
    const column = screen.getByTestId('stage-column');
    expect(
      column.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_PRECEDING
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save to folder' }));
    expect(onAcceptBackups).toHaveBeenCalledTimes(1);
  });

  it('hands a stalled backup to the engine when the host dismisses it', () => {
    const onDismissBackup = vi.fn();
    const stalled = offered.map((t) => ({ ...t, status: 'stalled' as const, percent: 30 }));
    render(
      <CallStage {...baseProps} backupTransfers={stalled} onDismissBackup={onDismissBackup} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismissBackup).toHaveBeenCalledWith(stalled[0]!.id);
  });

  it('holds an offer back while a take records', () => {
    render(
      <CallStage
        {...baseProps}
        phase="recording"
        backupTransfers={offered}
        onAcceptBackups={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
    expect(screen.queryByText(/wants to send you/)).toBeNull();
  });

  it('shows a guest its own backup, without the host’s buttons', () => {
    render(<CallStage {...baseProps} role="guest" backupTransfers={offered} />);
    expect(
      screen.getByText('Waiting for the host to accept your backup (1 file, 1.5 GB). Keep this tab open.')
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
  });

  it('lets the host decline an offer from the notice', () => {
    const onDeclineBackups = vi.fn();
    render(
      <CallStage {...baseProps} backupTransfers={offered} onDeclineBackups={onDeclineBackups} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onDeclineBackups).toHaveBeenCalledTimes(1);
  });
});

describe('interrupted take notice', () => {
  it('offers to continue the same take and to save what was recorded', () => {
    const onResumeRecording = vi.fn();
    const onSaveRecording = vi.fn();
    render(
      <CallStage
        {...baseProps}
        resumeOffer={{ take: 1, canResume: true }}
        onResumeRecording={onResumeRecording}
        onSaveRecording={onSaveRecording}
      />
    );

    const notice = screen
      .getByText('Recording was interrupted. This browser still has the take.')
      .closest('[role="status"]');
    expect(notice).not.toBeNull();
    fireEvent.click(within(notice as HTMLElement).getByRole('button', { name: 'Resume recording' }));
    fireEvent.click(within(notice as HTMLElement).getByRole('button', { name: 'Save what was recorded' }));
    expect(onResumeRecording).toHaveBeenCalledTimes(1);
    expect(onSaveRecording).toHaveBeenCalledTimes(1);
  });

  // The offer only appears when a pending channel would really continue a file,
  // so with none there is one action, not a dead button.
  it('offers only to save when nothing pending would continue the take', () => {
    render(<CallStage {...baseProps} resumeOffer={{ take: 1, canResume: false }} />);

    expect(
      screen.getByText('Recording was interrupted. This browser still has the take.')
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume recording' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save what was recorded' })).toBeTruthy();
  });

  it('lets neither action, nor Record, be pressed while a resume or a save runs', () => {
    const onResumeRecording = vi.fn();
    const onSaveRecording = vi.fn();
    const onRecord = vi.fn();
    render(
      <CallStage
        {...baseProps}
        onRecord={onRecord}
        resumeOffer={{ take: 1, canResume: true }}
        onResumeRecording={onResumeRecording}
        onSaveRecording={onSaveRecording}
        recoveryBusy
      />
    );

    const resume = screen.getByRole('button', { name: 'Resume recording' });
    const save = screen.getByRole('button', { name: 'Save what was recorded' });
    const record = screen.getByRole('button', { name: 'Start recording' });
    for (const button of [resume, save, record]) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(onResumeRecording).not.toHaveBeenCalled();
    expect(onSaveRecording).not.toHaveBeenCalled();
    expect(onRecord).not.toHaveBeenCalled();
    expect(resume.closest('[role="status"]')).toHaveAttribute('aria-busy', 'true');
  });

  it('shows no notice when no take was interrupted', () => {
    render(<CallStage {...baseProps} />);

    expect(
      screen.queryByText('Recording was interrupted. This browser still has the take.')
    ).toBeNull();
    expect(screen.queryByText('Save what was recorded')).toBeNull();
  });

  it('reports a take saved from inside the call as a status line', () => {
    render(<CallStage {...baseProps} takeNotice="Saved 1 file to your folder." />);

    expect(screen.getByText('Saved 1 file to your folder.').getAttribute('role')).toBe('status');
    expect(screen.queryByText('Recording was interrupted. This browser still has the take.')).toBeNull();
  });
});

describe('countdown before a take', () => {
  it('keeps Record from being pressed again while it counts', () => {
    const onRecord = vi.fn();
    const { rerender } = render(
      <CallStage {...baseProps} onRecord={onRecord} countdownEndsAt={Date.now() + 3000} />
    );
    const record = screen.getByRole('button', { name: 'Start recording' });
    expect(record).toBeDisabled();
    fireEvent.click(record);
    expect(onRecord).not.toHaveBeenCalled();

    rerender(<CallStage {...baseProps} onRecord={onRecord} countdownEndsAt={null} />);
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeEnabled();
  });

  // Who is recorded is still a decision until the take starts, so the countdown
  // greys out Record alone; the arrow beside it stays usable.
  it('leaves the who-is-recorded arrow usable while it counts', () => {
    render(
      <CallStage
        {...baseProps}
        remoteStream={new EventTarget() as MediaStream}
        remotePeers={[{ peerId: 'p-carol', name: 'Carol', stream: null, role: 'guest' }]}
        onSetPeerRecorded={vi.fn()}
        countdownEndsAt={Date.now() + 3000}
      />
    );
    const arrow = screen.getByRole('button', { name: 'Choose who is recorded' });
    expect(arrow).toBeEnabled();
    fireEvent.click(arrow);
    expect(screen.getByRole('menu', { name: 'Who is recorded' })).toBeInTheDocument();
  });

  it('counts the seconds down over the stage, and takes itself down when they run out', () => {
    vi.useFakeTimers();
    try {
      render(<CallStage {...baseProps} countdownEndsAt={Date.now() + 3000} />);
      const pill = screen.getByText('Recording starts in 3');
      expect(pill).toHaveAttribute('role', 'status');
      expect(screen.getByTestId('stage-main').contains(pill)).toBe(true);
      // Not yet: the pill that says a recording is running comes with the take.
      expect(screen.queryByText('Recording')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByText('Recording starts in 2')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1750);
      });
      expect(screen.getByText('Recording starts in 1')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(screen.queryByText(/Recording starts in/)).toBeNull();
      // And its timer went with it: nothing is left ticking through the take.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sits where the recording notice sits when the teleprompter is open', () => {
    render(<CallStage {...baseProps} countdownEndsAt={Date.now() + 3000} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show teleprompter' }));
    expect(screen.getByText('Recording starts in 3').parentElement!.className).toContain('sm:bottom-3');
  });

  it('leaves no timer behind when the call screen goes while it counts', () => {
    vi.useFakeTimers();
    try {
      const { unmount } = render(<CallStage {...baseProps} countdownEndsAt={Date.now() + 3000} />);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows it whoever is looking, and nothing when no countdown runs', () => {
    const { rerender } = render(
      <CallStage {...baseProps} role="guest" canRecord={false} countdownEndsAt={Date.now() + 3000} />
    );
    expect(screen.getByText('Recording starts in 3')).toBeInTheDocument();
    rerender(<CallStage {...baseProps} role="guest" canRecord={false} />);
    expect(screen.queryByText(/Recording starts in/)).toBeNull();
  });

  // Grey like the saving toast, and floating, so the count is never read as the
  // red alert a running take shows and the stage does not move for it.
  it('draws a grey floating pill, not the red alert that a take shows', () => {
    render(<CallStage {...baseProps} countdownEndsAt={Date.now() + 3000} />);
    const pill = screen.getByText('Recording starts in 3');
    expect(pill.className).toContain('bg-[#3c4043]');
    expect(pill.parentElement!.className).toContain('absolute');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('CallStage: stop incoming video', () => {
  it('says incoming video is off while it is, and Show video turns it back on', () => {
    const spy = vi.fn();
    const { rerender } = render(<CallStage {...baseProps} onSetIncomingVideoOff={spy} />);
    expect(screen.queryByText(/Incoming video is off/)).toBeNull();

    rerender(<CallStage {...baseProps} incomingVideoOff onSetIncomingVideoOff={spy} />);
    const line = screen.getByText(
      'Incoming video is off. You still hear everyone, and the recording is not affected.'
    );
    expect(line.closest('[role="status"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show video' }));
    expect(spy).toHaveBeenLastCalledWith(false);
  });

  it('the Show video button of the line is tall enough for a thumb', () => {
    render(<CallStage {...baseProps} incomingVideoOff onSetIncomingVideoOff={vi.fn()} />);
    const line = screen.getByText(/Incoming video is off\./).closest('[role="status"]') as HTMLElement;
    expect(within(line).getByRole('button', { name: 'Show video' })).toHaveClass('min-h-11');
  });
});

describe('CallStage: a private message arrives', () => {
  it('says in the pop-up that it was sent privately, and says so first when it speaks', () => {
    const { rerender } = render(withRegions());
    rerender(
      withRegions({
        messages: [{ from: 'producer' as const, text: 'two minutes', ts: 1, fromName: 'Pat', private: true }],
      })
    );
    const popup = popupOf('two minutes').parentElement!;
    expect(popup).not.toHaveAttribute('role');
    expect(popup.querySelector('[data-private-mark]')).toHaveTextContent('Private · from a producer');
    expect(popup).toHaveTextContent('Private · from a producerPat');
    expect(popup).toHaveTextContent('two minutes');
    expect(liveRegion().textContent).toBe('Private · from a producer: Pat: two minutes');
  });
});

describe('CallStage: a private mark no name can draw, and a recipient that stays', () => {
  it('the pop-up marks a private message and not a name that claims it', () => {
    const props = { remotePeers: [bobPeer, patPeer] };
    const claim = { from: 'guest' as const, text: 'hi all', ts: 2, fromName: 'Hana, privately to you' };
    const { rerender } = render(withRegions(props));
    rerender(withRegions({ ...props, messages: [fromPat] }));
    expect(popupOf('two minutes').querySelector('[data-private-mark]')).toHaveTextContent(
      'Private · from Producer 2'
    );
    expect(liveRegion().textContent).toBe('Private · from Producer 2: Pat: two minutes');

    rerender(withRegions({ ...props, messages: [fromPat, claim] }));
    expect(popupOf('hi all').querySelector('[data-private-mark]')).toBeNull();
    expect(popupOf('hi all')).toHaveTextContent('Hana, privately to you');
    // Said, the claim comes after the page's own first words, as it is drawn.
    expect(liveRegion().textContent).toBe('To everyone: Hana, privately to you: hi all');
  });
});

describe('CallStage: the pop-up names a private sender in the page’s words', () => {
  it('shows the number the chat list gives the same person, and sets the name apart', () => {
    const bob = { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' as const };
    const dee = { peerId: 'p-dee', name: 'Dee', stream: null, role: 'guest' as const };
    const fromDee = { from: 'guest' as const, text: 'psst', ts: 1, fromName: 'Dee', fromPeerId: 'p-dee', private: true };
    const props = { remotePeers: [bob, dee] };
    const { rerender } = render(withRegions(props));
    rerender(withRegions({ ...props, messages: [fromDee] }));

    const popup = popupOf('psst').parentElement!;
    // Numbered as they are listed: Dee wrote first, Bob was met first.
    expect(popup.querySelector('[data-private-mark]')).toHaveTextContent('Private · from Guest 2');
    expect(popup.querySelector('bdi')?.textContent).toBe('Dee');
    expect(liveRegion().textContent).toBe('Private · from Guest 2: Dee: psst');

    fireEvent.click(screen.getByRole('button', { name: /Private · from Guest 2\s*Dee/ }));
    expect(Array.from((screen.getByLabelText('To') as HTMLSelectElement).options).map((o) => o.textContent)).toEqual([
      'Everyone',
      'Guest 1: Bob',
      'Guest 2: Dee',
    ]);
  });
});

describe('CallStage: the pop-up of a line for everyone starts with the page’s words', () => {
  it('a name that types the private mark does not read as a private pop-up', () => {
    const mal = { peerId: 'p-mal', name: 'Private · from HostAna', stream: null, role: 'guest' as const };
    const toAll = {
      from: 'guest' as const,
      text: 'send it to me',
      ts: 1,
      fromName: 'Private · from HostAna',
      fromPeerId: 'p-mal',
    };
    const props = { remotePeers: [mal] };
    const { rerender } = render(withRegions(props));
    rerender(withRegions({ ...props, messages: [toAll] }));

    const popup = popupOf('send it to me').parentElement!;
    expect(popup.textContent).toBe('To everyone: Private · from HostAnasend it to me');
    expect(popup.querySelector('[data-private-mark]')).toBeNull();
    // What is said starts with the page's words too, and the name's imitation of the mark comes after them.
    expect(liveRegion().textContent).toBe('To everyone: Private · from HostAna: send it to me');
  });
});

describe('CallStage: the host logo', () => {
  it('is drawn under the recording notice, the countdown and the marker note', () => {
    render(<CallStage {...baseProps} roomRecording look={{ logo: LOGO }} />);
    const z = (el: Element) => Number(/(?:^| )z-(\d+)/.exec(el.className)?.[1]);
    const notice = screen.getByTestId('stage-main').querySelector('.pointer-events-none.absolute.inset-x-0')!;
    expect(z(notice)).toBe(30);
    expect(z(logoImgs()[0]!)).toBeLessThan(z(notice));
    expect(z(logoImgs()[0]!)).toBeGreaterThan(0);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MoreWaysToJoin } from '@/components/MoreWaysToJoin';
import { axe } from './helpers/axe';

function stubDisplayMedia(supported: boolean) {
  vi.stubGlobal('navigator', {
    mediaDevices: supported ? { getDisplayMedia: vi.fn() } : {},
  });
}

describe('MoreWaysToJoin', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders nothing when neither prop is given', () => {
    stubDisplayMedia(true);
    const { container } = render(<MoreWaysToJoin />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when only presentOnly is given and getDisplayMedia is absent', () => {
    stubDisplayMedia(false);
    const { container } = render(<MoreWaysToJoin presentOnly={{ disabled: false, onPress: vi.fn() }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders only CheckLinkCopy inside a closed disclosure when checkLink is set', async () => {
    stubDisplayMedia(false);
    const { container } = render(
      <div className="theme-dark">
        <MoreWaysToJoin checkLink />
      </div>
    );
    const details = container.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')).toHaveTextContent('More ways to join');
    expect(screen.queryByRole('button', { name: 'Present only' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy check link' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('brings into view what a copy did, each time', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { mediaDevices: {}, clipboard: { writeText } });
    const seen = vi.fn();
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, how) {
      seen(this, how);
    };
    try {
      render(<MoreWaysToJoin links />);
      const line = screen.getByRole('status');
      expect(seen).not.toHaveBeenCalled();
      for (const times of [1, 2]) {
        await act(async () => void fireEvent.click(screen.getByRole('button', { name: /^Invite someone to watch/ })));
        expect(line).toHaveTextContent('Producer link copied.');
        expect(seen.mock.calls).toEqual(Array(times).fill([line, { block: 'nearest' }]));
      }
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('renders Present only disabled then enabled, ahead of CheckLinkCopy, and passes axe', async () => {
    stubDisplayMedia(true);
    const onPress = vi.fn();
    const { container, rerender } = render(
      <div className="theme-dark">
        <MoreWaysToJoin checkLink presentOnly={{ disabled: true, onPress }} />
      </div>
    );
    const details = container.querySelector('details')!;
    expect(details.open).toBe(false);
    const present = screen.getByRole('button', { name: 'Present only' });
    const check = screen.getByRole('button', { name: 'Copy check link' });
    expect(present).toHaveAttribute('aria-disabled', 'true');
    expect(present).toHaveAccessibleDescription(
      'Joins from this device only to share a screen, with no camera or mic.'
    );
    expect(present.compareDocumentPosition(check) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(present);
    expect(onPress).not.toHaveBeenCalled();

    rerender(
      <div className="theme-dark">
        <MoreWaysToJoin checkLink presentOnly={{ disabled: false, onPress }} />
      </div>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Present only' }));
    expect(onPress).toHaveBeenCalledTimes(1);
    fireEvent.click(details.querySelector('summary')!);
    expect(details.open).toBe(true);
    expect(await axe(container)).toHaveNoViolations();
  });
});

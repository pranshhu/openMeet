import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MoreWaysToJoin } from '@/components/MoreWaysToJoin';

/** The links that are the room's link with one flag, which RoomView reads. */

const FIRST = 'To record someone, send the invite link.';
// The title, the line under it, the flag, what is said after a copy.
const LINKS = [
  ['Invite someone to watch', 'They watch and chat. Only their name and chat are saved.', 'producer=1', 'Producer link copied.'],
  ['Copy Present-only link', 'Shares a screen only. No camera or mic.', 'present=1', 'Present-only link copied.'],
  [
    'Copy microphone-only link',
    'No camera. Sound and any shared screen can be recorded. For rooms of 5 to 8.',
    'audio=1',
    'Microphone-only link copied.',
  ],
  ['Copy host view link', 'Your camera and sound alone, no controls. For OBS.', 'view=host', 'Host view link copied.'],
  ['Use in OBS', 'Copy a link with no controls', 'view=stage', 'Stage view link copied.'],
  ['Copy record-alone link', 'Records on their own. Sends it to you later.', 'solo=1', 'Record-alone link copied.'],
] as const;

const buttons = () => screen.getAllByRole('button');
const pressRow = (i: number) => act(async () => void fireEvent.click(buttons()[i]!));

function withClipboard(writeText: () => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
}
beforeEach(() => {
  // A query on the host's own page, which can hold the host's key, must not get into any link.
  window.history.pushState({}, '', '/r/xyz-abcd-pqr/?host=secret&present=1');
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  window.history.pushState({}, '', '/');
});

describe('MoreWaysToJoin with the links', () => {
  it('has the six rows in their order, then the result line, then the check link', () => {
    render(<MoreWaysToJoin checkLink links />);
    expect(buttons().map((b) => b.textContent)).toEqual([...LINKS.map(([title, line]) => title + line), 'Copy check link']);
    for (const row of buttons().slice(0, 6)) {
      expect(row).toHaveAttribute('type', 'button');
      expect(row).toHaveClass('w-full', 'min-h-11');
    }
    const result = screen.getByRole('status');
    expect(result).toHaveTextContent(FIRST);
    expect(buttons()[5]!.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(result.compareDocumentPosition(buttons()[6]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('copies the plain room link with the flag of the row, and says which', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    withClipboard(writeText);
    render(<MoreWaysToJoin checkLink links />);
    const result = screen.getByRole('status');
    for (const [i, [, , flag, copied]] of LINKS.entries()) {
      await pressRow(i);
      expect(writeText).toHaveBeenLastCalledWith(`${location.origin}/r/xyz-abcd-pqr/?${flag}`);
      expect(result.textContent).toBe(copied);
    }
    expect(screen.getByRole('status')).toBe(result);
  });

  it.each([
    ['there is no clipboard', () => {}],
    ['the browser refuses it', () => withClipboard(() => Promise.reject(new Error('denied')))],
  ])('says how to build each link by hand when %s', async (_why, setUp) => {
    setUp();
    render(<MoreWaysToJoin links />);
    for (const [i, [, , flag]] of LINKS.entries()) {
      await pressRow(i);
      expect(screen.getByRole('status').textContent).toBe(`Couldn’t copy. Add ?${flag} to this page’s address.`);
    }
  });

  it('has none of them without `links`', () => {
    const { container, rerender } = render(<MoreWaysToJoin checkLink />);
    expect(buttons().map((b) => b.textContent)).toEqual(['Copy check link']);
    expect(screen.queryByText(FIRST)).toBeNull();
    rerender(<MoreWaysToJoin />);
    expect(container).toBeEmptyDOMElement();
  });
});

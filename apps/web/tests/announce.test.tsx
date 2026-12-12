import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import RootLayout from '@/app/layout';
import { ANNOUNCER_IDS, announce } from '@/lib/announce';
import { Announcer } from '@/components/Announcer';
import { NBSP } from './helpers/announce';

// The layout loads its font through Next's compiler, which a test does not run.
vi.mock('next/font/google', () => ({ Roboto: () => ({ variable: 'font-roboto' }) }));

// The ids are spelled out here on purpose: they are what a screen reader's page and every other test read.
const polite = () => document.getElementById('om-announce-polite')!;
const assertive = () => document.getElementById('om-announce-assertive')!;

afterEach(() => {
  vi.useRealTimers();
});

describe('the root layout', () => {
  // Without these two regions in the page nothing is ever spoken, and no other test would notice.
  it('puts the two empty regions in <body>, after the page', () => {
    const html = renderToStaticMarkup(
      <RootLayout>
        <main>the page</main>
      </RootLayout>
    );
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    expect(Array.from(body.children).map((el) => el.id || el.tagName)).toEqual([
      'MAIN',
      'om-announce-polite',
      'om-announce-assertive',
    ]);
    expect(body.querySelector('#om-announce-polite')!.innerHTML).toBe('');
    expect(body.querySelector('#om-announce-assertive')!.innerHTML).toBe('');
  });
});

describe('Announcer', () => {
  it('mounts two empty regions: a polite status and an assertive alert, each found by its id', () => {
    const { container } = render(<Announcer />);
    expect(ANNOUNCER_IDS).toEqual({ polite: 'om-announce-polite', assertive: 'om-announce-assertive' });
    expect(container.children).toHaveLength(2);
    expect(screen.getByRole('status')).toBe(polite());
    expect(screen.getByRole('alert')).toBe(assertive());
    for (const region of [polite(), assertive()]) {
      expect(region).toBeEmptyDOMElement();
      expect(region).toHaveAttribute('aria-atomic', 'true');
      // Out of sight and in the accessibility tree: a screen reader still reads what it takes.
      expect(region).toHaveClass('sr-only');
    }
  });
});

describe('announce', () => {
  it('speaks through the polite region unless it is told to be assertive, each region on its own', () => {
    render(<Announcer />);
    announce('Wanda wants to join');
    expect(polite().textContent).toBe('Wanda wants to join');
    expect(assertive()).toBeEmptyDOMElement();

    announce('Couldn’t copy', 'assertive');
    expect(assertive().textContent).toBe('Couldn’t copy');
    expect(polite().textContent).toBe('Wanda wants to join');

    announce('Bo wants to join', 'polite');
    expect(polite().textContent).toBe('Bo wants to join');
  });

  it('adds a no-break space to a repeat, so VoiceOver does not skip it, and only to a repeat', () => {
    render(<Announcer />);
    announce('Copied');
    expect(polite().textContent).toBe('Copied');
    announce('Copied');
    expect(polite().textContent).toBe(`Copied${NBSP}`);
    // Differs from the text before it, so it stays as it is.
    announce('Copied');
    expect(polite().textContent).toBe('Copied');
    announce('Copied');
    expect(polite().textContent).toBe(`Copied${NBSP}`);
    announce('Link copied');
    expect(polite().textContent).toBe('Link copied');
  });

  it('remembers the last text of each region on its own, and past the moment the region emptied', () => {
    vi.useFakeTimers();
    render(<Announcer />);
    announce('Copied');
    // The same words in the other region are not a repeat of anything.
    announce('Copied', 'assertive');
    expect(assertive().textContent).toBe('Copied');

    vi.advanceTimersByTime(5000);
    expect(polite()).toBeEmptyDOMElement();
    announce('Copied');
    expect(polite().textContent).toBe(`Copied${NBSP}`);
  });

  it('empties a region 5 s after its last announcement', () => {
    vi.useFakeTimers();
    render(<Announcer />);
    announce('Wanda wants to join');
    vi.advanceTimersByTime(4999);
    expect(polite().textContent).toBe('Wanda wants to join');
    vi.advanceTimersByTime(1);
    expect(polite()).toBeEmptyDOMElement();
  });

  it('starts that timer again at every announcement, with one timer for each region', () => {
    vi.useFakeTimers();
    render(<Announcer />);
    announce('one');
    vi.advanceTimersByTime(3000);
    announce('two');
    expect(vi.getTimerCount()).toBe(1);
    announce('urgent', 'assertive');
    expect(vi.getTimerCount()).toBe(2);

    // 5 s after `one`: its timer would have emptied the region here.
    vi.advanceTimersByTime(2000);
    expect(polite().textContent).toBe('two');
    vi.advanceTimersByTime(3000);
    expect(polite()).toBeEmptyDOMElement();
    expect(assertive()).toBeEmptyDOMElement();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves the other region’s timer alone', () => {
    vi.useFakeTimers();
    render(<Announcer />);
    announce('polite words');
    vi.advanceTimersByTime(4000);
    announce('assertive words', 'assertive');
    vi.advanceTimersByTime(1000);
    expect(polite()).toBeEmptyDOMElement();
    expect(assertive().textContent).toBe('assertive words');
  });

  it('does nothing, and does not throw, with no region in the document', () => {
    vi.useFakeTimers();
    expect(() => announce('Copied')).not.toThrow();
    expect(() => announce('Couldn’t copy', 'assertive')).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);

    // Nothing was kept to be said later.
    render(<Announcer />);
    expect(polite()).toBeEmptyDOMElement();
    expect(assertive()).toBeEmptyDOMElement();
  });
});

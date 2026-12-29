import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import RootLayout from '@/app/layout';
import { ANNOUNCER_IDS, announce } from '@/lib/announce';
import { Announcer } from '@/components/Announcer';
import { NBSP, laterTick } from './helpers/announce';
import { axe } from './helpers/axe';

// The layout loads its fonts through Next's compiler, which a test does not run; `then` stays unset, as vitest awaits the mock.
vi.mock(
  'next/font/google',
  () =>
    new Proxy({}, { has: () => true, get: (_, name) => (name === 'then' ? undefined : () => ({ variable: 'font-stub' })) })
);

const polite = () => document.getElementById('om-announce-polite')!;
const assertive = () => document.getElementById('om-announce-assertive')!;

afterEach(() => {
  vi.useRealTimers();
});

describe('the root layout', () => {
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
  it('mounts two empty regions: a polite status and an assertive alert, each found by its id', async () => {
    const { container } = render(<Announcer />);
    expect(ANNOUNCER_IDS).toEqual({ polite: 'om-announce-polite', assertive: 'om-announce-assertive' });
    expect(container.children).toHaveLength(2);
    expect(screen.getByRole('status')).toBe(polite());
    expect(screen.getByRole('alert')).toBe(assertive());
    for (const region of [polite(), assertive()]) {
      expect(region).toBeEmptyDOMElement();
      expect(region).toHaveAttribute('aria-atomic', 'true');
      expect(region).toHaveClass('sr-only');
    }
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('announce', () => {
  it('speaks through the polite region unless it is told to be assertive, each region on its own', async () => {
    render(<Announcer />);
    announce('Wanda wants to join');
    expect(polite().textContent).toBe('Wanda wants to join');
    expect(assertive()).toBeEmptyDOMElement();

    announce('Couldn’t copy', 'assertive');
    expect(assertive().textContent).toBe('Couldn’t copy');
    expect(polite().textContent).toBe('Wanda wants to join');

    await laterTick();
    announce('Bo wants to join', 'polite');
    expect(polite().textContent).toBe('Bo wants to join');
  });

  it('adds a no-break space to a repeat, so VoiceOver does not skip it, and only to a repeat', async () => {
    render(<Announcer />);
    announce('Copied');
    expect(polite().textContent).toBe('Copied');
    await laterTick();
    announce('Copied');
    expect(polite().textContent).toBe(`Copied${NBSP}`);
    await laterTick();
    announce('Copied');
    expect(polite().textContent).toBe('Copied');
    await laterTick();
    announce('Copied');
    expect(polite().textContent).toBe(`Copied${NBSP}`);
    await laterTick();
    announce('Link copied');
    expect(polite().textContent).toBe('Link copied');
  });

  it('writes the first words at once, adds those of the same tick after them, and replaces them in a later tick', async () => {
    render(<Announcer />);
    announce('One.');
    expect(polite().textContent).toBe('One.');
    announce('Two.');
    announce('Urgent.', 'assertive');
    announce('Three.');
    expect(polite().textContent).toBe('One. Two. Three.');
    expect(assertive().textContent).toBe('Urgent.');

    await laterTick();
    announce('Four.');
    expect(polite().textContent).toBe('Four.');
  });

  it('adds the no-break space when the joined words are the ones the region held before', async () => {
    render(<Announcer />);
    announce('One.');
    announce('Two.');
    await laterTick();
    announce('One.');
    announce('Two.');
    expect(polite().textContent).toBe(`One. Two.${NBSP}`);
  });

  it('remembers the last text of each region on its own, and past the moment the region emptied', async () => {
    vi.useFakeTimers();
    render(<Announcer />);
    announce('Copied');
    announce('Copied', 'assertive');
    expect(assertive().textContent).toBe('Copied');

    vi.advanceTimersByTime(5000);
    expect(polite()).toBeEmptyDOMElement();
    await laterTick();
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

  it('starts that timer again at every announcement, with one timer for each region', async () => {
    vi.useFakeTimers();
    render(<Announcer />);
    announce('one');
    vi.advanceTimersByTime(3000);
    await laterTick();
    announce('two');
    expect(vi.getTimerCount()).toBe(1);
    announce('urgent', 'assertive');
    expect(vi.getTimerCount()).toBe(2);

    vi.advanceTimersByTime(4999);
    expect(polite().textContent).toBe('two');
    vi.advanceTimersByTime(1);
    expect(polite()).toBeEmptyDOMElement();
    expect(assertive()).toBeEmptyDOMElement();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does nothing, does not throw and keeps nothing for later, with no region in the document', () => {
    vi.useFakeTimers();
    expect(() => announce('Copied')).not.toThrow();
    expect(() => announce('Couldn’t copy', 'assertive')).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);

    render(<Announcer />);
    expect(polite()).toBeEmptyDOMElement();
    expect(assertive()).toBeEmptyDOMElement();
  });
});

import { createElement } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, renderHook } from '@testing-library/react';
import { copyText } from '@/lib/copy';
import { useCopy } from '@/hooks/use-copy';
import { Announcer } from '@/components/Announcer';
import { NBSP, liveRegion } from './helpers/announce';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stubClipboard = (writeText: (text: string) => Promise<void>) =>
  vi.stubGlobal('navigator', { clipboard: { writeText } });

/** A write the test answers itself, to look at the page before the browser has. */
function pendingWrite() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('copyText', () => {
  it('resolves true once the browser has taken the text, and not before', async () => {
    const write = pendingWrite();
    const writeText = vi.fn((_text: string) => write.promise);
    stubClipboard(writeText);

    let answered: boolean | undefined;
    const result = copyText('https://example.test/r/abc-defg-hij/').then((ok) => (answered = ok));
    await new Promise((r) => setTimeout(r, 0));
    expect(writeText).toHaveBeenCalledWith('https://example.test/r/abc-defg-hij/');
    expect(answered).toBeUndefined();

    write.resolve();
    expect(await result).toBe(true);
  });

  // Safari drops the click's user gesture at the first await.
  it('writes inside the call, before anything is awaited', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    void copyText('link');
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it('resolves false, not throws, when there is no clipboard (a plain-http self-host)', async () => {
    vi.stubGlobal('navigator', { userAgent: 'test' });
    const result = copyText('link');
    expect(result).toBeInstanceOf(Promise);
    await expect(result).resolves.toBe(false);
  });

  it('resolves false when the browser refuses', async () => {
    stubClipboard(() => Promise.reject(new DOMException('denied', 'NotAllowedError')));
    await expect(copyText('link')).resolves.toBe(false);
  });

  it('resolves false when the write throws instead of rejecting', async () => {
    stubClipboard(() => {
      throw new Error('no user activation');
    });
    await expect(copyText('link')).resolves.toBe(false);
  });
});

describe('useCopy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  /** A press: copy, then the write's answer lands, as it does after a click. */
  async function press(result: { current: ReturnType<typeof useCopy> }, text = 'link') {
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.copy(text);
    });
    return ok;
  }
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it('is idle until the write is answered, then copied, and idle again after 1.5 s', async () => {
    const write = pendingWrite();
    stubClipboard(() => write.promise);
    const { result } = renderHook(() => useCopy());
    expect(result.current.state).toBe('idle');

    let done: Promise<boolean> | undefined;
    await act(async () => {
      done = result.current.copy('link');
    });
    expect(result.current.state).toBe('idle');

    await act(async () => {
      write.resolve();
      expect(await done).toBe(true);
    });
    expect(result.current.state).toBe('copied');
    pass(1499);
    expect(result.current.state).toBe('copied');
    pass(1);
    expect(result.current.state).toBe('idle');
  });

  it('says failed when the browser refuses, and for 4 s', async () => {
    stubClipboard(() => Promise.reject(new Error('denied')));
    const { result } = renderHook(() => useCopy());

    expect(await press(result)).toBe(false);
    expect(result.current.state).toBe('failed');
    pass(3999);
    expect(result.current.state).toBe('failed');
    pass(1);
    expect(result.current.state).toBe('idle');
  });

  it('says failed with no clipboard at all', async () => {
    vi.stubGlobal('navigator', { userAgent: 'test' });
    const { result } = renderHook(() => useCopy());
    expect(await press(result)).toBe(false);
    expect(result.current.state).toBe('failed');
  });

  it('restarts the timer when a second copy gets the same answer', async () => {
    stubClipboard(() => Promise.resolve());
    const { result } = renderHook(() => useCopy());

    await press(result);
    pass(1000);
    await press(result);
    expect(vi.getTimerCount()).toBe(1);
    // The first copy's 1.5 s would have ended here.
    pass(1499);
    expect(result.current.state).toBe('copied');
    pass(1);
    expect(result.current.state).toBe('idle');
  });

  it('restarts the one timer at each copy, with the length of the newest answer', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
    stubClipboard(writeText);
    const { result } = renderHook(() => useCopy());

    await press(result);
    expect(result.current.state).toBe('failed');
    pass(3000);
    await press(result);
    expect(result.current.state).toBe('copied');
    expect(vi.getTimerCount()).toBe(1);
    // The first copy's 4 s would have ended here.
    pass(1499);
    expect(result.current.state).toBe('copied');
    pass(1);
    expect(result.current.state).toBe('idle');
  });

  it('with persist keeps the state, with no timer, until the next copy', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    stubClipboard(writeText);
    const { result } = renderHook(() => useCopy({ persist: true }));

    expect(await press(result)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    pass(60_000);
    expect(result.current.state).toBe('copied');

    expect(await press(result)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    pass(60_000);
    expect(result.current.state).toBe('failed');
  });

  it('leaves no timer behind when it unmounts', async () => {
    stubClipboard(() => Promise.resolve());
    const { result, unmount } = renderHook(() => useCopy());
    await press(result);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts no timer for an answer that comes after it unmounted', async () => {
    const write = pendingWrite();
    stubClipboard(() => write.promise);
    const { result, unmount } = renderHook(() => useCopy());
    let done: Promise<boolean> | undefined;
    act(() => {
      done = result.current.copy('link');
    });
    unmount();
    await act(async () => {
      write.resolve();
      await done;
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  // The page's two live regions are in the document, as the layout puts them there.
  describe('speaking', () => {
    beforeEach(() => {
      render(createElement(Announcer));
    });

    it('says Copied, politely, once the browser has taken the text and not before', async () => {
      const write = pendingWrite();
      stubClipboard(() => write.promise);
      const { result } = renderHook(() => useCopy());

      let done: Promise<boolean> | undefined;
      await act(async () => {
        done = result.current.copy('link');
      });
      expect(liveRegion()).toBeEmptyDOMElement();

      await act(async () => {
        write.resolve();
        await done;
      });
      expect(liveRegion().textContent).toBe('Copied');
      expect(liveRegion('assertive')).toBeEmptyDOMElement();
    });

    it.each([
      ['the browser refuses', () => stubClipboard(() => Promise.reject(new Error('denied')))],
      ['there is no clipboard', () => vi.stubGlobal('navigator', { userAgent: 'test' })],
    ])('says Couldn’t copy, assertively, when %s', async (_why, setUp) => {
      setUp();
      const { result } = renderHook(() => useCopy());
      expect(await press(result)).toBe(false);
      expect(liveRegion('assertive').textContent).toBe('Couldn’t copy');
      expect(liveRegion()).toBeEmptyDOMElement();
    });

    it('says a second copy again, with the no-break space that makes it differ', async () => {
      stubClipboard(() => Promise.resolve());
      const { result } = renderHook(() => useCopy());
      await press(result);
      await press(result);
      expect(liveRegion().textContent).toBe(`Copied${NBSP}`);
    });

    it('says nothing with say: false, whether the copy worked or not', async () => {
      const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
      stubClipboard(writeText);
      const { result } = renderHook(() => useCopy({ say: false }));

      expect(await press(result)).toBe(true);
      expect(await press(result)).toBe(false);
      expect(result.current.state).toBe('failed');
      expect(liveRegion()).toBeEmptyDOMElement();
      expect(liveRegion('assertive')).toBeEmptyDOMElement();
    });

    it('says the words it is given instead of its own, politely for copied and assertively for failed', async () => {
      const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
      stubClipboard(writeText);
      const say = { copied: 'Result copied. Paste it into a message.', failed: 'Couldn’t copy. Select it and copy it yourself.' };
      const { result } = renderHook(() => useCopy({ say }));

      await press(result);
      expect(liveRegion().textContent).toBe(say.copied);
      expect(liveRegion('assertive')).toBeEmptyDOMElement();

      await press(result);
      expect(liveRegion('assertive').textContent).toBe(say.failed);
      expect(liveRegion().textContent).toBe(say.copied);
    });
  });
});

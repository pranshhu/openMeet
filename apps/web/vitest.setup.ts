import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';
import { beforeEach, expect, vi } from 'vitest';
import * as matchers from 'vitest-axe/matchers';

// `vitest-axe/extend-expect` is empty at run time and types the old global `Vi`, so the matcher is
// registered here and typed in tests/vitest-axe.d.ts.
expect.extend(matchers);

// One second, the default of both, is too short for a wait on a busy computer, and `vi.waitFor` has no setting for it.
// 5 s is the edge, so never go higher: the app itself gives up on storage and on a recorder after 5 s, and a wait that
// outlasts that lets the fallback satisfy a test. A wait that starts after the app's clock can already do so.
configure({ asyncUtilTimeout: 5_000 });
const viWaitFor = vi.waitFor;
vi.waitFor = (callback, options) =>
  viWaitFor(callback, typeof options === 'number' ? options : { timeout: 5_000, ...options });

// The lobby keeps the name typed in it for the tab (`lib/join-name.ts`), and the
// storage below outlives a test: every test starts with an empty name field.
beforeEach(() => {
  try {
    sessionStorage.removeItem('om_name');
  } catch {
    /* no storage in this environment */
  }
});

// jsdom lacks WebRTC + media APIs. Tests that need them install fakes per-test.
// This file only ensures the globals exist so imports of lib modules don't throw
// at module-eval time. Behavior is supplied by per-test mocks (see peer.test.ts,
// media.test.ts).
if (!('RTCPeerConnection' in globalThis)) {
  (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection = class {};
}
if (!('MediaStream' in globalThis) || typeof (globalThis as any).MediaStream.prototype?.getTracks !== 'function') {
  (globalThis as any).MediaStream = class MockMediaStream extends EventTarget {
    private _tracks: any[];
    constructor(tracks: any[] = []) {
      super();
      this._tracks = [...tracks];
    }
    getTracks() {
      return this._tracks;
    }
    getAudioTracks() {
      return this._tracks.filter((t) => t.kind === 'audio');
    }
    getVideoTracks() {
      return this._tracks.filter((t) => t.kind === 'video');
    }
    addTrack(t: any) {
      this._tracks.push(t);
    }
    removeTrack(t: any) {
      const i = this._tracks.indexOf(t);
      if (i !== -1) this._tracks.splice(i, 1);
    }
  };
}

// This jsdom build ships no Storage at all, so anything that persists user
// settings silently took its private-mode fallback path in tests and the real
// behaviour went uncovered. Minimal in-memory implementation.
if (typeof (globalThis as { localStorage?: unknown }).localStorage === 'undefined') {
  const store = new Map<string, string>();
  class MemStorage {
    getItem(k: string): string | null {
      return store.has(k) ? (store.get(k) as string) : null;
    }
    setItem(k: string, v: string): void {
      store.set(k, String(v));
    }
    removeItem(k: string): void {
      store.delete(k);
    }
    clear(): void {
      store.clear();
    }
    key(i: number): string | null {
      return Array.from(store.keys())[i] ?? null;
    }
    get length(): number {
      return store.size;
    }
  }
  (globalThis as { localStorage?: unknown; Storage?: unknown }).Storage = MemStorage;
  (globalThis as { localStorage?: unknown }).localStorage = new MemStorage();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = new MemStorage();
}

// jsdom ships no PointerEvent, so fireEvent.pointerDown delivers an event with
// NO clientX/clientY at all — any drag handler under test silently computes NaN.
// Extending MouseEvent gets the coordinates for free.
if (typeof (globalThis as { PointerEvent?: unknown }).PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: MouseEventInit & { pointerId?: number; pointerType?: string } = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  (globalThis as { PointerEvent?: unknown }).PointerEvent = PointerEventPolyfill;
  if (typeof window !== 'undefined') {
    (window as unknown as { PointerEvent?: unknown }).PointerEvent = PointerEventPolyfill;
  }
}

// Pointer capture is likewise absent; the drag handler calls it unconditionally.
if (typeof Element !== 'undefined' && !Element.prototype.setPointerCapture) {
  Element.prototype.setPointerCapture = function () {};
  Element.prototype.releasePointerCapture = function () {};
  Element.prototype.hasPointerCapture = function () {
    return false;
  };
}

// jsdom has <dialog> and its `open` attribute, but none of its methods. Enough of them for the house Dialog: the
// `close` event fires at once (a browser queues it), and Escape cancels the last modal one as a browser would.
if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
  const modal = new WeakSet<HTMLDialogElement>();
  const returnValues = new WeakMap<HTMLDialogElement, string>();
  Object.defineProperty(HTMLDialogElement.prototype, 'returnValue', {
    configurable: true,
    get(this: HTMLDialogElement) {
      return returnValues.get(this) ?? '';
    },
    set(this: HTMLDialogElement, value: string) {
      returnValues.set(this, String(value));
    },
  });
  HTMLDialogElement.prototype.show = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    if (this.open) {
      if (modal.has(this)) return;
      throw new DOMException('The dialog is already open as a non-modal dialog.', 'InvalidStateError');
    }
    modal.add(this);
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement, returnValue?: string) {
    if (!this.open) return;
    modal.delete(this);
    this.removeAttribute('open');
    if (returnValue !== undefined) this.returnValue = returnValue;
    this.dispatchEvent(new Event('close'));
  };
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    const top = [...document.querySelectorAll('dialog[open]')].reverse().find((d) => modal.has(d as HTMLDialogElement));
    if (top?.dispatchEvent(new Event('cancel', { cancelable: true }))) (top as HTMLDialogElement).close();
  });
}

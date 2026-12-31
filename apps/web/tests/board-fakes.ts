import type { MediaBoard, Pad } from '@/lib/media-board';

/** Just enough board for the panel: it holds pads, and it is the source of truth for what is playing. */
export function fakeBoard(initialPads: Pad[] = []) {
  let pads = [...initialPads];
  const playing = new Set<string>();
  const listeners = new Set<(id: string) => void>();
  const set = (id: string, change: Partial<Pad>) => {
    pads = pads.map((p) => (p.id === id ? { ...p, ...change } : p));
  };
  const end = (id: string) => {
    playing.delete(id);
    for (const l of listeners) l(id);
  };
  return {
    get pads() {
      return pads;
    },
    async load(file: File): Promise<Pad> {
      if (file.name.endsWith('.bad')) throw new Error('decode error');
      const pad: Pad = { id: `pad-${pads.length + 1}`, name: file.name, durationMs: 1500 };
      pads = [...pads, pad];
      return pad;
    },
    play: (id: string) => void playing.add(id),
    stop: end,
    /** The pad ran to its end by itself. */
    finish: end,
    listeners,
    isPlaying: (id: string) => playing.has(id),
    setLoop: (id: string, loop: boolean) => set(id, { loop }),
    setFade: (id: string, fade: boolean) => set(id, { fade }),
    onPadEnded(l: (id: string) => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  } as unknown as MediaBoard & { finish: (id: string) => void; listeners: Set<(id: string) => void> };
}

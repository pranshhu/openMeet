import { describe, it, expect, vi } from 'vitest';
import { MAX_BACKUP_OFFERS_PER_PEER, takeBackupFiles } from '@/hooks/backup-return';

const ROOM = 'abc-defg-hij';
const CAMERA = `openmeet-backup-1700000000000-${ROOM}.mp4`;
const WAV = `openmeet-backup-audio-1700000000001-${ROOM}.wav`;
const screenName = (n: number) => `openmeet-backup-screen-${1700000000100 + n}-${ROOM}.mp4`;
const file = (name: string, bytes = 4) => new File([new Uint8Array(bytes)], name);

describe('takeBackupFiles', () => {
  it('answers the camera backup, the WAV backup and each screen backup, in that order', async () => {
    const screens = [1, 2].map((n) => ({ stop: async () => file(screenName(n)) }));
    const out = await takeBackupFiles(file(CAMERA), file(WAV), screens);
    expect(out.map((f) => f.name)).toEqual([CAMERA, WAV, screenName(1), screenName(2)]);
  });

  it.each([
    ['one that is only in memory', [{ stop: async () => new Blob(['x']) }]],
    ['a ninth one', Array.from({ length: 7 }, (_, n) => ({ stop: async () => file(screenName(n)) }))],
    ['one that does not stop', [{ stop: () => Promise.reject<Blob | null>(new Error('storage')) }]],
  ])('says that %s is left out', async (_what, screens) => {
    const onUnsent = vi.fn();
    await takeBackupFiles(file(CAMERA), file(WAV), screens, onUnsent);
    expect(onUnsent).toHaveBeenCalledTimes(1);
  });

  it('says nothing is left out when all eight are offered, and an empty one holds nothing to offer', async () => {
    const onUnsent = vi.fn();
    const screens = Array.from({ length: 6 }, (_, n) => ({ stop: async () => file(screenName(n)) }));
    const empty = { stop: async () => file(screenName(9), 0) };
    expect(await takeBackupFiles(file(CAMERA), file(WAV), [...screens, empty], onUnsent)).toHaveLength(8);
    expect(onUnsent).not.toHaveBeenCalled();
  });

  it('leaves out a backup kept in memory, an empty one, a missing one and a file that is no backup', async () => {
    const screens = [
      { stop: async () => new Blob(['x']) },
      { stop: async () => file(screenName(1), 0) },
      { stop: async () => null },
      { stop: async () => file('holiday.mp4') },
    ];
    expect(await takeBackupFiles(new Blob(['x']), null, screens)).toEqual([]);
  });

  it('leaves out a screen backup that fails to stop and keeps the rest', async () => {
    const screens = [
      {
        stop: async (): Promise<Blob | null> => {
          throw new Error('storage');
        },
      },
      { stop: async () => file(screenName(2)) },
    ];
    const out = await takeBackupFiles(file(CAMERA), undefined, screens);
    expect(out.map((f) => f.name)).toEqual([CAMERA, screenName(2)]);
  });

  it('answers no more than one sender may have waiting, the camera and the WAV first', async () => {
    const screens = Array.from({ length: 10 }, (_, n) => ({ stop: async () => file(screenName(n)) }));
    const out = await takeBackupFiles(file(CAMERA), file(WAV), screens);
    expect(out).toHaveLength(MAX_BACKUP_OFFERS_PER_PEER);
    expect(out.slice(0, 2).map((f) => f.name)).toEqual([CAMERA, WAV]);
  });
});

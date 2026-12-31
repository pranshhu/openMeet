import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** Keeps bracketed hex classes (`bg-[#202124]`) and `outline-none` out of every screen: a colour is a role, and the house focus ring shows. */
type Counts = [hexClasses: number, outlineNoneLines: number];

export function countFile(source: string): Counts {
  return [
    (source.match(/\[#[0-9a-fA-F]{3,8}\]/g) ?? []).length,
    source.split('\n').filter((line) => line.includes('outline-none')).length,
  ];
}

export function ratchetFailures(found: Record<string, [hexClasses: number, outlineNoneLines: number]>): string[] {
  return Object.entries(found).flatMap(([file, [hex, outline]]) => [
    ...(hex ? [`${file} has bracketed hex classes (${hex}): use a role utility instead, such as bg-surface, text-fg or border-hairline.`] : []),
    ...(outline ? [`${file} has lines with outline-none (${outline}): take it out, so the house focus ring shows.`] : []),
  ]);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function countTree(): Record<string, Counts> {
  const found: Record<string, Counts> = {};
  for (const dir of ['components', 'app']) {
    for (const entry of readdirSync(join(root, dir), { recursive: true }) as string[]) {
      if (!/\.tsx?$/.test(entry)) continue;
      const file = `${dir}/${entry.replaceAll('\\', '/')}`;
      const counts = countFile(readFileSync(join(root, file), 'utf8'));
      if (counts[0] || counts[1]) found[file] = counts;
    }
  }
  return found;
}

describe('ratchet', () => {
  it('finds no bracketed hex class and no outline-none in components/ and app/', () => {
    const failures = ratchetFailures(countTree());
    expect(failures, failures.join('\n')).toEqual([]);
  });

  describe('counting', () => {
    it('counts bracketed hex classes of 3 to 8 digits, and lines holding outline-none once each', () => {
      const source = [
        '<a className="bg-[#fff] text-[#202124] border-[#12345678]">',
        '<b className="focus:outline-none focus-visible:outline-none">',
        '<i className="bg-[#ab] bg-[#12345678a] bg-white">',
      ].join('\n');
      expect(countFile(source)).toEqual([3, 1]);
    });
  });

  describe('comparing', () => {
    it('passes when no file holds either', () => {
      expect(ratchetFailures({})).toEqual([]);
      expect(ratchetFailures({ 'components/A.tsx': [0, 0] })).toEqual([]);
    });

    it('fails a file with a hex class, naming the file and a role utility', () => {
      const [failure, ...rest] = ratchetFailures({ 'components/A.tsx': [1, 0] });
      expect(rest).toEqual([]);
      expect(failure).toContain('components/A.tsx has bracketed hex classes (1)');
      expect(failure).toContain('use a role utility');
    });

    it('fails a file with outline-none, naming the file and the house focus ring', () => {
      const [failure, ...rest] = ratchetFailures({ 'components/A.tsx': [0, 1] });
      expect(rest).toEqual([]);
      expect(failure).toContain('components/A.tsx has lines with outline-none (1)');
      expect(failure).toContain('the house focus ring');
    });

    it('names every file, and both faults of one file', () => {
      expect(ratchetFailures({ 'components/A.tsx': [2, 1], 'app/b.tsx': [0, 3] })).toHaveLength(3);
    });
  });
});

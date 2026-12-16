import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The redesign moves screens from bracketed hex classes (`bg-[#202124]`) and `outline-none` to the token
 * utilities, a few files at a time. This counts both per file and compares them with `ratchet-baseline.json`,
 * which sits outside tests/ so a pure move can carry counts without touching it. A count may only fall: above
 * its entry fails, and so does below it, so no slack is left to spend.
 */
export type RatchetBaseline = Record<string, [hexClasses: number, outlineNoneLines: number]>;
type Counts = [hexClasses: number, outlineNoneLines: number];

export function countFile(source: string): Counts {
  return [
    (source.match(/\[#[0-9a-fA-F]{3,8}\]/g) ?? []).length,
    source.split('\n').filter((line) => line.includes('outline-none')).length,
  ];
}

export function ratchetFailures(found: RatchetBaseline, baseline: RatchetBaseline): string[] {
  const failures: string[] = [];
  for (const file of [...new Set([...Object.keys(found), ...Object.keys(baseline)])].sort()) {
    const [hex, outline] = found[file] ?? [0, 0];
    const [wantHex, wantOutline] = baseline[file] ?? [0, 0];
    if (hex === wantHex && outline === wantOutline) continue;
    const rises = hex > wantHex || outline > wantOutline;
    const falls = hex < wantHex || outline < wantOutline;
    failures.push(
      `${file} has ${hex} bracketed hex classes and ${outline} lines with outline-none; ratchet-baseline.json says ${wantHex} and ${wantOutline}. ` +
        [
          rises &&
            'A count may only fall: use a token utility (bg-surface, text-fg, border-hairline) instead of a hex class and a focus ring instead of outline-none, and if you moved code here from another file, move its counts in ratchet-baseline.json too.',
          falls &&
            `Lower its entry to [${hex}, ${outline}] in apps/web/ratchet-baseline.json${hex + outline === 0 ? ' (delete the line)' : ''}.`,
        ]
          .filter(Boolean)
          .join(' '),
    );
  }
  return failures;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function countTree(): RatchetBaseline {
  const found: RatchetBaseline = {};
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
  it('holds every file in components/ and app/ at its entry in ratchet-baseline.json', () => {
    const baseline = JSON.parse(readFileSync(join(root, 'ratchet-baseline.json'), 'utf8')) as RatchetBaseline;
    const failures = ratchetFailures(countTree(), baseline);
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
    it('passes when every file sits at its entry', () => {
      expect(ratchetFailures({ 'components/A.tsx': [2, 1] }, { 'components/A.tsx': [2, 1] })).toEqual([]);
    });

    it('fails a file above its entry, naming the file, both counts and the fix', () => {
      const [failure, ...rest] = ratchetFailures({ 'components/A.tsx': [3, 1] }, { 'components/A.tsx': [2, 1] });
      expect(rest).toEqual([]);
      expect(failure).toContain('components/A.tsx has 3 bracketed hex classes and 1 lines with outline-none');
      expect(failure).toContain('says 2 and 1');
      expect(failure).toContain('A count may only fall');
    });

    it('fails a file below its entry and says to lower the entry', () => {
      const [failure] = ratchetFailures({ 'components/A.tsx': [1, 1] }, { 'components/A.tsx': [2, 1] });
      expect(failure).toContain('Lower its entry to [1, 1] in apps/web/ratchet-baseline.json');
      expect(failure).not.toContain('A count may only fall');
    });

    it('fails both files when a hex class moves without its entry', () => {
      const failures = ratchetFailures(
        { 'components/A.tsx': [1, 0], 'components/B.tsx': [1, 0] },
        { 'components/A.tsx': [2, 0] },
      );
      expect(failures).toHaveLength(2);
      expect(failures[0]).toContain('components/A.tsx has 1 ');
      expect(failures[1]).toContain('components/B.tsx has 1 ');
    });

    it('counts a file with no entry as 0, so a new file holding either fails', () => {
      expect(ratchetFailures({ 'components/New.tsx': [0, 1] }, {})).toHaveLength(1);
    });

    it('fails an entry whose file is gone or clean, and says to delete the line', () => {
      const [failure] = ratchetFailures({}, { 'components/Gone.tsx': [1, 0] });
      expect(failure).toContain('(delete the line)');
    });
  });
});

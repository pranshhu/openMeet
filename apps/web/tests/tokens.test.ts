import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The design-system tokens, checked where they live: app/globals.css. jsdom loads no stylesheet, so this reads
 * the file and follows its var() chains the way a browser would inside each scope, then holds every colour pairing
 * the design system uses to WCAG contrast (its contrast.cjs, ported), by palette name and again through the roles
 * each scope assigns, which is what a screen paints with. axe's contrast rule is off (tests/helpers/axe.ts), so this
 * file is the only contrast guard.
 */
const appFile = (name: string) =>
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'app', name), 'utf8');
const css = appFile('globals.css');

// ---- a reader for this one stylesheet: rules nested the way the file nests them, with their declarations
interface Rule {
  head: string;
  decls: Record<string, string>;
  rules: Rule[];
}

function parse(source: string): Rule[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '');
  let i = 0;
  const body = (): Pick<Rule, 'decls' | 'rules'> => {
    const decls: Record<string, string> = {};
    const rules: Rule[] = [];
    let buf = '';
    const flush = () => {
      const t = buf.trim();
      buf = '';
      const colon = t.indexOf(':');
      if (!t) return;
      if (t.startsWith('@') || colon < 0) rules.push({ head: t, decls: {}, rules: [] });
      else decls[t.slice(0, colon).trim()] = t.slice(colon + 1).trim();
    };
    while (i < text.length) {
      const ch = text[i++];
      if (ch === '{') {
        const head = buf.trim();
        buf = '';
        rules.push({ head, ...body() });
      } else if (ch === '}') {
        flush();
        return { decls, rules };
      } else if (ch === ';') flush();
      else buf += ch;
    }
    flush();
    return { decls, rules };
  };
  return body().rules;
}

const sheet = parse(css);
const everyRule = (rules: Rule[] = sheet): Rule[] => rules.flatMap((r) => [r, ...everyRule(r.rules)]);
const selectorsOf = (r: Rule) => r.head.split(/,(?![^(]*\))/).map((s) => s.trim());

/** What every rule that names `selector` declares, later rules winning. */
const scope = (selector: string): Record<string, string> =>
  Object.assign({}, ...everyRule().filter((r) => selectorsOf(r).includes(selector)).map((r) => r.decls));

const resolveValue = (value: string, selector: string): string => {
  let v = value;
  for (let hops = 0; hops < 10; hops++) {
    const ref = /^var\((--[\w-]+)\)$/.exec(v)?.[1];
    if (!ref) return v;
    const next = scope(selector)[ref] ?? scope(':root')[ref];
    if (next === undefined) throw new Error(`${ref} is not defined for ${selector} (reached from ${value})`);
    v = next;
  }
  throw new Error(`${value} loops`);
};
const resolve = (name: string, selector = ':root') => {
  const value = scope(selector)[name] ?? scope(':root')[name];
  if (value === undefined) throw new Error(`${name} is not defined for ${selector}`);
  return resolveValue(value, selector);
};

// ---- colour maths, as in contrast.cjs
type RGB = [number, number, number];

function colour(value: string): { rgb: RGB; a: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1];
  if (hex) return { rgb: [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB, a: 1 };
  const rgba = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(value);
  if (rgba) return { rgb: [+rgba[1]!, +rgba[2]!, +rgba[3]!], a: +rgba[4]! };
  throw new Error(`not a colour: ${value}`);
}
const lin = (v: number) => {
  v /= 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};
const lum = (c: RGB) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const ratio = (a: RGB, b: RGB) => {
  const x = lum(a);
  const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
// 8-bit per channel, as the browser composites
const over = (fg: RGB, a: number, bg: RGB): RGB => fg.map((v, i) => Math.round(v * a + bg[i]! * (1 - a))) as RGB;

// ---- the pair list of contrast.cjs, with every colour read from globals.css
const palette = {
  s0: '--stage-0', s1: '--stage-1', s2: '--stage-2', s3: '--stage-3', line: '--stage-line', edge: '--stage-edge',
  t1: '--text-1', t2: '--text-2', t3: '--text-3',
  rec: '--rec', recFill: '--rec-fill', warn: '--warn', ok: '--ok', link: '--link', white: '--white',
  paper: '--paper', paper2: '--paper-2', dedge: '--edge-desk', ink: '--desk-ink', ink2: '--desk-ink-2', ink3: '--ink-3',
  dlink: '--link-desk', drec: '--rec-desk', drecBg: '--rec-desk-bg', dwarn: '--warn-desk', dwarnBg: '--warn-desk-bg',
  dok: '--ok-desk', dokBg: '--ok-desk-bg',
} as const;
type Colour = keyof typeof palette;
const C = (key: Colour): RGB => colour(resolve(palette[key])).rgb;
const tints = { rec: '--rec-tint', warn: '--warn-tint', ok: '--ok-tint' } as const;
const tint = (k: keyof typeof tints, base: RGB): RGB => {
  const t = colour(resolve(tints[k]));
  return over(t.rgb, t.a, base);
};
const scrim = (name: '--scrim' | '--scrim-strong', base: RGB): RGB => {
  const t = colour(resolve(name));
  return over(t.rgb, t.a, base);
};

interface Pair {
  group: string;
  fg: string;
  bg: string;
  ratio: number;
  min: number;
  use: string;
  inUse: boolean;
}
const rows: Pair[] = [];
const add = (group: string, fg: string, bg: string, a: RGB, b: RGB, min: number, use: string, inUse = true) =>
  rows.push({ group, fg, bg, ratio: ratio(a, b), min, use, inUse });

const stageBgs: [string, Colour][] = [['stage-0', 's0'], ['stage-1', 's1'], ['stage-2', 's2'], ['stage-3', 's3']];
for (const [n, b] of stageBgs) add('Stage text', 'text-1', n, C('t1'), C(b), 4.5, 'primary text');
for (const [n, b] of stageBgs) add('Stage text', 'text-2', n, C('t2'), C(b), 4.5, 'secondary text');
for (const [n, b] of stageBgs) add('Stage text', 'text-3', n, C('t3'), C(b), 4.5, n === 'stage-3' ? 'not used: use text-2 on hover and selected rows' : 'quiet text, placeholders, captions', n !== 'stage-3');
for (const [n, b] of stageBgs) add('Stage text', 'rec', n, C('rec'), C(b), 4.5, n === 'stage-3' ? 'not used: red text stays on stage-0, 1 and 2' : 'red text (field errors, danger menu item)', n !== 'stage-3');
for (const [n, b] of stageBgs.slice(0, 3)) add('Stage text', 'warn', n, C('warn'), C(b), 4.5, 'warning text and icons');
for (const [n, b] of stageBgs.slice(0, 3)) add('Stage text', 'ok', n, C('ok'), C(b), 4.5, 'verified text and icons');
for (const [n, b] of stageBgs.slice(0, 3)) add('Stage text', 'link', n, C('link'), C(b), 4.5, 'links');
add('Stage text', 'stage-0', 'white', C('s0'), C('white'), 4.5, 'primary button label');
add('Stage text', 'stage-0', 'text-1', C('s0'), C('t1'), 4.5, 'selected segment, private-message bar, hand chip');
add('Stage text', 'white', 'rec-fill', C('white'), C('recFill'), 4.5, 'RecBadge, Danger button, Alert notice');
add('Stage text', 'white', 'rec', C('white'), C('rec'), 4.5, 'not used: rec is ink, rec-fill is the surface under white text', false);
for (const k of ['rec', 'warn', 'ok'] as const) {
  for (const [n, b] of [['stage-0', 's0'], ['stage-1', 's1']] as [string, Colour][]) {
    const t = tint(k, C(b));
    add('On tints', 'text-1', `${k}-tint on ${n}`, C('t1'), t, 4.5, 'callout title and chip text');
    add('On tints', 'text-2', `${k}-tint on ${n}`, C('t2'), t, 4.5, 'callout body');
    if (k === 'rec') add('On tints', k, `${k}-tint on ${n}`, C(k), t, 3, 'icons and dots on the red tint (text on it stays text-1)');
    else add('On tints', k, `${k}-tint on ${n}`, C(k), t, 4.5, `${k} text and icons on its own tint`);
  }
}
add('Name tags', 'text-1', 'scrim over white video', C('t1'), scrim('--scrim', C('white')), 4.5, 'name tag on the brightest possible picture');
add('Name tags', 'text-1', 'scrim over stage-3', C('t1'), scrim('--scrim', C('s3')), 4.5, 'name tag on a camera placeholder');
add('Name tags', 'white', 'scrim over stage-3', C('white'), scrim('--scrim', C('s3')), 4.5, 'lane chip, status strip');
// --scrim-strong carries text-2 and text-3 on a picture: the rundown chip and the teleprompter
const strong = scrim('--scrim-strong', C('white'));
add('Name tags', 'text-1', 'scrim-strong over white video', C('t1'), strong, 4.5, 'rundown chip and teleprompter, current line');
add('Name tags', 'text-2', 'scrim-strong over white video', C('t2'), strong, 4.5, 'rundown chip: Next');
add('Name tags', 'text-3', 'scrim-strong over white video', C('t3'), strong, 4.5, 'teleprompter: the lines already read');
add('Name tags', 'text-2', 'scrim over white video', C('t2'), scrim('--scrim', C('white')), 4.5, 'not used: on a picture only text-1 sits on --scrim', false);
add('Name tags', 'text-3', 'scrim over white video', C('t3'), scrim('--scrim', C('white')), 4.5, 'not used: on a picture only text-1 sits on --scrim', false);
for (const k of ['rec', 'warn', 'ok'] as const) add('On tints', 'text-3', `${k}-tint on stage-1`, C('t3'), tint(k, C('s1')), 4.5, 'not used: no text-3 on a tint', false);

for (const [n, b] of stageBgs.slice(0, 3)) add('Stage controls', 'stage-edge', n, C('edge'), C(b), 3, 'field, checkbox, switch and slider edges');
for (const [n, b] of stageBgs.slice(0, 3)) add('Stage controls', 'link (focus ring)', n, C('link'), C(b), 3, 'focus ring');
for (const [n, b] of stageBgs.slice(0, 2)) add('Stage controls', 'rec-fill', n, C('recFill'), C(b), 3, 'RecBadge and Danger edges');
for (const [n, b] of stageBgs.slice(0, 2)) add('Stage controls', 'rec', n, C('rec'), C(b), 3, 'recording ring, record dot, status dots');
for (const [n, b] of stageBgs.slice(0, 2)) add('Stage controls', 'warn', n, C('warn'), C(b), 3, 'warning border and dot');
for (const [n, b] of stageBgs.slice(0, 2)) add('Stage controls', 'ok', n, C('ok'), C(b), 3, 'receiving dot, meter');
add('Stage controls', 'stage-line', 'stage-1', C('line'), C('s1'), 3, 'decorative divider only, never the only cue', false);

const deskBgs: [string, Colour][] = [['paper', 'paper'], ['paper-2', 'paper2']];
for (const [n, b] of deskBgs) add('Desk text', 'ink', n, C('ink'), C(b), 4.5, 'primary text');
for (const [n, b] of deskBgs) add('Desk text', 'ink-2', n, C('ink2'), C(b), 4.5, 'secondary text');
for (const [n, b] of deskBgs) add('Desk text', 'ink-3', n, C('ink3'), C(b), 4.5, 'quiet text, placeholders');
for (const [n, b] of deskBgs) add('Desk text', 'link-desk', n, C('dlink'), C(b), 4.5, 'links');
for (const [n, b] of deskBgs) add('Desk text', 'rec-desk', n, C('drec'), C(b), 4.5, 'red text and icons');
add('Desk text', 'rec-desk', 'rec-desk-bg', C('drec'), C('drecBg'), 3, 'icons on the red tint (text on it stays ink)');
add('Desk text', 'white', 'rec-desk', C('white'), C('drec'), 4.5, 'Danger button');
add('Desk text', 'paper', 'ink', C('paper'), C('ink'), 4.5, 'primary button label');
add('Desk text', 'warn-desk', 'warn-desk-bg', C('dwarn'), C('dwarnBg'), 4.5, 'warning text and icons');
add('Desk text', 'ok-desk', 'ok-desk-bg', C('dok'), C('dokBg'), 4.5, 'verified text and icons');
for (const [n, b] of [['warn-desk-bg', 'dwarnBg'], ['ok-desk-bg', 'dokBg'], ['rec-desk-bg', 'drecBg']] as [string, Colour][]) {
  add('Desk text', 'ink', n, C('ink'), C(b), 4.5, 'callout title');
  add('Desk text', 'ink-2', n, C('ink2'), C(b), 4.5, 'callout body');
}
for (const [n, b] of deskBgs) add('Desk controls', 'edge-desk', n, C('dedge'), C(b), 3, 'field and checkbox edges');
for (const [n, b] of deskBgs) add('Desk controls', 'link-desk (focus ring)', n, C('dlink'), C(b), 3, 'focus ring');
for (const [n, b] of [['rec-desk-bg', 'drecBg'], ['ok-desk-bg', 'dokBg'], ['warn-desk-bg', 'dwarnBg']] as [string, Colour][]) {
  add('Desk text', 'ink-3', n, C('ink3'), C(b), 4.5, 'not used: no ink-3 on a tint', false);
}

describe('contrast of the design-system palette', () => {
  it('keeps every pair of ds/contrast.cjs: 101 of them, 12 marked not used', () => {
    expect(rows).toHaveLength(101);
    expect(rows.filter((r) => !r.inUse)).toHaveLength(12);
  });

  it.each(rows.filter((r) => r.inUse))('$group: $fg on $bg is at least $min:1 ($use)', ({ ratio: got, min }) => {
    expect(got).toBeGreaterThanOrEqual(min);
  });
});

// The pairs above hold the palette by name. A screen paints with the roles a scope assigns to it, so these resolve each
// role inside each scope: a role pointed at the wrong colour fails here even while every palette pair still passes.
const surfaces = ['--bg', '--surface', '--control', '--float'];
type RolePair = [fg: string, bg: string, min: number];
const onSurfaces = (fgs: string[], min: number, minOnBg = min): RolePair[] =>
  fgs.flatMap((fg) => surfaces.map((bg): RolePair => [fg, bg, bg === '--bg' ? minOnBg : min]));
const rolePairs: RolePair[] = [
  ...onSurfaces(['--fg', '--fg-2', '--fg-3', '--c-link'], 4.5),
  ...onSurfaces(['--ring', '--edge'], 3),
  ...onSurfaces(['--c-rec', '--c-warn', '--c-ok'], 3, 4.5),
  ['--primary-fg', '--primary', 4.5],
  ['--on-fill', '--c-rec-fill', 4.5],
];

describe.each(['.theme-dark', '.theme-light'])('contrast of the roles in %s', (selector) => {
  const rgb = (role: string) => colour(resolve(role, selector)).rgb;
  it.each(rolePairs)('%s on %s is at least %s:1', (fg, bg, min) => {
    expect(ratio(rgb(fg), rgb(bg))).toBeGreaterThanOrEqual(min);
  });
});

describe('Tailwind names for the roles', () => {
  const colours = [
    'bg', 'surface', 'control', 'hover', 'hairline', 'edge', 'float', 'gap', 'fg', 'fg-2', 'fg-3', 'link', 'ring',
    'rec', 'rec-fill', 'rec-tint', 'rec-line', 'warn', 'warn-tint', 'warn-line', 'ok', 'ok-tint', 'ok-line',
    'primary', 'primary-fg', 'primary-hover', 'primary-line', 'on-fill', 'scrim', 'scrim-strong',
  ];
  const theme = everyRule().find((r) => r.head === '@theme inline')?.decls ?? {};

  it.each(colours)('has a colour called %s that resolves in the dark and the light scope', (name) => {
    expect(theme).toHaveProperty([`--color-${name}`]);
    for (const selector of ['.theme-dark', '.theme-light']) {
      expect(() => colour(resolveValue(theme[`--color-${name}`]!, selector))).not.toThrow();
    }
  });

  // Resolving to some colour is not enough: --color-fg-2 reading --fg-3 passes every check above.
  it.each(colours)('maps --color-%s to the role of that name', (name) => {
    const role = /^(link|rec|warn|ok)(-|$)/.test(name) ? `--c-${name}` : `--${name}`;
    expect(theme[`--color-${name}`]).toBe(`var(${role})`);
  });

  it('has the elevation shadow, which is never "none" on the light scope (Tailwind joins shadows with commas)', () => {
    expect(theme).toHaveProperty(['--shadow-elev']);
    expect(resolveValue(theme['--shadow-elev']!, '.theme-light')).toBe('0 0 #0000');
    expect(resolveValue(theme['--shadow-elev']!, '.theme-dark')).toBe(resolve('--shadow-float'));
  });
});

describe('scopes', () => {
  it('set color-scheme, so native controls follow the screen and never the OS', () => {
    expect(scope('.theme-dark')['color-scheme']).toBe('dark');
    expect(scope('.theme-light')['color-scheme']).toBe('light');
  });

  it('set the font to Geist and Geist Mono', () => {
    for (const selector of ['.theme-dark', '.theme-light']) {
      expect(scope(selector)['--font-sans']).toMatch(/^var\(--font-geist\),/);
      expect(scope(selector)['--font-mono']).toMatch(/^var\(--font-geist-mono\),/);
      expect(scope(selector)['font-family']).toBe('var(--font-sans)');
    }
  });

  it('smooth the text', () => {
    for (const selector of ['.theme-dark', '.theme-light']) {
      expect(scope(selector)['-webkit-font-smoothing']).toBe('antialiased');
      expect(scope(selector)['text-rendering']).toBe('optimizeLegibility');
    }
  });

  it.each([
    '--font-sans', '--font-mono', '--blue', '--blue-hover', '--red', '--red-hover', '--call-bg', '--tile',
    '--tile-hover', '--ink', '--ink-2', '--surface-2', '--blue-soft', '--panel', '--line', '--cell', '--cell-hover',
  ])('leave no %s on :root', (name) => {
    expect(scope(':root')).not.toHaveProperty([name]);
  });

  it('are given no Roboto by the layout', () => {
    expect(appFile('layout.tsx')).not.toMatch(/roboto/i);
  });

  // Contrast cannot see --fg pointed at --fg-3 or --hover at --bg, since both still read, so every role's value is pinned.
  // A role changed on purpose means updating this snapshot (vitest -u) in the same PR.
  it('give every role the value pinned here', () => {
    expect(resolve('--desk-ink', '.theme-light')).toBe('#111214');
    expect(resolve('--fg', '.theme-light')).toBe('#111214');
    const roles = (selector: string) =>
      Object.fromEntries(
        Object.keys(scope(selector))
          .filter((name) => /^--(?!font-)/.test(name))
          .map((name) => [name, resolve(name, selector)]),
      );
    expect({ dark: roles('.theme-dark'), light: roles('.theme-light') }).toMatchInlineSnapshot(`
      {
        "dark": {
          "--bg": "#0F1012",
          "--c-link": "#7CB4FF",
          "--c-ok": "#32D17A",
          "--c-ok-line": "rgba(50, 209, 122, .4)",
          "--c-ok-tint": "rgba(50, 209, 122, .14)",
          "--c-rec": "#FF453A",
          "--c-rec-fill": "#D63A31",
          "--c-rec-line": "rgba(255, 69, 58, .4)",
          "--c-rec-tint": "rgba(255, 69, 58, .14)",
          "--c-warn": "#FFB340",
          "--c-warn-line": "rgba(255, 179, 64, .4)",
          "--c-warn-tint": "rgba(255, 179, 64, .14)",
          "--control": "#212327",
          "--edge": "#6A707A",
          "--elev": "0 12px 32px rgba(0, 0, 0, .5)",
          "--fg": "#F3F4F6",
          "--fg-2": "#B4B9C1",
          "--fg-3": "#8A9099",
          "--float": "#212327",
          "--gap": "#0F1012",
          "--hairline": "#2F3237",
          "--hover": "#2C2F34",
          "--on-fill": "#FFFFFF",
          "--primary": "#FFFFFF",
          "--primary-fg": "#0F1012",
          "--primary-hover": "#F3F4F6",
          "--primary-line": "#E4E6EA",
          "--ring": "#7CB4FF",
          "--surface": "#17181B",
        },
        "light": {
          "--bg": "#FFFFFF",
          "--c-link": "#1F5FD6",
          "--c-ok": "#137A3A",
          "--c-ok-line": "rgba(19, 122, 58, .3)",
          "--c-ok-tint": "#E7F6EC",
          "--c-rec": "#D7261E",
          "--c-rec-fill": "#D7261E",
          "--c-rec-line": "rgba(215, 38, 30, .3)",
          "--c-rec-tint": "#FCEEED",
          "--c-warn": "#8A5A00",
          "--c-warn-line": "rgba(138, 90, 0, .3)",
          "--c-warn-tint": "#FFF4DB",
          "--control": "#FFFFFF",
          "--edge": "#868C95",
          "--elev": "0 0 #0000",
          "--fg": "#111214",
          "--fg-2": "#4A5059",
          "--fg-3": "#6B717A",
          "--float": "#FFFFFF",
          "--gap": "#FFFFFF",
          "--hairline": "#E4E6EA",
          "--hover": "#F5F6F8",
          "--on-fill": "#FFFFFF",
          "--primary": "#111214",
          "--primary-fg": "#FFFFFF",
          "--primary-hover": "#4A5059",
          "--primary-line": "#4A5059",
          "--ring": "#1F5FD6",
          "--surface": "#F5F6F8",
        },
      }
    `);
  });
});

describe('type scale', () => {
  it('is in rem: 12, 14, 16, 20, 28 and 56 px on lines of 16, 20, 24, 28, 36 and 60 px', () => {
    const sizes = [12, 14, 16, 20, 28, 56];
    const px = (name: string) => {
      const value = resolve(name);
      expect(value).toMatch(/^[\d.]+rem$/);
      return parseFloat(value) * 16;
    };
    expect(sizes.map((s) => px(`--fs-${s}`))).toEqual(sizes);
    expect(sizes.map((s) => px(`--lh-${s}`))).toEqual([16, 20, 24, 28, 36, 60]);
  });
});

describe('cascade contracts that jsdom cannot see in a browser', () => {
  it('declares the layer order above the Tailwind import, with ds under components and utilities', () => {
    expect(sheet[0]?.head).toBe('@layer theme, base, ds, components, utilities');
    expect(sheet[1]?.head).toMatch(/^@import "tailwindcss"/);
  });

  it('rings every focus-visible element inside a scope, from the ds layer so a component can still override it', () => {
    const ds = sheet.find((r) => r.head === '@layer ds');
    const ring = ds?.rules.find((r) => r.head === ':where(.theme-dark, .theme-light) :focus-visible');
    expect(ring?.decls).toEqual({ outline: '2px solid var(--ring)', 'outline-offset': '2px' });
  });

  it('draws the focus outline in forced colours from an unlayered rule, which beats a focus utility on the element', () => {
    const forced = sheet.find((r) => r.head === '@media (forced-colors: active)');
    expect(forced?.rules.find((r) => r.head === ':focus-visible')?.decls).toEqual({
      outline: '2px solid Highlight',
      'outline-offset': '2px',
    });
  });

  it('paints the page dark for a screen that joined .theme-dark, never for a dialog or a part of a light page that did', () => {
    const rule = everyRule().find((r) => r.head.startsWith('html:has('));
    expect(rule?.decls['background-color']).toBe('var(--stage-0)');
    const paints = (markup: string) => {
      document.body.innerHTML = markup;
      return document.documentElement.matches(rule!.head);
    };
    expect(paints('<div class="theme-dark"></div>')).toBe(true);
    expect(paints('<main><div class="theme-dark"></div></main>')).toBe(true);
    expect(paints('<dialog class="theme-dark"></dialog>')).toBe(false);
    expect(paints('<div role="dialog" class="theme-dark"></div>')).toBe(false);
    expect(paints('<div class="theme-light"></div>')).toBe(false);
    expect(paints('<div class="theme-light"><main><div class="theme-dark"></div></main></div>')).toBe(false);
    document.body.innerHTML = '';
  });
});

describe('native controls', () => {
  const ds = sheet.find((r) => r.head === '@layer ds')!;
  const dsRules = everyRule(ds.rules);
  const classes = ['range', 'switch', 'check', 'select', 'seg'];

  // An element rule would restyle every range, select and checkbox not yet moved to the tokens.
  it('styles a native control only through its ds- class, never by element', () => {
    const controlRules = dsRules.filter((r) => /\b(input|select|option)\b|::-webkit-slider|::-moz-range/.test(r.head));
    expect(controlRules.length).toBeGreaterThan(0);
    for (const r of controlRules) {
      for (const s of selectorsOf(r)) expect(s).toMatch(/^\.ds-(range|switch|check|select|seg)\b/);
    }
  });

  it.each(classes)('gives .ds-%s the appearance: none look', (name) => {
    const own = dsRules.filter((r) => selectorsOf(r).some((s) => s.startsWith(`.ds-${name}`)));
    expect(own.some((r) => r.decls.appearance === 'none')).toBe(true);
  });

  it('keeps the WebKit and Firefox slider parts in separate rules, so one browser cannot drop the other', () => {
    expect(dsRules.some((r) => r.head === '.ds-range::-webkit-slider-thumb')).toBe(true);
    expect(dsRules.some((r) => r.head === '.ds-range::-moz-range-thumb')).toBe(true);
    for (const r of everyRule()) expect(r.head.includes('::-webkit-') && r.head.includes('::-moz-')).toBe(false);
  });

  it('fills the range from the --p that React sets, never from accent-color, progress() or typed attr()', () => {
    const track = dsRules.find((r) => r.head === '.ds-range::-webkit-slider-runnable-track');
    expect(track?.decls.background).toMatch(/var\(--p\b/);
    expect(css).not.toMatch(/accent-color|progress\(|attr\(/);
  });

  it('draws an edge around both range tracks in forced colours, where the track fill is dropped', () => {
    const forced = ds.rules.find((r) => r.head === '@media (forced-colors: active)');
    for (const part of ['::-webkit-slider-runnable-track', '::-moz-range-track']) {
      expect(forced?.rules.find((r) => r.head === `.ds-range${part}`)?.decls.border).toMatch(/solid/);
    }
  });
});

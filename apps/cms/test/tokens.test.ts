// The CMS's colour tokens (src/styles.css) meet WCAG 2 in both themes: text 4.5:1 on what it sits
// on, and field edges, focus rings, status glyphs and chart marks 3:1 (WCAG 1.4.11).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrastRatio } from '@signforge/compiler';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

/** The custom properties of one block, with `var(--x)` resolved within it. */
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  const body = css.slice(start, css.indexOf('}', start));
  const raw = Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
  const resolve = (v: string): string => v.replace(/var\(--([a-z0-9-]+)\)/, (_, name: string) => resolve(raw[name] ?? ''));
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, resolve(v)]));
}

const STATUSES = ['online', 'updating', 'asleep', 'offline', 'needs-you'];
const TEXT_ON: [string, string][] = [
  ['foreground', 'background'],
  ['foreground', 'card'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'card'],
  ['muted-foreground', 'muted'],
  ['primary', 'card'],
  ['primary', 'background'],
  ...STATUSES.map((s): [string, string] => [`status-${s}-foreground`, `status-${s}-muted`]),
  // The audit log's Who, on its rows and on a refused row's tint.
  ...['agent', 'device'].flatMap((a): [string, string][] => [
    [`actor-${a}`, 'card'],
    [`actor-${a}`, 'accent'],
  ]),
  // The agent's fill (#263): its banner's title and pills, and the banner's line, on its muted tint.
  ['actor-agent', 'actor-agent-muted'],
  ['foreground', 'actor-agent-muted'],
  ...(['updating', 'offline'] as const).map((s): [string, string] => [`status-${s}-foreground`, `status-${s}-muted`]),
  // A toast's line and its second action, a link (#372).
  ['toast-muted-foreground', 'toast'],
  ['toast-link', 'toast'],
];
const EDGES_ON: [string, string][] = [
  ['input', 'card'],
  ['input', 'background'],
  ['ring', 'card'],
  ['ring', 'background'],
  // A selected choice (#373, ui/choice.tsx): its primary edge against its own tint and the card or canvas
  // around it; its focus ring, opaque, on a selected one's tint too.
  ['primary', 'accent'],
  ['primary', 'card'],
  ['primary', 'background'],
  ['ring', 'accent'],
  ...STATUSES.map((s): [string, string] => [`status-${s}`, 'card']),
  ...[1, 2, 3, 4, 5].map((n): [string, string] => [`chart-${n}`, 'card']),
];

for (const [theme, selector] of [
  ['light', ':root'],
  ['dark', '.dark'],
] as const) {
  describe(`${theme} tokens`, () => {
    const t = tokens(selector);
    const hex = (name: string) => {
      const v = t[name];
      if (!v || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`--${name} is ${v ?? 'missing'}, not a hex colour`);
      return v;
    };
    const ratio = (a: string, b: string) => Math.round(contrastRatio(hex(a), hex(b)) * 100) / 100;

    // A status's word sits on its pill (-muted), never on its glyph colour: checked below.
    it('pair every X with X-foreground at 4.5:1', () => {
      const pairs = Object.keys(t).filter((k) => k.endsWith('-foreground') && !k.startsWith('status-') && k.slice(0, -'-foreground'.length) in t);
      expect(pairs.length).toBeGreaterThanOrEqual(10);
      for (const fg of pairs) {
        const bg = fg.slice(0, -'-foreground'.length);
        expect(ratio(fg, bg), `--${fg} on --${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it('give text 4.5:1 on what it sits on', () => {
      for (const [fg, bg] of TEXT_ON) expect(ratio(fg, bg), `--${fg} on --${bg}`).toBeGreaterThanOrEqual(4.5);
    });

    it('give field edges, rings, status glyphs and chart marks 3:1', () => {
      for (const [fg, bg] of EDGES_ON) expect(ratio(fg, bg), `--${fg} on --${bg}`).toBeGreaterThanOrEqual(3);
    });
  });
}

// A screen's dark surround is the same in both themes, so only :root sets it (#372): its words, and
// the asleep moon's, on it and on its controls; its ring and warning 3:1.
it('stage tokens hold their words at 4.5:1 and their marks at 3:1', () => {
  const t = tokens(':root');
  const ratio = (a: string, b: string) => contrastRatio(t[a] ?? '', t[b] ?? '');
  for (const fg of ['stage-foreground', 'stage-muted-foreground', 'stage-asleep']) {
    expect(ratio(fg, 'stage'), `--${fg} on --stage`).toBeGreaterThanOrEqual(4.5);
    expect(ratio(fg, 'stage-control'), `--${fg} on --stage-control`).toBeGreaterThanOrEqual(4.5);
  }
  for (const mark of ['stage-ring', 'stage-warning']) expect(ratio(mark, 'stage'), `--${mark} on --stage`).toBeGreaterThanOrEqual(3);
});

// In the dark theme a thumbnail's stage is near the card's colour, so its edge, --border-strong, sets it off: 1.5:1 on the
// card and on the stage, a surface's edge rather than a control's (UX audit B9).
it("dark: a thumbnail's edge sets it off the card and its stage at 1.5:1", () => {
  const [dark, root] = [tokens('.dark'), tokens(':root')];
  for (const bg of [dark.card, root.stage]) expect(contrastRatio(dark['border-strong'] ?? '', bg ?? ''), bg).toBeGreaterThanOrEqual(1.5);
});

/** `fg` drawn at `alpha` over `bg`, as the browser renders it. */
function over(fg: string, bg: string, alpha: number): string {
  const ch = (hex: string, i: number) => Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
  return `#${[0, 1, 2]
    .map((i) =>
      Math.round(ch(fg, i) * alpha + ch(bg, i) * (1 - alpha))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

// An unreachable screen's thumbnail is dimmed to 80% (screen-thumb.tsx), its words with it; an asleep
// one's moon and word are not dimmed (checked above as --stage-asleep on --stage).
it('stage words dimmed on an unreachable screen still read at 4.5:1', () => {
  const t = tokens(':root');
  const stage = t.stage ?? '';
  for (const fg of ['stage-foreground', 'stage-muted-foreground']) {
    expect(contrastRatio(over(t[fg] ?? '', stage, 0.8), stage), `--${fg} at 80% on --stage`).toBeGreaterThanOrEqual(4.5);
  }
});

/** `hsl(h s% l%)` as hex, for the contrast check of org avatars. */
function hslHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return `#${[f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

// An org's avatar is its hue (orgHues in src/lib/paths.ts) at the theme's saturation and lightness,
// so every hue on the wheel must hold its initials at 4.5:1 (review of #208, 6).
for (const [theme, selector] of [
  ['light', ':root'],
  ['dark', '.dark'],
] as const) {
  it(`${theme}: org avatars hold their initials at 4.5:1 at every hue`, () => {
    const t = tokens(selector);
    const pct = (name: string) => {
      const m = /^(\d+(?:\.\d+)?)%$/.exec(t[name] ?? '');
      if (!m) throw new Error(`--${name} is ${t[name] ?? 'missing'}, not a percentage`);
      return Number(m[1]) / 100;
    };
    const fg = t['org-foreground'] ?? '';
    for (let hue = 0; hue < 360; hue++) {
      const bg = hslHex(hue, pct('org-saturation'), pct('org-lightness'));
      expect(contrastRatio(fg, bg), `hue ${hue}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
}

// The one selected look (#373, ui/choice.tsx): on the stage, a 20% stage-ring tint over the stage's
// control groove with stage-foreground words; its edge, and the focus ring (also stage-ring), 3:1 on
// the tint, the groove and the stage around it.
it('a selected stage choice reads at 4.5:1, its edge and focus ring at 3:1', () => {
  const t = tokens(':root');
  const groove = t['stage-control'] ?? '';
  const tint = over(t['stage-ring'] ?? '', groove, 0.2);
  expect(contrastRatio(t['stage-foreground'] ?? '', tint)).toBeGreaterThanOrEqual(4.5);
  for (const [name, bg] of [
    ['tint', tint],
    ['groove', groove],
    ['stage', t.stage ?? ''],
  ]) {
    expect(contrastRatio(t['stage-ring'] ?? '', bg ?? ''), `--stage-ring on the ${name}`).toBeGreaterThanOrEqual(3);
  }
});

// Every colour and text size in a class is a token (#405, review of #491): one written out in a class does not follow
// the themes or the type scale, and no contrast check above can see it. Classes in `.tsx` and `.ts` alike.
/** A hex colour, not an id that starts like one (`has-[#add-screen]`, review of #493): no letter, digit or dash after it. */
const HEX = '#[0-9a-f]{3,8}(?![0-9a-z-])';
const COLOR_FN = String.raw`\b(?:oklch|oklab|rgba?|hsla?|lab|lch|hwb)\(`;
const PALETTE =
  'slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
/** The utilities a colour goes in, sides and offsets included (`border-t-`, `ring-offset-`). */
const COLOR_UTILITY = String.raw`(?:text|bg|border(?:-[xytrblse])?|fill|stroke|ring(?:-offset)?|outline|decoration|divide|placeholder|caret|accent|shadow|inset-shadow|inset-ring|drop-shadow|text-shadow|from|via|to)`;
const RAW = [
  // A colour anywhere in an arbitrary value or property, not only first (a gradient's, a border's, a color-mix's):
  // a hex, or a colour function.
  new RegExp(String.raw`\[[^\]\s'"]*?(?:${HEX}|${COLOR_FN})`, 'gi'),
  // A named colour as an arbitrary value (`bg-[red]`), and an arbitrary colour property that is not a variable.
  new RegExp(String.raw`\b${COLOR_UTILITY}-\[(?:color:)?(?!transparent\]|currentcolor\]|inherit\])[a-z]+\]`, 'gi'),
  /\[(?:color|background(?:-color)?|border(?:-[a-z]+)?-color|fill|stroke|outline-color|text-decoration-color|caret-color|accent-color):(?!var\()/gi,
  // Any arbitrary text size, in whatever unit or function (vw, cqw, %, clamp, min): text-[…] takes a colour variable alone.
  /\btext-\[(?!color:var\()/gi,
  /\[font-size:/gi,
  // Tailwind's own palette, white and black included, its newer palettes too: the themes do not set it.
  new RegExp(String.raw`\b${COLOR_UTILITY}-(?:white|black|(?:${PALETTE})-[0-9]{2,3})\b`, 'g'),
];
it('no class names a colour or a text size that is not a token', () => {
  const root = fileURLToPath(new URL('../src', import.meta.url));
  const found = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.tsx') || f.endsWith('.ts'))
    .flatMap((f) => {
      const source = readFileSync(join(root, f), 'utf8');
      return RAW.flatMap((raw) => [...source.matchAll(raw)].map((m) => `${f}: ${m[0]}`));
    });
  expect(found).toEqual([]);
});
// The focus ring is 3:1 only drawn opaque (#672): a class that draws it translucent, shadcn's `ring-ring/50`, undoes the
// check above on every button that has it. Stylesheets too, where the default outline is set.
const TRANSLUCENT_RING = /\b(?:ring|outline)-(?:stage-)?ring\/\d+/g;
it('no focus ring or outline is drawn translucent', () => {
  const root = fileURLToPath(new URL('../src', import.meta.url));
  const found = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.tsx') || f.endsWith('.ts') || f.endsWith('.css'))
    .flatMap((f) => [...readFileSync(join(root, f), 'utf8').matchAll(TRANSLUCENT_RING)].map((m) => `${f}: ${m[0]}`));
  expect(found).toEqual([]);
});
// Under forced colors `outline-hidden` draws a 2px outline the system paints in full (#672 review): on a control at
// rest it would edge every control alike, so it is a focus style only. A select's wrapper dims for its select being
// disabled; `has-disabled:` matches a disabled placeholder option too, and dimmed every select that has one.
const AT_REST_OUTLINE = /(?<![\w:-])outline-hidden\b/g;
const ANY_DISABLED = /\bhas-(?:aria-)?disabled:/g;
it('no control keeps a forced-colors outline at rest, and no select dims for a disabled option', () => {
  const root = fileURLToPath(new URL('../src', import.meta.url));
  const found = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.tsx') || f.endsWith('.ts'))
    .flatMap((f) => [...readFileSync(join(root, f), 'utf8').matchAll(AT_REST_OUTLINE)].map((m) => `${f}: ${m[0]}`));
  const select = readFileSync(join(root, 'components/ui/select.tsx'), 'utf8');
  expect([...found, ...[...select.matchAll(ANY_DISABLED)].map((m) => `select.tsx: ${m[0]}`)]).toEqual([]);
});
// Headings and labels in sentence case (UX audit B7): capitals spaced out as an eyebrow are template chrome, and in a
// table they wrapped. A code is typed in capitals, so the pairing code's boxes are the one place they belong.
it('no class sets words in capitals but a code', () => {
  const root = fileURLToPath(new URL('../src', import.meta.url));
  const found = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => (f.endsWith('.tsx') || f.endsWith('.ts')) && f !== join('components', 'screens', 'pairing-code-input.tsx'))
    .flatMap((f) => [...readFileSync(join(root, f), 'utf8').matchAll(/\buppercase\b/g)].map((m) => `${f}: ${m[0]}`));
  expect(found).toEqual([]);
});
it.each([' outline-hidden ', '"outline-hidden ', ' hover:bg-muted outline-hidden'])('takes %s for an outline at rest', (cls) => {
  expect(new RegExp(AT_REST_OUTLINE.source).test(cls)).toBe(true);
});
it('leaves focus-visible:outline-hidden be', () => {
  expect(new RegExp(AT_REST_OUTLINE.source).test(' focus-visible:outline-hidden ')).toBe(false);
});
it.each(['focus-visible:ring-ring/50', 'has-focus-visible:ring-ring/40', 'outline-ring/50', 'ring-stage-ring/60'])('takes %s for a translucent ring', (cls) => {
  expect(new RegExp(TRANSLUCENT_RING.source).test(` ${cls} `)).toBe(true);
});
it.each(['focus-visible:ring-ring', 'ring-3', 'aria-invalid:ring-destructive/30', 'aria-pressed:bg-stage-ring/20'])('leaves %s be', (cls) => {
  expect(new RegExp(TRANSLUCENT_RING.source).test(` ${cls} `)).toBe(false);
});

it.each([
  'stroke-[oklch(0.3_0.12_272)]',
  'bg-[rgb(0_0_0)]',
  'text-[hsl(0_0%_100%)]',
  'bg-[color:#0f1115]',
  'shadow-[0_1px_2px_#000]',
  '[font-size:15px]',
  'text-[length:13px]',
  'text-[calc(1rem+2px)]',
  'text-[15px]',
  'text-white',
  'bg-black/50',
  'ring-slate-200',
  // Review of #493: an arbitrary property, a colour not first in its value, a named colour, sides and offsets, newer
  // palettes, and text sizes in any unit or function.
  '[color:#fff]',
  '[background-color:red]',
  'bg-[linear-gradient(to_right,#000,#fff)]',
  'border-[1px_solid_#000]',
  'bg-[color-mix(in_srgb,#fff_50%,transparent)]',
  'bg-[red]',
  'border-t-black',
  'ring-offset-white',
  'bg-mauve-500',
  'text-[2vw]',
  'text-[5cqw]',
  'text-[120%]',
  'text-[clamp(1rem,2vw,2rem)]',
  'text-[min(4vw,2rem)]',
])('takes %s for what it is: not a token', (cls) => {
  expect(RAW.some((raw) => new RegExp(raw.source, raw.flags).test(` ${cls} `))).toBe(true);
});

it.each([
  'bg-stage',
  'text-meta',
  'rounded-[calc(var(--radius-lg)-(--spacing(1)))]',
  'w-[calc(100%-2rem)]',
  'text-muted-foreground',
  'bg-scrim',
  // An id, not a colour (review of #493); a mix of tokens; a colour variable; no colour at all.
  'has-[#add-screen]:flex',
  'bg-[color-mix(in_oklab,var(--chart-1)_20%,transparent)]',
  'text-[color:var(--status-online)]',
  'bg-[transparent]',
])('leaves %s be', (cls) => {
  expect(RAW.some((raw) => new RegExp(raw.source, raw.flags).test(` ${cls} `))).toBe(false);
});

// Text contrast of both themes, computed from the design tokens in src/ui/tokens.css with
// WCAG 2's formula: every text colour on every surface, and the text of filled buttons.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, '../../src/ui/tokens.css'), 'utf8');

/** The declarations of the block whose selector names the theme. */
function theme(name: 'light' | 'dark'): Map<string, string> {
  const blocks = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)];
  const block = blocks.find(([, selector]) => selector?.includes(`[data-theme='${name}']`));
  if (!block?.[2]) throw new Error(`tokens.css has no block for the ${name} theme`);
  const tokens = new Map<string, string>();
  for (const [, prop, value] of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    if (prop && value) tokens.set(prop, value.trim());
  }
  return tokens;
}

function luminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match?.[1]) throw new Error(`${hex} is not a #rrggbb colour`);
  const n = parseInt(match[1], 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const TEXTS = ['--text', '--text2', '--text3', '--accent-text', '--danger-text', '--success-text'];
const SURFACES = ['--bg0', '--bg1', '--bg2'];
const FILLED: [text: string, fill: string][] = [
  ['--on-accent', '--accent'],
  ['--on-accent', '--accent-hover'],
  ['--on-danger', '--danger'],
];

describe('the formula', () => {
  it('gives 21:1 for black on white and 1:1 for a colour on itself', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#6366f1', '#6366f1')).toBe(1);
    // v1's muted text on its dark background, which this task had to change.
    expect(contrast('#64748b', '#0f172a')).toBeLessThan(4.5);
  });
});

describe.each(['light', 'dark'] as const)('the %s theme', (name) => {
  const tokens = theme(name);
  const colour = (token: string): string => {
    const value = tokens.get(token);
    if (value === undefined) throw new Error(`the ${name} theme does not define ${token}`);
    return value;
  };

  const pairs = [
    ...TEXTS.flatMap((text) => SURFACES.map((surface) => [text, surface] as const)),
    ...FILLED,
  ];
  it.each(pairs)('%s on %s reaches 4.5:1', (text, surface) => {
    expect(contrast(colour(text), colour(surface))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('the themes', () => {
  it('define the same tokens', () => {
    expect([...theme('dark').keys()].sort()).toEqual([...theme('light').keys()].sort());
  });
});

// The graph's colours (src/ui/graph/palette.ts): drawn on the dashboard's own background in each
// theme, one distinct colour per topic, each standing out from the background by WCAG's 3:1 for
// graphics, and a colour for every edge type.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOPICS, UNSORTED, type PageTopic } from '../../src/core/topics';
import { EDGE_TYPES } from '../../src/graph/build';
import { PALETTES } from '../../src/ui/graph/palette';

const css = readFileSync(join(import.meta.dirname, '../../src/ui/tokens.css'), 'utf8');

function token(theme: 'light' | 'dark', name: string): string {
  const blocks = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)];
  const block = blocks.find(([, selector]) => selector?.includes(`[data-theme='${theme}']`))?.[2] ?? '';
  const value = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(block)?.[1];
  if (value === undefined) throw new Error(`tokens.css defines no ${name} for the ${theme} theme`);
  return value.trim();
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

const TOPIC_IDS: PageTopic[] = [...TOPICS.map((topic) => topic.id), UNSORTED];

/**
 * The smallest OKLab distance between two topics. About 0.02 is a just-noticeable difference side
 * by side; small dots far apart on a graph need several times that.
 */
const MIN_TOPIC_GAP = 0.1;

function linear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** A #rrggbb colour in OKLab (Björn Ottosson's matrices, https://bottosson.github.io/posts/oklab/). */
function oklab(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map(linear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabDistance(a: string, b: string): number {
  const [x, y] = [oklab(a), oklab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

describe.each(['light', 'dark'] as const)('the %s theme', (theme) => {
  const palette = PALETTES[theme];

  it("draws on the dashboard's own background", () => {
    expect(palette.background).toBe(token(theme, '--bg0'));
  });

  it('has a colour for every topic and unsorted, and no two topics share one', () => {
    expect(Object.keys(palette.topics).sort()).toEqual([...TOPIC_IDS].sort());
    const colours = TOPIC_IDS.map((id) => palette.topics[id].toLowerCase());
    expect(new Set(colours).size).toBe(colours.length);
  });

  it('keeps every two topics, unsorted included, at least 0.1 apart in OKLab, so that none is taken for another', () => {
    const close: string[] = [];
    for (const [at, a] of TOPIC_IDS.entries()) {
      for (const b of TOPIC_IDS.slice(at + 1)) {
        const gap = oklabDistance(palette.topics[a], palette.topics[b]);
        if (gap < MIN_TOPIC_GAP) close.push(`${a}/${b} ${gap.toFixed(3)}`);
      }
    }
    expect(close).toEqual([]);
  });

  it.each(TOPIC_IDS)('draws %s at 3:1 or more against the background', (id) => {
    expect(contrast(palette.topics[id], palette.background)).toBeGreaterThanOrEqual(3);
  });

  it("writes labels in the theme's text colour", () => {
    expect(palette.label).toBe(token(theme, '--text'));
  });

  it('sets faded subjects back: nearer the background than any topic, and unlike every one', () => {
    const faded = contrast(palette.fadedNode, palette.background);
    expect(faded).toBeLessThan(1.5);
    for (const id of TOPIC_IDS) expect(contrast(palette.topics[id], palette.background)).toBeGreaterThan(faded * 2);
    expect(palette.fadedEdge).toMatch(/^rgba\(\d+, \d+, \d+, 0?\.\d+\)$/);
  });

  it('has a distinct colour for every edge type, in the rgba() form WebGL parses', () => {
    expect(Object.keys(palette.edges).sort()).toEqual([...EDGE_TYPES].sort());
    for (const type of EDGE_TYPES) expect(palette.edges[type]).toMatch(/^rgba\(\d+, \d+, \d+, 0?\.\d+\)$/);
    expect(new Set(EDGE_TYPES.map((type) => palette.edges[type])).size).toBe(EDGE_TYPES.length);
  });
});

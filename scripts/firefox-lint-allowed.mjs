// @ts-check
// The `web-ext lint` findings on the Firefox build that are explained in docs/decisions.md
// (task 7.2) and so do not fail `npm run lint`. Each entry names the code and the built file it
// is allowed in, never a code everywhere.

/**
 * @typedef {{ code: string, file: RegExp, why: string }} Allowed
 */

/** @type {readonly Allowed[]} */
export const ALLOWED = [
  {
    code: 'UNSAFE_VAR_ASSIGNMENT',
    // Preact's renderer, bundled into both pages that use it.
    file: /^(dashboard|popup)\.js$/,
    why: 'Preact sets innerHTML only for the dangerouslySetInnerHTML prop, which WikiTrace never passes',
  },
  {
    code: 'UNSAFE_VAR_ASSIGNMENT',
    // sigma, in the graph renderer's chunk.
    file: /^chunks\/renderer-[A-Za-z0-9]+\.js$/,
    why: 'sigma sets innerHTML only to draw "html" node pictures, which WikiTrace never gives it',
  },
];

/**
 * Whether a finding of `web-ext lint` is one of those explained.
 * @param {{ code: string, file?: string }} finding
 * @returns {boolean}
 */
export function explainedFinding(finding) {
  const file = (finding.file ?? '').replace(/\\/g, '/');
  return ALLOWED.some((allowed) => allowed.code === finding.code && allowed.file.test(file));
}

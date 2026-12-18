// @ts-check
import { createHash } from 'node:crypto';

/** @typedef {'chrome' | 'firefox'} Browser */

/** @type {readonly Browser[]} */
export const BROWSERS = ['chrome', 'firefox'];

/**
 * One browser's manifest from the source manifest: the common fields, then that browser's
 * `$<browser>` block on top, without any `$` block. The merge is shallow, so a field that differs
 * between browsers (such as `background`) lives only in the blocks.
 * @param {Record<string, unknown>} source
 * @param {Browser} browser
 * @param {string} version
 * @returns {Record<string, unknown>}
 */
export function manifestFor(source, browser, version) {
  const extra = source[`$${browser}`];
  if (typeof extra !== 'object' || extra === null) {
    throw new Error(`The source manifest has no "$${browser}" block`);
  }
  /** @type {Record<string, unknown>} */
  const manifest = {};
  for (const [name, value] of Object.entries(source)) {
    if (!name.startsWith('$')) manifest[name] = value;
  }
  return { ...manifest, ...extra, version };
}

/**
 * The id Chrome gives an extension whose manifest carries `key`: the first 128 bits of the
 * SHA-256 of the public key, written with the letters a to p instead of hex digits.
 * @param {string} key the base64 DER public key, as in the manifest
 * @returns {string}
 */
export function extensionIdFromKey(key) {
  const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return hex.replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
}

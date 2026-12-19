// 53-bit hashes of Wikipedia titles (BRIEF.md section 5): a page's own title and the redirects
// into it (`titleHashes`), and the titles it links to (`linkHashes`). A link matches a page when
// its hash is among the page's title hashes. The language is part of what is hashed, so the same
// title on two editions never matches (PLAN.md section 2, invariant 2). 53 bits, not 32: with
// hundreds of thousands of link titles, a 32-bit hash would draw false edges (BRIEF.md section 5).

/**
 * A title as MediaWiki writes it: NFC, `_` and runs of white space as one space, trimmed, the
 * first letter upper case. The API already answers with such titles; this makes a title taken
 * from anywhere else hash the same.
 */
export function normalizeWikiTitle(title: string): string {
  const text = title.normalize('NFC').replace(/[_\s]+/gu, ' ').trim();
  const first = text.codePointAt(0);
  if (first === undefined) return text;
  const letter = String.fromCodePoint(first);
  const upper = letter.toUpperCase();
  // `ß` would become `SS`: MediaWiki keeps such letters as they are.
  const head = upper.codePointAt(0);
  if (head === undefined || String.fromCodePoint(head) !== upper) return text;
  return upper + text.slice(letter.length);
}

/**
 * cyrb53, a public-domain 53-bit string hash (two 32-bit multiply-xorshift lanes): an integer
 * from 0 to 2^53 - 1, which a `Float64Array` holds exactly.
 */
function cyrb53(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** The hash of a title on the `lang` edition of Wikipedia. */
export function titleHash(lang: string, title: string): number {
  return cyrb53(`${lang}\n${normalizeWikiTitle(title)}`);
}

/**
 * The hash of a page by its canonical key, for sites whose links name a page by its address
 * (Treccani): a link matches a page when both give the same key. A key holds a `:` and never a
 * line break, so it never hashes the text a Wikipedia title does.
 */
export function keyHash(key: string): number {
  return cyrb53(key);
}

/** Hashes sorted ascending, without repeats: the form `linkHashes` and `titleHashes` are kept in. */
export function sortedHashes(hashes: Iterable<number>): Float64Array {
  return Float64Array.from(new Set(hashes)).sort();
}

/**
 * Whether a page whose links are `linkHashes` links to a page whose title hashes are
 * `titleHashes`, through its title or a redirect into it. Both sorted, as `sortedHashes` gives.
 */
export function linksTo(linkHashes: Float64Array, titleHashes: Float64Array): boolean {
  let i = 0;
  let j = 0;
  while (i < linkHashes.length && j < titleHashes.length) {
    const link = linkHashes[i] ?? 0;
    const title = titleHashes[j] ?? 0;
    if (link === title) return true;
    if (link < title) i++;
    else j++;
  }
  return false;
}

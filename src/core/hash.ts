// 53-bit hashes of Wikipedia titles (BRIEF.md section 5): a page's own title and the redirects
// into it (`titleHashes`), and the titles it links to (`linkHashes`). A link matches a page when
// its hash is among the page's title hashes. The language is part of what is hashed, so the same
// title on two editions never matches (PLAN.md section 2, invariant 2).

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

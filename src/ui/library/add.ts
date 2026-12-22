// Adding a list of addresses to the Library (PLAN.md task 6.1): each line, or each address on a
// line, that names a page of a tracked site becomes a visit now, recorded through `recordVisits`
// with the source `manual`, like any other way in (BRIEF.md section 4). What names no such page
// is reported back as written, so the owner sees what was not recognised and why.

import { identifyPage } from '../../core/keys';
import type { CustomSite } from '../../core/sites';
import type { VisitInput } from '../../core/visits';
import { read, type ArchiveDb } from '../../db/index';
import { recordVisits } from '../../db/record';

export interface ParsedList {
  /** One per page named, in the order first named: its key and the address as written. */
  pages: { key: string; url: string }[];
  /** What names no page of a tracked site, as written, without repeats. */
  unrecognised: string[];
  /** Addresses that named a page already named higher in the list. */
  repeated: number;
}

/** An address as written, given `https://` when it has no scheme, as a pasted `it.wikipedia.org/wiki/Roma` has. */
function asUrl(text: string): string {
  return /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
}

/** Splits `text` at white space, so that one address per line and several on a line both work. */
export function parseList(text: string, custom: readonly CustomSite[] = []): ParsedList {
  const pages: ParsedList['pages'] = [];
  const keys = new Set<string>();
  const unrecognised = new Set<string>();
  let repeated = 0;
  for (const token of text.split(/\s+/u)) {
    // Angle brackets and a trailing comma come with addresses copied out of messages.
    const written = token.replace(/^[<("']+|[>)"',;]+$/gu, '');
    if (written === '') continue;
    const identity = identifyPage(asUrl(written), custom);
    if (identity === null) {
      unrecognised.add(written);
      continue;
    }
    if (keys.has(identity.key)) {
      repeated++;
      continue;
    }
    keys.add(identity.key);
    pages.push({ key: identity.key, url: asUrl(written) });
  }
  return { pages, unrecognised: [...unrecognised], repeated };
}

export interface AddReport {
  /** Pages the archive did not have, now added. */
  added: number;
  /** Pages it already had, left as they were: adding them again would count a visit that never happened. */
  known: number;
  unrecognised: string[];
  repeated: number;
}

/**
 * Adds the pages `text` names that the archive does not hold yet, each with one visit at `now`.
 * A page the owner removed comes back with that visit, as a new live visit brings it back.
 */
export async function addList(db: ArchiveDb, text: string, now: number = Date.now(), custom: readonly CustomSite[] = []): Promise<AddReport> {
  const parsed = parseList(text, custom);
  // Read through the aliases too: a redirect's address names the page it leads to.
  const held = await read(db, ['pages', 'aliases'], (tx) =>
    Promise.all(
      parsed.pages.map(async ({ key }) => {
        const alias = await tx.objectStore('aliases').get(key);
        return (await tx.objectStore('pages').count(alias?.key ?? key)) > 0;
      }),
    ),
  );
  const fresh = parsed.pages.filter((_, index) => held[index] !== true);
  const inputs: VisitInput[] = fresh.map(({ url }) => ({ url, time: now, how: 'other', source: 'manual' }));
  if (inputs.length > 0) await recordVisits(db, inputs, { custom });
  return { added: fresh.length, known: parsed.pages.length - fresh.length, unrecognised: parsed.unrecognised, repeated: parsed.repeated };
}

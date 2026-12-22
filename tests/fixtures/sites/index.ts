// Every host the bench serves. A request to any other host fails the test (BRIEF.md section 15).

import { ilPostSite } from './ilpost';
import { liftWingSite } from './liftwing';
import { RICETTARIO_HOST, ricettarioSite } from './ricettario';
import type { Site } from './site';
import { treccaniSite } from './treccani';
import { wikidataSite } from './wikidata';
import { wikipediaSite } from './wikipedia';

export const sites: Readonly<Record<string, Site>> = {
  'it.wikipedia.org': wikipediaSite('it'),
  'en.wikipedia.org': wikipediaSite('en'),
  'www.wikidata.org': wikidataSite,
  'api.wikimedia.org': liftWingSite,
  'www.treccani.it': treccaniSite,
  'www.ilpost.it': ilPostSite,
  // A site of none of the three, which the owner may add (PLAN.md task 6.3).
  [RICETTARIO_HOST]: ricettarioSite,
};

export type { FixtureRequest, FixtureResponse, Site } from './site';
export { UnknownRequest } from './site';

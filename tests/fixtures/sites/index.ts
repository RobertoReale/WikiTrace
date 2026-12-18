// Every host the bench serves. A request to any other host fails the test (BRIEF.md section 15).

import { ilPostSite } from './ilpost';
import { liftWingSite } from './liftwing';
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
};

export type { FixtureRequest, FixtureResponse, Site } from './site';
export { UnknownRequest } from './site';

// Synthetic archives of any size, from a seed: the same seed and size always give the same
// archive, so every budget and property test reads the same data. Everything is invented: names
// are built from syllables, Wikidata ids start at Q960000001 (beyond the real ones and the bench's
// corpus), and other hosts are under `.example`.
//
// What makes an archive realistic where it matters for the graph (BRIEF.md section 10):
// - themed communities: each subject belongs to one, with a topic, and its pages link mostly
//   inside it, so clustering has something true to find;
// - a few hubs ("Italia", "Europa"...) linked from pages of every community, which the degree
//   correction and pruning must keep from tying everything together;
// - one subject read on several sites: an Italian article, often its English one, sometimes its
//   Treccani entry, all with the same `qid`; Il Post articles whose tags are subjects;
// - 5 % of the pages with no facts, as if enrichment had not reached them yet;
// - a few subjects with no connection at all, which clustering must still place;
// - visits in sessions over two years: walks along links, new tabs, typed jumps, and links whose
//   origin was lost, as Chrome's history loses it for a new tab.

import type { Alias, Archive, Facts, Page, SiteId, TopicId, Visit, VisitHow, VisitSource } from '../../src/core/types';

// ---------------------------------------------------------------------------------------------
// Random numbers and hashes

/** Returns `items[index]`, which the caller knows exists. */
function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new RangeError(`index ${String(index)} out of ${String(items.length)}`);
  return value;
}

/**
 * cyrb53: a 53-bit string hash, exact in a double. The archive's `linkHashes` and `titleHashes`
 * are this hash of a page key; the generator only needs it to be consistent with itself.
 */
export function hash53(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** A seeded generator (sfc32): the archive depends on its seed and on nothing else. */
export class Random {
  private a: number;
  private b: number;
  private c = 0x9e3779b9;
  private d = 1;

  constructor(seed: number | string) {
    const h = hash53(String(seed));
    this.a = h >>> 0;
    this.b = Math.floor(h / 4294967296) >>> 0;
    for (let i = 0; i < 15; i++) this.next();
  }

  /** A number in [0, 1). */
  next(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4294967296;
  }

  /** An integer in [lo, hi]. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  between(lo: number, hi: number): number {
    return lo + this.next() * (hi - lo);
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  /** An exponential variate with the given mean. */
  exp(mean: number): number {
    return -mean * Math.log(1 - this.next());
  }

  pick<T>(items: readonly T[]): T {
    return at(items, Math.floor(this.next() * items.length));
  }

  /** Shuffles `items` in place. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const tmp = at(items, i);
      items[i] = at(items, j);
      items[j] = tmp;
    }
    return items;
  }

  /** Up to `k` distinct items, in random order. */
  sample<T>(items: readonly T[], k: number): T[] {
    if (k <= 0) return [];
    if (k * 3 >= items.length) return this.shuffle([...items]).slice(0, k);
    const chosen = new Set<number>();
    while (chosen.size < k) chosen.add(Math.floor(this.next() * items.length));
    return [...chosen].map((i) => at(items, i));
  }

  /** A 53-bit number, as a hash of some title would be. */
  hash(): number {
    return Math.floor(this.next() * 2097152) * 4294967296 + Math.floor(this.next() * 4294967296);
  }
}

// ---------------------------------------------------------------------------------------------
// Invented vocabulary

const TOPICS: readonly TopicId[] = [
  'arts', 'media', 'thought', 'history', 'society', 'economy', 'science', 'life', 'tech', 'places', 'sports',
];

/** Wikimedia's article topics behind each of ours (BRIEF.md section 9). */
export const UPSTREAM: Record<TopicId, readonly string[]> = {
  arts: ['Culture.Literature', 'Culture.Linguistics', 'Culture.Visual_arts.Visual_arts*', 'Culture.Performing_arts', 'Culture.Food_and_drink'],
  media: ['Culture.Media.Music', 'Culture.Media.Films', 'Culture.Media.Television', 'Culture.Media.Media*'],
  thought: ['Culture.Philosophy_and_religion'],
  history: ['History_and_Society.History', 'History_and_Society.Military_and_warfare'],
  society: ['History_and_Society.Politics_and_government', 'History_and_Society.Society', 'History_and_Society.Education'],
  economy: ['History_and_Society.Business_and_economics', 'History_and_Society.Transportation'],
  science: ['STEM.Physics', 'STEM.Chemistry', 'STEM.Mathematics', 'STEM.Space', 'STEM.Earth_and_environment', 'STEM.STEM*'],
  life: ['STEM.Biology', 'STEM.Medicine_&_Health'],
  tech: ['STEM.Computing', 'STEM.Engineering', 'STEM.Technology', 'STEM.Libraries_&_Information'],
  places: ['Geography.Regions.Europe.Southern_Europe', 'Geography.Regions.Europe.Western_Europe', 'Geography.Geographical'],
  sports: ['Culture.Sports', 'Culture.Media.Video_games'],
};

const BIOGRAPHY = 'Culture.Biography.Biography*';

const TRECCANI_CATEGORIES: Record<TopicId, readonly string[]> = {
  arts: ['Letteratura', 'Arti visive', 'Linguistica'],
  media: ['Musica', 'Cinema', 'Televisione'],
  thought: ['Filosofia', 'Religione'],
  history: ['Storia', 'Storia militare'],
  society: ['Diritto', 'Politica', 'Sociologia'],
  economy: ['Economia', 'Trasporti'],
  science: ['Fisica', 'Matematica', 'Chimica', 'Astronomia'],
  life: ['Biologia', 'Medicina'],
  tech: ['Tecnologia', 'Informatica', 'Ingegneria'],
  places: ['Geografia'],
  sports: ['Sport', 'Giochi'],
};

const ILPOST_CATEGORIES: Record<TopicId, string> = {
  arts: 'Cultura',
  media: 'Cultura',
  thought: 'Cultura',
  history: 'Storie/Idee',
  society: 'Politica',
  economy: 'Economia',
  science: 'Scienza',
  life: 'Scienza',
  tech: 'Tecnologia',
  places: 'Mondo',
  sports: 'Sport',
};

/** Article titles per topic, Italian and English; `{N}` is an invented name. */
const TEMPLATES: Record<TopicId, readonly (readonly [string, string])[]> = {
  arts: [['{N} (romanzo)', '{N} (novel)'], ['Scuola di {N}', '{N} school'], ['Lingua {N}', '{N} language']],
  media: [['{N} (film)', '{N} (film)'], ['{N} (album)', '{N} (album)'], ['{N} (serie televisiva)', '{N} (TV series)']],
  thought: [['{N}ismo', '{N}ism'], ['Concilio di {N}', 'Council of {N}'], ['Abbazia di {N}', '{N} Abbey']],
  history: [['Battaglia di {N}', 'Battle of {N}'], ['Trattato di {N}', 'Treaty of {N}'], ['Assedio di {N}', 'Siege of {N}']],
  society: [['Partito {N}', '{N} Party'], ['Riforma {N}', '{N} reform'], ['Università di {N}', 'University of {N}']],
  economy: [['Ferrovia di {N}', '{N} railway'], ['Banca di {N}', 'Bank of {N}'], ['Porto di {N}', 'Port of {N}']],
  science: [['Teorema di {N}', '{N} theorem'], ['Effetto {N}', '{N} effect'], ['Costante di {N}', '{N} constant']],
  life: [['Sindrome di {N}', '{N} syndrome'], ['{N}ina', '{N}in'], ['{N}idae', '{N}idae']],
  tech: [['{N} (linguaggio di programmazione)', '{N} (programming language)'], ['Protocollo {N}', '{N} protocol'], ['Motore {N}', '{N} engine']],
  places: [['{N}', '{N}'], ['Lago di {N}', 'Lake {N}'], ['Monte {N}', 'Mount {N}']],
  sports: [['{N} Calcio', '{N} F.C.'], ['Giro di {N}', 'Tour of {N}'], ['Stadio di {N}', '{N} Stadium']],
};

const DESCRIPTIONS: Record<TopicId, readonly [string, string]> = {
  arts: ['opera letteraria inventata per la prova', 'literary work made up for the test'],
  media: ['opera inventata per la prova', 'work made up for the test'],
  thought: ['corrente di pensiero inventata', 'made-up school of thought'],
  history: ['evento storico inventato', 'made-up historical event'],
  society: ['istituzione inventata', 'made-up institution'],
  economy: ['impresa o infrastruttura inventata', 'made-up company or infrastructure'],
  science: ['risultato scientifico inventato', 'made-up scientific result'],
  life: ['concetto biologico inventato', 'made-up biological concept'],
  tech: ['tecnologia inventata', 'made-up technology'],
  places: ['luogo inventato', 'made-up place'],
  sports: ['squadra o gara inventata', 'made-up team or race'],
};

/** Hubs: generic subjects that pages of every theme link to. */
const HUBS: readonly (readonly [string, string, TopicId])[] = [
  ['Italia', 'Italy', 'places'],
  ['Europa', 'Europe', 'places'],
  ["Stati Uniti d'America", 'United States', 'places'],
  ['Seconda guerra mondiale', 'World War II', 'history'],
  ['Roma', 'Rome', 'places'],
  ['Francia', 'France', 'places'],
  ['Lingua latina', 'Latin', 'arts'],
  ['Germania', 'Germany', 'places'],
  ['Chiesa cattolica', 'Catholic Church', 'thought'],
  ['Regno Unito', 'United Kingdom', 'places'],
  ['Unione europea', 'European Union', 'society'],
  ['Lingua inglese', 'English language', 'arts'],
];

/** Il Post tags so common that they say nothing (BRIEF.md section 10 ignores them). */
const GLOBAL_TAGS: readonly string[] = ['Italia', 'Europa', "Stati Uniti d'America", 'Politica', 'Mondo', 'Cultura'];

const FIRST_NAMES: readonly string[] = [
  'Giulia', 'Marco', 'Chiara', 'Luca', 'Anna', 'Paolo', 'Elena', 'Matteo', 'Sara', 'Pietro', 'Laura', 'Davide',
];

const SYLLABLES: readonly string[] = [
  'ca', 'ro', 'mi', 'te', 'lo', 'va', 'si', 'na', 'de', 'ri', 'po', 'gu', 'sa', 'le', 'fo', 'bi',
  'ten', 'mar', 'vel', 'dor', 'al', 'gen', 'tro', 'lu', 'ber', 'cor', 'fen', 'gal',
];
const ENDINGS: readonly string[] = ['a', 'o', 'i', 'e', 'ia', 'ino', 'ese', 'ani'];

const HEADLINES: readonly string[] = [
  'Cosa sappiamo di {T}',
  'La storia di {T}',
  '{T}, spiegato',
  'Perché si parla di {T}',
  'Le cose da sapere su {T}',
  'Cosa cambia con {T}',
  'Il caso {T}',
  'Che fine ha fatto {T}',
];

const WORKS: readonly string[] = [
  'Enciclopedia-Italiana', 'Enciclopedia-della-Scienza-e-della-Tecnica', 'Dizionario-di-Storia', 'Enciclopedia-dei-ragazzi',
];

const SECTIONS: readonly string[] = ['Storia', 'Descrizione', 'Note', 'Bibliografia', 'Collegamenti_esterni', 'Origini'];

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function wikiUrl(lang: string, title: string, mobile = false): string {
  const host = mobile ? `${lang}.m.wikipedia.org` : `${lang}.wikipedia.org`;
  return `https://${host}/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const DAY = 86_400_000;
const MINUTE = 60_000;

// ---------------------------------------------------------------------------------------------
// The archive

export interface ArchiveOptions {
  seed: number | string;
  /** How many subjects (graph nodes, BRIEF.md section 10) the archive has. */
  subjects: number;
  /** How far back the visits go, in days. Two years by default. */
  spanDays?: number;
  /** The time the visits end by, in ms. Fixed by default, so an archive never depends on the clock. */
  end?: number;
}

export interface Community {
  id: number;
  topic: TopicId;
  /** An invented name, for reading test failures. */
  theme: string;
  /** The community of the hubs, which belong to no theme. */
  hub: boolean;
}

/** What the generator knows and a graph build must find out. */
export interface ArchiveTruth {
  subjects: number;
  communities: Community[];
  /** Each page's community, by page key. */
  community: Map<string, number>;
  /** The keys of every page of a hub subject. */
  hubs: string[];
  /** The keys of pages that have facts but no connection to any other page. */
  isolated: string[];
  /** The keys of pages without facts. */
  noFacts: string[];
}

export interface GeneratedArchive {
  archive: Archive;
  truth: ArchiveTruth;
}

export const DEFAULT_END = Date.UTC(2026, 10, 30, 22, 0, 0);

type Space = 'wiki-it' | 'wiki-en' | 'treccani' | 'ilpost';

interface SubjectDraft {
  community: number;
  topic: TopicId;
  hub: boolean;
  isolated: boolean;
  enriched: boolean;
  qid: string | undefined;
  name: string;
  person: boolean;
  titleIt: string;
  titleEn: string;
  spaces: Space[];
  pages: PageDraft[];
}

interface PageDraft {
  subject: SubjectDraft;
  space: Space;
  title: string;
  /** Empty for Il Post until the visits give it a date. */
  key: string;
  url: string;
  slug: string;
  aliasKey: string | undefined;
  links: PageDraft[];
  outside: number;
  tags: string[];
  concepts: string[];
  times: number[];
}

interface VisitDraft {
  page: PageDraft;
  how: VisitHow;
  from: PageDraft | undefined;
  /** Milliseconds after the previous visit of the session. */
  gap: number;
}

function siteOf(space: Space): SiteId {
  if (space === 'treccani') return 'treccani';
  if (space === 'ilpost') return 'ilpost';
  return 'wikipedia';
}

/** Generates an archive with exactly `options.subjects` subjects. */
export function generateArchive(options: ArchiveOptions): GeneratedArchive {
  const n = Math.max(0, Math.floor(options.subjects));
  const rng = new Random(options.seed);
  const end = options.end ?? DEFAULT_END;
  const start = end - (options.spanDays ?? 730) * DAY;
  const used = new Set<string>();

  // Communities, and their sizes and interest, both uneven as people's reading is.
  const themeCount = Math.max(1, Math.round(n / 50));
  const topicOrder = rng.shuffle([...TOPICS]);
  const communities: Community[] = [];
  const sizeWeights: number[] = [];
  const interest: number[] = [];
  for (let i = 0; i < themeCount; i++) {
    communities.push({ id: i, topic: at(topicOrder, i % topicOrder.length), theme: makeName(rng), hub: false });
    sizeWeights.push(rng.between(0.5, 2));
    interest.push(1 / Math.pow(i + 1, 0.7));
  }
  rng.shuffle(interest);
  const hubCount = Math.min(HUBS.length, Math.max(Math.min(3, Math.floor(n / 30)), Math.round(n / 800)));
  const hubCommunity = themeCount;
  if (hubCount > 0) communities.push({ id: hubCommunity, topic: 'places', theme: 'hubs', hub: true });

  // Subjects and the sites they are read on.
  const subjects: SubjectDraft[] = [];
  const blank = (community: number, topic: TopicId): SubjectDraft => ({
    community, topic, hub: false, isolated: false, enriched: true, qid: undefined,
    name: '', person: false, titleIt: '', titleEn: '', spaces: [], pages: [],
  });
  for (let h = 0; h < hubCount; h++) {
    const [it, en, topic] = at(HUBS, h);
    const s = blank(hubCommunity, topic);
    s.hub = true;
    s.name = it;
    s.titleIt = it;
    s.titleEn = en;
    s.spaces = ['wiki-it', 'wiki-en', 'treccani'];
    subjects.push(s);
  }
  const totalWeight = sizeWeights.reduce((a, b) => a + b, 0);
  for (let i = hubCount; i < n; i++) {
    let r = rng.next() * totalWeight;
    let c = 0;
    while (c < themeCount - 1 && r >= at(sizeWeights, c)) r -= at(sizeWeights, c++);
    const s = blank(c, at(communities, c).topic);
    const kind = rng.next();
    if (kind < 0.7) {
      if (rng.chance(0.06)) s.spaces = ['wiki-en'];
      else {
        s.spaces = ['wiki-it'];
        if (rng.chance(0.25)) s.spaces.push('wiki-en');
        if (rng.chance(0.12)) s.spaces.push('treccani');
      }
    } else if (kind < 0.8) s.spaces = ['treccani'];
    else s.spaces = ['ilpost'];
    subjects.push(s);
  }

  // A few subjects with no connection, then 5 % of the pages without facts. Pages without facts
  // are subjects of one page, so choosing them does not change the number of pages.
  const ordinary = subjects.filter((s) => !s.hub);
  const isolatedCount = n >= 50 ? Math.max(2, Math.round(n * 0.02)) : Math.floor(n / 25);
  for (const s of rng.sample(ordinary, isolatedCount)) s.isolated = true;
  const pageCount = subjects.reduce((sum, s) => sum + s.spaces.length, 0);
  const singles = ordinary.filter((s) => !s.isolated && s.spaces.length === 1);
  for (const s of rng.sample(singles, Math.round(pageCount * 0.05))) s.enriched = false;

  let qid = 960000000;
  for (const s of subjects) {
    if (s.enriched && s.spaces.some((sp) => sp === 'wiki-it' || sp === 'wiki-en')) s.qid = `Q${String(++qid)}`;
  }

  // Titles, unique on every site.
  for (const s of subjects) {
    if (s.hub || s.spaces.includes('ilpost')) continue;
    for (;;) {
      s.name = makeName(rng);
      s.person = s.topic !== 'places' && rng.chance(0.15);
      if (s.person) {
        const full = `${rng.pick(FIRST_NAMES)} ${s.name}`;
        s.titleIt = full;
        s.titleEn = full;
      } else {
        const [it, en] = rng.pick(TEMPLATES[s.topic]);
        s.titleIt = it.replace('{N}', s.name);
        s.titleEn = en.replace('{N}', s.name);
      }
      const ids = [`wiki:it:${s.titleIt}`, `wiki:en:${s.titleEn}`, `slug:${slugify(s.titleIt)}`, `slug:${slugify(s.name)}`];
      if (ids.every((id) => !used.has(id))) {
        for (const id of ids) used.add(id);
        break;
      }
    }
  }

  // Pages.
  const pages: PageDraft[] = [];
  const draft = (s: SubjectDraft, space: Space, title: string, key: string, url: string, slug: string): void => {
    const p: PageDraft = {
      subject: s, space, title, key, url, slug, aliasKey: undefined, links: [], outside: 0, tags: [], concepts: [], times: [],
    };
    s.pages.push(p);
    pages.push(p);
  };
  for (const s of subjects) {
    for (const space of s.spaces) {
      if (space === 'wiki-it') draft(s, space, s.titleIt, `wiki:it:${s.titleIt}`, wikiUrl('it', s.titleIt), '');
      else if (space === 'wiki-en') draft(s, space, s.titleEn, `wiki:en:${s.titleEn}`, wikiUrl('en', s.titleEn), '');
      else if (space === 'treccani') {
        const vocabolario = !s.hub && !s.person && rng.chance(0.15);
        const section = vocabolario ? 'vocabolario' : 'enciclopedia';
        let slug = slugify(vocabolario ? s.name : s.titleIt);
        if (!vocabolario && rng.chance(0.3)) slug += `_(${rng.pick(WORKS)})`;
        const title = vocabolario ? s.name.toLowerCase() : s.titleIt;
        draft(s, space, title, `treccani:${section}/${slug.toLowerCase()}`, `https://www.treccani.it/${section}/${slug}/`, slug);
      }
    }
  }

  // Il Post articles, about subjects of their community.
  const conceptsOf = new Map<number, SubjectDraft[]>();
  for (const s of subjects) {
    if (s.hub || s.isolated || s.qid === undefined || !s.spaces.includes('wiki-it')) continue;
    const list = conceptsOf.get(s.community) ?? [];
    list.push(s);
    conceptsOf.set(s.community, list);
  }
  const hubByTitle = new Map(subjects.filter((s) => s.hub).map((s) => [s.titleIt, s]));
  const tagPools = new Map<number, string[]>();
  const ilpostCount = new Map<number, number>();
  for (const s of subjects) {
    if (s.spaces.includes('ilpost')) ilpostCount.set(s.community, (ilpostCount.get(s.community) ?? 0) + 1);
  }
  for (const [c, count] of ilpostCount) {
    tagPools.set(c, Array.from({ length: Math.max(2, Math.round(count / 4)) }, () => capitalise(makeName(rng))));
  }
  for (const s of subjects) {
    if (!s.spaces.includes('ilpost')) continue;
    const candidates = s.isolated ? [] : conceptsOf.get(s.community) ?? [];
    let about: SubjectDraft | undefined;
    let slug = '';
    for (;;) {
      s.name = makeName(rng);
      about = candidates.length > 0 && rng.chance(0.7) ? rng.pick(candidates) : undefined;
      s.titleIt = rng.pick(HEADLINES).replace('{T}', about?.titleIt ?? capitalise(s.name));
      slug = slugify(s.titleIt);
      if (!used.has(`ilpost:${slug}`)) break;
    }
    used.add(`ilpost:${slug}`);
    s.titleEn = s.titleIt;
    const tags: string[] = [];
    const concepts: string[] = [];
    const addConcept = (subject: SubjectDraft): void => {
      if (tags.includes(subject.titleIt) || subject.qid === undefined) return;
      tags.push(subject.titleIt);
      concepts.push(subject.qid);
    };
    // An unconnected article's only tag is its own headline, which no other article has.
    if (s.isolated) tags.push(s.titleIt);
    else {
      if (about) addConcept(about);
      if (candidates.length > 0 && rng.chance(0.4)) addConcept(rng.pick(candidates));
      for (const tag of rng.sample(tagPools.get(s.community) ?? [], rng.int(1, 2))) tags.push(tag);
      if (rng.chance(0.5)) {
        const global = rng.pick(GLOBAL_TAGS);
        const hub = hubByTitle.get(global);
        if (hub) addConcept(hub);
        else tags.push(global);
      }
    }
    draft(s, 'ilpost', s.titleIt, '', '', slug);
    const page = at(s.pages, 0);
    page.tags = tags;
    page.concepts = concepts;
  }

  // Redirects into a few Italian articles: a spelling variant, as many real redirects are.
  for (const p of pages) {
    const s = p.subject;
    if (p.space !== 'wiki-it' || s.hub || s.isolated || !s.enriched || !rng.chance(0.03)) continue;
    const variant = p.title.replace(s.name, doubleConsonant(s.name));
    const alias = `wiki:it:${variant}`;
    if (variant === p.title || used.has(alias)) continue;
    used.add(alias);
    p.aliasKey = alias;
  }

  // Links: mostly inside the community, a few across, and to the hubs from everywhere.
  const pools = new Map<string, PageDraft[]>();
  const spacePools = new Map<Space, PageDraft[]>();
  const hubPages = new Map<Space, PageDraft[]>();
  for (const p of pages) {
    if (p.space === 'ilpost' || p.subject.isolated) continue;
    const target = p.subject.hub ? hubPages : spacePools;
    target.set(p.space, [...(target.get(p.space) ?? []), p]);
    if (p.subject.hub) continue;
    const id = `${String(p.subject.community)}|${p.space}`;
    const list = pools.get(id) ?? [];
    list.push(p);
    pools.set(id, list);
  }
  for (const p of pages) {
    const s = p.subject;
    if (p.space === 'ilpost' || !s.enriched) continue;
    const treccani = p.space === 'treccani';
    p.outside = treccani ? rng.int(3, 30) : rng.int(15, 150);
    if (s.isolated) continue;
    const links = new Set<PageDraft>();
    const spacePool = spacePools.get(p.space) ?? [];
    const hubs = hubPages.get(p.space) ?? [];
    if (s.hub) {
      for (const t of rng.sample(spacePool, rng.int(30, 80))) links.add(t);
      for (const t of hubs) if (t !== p && rng.chance(0.6)) links.add(t);
    } else {
      const pool = pools.get(`${String(s.community)}|${p.space}`) ?? [];
      const k = treccani ? rng.int(2, 8) : rng.int(4, 14);
      for (const t of rng.sample(pool, k + 1)) if (t.subject !== s && links.size < k) links.add(t);
      for (const t of rng.sample(spacePool, rng.int(0, 2))) if (t.subject !== s) links.add(t);
      for (const t of hubs) if (rng.chance(treccani ? 0.15 : 0.3)) links.add(t);
    }
    p.links = [...links];
  }

  // Sessions: themed walks along links, then one visit for each page no walk reached.
  const sessions: VisitDraft[][] = [];
  const walkable = new Map<number, PageDraft[]>();
  for (const p of pages) {
    if (p.subject.isolated || p.subject.hub) continue;
    const list = walkable.get(p.subject.community) ?? [];
    list.push(p);
    walkable.set(p.subject.community, list);
  }
  const reached = new Set<PageDraft>();
  const interestTotal = interest.reduce((a, b) => a + b, 0);
  const visitTarget = pages.length * 2;
  let walked = 0;
  while (walked < visitTarget && walkable.size > 0) {
    let r = rng.next() * interestTotal;
    let c = 0;
    while (c < themeCount - 1 && r >= at(interest, c)) r -= at(interest, c++);
    const pool = walkable.get(c);
    if (!pool) continue;
    const length = Math.min(30, 1 + Math.floor(rng.exp(4)));
    let current = rng.pick(pool);
    const session: VisitDraft[] = [{ page: current, how: rng.chance(0.5) ? 'typed' : 'other', from: undefined, gap: 0 }];
    for (let i = 1; i < length; i++) {
      const gap = Math.min(20 * MINUTE, 10_000 + Math.floor(rng.exp(150_000)));
      let next: PageDraft;
      let how: VisitHow;
      let from: PageDraft | undefined;
      if (current.links.length > 0 && rng.chance(0.7)) {
        next = rng.pick(current.links);
        const r2 = rng.next();
        how = r2 < 0.8 ? 'link' : 'newtab';
        // A link opened in a new tab, read from Chrome's history, has lost its origin.
        from = r2 < 0.6 || (r2 >= 0.8 && r2 < 0.9) ? current : undefined;
      } else {
        next = rng.pick(pool);
        how = rng.chance(0.6) ? 'typed' : 'other';
        from = undefined;
      }
      session.push({ page: next, how, from, gap });
      current = next;
    }
    for (const v of session) reached.add(v.page);
    walked += session.length;
    sessions.push(session);
  }
  for (const p of pages) {
    if (reached.has(p)) continue;
    const visits = p.subject.isolated ? rng.int(1, 3) : 1;
    for (let i = 0; i < visits; i++) sessions.push([{ page: p, how: rng.chance(0.5) ? 'typed' : 'other', from: undefined, gap: 0 }]);
  }

  // Lay the sessions out in time, never overlapping, at random moments of the span.
  rng.shuffle(sessions);
  const starts = sessions.map(() => start + Math.floor(rng.next() * (end - start - DAY))).sort((a, b) => a - b);
  const visitDrafts: { draft: VisitDraft; time: number }[] = [];
  let clock = start;
  sessions.forEach((session, i) => {
    let t = Math.max(at(starts, i), clock + 5 * MINUTE);
    for (const v of session) {
      t += v.gap;
      v.page.times.push(t);
      visitDrafts.push({ draft: v, time: t });
    }
    clock = t;
  });

  // Il Post articles are dated by when they were first read.
  for (const p of pages) {
    if (p.space !== 'ilpost') continue;
    const first = Math.min(...p.times) - (rng.chance(0.3) ? DAY : 0);
    const d = new Date(first);
    const date = `${String(d.getUTCFullYear())}/${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())}`;
    p.key = `ilpost:${date}/${p.slug}`;
    p.url = `https://www.ilpost.it/${date}/${p.slug}/`;
  }

  // Records.
  const titleHashes = new Set<number>();
  for (const p of pages) {
    titleHashes.add(hash53(p.key));
    if (p.aliasKey !== undefined) titleHashes.add(hash53(p.aliasKey));
  }
  const recent = end - 90 * DAY;
  const visits: Visit[] = visitDrafts.map(({ draft: v, time }) => {
    let source: VisitSource;
    if (time >= recent) source = v.from !== undefined || rng.chance(0.7) ? 'live' : 'history';
    else if (v.from) source = rng.chance(0.7) ? 'v1' : 'live';
    else source = rng.pick<VisitSource>(['v1', 'takeout', 'takeout', 'history']);
    const visit: Visit = { page: v.page.key, time, how: v.how, source };
    if (v.from) visit.from = v.from.key;
    return visit;
  });

  const archivePages: Page[] = [];
  const facts: Facts[] = [];
  const aliases: Alias[] = [];
  const community = new Map<string, number>();
  for (const p of pages) {
    const s = p.subject;
    const firstVisit = Math.min(...p.times);
    const page: Page = {
      key: p.key,
      site: siteOf(p.space),
      kind: 'article',
      url: p.url,
      title: p.title,
      firstVisit,
      lastVisit: Math.max(...p.times),
      visitCount: p.times.length,
    };
    if (p.space === 'wiki-it') page.lang = 'it';
    if (p.space === 'wiki-en') page.lang = 'en';
    archivePages.push(page);
    community.set(p.key, s.community);
    if (p.aliasKey !== undefined) aliases.push({ alias: p.aliasKey, key: p.key });
    if (!s.enriched) continue;

    const linkHashes: number[] = p.links.map((t) => (t.aliasKey !== undefined && rng.chance(0.5) ? hash53(t.aliasKey) : hash53(t.key)));
    for (let i = 0; i < p.outside; i++) {
      let h = rng.hash();
      while (titleHashes.has(h)) h = rng.hash();
      linkHashes.push(h);
    }
    rng.shuffle(linkHashes);
    const own = [hash53(p.key)];
    if (p.aliasKey !== undefined) own.push(hash53(p.aliasKey));
    const f: Facts = {
      key: p.key,
      rawTopics: {},
      categories: [],
      tags: p.tags,
      concepts: p.concepts,
      linkHashes: Float64Array.from(linkHashes),
      titleHashes: Float64Array.from(own),
      status: 'done',
      fetchedAt: firstVisit + rng.int(1, 72) * 60 * MINUTE,
      version: 1,
    };
    if (s.qid !== undefined) f.qid = s.qid;
    if (p.space === 'wiki-it' || p.space === 'wiki-en') {
      f.rawTopics = rawTopics(rng, s);
      if (rng.chance(0.7)) f.description = at(DESCRIPTIONS[s.topic], p.space === 'wiki-it' ? 0 : 1);
    } else if (p.space === 'treccani') {
      f.categories = rng.sample(TRECCANI_CATEGORIES[s.topic], rng.int(1, 2));
    } else {
      f.categories = [ILPOST_CATEGORIES[s.topic]];
    }
    facts.push(f);
  }

  const keysOf = (keep: (s: SubjectDraft) => boolean): string[] => pages.filter((p) => keep(p.subject)).map((p) => p.key);
  return {
    archive: { pages: archivePages, visits, aliases, facts, overrides: [], removed: [], reading: [] },
    truth: {
      subjects: subjects.length,
      communities,
      community,
      hubs: keysOf((s) => s.hub),
      isolated: keysOf((s) => s.isolated),
      noFacts: keysOf((s) => !s.enriched),
    },
  };
}

function makeName(rng: Random): string {
  let name = '';
  const count = rng.int(2, 3);
  for (let i = 0; i < count; i++) name += rng.pick(SYLLABLES);
  return capitalise(name + rng.pick(ENDINGS));
}

function doubleConsonant(name: string): string {
  const i = name.slice(1).search(/[lrtns][aeiou]/);
  if (i < 0) return `${name}h`;
  const at1 = i + 1;
  return name.slice(0, at1) + name.charAt(at1) + name.slice(at1);
}

/**
 * Wikimedia's topics for a Wikipedia article: its theme's, often a second one, sometimes a place
 * or "Biography" scoring as high (the cases BRIEF.md section 9 ranks last), and none for 10 %.
 */
function rawTopics(rng: Random, s: SubjectDraft): Record<string, number> {
  const topics: Record<string, number> = {};
  if (!s.hub && rng.chance(0.1)) return topics;
  const round = (x: number): number => Math.round(x * 1000) / 1000;
  topics[rng.pick(UPSTREAM[s.topic])] = round(rng.between(0.55, 0.97));
  if (rng.chance(0.4)) {
    const other = rng.pick(TOPICS.filter((t) => t !== s.topic));
    topics[rng.pick(UPSTREAM[other])] = round(rng.between(0.1, 0.5));
  }
  if (s.topic !== 'places' && rng.chance(0.25)) topics[rng.pick(UPSTREAM.places)] = round(rng.between(0.3, 0.9));
  if (s.person) topics[BIOGRAPHY] = round(rng.between(0.6, 0.95));
  return topics;
}

// ---------------------------------------------------------------------------------------------
// Presets

export type ArchivePreset = 'small' | 'medium' | 'large';

/** Subjects per preset. `large` is the archive of the budgets of BRIEF.md section 12. */
export const ARCHIVE_PRESETS: Record<ArchivePreset, number> = { small: 200, medium: 2_000, large: 10_000 };

export function archivePreset(name: ArchivePreset, seed: number | string = 1): GeneratedArchive {
  return generateArchive({ seed, subjects: ARCHIVE_PRESETS[name] });
}

// ---------------------------------------------------------------------------------------------
// A browser history, as `chrome.history` would return it

/** The transitions of Chrome's history that the generator uses. */
export type HistoryTransition = 'link' | 'typed' | 'auto_bookmark' | 'generated' | 'form_submit' | 'reload';

export interface HistoryVisit {
  time: number;
  transition: HistoryTransition;
  /** The URL of the referring visit, for a link followed in the same tab. */
  referrer?: string;
}

export interface HistoryEntry {
  url: string;
  title: string;
  visits: HistoryVisit[];
}

export interface HistoryOptions {
  seed: number | string;
  /** All entries, on every host. */
  entries: number;
  /** Entries on Wikipedia, Treccani and Il Post. */
  onSites: number;
  /** Chrome keeps about 90 days. */
  spanDays?: number;
  end?: number;
}

export interface GeneratedHistory {
  /** In no particular order, as a history search returns them. */
  entries: HistoryEntry[];
  /** The archive the on-site entries describe, `#section` entries aside. */
  archive: Archive;
  /** The page key of each on-site entry's URL, `#section` and mobile forms included. */
  keyOf: Map<string, string>;
}

const FOREIGN_HOSTS: readonly string[] = [
  'www.quotidiano-di-prova.example', 'posta.example', 'video.example', 'negozio.example', 'forum.example',
  'meteo.example', 'banca.example', 'mappe.example', 'blog.example', 'documenti.example', 'social.example',
];

/** Hosts that look like ours and are not: the site filter must leave them out. */
const NEAR_MISSES: readonly ((name: string, i: number) => string)[] = [
  (name) => `https://it.wikiquote.org/wiki/${name}`,
  (name) => `https://it.wiktionary.org/wiki/${name.toLowerCase()}`,
  (_, i) => `https://www.wikidata.org/wiki/Q${String(970000000 + i)}`,
  (name) => `https://commons.wikimedia.org/wiki/File:${name}.jpg`,
  (name) => `https://wikipedia.example/wiki/${name}`,
  (name) => `https://www.treccani.it.example/enciclopedia/${name.toLowerCase()}/`,
  (name) => `https://ilpost.example/2026/01/02/${name.toLowerCase()}/`,
];

/** A history of `entries` URLs, `onSites` of them on our sites, for the import tests. */
export function generateHistory(options: HistoryOptions): GeneratedHistory {
  const rng = new Random(`history:${String(options.seed)}`);
  const end = options.end ?? DEFAULT_END;
  const spanDays = options.spanDays ?? 85;
  const start = end - spanDays * DAY;
  // A `#section` jump makes its own entry (BRIEF.md section 3).
  const fragments = Math.round(options.onSites * 0.02);
  const needed = options.onSites - fragments;

  let subjects = Math.ceil(needed / 1.15);
  let generated = generateArchive({ seed: options.seed, subjects, spanDays, end });
  while (generated.archive.pages.length < needed) {
    subjects = Math.ceil(subjects * 1.1);
    generated = generateArchive({ seed: options.seed, subjects, spanDays, end });
  }
  const full = generated.archive;
  const kept = [...full.pages].sort((a, b) => b.lastVisit - a.lastVisit || (a.key < b.key ? -1 : 1)).slice(0, needed);
  const keep = new Set(kept.map((p) => p.key));
  const pages = full.pages.filter((p) => keep.has(p.key));
  const visits = full.visits
    .filter((v) => keep.has(v.page))
    .map((v): Visit => {
      if (v.from === undefined || keep.has(v.from)) return v;
      return { page: v.page, time: v.time, how: v.how, source: v.source };
    });
  const archive: Archive = {
    pages,
    visits,
    aliases: full.aliases.filter((a) => keep.has(a.key)),
    facts: full.facts.filter((f) => keep.has(f.key)),
    overrides: [],
    removed: [],
    reading: [],
  };

  const entries: HistoryEntry[] = [];
  const keyOf = new Map<string, string>();
  const urlOf = new Map<string, string>();
  const byPage = new Map<string, HistoryVisit[]>();
  for (const p of pages) {
    const mobile = p.site === 'wikipedia' && rng.chance(0.05);
    const url = mobile && p.lang !== undefined ? wikiUrl(p.lang, p.title, true) : p.url;
    urlOf.set(p.key, url);
    keyOf.set(url, p.key);
  }
  for (const v of visits) {
    const list = byPage.get(v.page) ?? [];
    const visit: HistoryVisit = { time: v.time, transition: v.how === 'typed' ? 'typed' : v.how === 'other' ? 'generated' : 'link' };
    if (v.how === 'link' && v.from !== undefined) {
      const referrer = urlOf.get(v.from);
      if (referrer !== undefined) visit.referrer = referrer;
    }
    list.push(visit);
    byPage.set(v.page, list);
  }
  const suffix: Record<SiteId, string> = { wikipedia: ' - Wikipedia', treccani: ' - Treccani', ilpost: ' - Il Post', custom: '' };
  for (const p of pages) {
    const url = urlOf.get(p.key) ?? p.url;
    entries.push({ url, title: p.title + suffix[p.site], visits: byPage.get(p.key) ?? [] });
  }
  const wikiPages = pages.filter((p) => p.site === 'wikipedia');
  for (const p of rng.sample(wikiPages, fragments)) {
    const base = urlOf.get(p.key) ?? p.url;
    const url = `${base}#${rng.pick(SECTIONS)}`;
    const after = rng.pick(byPage.get(p.key) ?? []).time;
    keyOf.set(url, p.key);
    entries.push({ url, title: p.title + suffix[p.site], visits: [{ time: after + rng.int(5, 60) * 1000, transition: 'link', referrer: base }] });
  }

  const foreign = options.entries - entries.length;
  for (let i = 0; i < foreign; i++) {
    const name = makeName(rng);
    const url = rng.chance(0.03)
      ? `${rng.pick(NEAR_MISSES)(name, i)}?n=${i.toString(36)}`
      : `https://${rng.pick(FOREIGN_HOSTS)}/${slugify(name)}-${i.toString(36)}`;
    const visits: HistoryVisit[] = [];
    const count = Math.min(6, 1 + Math.floor(rng.exp(0.8)));
    for (let k = 0; k < count; k++) {
      const time = start + Math.floor(rng.next() * (end - start));
      visits.push({ time, transition: rng.pick<HistoryTransition>(['link', 'link', 'typed', 'generated', 'auto_bookmark', 'form_submit']) });
      if (rng.chance(0.1)) visits.push({ time: time + rng.int(2, 120) * 1000, transition: 'reload' });
    }
    visits.sort((a, b) => a.time - b.time);
    entries.push({ url, title: `${name} | ${url.split('/')[2] ?? ''}`, visits });
  }
  rng.shuffle(entries);
  return { entries, archive, keyOf };
}

/** The history of the import budget of BRIEF.md section 12: 20,000 entries, 5,000 on our sites. */
export function historyPreset(seed: number | string = 1): GeneratedHistory {
  return generateHistory({ seed, entries: 20_000, onSites: 5_000 });
}

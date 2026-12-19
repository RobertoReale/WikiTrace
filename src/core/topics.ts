// Topics (BRIEF.md section 9): a closed list, so that colours and filters stay stable, and the
// choice of one topic per page. Wikimedia's article topics come by their upstream names, as
// `facts.rawTopics` holds them; Treccani's categories and Il Post's main category go through the
// tables below. The owner's override always wins (PLAN.md section 2, invariant 7).
//
// Steps 1 to 4 of the choice look at the page alone (`chooseTopic`); step 5 looks at its
// neighbours (`neighbourTopic`), which only the graph build knows; step 6 is `unsorted`.

import type { Facts, Override, SiteId, TopicId } from './types';

export interface Topic {
  id: TopicId;
  name: string;
}

/** The closed list, in the order the interface shows it. */
export const TOPICS: readonly Topic[] = [
  { id: 'arts', name: 'Arts & literature' },
  { id: 'media', name: 'Music, film & media' },
  { id: 'thought', name: 'Philosophy & religion' },
  { id: 'history', name: 'History & war' },
  { id: 'society', name: 'Politics & society' },
  { id: 'economy', name: 'Economy & transport' },
  { id: 'science', name: 'Science & mathematics' },
  { id: 'life', name: 'Life & medicine' },
  { id: 'tech', name: 'Technology' },
  { id: 'places', name: 'Places' },
  { id: 'sports', name: 'Sports & games' },
];

/** A page no step could give a topic: drawn in grey and counted in the interface. */
export const UNSORTED = 'unsorted';

/** The topic a page ends with. */
export type PageTopic = TopicId | typeof UNSORTED;

const TOPIC_IDS: ReadonlySet<string> = new Set(TOPICS.map((topic) => topic.id));

export function isTopicId(value: unknown): value is TopicId {
  return typeof value === 'string' && TOPIC_IDS.has(value);
}

/** The interface's name of a topic, `Unsorted` included. */
export function topicName(topic: PageTopic): string {
  return TOPICS.find((candidate) => candidate.id === topic)?.name ?? 'Unsorted';
}

// ---- Wikimedia's topics ----

/**
 * What an upstream topic says. A biography says who, not what about: it is no topic of the list,
 * and counts only when nothing else does (`ownTopic`).
 */
export type UpstreamMeaning = TopicId | 'biography';

/**
 * Every name of Wikimedia's article topic taxonomy, as the model writes it, and what it means
 * here. The names were checked against https://www.mediawiki.org/wiki/ORES/Articletopic
 * (docs/decisions.md, task 3.6).
 */
export const UPSTREAM_TOPICS: Readonly<Record<string, UpstreamMeaning>> = {
  'Culture.Biography.Biography*': 'biography',
  'Culture.Biography.Women': 'biography',
  'Culture.Food_and_drink': 'arts',
  'Culture.Internet_culture': 'media',
  'Culture.Linguistics': 'arts',
  'Culture.Literature': 'arts',
  'Culture.Media.Media*': 'media',
  'Culture.Media.Books': 'media',
  'Culture.Media.Entertainment': 'media',
  'Culture.Media.Films': 'media',
  'Culture.Media.Music': 'media',
  'Culture.Media.Radio': 'media',
  'Culture.Media.Software': 'media',
  'Culture.Media.Television': 'media',
  'Culture.Media.Video_games': 'sports',
  'Culture.Performing_arts': 'arts',
  'Culture.Philosophy_and_religion': 'thought',
  'Culture.Sports': 'sports',
  'Culture.Visual_arts.Visual_arts*': 'arts',
  'Culture.Visual_arts.Architecture': 'arts',
  'Culture.Visual_arts.Comics_and_Anime': 'arts',
  'Culture.Visual_arts.Fashion': 'arts',
  'Geography.Geographical': 'places',
  'Geography.Regions.Africa.Africa*': 'places',
  'Geography.Regions.Africa.Central_Africa': 'places',
  'Geography.Regions.Africa.Eastern_Africa': 'places',
  'Geography.Regions.Africa.Northern_Africa': 'places',
  'Geography.Regions.Africa.Southern_Africa': 'places',
  'Geography.Regions.Africa.Western_Africa': 'places',
  'Geography.Regions.Americas.Central_America': 'places',
  'Geography.Regions.Americas.North_America': 'places',
  'Geography.Regions.Americas.South_America': 'places',
  'Geography.Regions.Asia.Asia*': 'places',
  'Geography.Regions.Asia.Central_Asia': 'places',
  'Geography.Regions.Asia.East_Asia': 'places',
  'Geography.Regions.Asia.North_Asia': 'places',
  'Geography.Regions.Asia.South_Asia': 'places',
  'Geography.Regions.Asia.Southeast_Asia': 'places',
  'Geography.Regions.Asia.West_Asia': 'places',
  'Geography.Regions.Europe.Europe*': 'places',
  'Geography.Regions.Europe.Eastern_Europe': 'places',
  'Geography.Regions.Europe.Northern_Europe': 'places',
  'Geography.Regions.Europe.Southern_Europe': 'places',
  'Geography.Regions.Europe.Western_Europe': 'places',
  'Geography.Regions.Oceania': 'places',
  'History_and_Society.Business_and_economics': 'economy',
  'History_and_Society.Education': 'society',
  'History_and_Society.History': 'history',
  'History_and_Society.Military_and_warfare': 'history',
  'History_and_Society.Politics_and_government': 'society',
  'History_and_Society.Society': 'society',
  'History_and_Society.Transportation': 'economy',
  'STEM.STEM*': 'science',
  'STEM.Biology': 'life',
  'STEM.Chemistry': 'science',
  'STEM.Computing': 'tech',
  'STEM.Earth_and_environment': 'science',
  'STEM.Engineering': 'tech',
  'STEM.Libraries_&_Information': 'tech',
  'STEM.Mathematics': 'science',
  'STEM.Medicine_&_Health': 'life',
  'STEM.Physics': 'science',
  'STEM.Space': 'science',
  'STEM.Technology': 'tech',
};

/** Unknown names already logged: one line per name, not one per page. */
const logged = new Set<string>();

/**
 * What an upstream name means; undefined, logged once, for a name the taxonomy does not have:
 * Wikimedia may rename a topic, and a page must not take a wrong one meanwhile.
 */
export function upstreamMeaning(name: string): UpstreamMeaning | undefined {
  const meaning = Object.hasOwn(UPSTREAM_TOPICS, name) ? UPSTREAM_TOPICS[name] : undefined;
  if (meaning === undefined && !logged.has(name)) {
    logged.add(name);
    console.warn(`WikiTrace: unknown Wikimedia topic "${name}", ignored`);
  }
  return meaning;
}

/** The least score a raw topic needs to count. */
export const MIN_SCORE = 0.5;

/** The topic a page's raw topics give and its score; undefined when none does. */
export interface ScoredTopic {
  topic: TopicId;
  score: number;
}

/**
 * Step 2: the topic with the highest score of at least 0.5. `places` and biographies count only
 * when nothing else qualifies: a battle is also "Europe", a composer is also a "Biography". When
 * only they qualify, the higher wins, and a biography that wins gives no topic, so that the next
 * steps decide what the person was about. Ties go to the topic first in `TOPICS`.
 */
export function ownTopic(rawTopics: Readonly<Record<string, number>>): ScoredTopic | undefined {
  const best = new Map<UpstreamMeaning, number>();
  for (const [name, score] of Object.entries(rawTopics)) {
    if (!(score >= MIN_SCORE)) continue;
    const meaning = upstreamMeaning(name);
    if (meaning !== undefined) best.set(meaning, Math.max(best.get(meaning) ?? 0, score));
  }
  const ranked = (meanings: readonly UpstreamMeaning[]): { meaning: UpstreamMeaning; score: number } | undefined => {
    let top: { meaning: UpstreamMeaning; score: number } | undefined;
    for (const meaning of meanings) {
      const score = best.get(meaning);
      if (score !== undefined && (top === undefined || score > top.score)) top = { meaning, score };
    }
    return top;
  };
  const top = ranked(TOPICS.map((topic) => topic.id).filter((id) => id !== 'places')) ?? ranked(['places', 'biography']);
  return top === undefined || top.meaning === 'biography' ? undefined : { topic: top.meaning, score: top.score };
}

// ---- Treccani and Il Post ----

/** Labels as the tables write them: composed, trimmed, single spaces, lower case. */
export function normalLabel(label: string): string {
  return label.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('it');
}

function table(entries: Readonly<Record<TopicId, readonly string[]>>): ReadonlyMap<string, TopicId> {
  return new Map(
    (Object.entries(entries) as [TopicId, readonly string[]][]).flatMap(([topic, labels]) => labels.map((label) => [normalLabel(label), topic] as const)),
  );
}

/**
 * Il Post's main categories (`facts.categories` of an article). A section that says how, not
 * what about ("Video", "Podcast"), is left out.
 */
export const ILPOST_CATEGORIES = table({
  arts: ['Cultura', 'Libri', 'Arte', 'Moda', 'Cibo', 'Design', 'Architettura', 'Teatro'],
  media: ['Cinema', 'Musica', 'TV', 'Televisione', 'Media', 'Spettacoli', 'Internet culture'],
  thought: ['Religione', 'Religioni', 'Filosofia'],
  history: ['Storia', 'Flashback'],
  society: ['Italia', 'Mondo', 'Politica', 'Società', 'Giustizia', 'Scuola', 'Istruzione', 'Diritti'],
  economy: ['Economia', 'Lavoro', 'Consumismi', 'Trasporti', 'Finanza'],
  science: ['Scienza', 'Ambiente', 'Spazio', 'Clima'],
  life: ['Salute', 'Medicina', 'Animali'],
  tech: ['Tecnologia', 'Internet', 'Informatica'],
  places: ['Viaggi', 'Geografia'],
  sports: ['Sport', 'Calcio', 'Videogiochi', 'Giochi'],
});

/** Treccani's broad categories (`cat1`): used when no narrower one is in the table. */
export const TRECCANI_GENERAL = table({
  arts: ['Arte', 'Arti', 'Arti visive', 'Architettura', 'Letteratura', 'Lingua', 'Linguistica', 'Teatro', 'Danza', 'Gastronomia', 'Moda'],
  media: ['Musica', 'Cinema', 'Spettacolo', 'Televisione', 'Comunicazione', 'Giornalismo'],
  thought: ['Filosofia', 'Religione', 'Religioni', 'Teologia', 'Mitologia'],
  history: ['Storia', 'Archeologia'],
  society: ['Diritto', 'Politica', 'Società', 'Scienze sociali', 'Sociologia', 'Antropologia', 'Pedagogia', 'Istruzione'],
  economy: ['Economia', 'Finanza', 'Trasporti', 'Commercio'],
  science: ['Scienze', 'Scienza', 'Scienze della Terra', 'Ambiente'],
  life: ['Medicina', 'Biologia', 'Scienze della vita'],
  tech: ['Tecnologia', 'Tecnica', 'Informatica', 'Ingegneria'],
  places: ['Geografia'],
  sports: ['Sport', 'Giochi'],
});

/** Treccani's narrower categories (`cat2`), which say more than the broad one above them. */
export const TRECCANI_SPECIFIC = table({
  arts: ['Pittura', 'Scultura', 'Poesia', 'Narrativa', 'Grammatica'],
  media: ['Fotografia', 'Radio', 'Fumetto'],
  thought: ['Etica', 'Logica', 'Cristianesimo', 'Ebraismo', 'Islam', 'Buddhismo'],
  history: ['Storia antica', 'Storia medievale', 'Storia moderna', 'Storia contemporanea', 'Storia militare'],
  society: ['Diritto civile', 'Diritto penale', 'Diritto costituzionale', 'Scienza politica'],
  economy: [],
  science: ['Fisica', 'Chimica', 'Matematica', 'Astronomia', 'Geologia', 'Meteorologia', 'Statistica'],
  life: ['Botanica', 'Zoologia', 'Genetica', 'Anatomia', 'Farmacologia', 'Biochimica'],
  tech: ['Elettronica', 'Telecomunicazioni', 'Meccanica'],
  places: [],
  sports: [],
});

/**
 * Step 4: Il Post's main category, or Treccani's `cat1`/`cat2` through the tables, narrower
 * categories first; the first category in the table wins. Undefined for any other site.
 */
export function siteTopic(site: SiteId, categories: readonly string[]): TopicId | undefined {
  const tables = site === 'ilpost' ? [ILPOST_CATEGORIES] : site === 'treccani' ? [TRECCANI_SPECIFIC, TRECCANI_GENERAL] : [];
  for (const labels of tables) {
    for (const category of categories) {
      const topic = labels.get(normalLabel(category));
      if (topic !== undefined) return topic;
    }
  }
  return undefined;
}

// ---- The choice, steps 1 to 4 ----

/** What the choice reads about one page. */
export interface TopicPage {
  key: string;
  site: SiteId;
  facts?: Pick<Facts, 'qid' | 'rawTopics' | 'categories'> | undefined;
  override?: Pick<Override, 'topic'> | undefined;
}

/** Which step gave a page its topic, so that the interface can say why. */
export type TopicReason = 'override' | 'own' | 'same-subject' | 'site' | 'neighbours' | 'unsorted';

export interface TopicChoice {
  topic: PageTopic;
  reason: TopicReason;
}

/**
 * The topic each Wikidata item's Wikipedia articles give by themselves (steps 1 and 2), for step
 * 3. Where articles of one item disagree, the owner's override wins, then the highest score;
 * ties go to the first key in code-unit order, so the answer does not depend on the order of
 * `pages`.
 */
export function subjectTopics(pages: Iterable<TopicPage>): Map<string, TopicId> {
  const best = new Map<string, { topic: TopicId; rank: number; key: string }>();
  for (const page of pages) {
    const qid = page.facts?.qid;
    if (page.site !== 'wikipedia' || qid === undefined) continue;
    const override = page.override?.topic;
    const own = override === undefined && page.facts !== undefined ? ownTopic(page.facts.rawTopics) : undefined;
    const topic = override ?? own?.topic;
    if (topic === undefined) continue;
    // An override ranks above any score, which is at most 1.
    const rank = override !== undefined ? 2 : (own?.score ?? 0);
    const current = best.get(qid);
    if (current === undefined || rank > current.rank || (rank === current.rank && page.key < current.key)) {
      best.set(qid, { topic, rank, key: page.key });
    }
  }
  return new Map([...best].map(([qid, { topic }]) => [qid, topic]));
}

/**
 * Steps 1 to 4 for one page: the owner's override, its own raw topics, the topic of the
 * Wikipedia article with the same `qid` (`bySubject`, from `subjectTopics`), and the tables of
 * Treccani and Il Post. Undefined when none gives one: step 5 (`neighbourTopic`) and step 6
 * (`UNSORTED`) are left to the graph build.
 */
export function chooseTopic(page: TopicPage, bySubject: ReadonlyMap<string, TopicId>): TopicChoice | undefined {
  const override = page.override?.topic;
  if (override !== undefined && isTopicId(override)) return { topic: override, reason: 'override' };
  const facts = page.facts;
  if (facts === undefined) return undefined;
  const own = ownTopic(facts.rawTopics);
  if (own !== undefined) return { topic: own.topic, reason: 'own' };
  const same = facts.qid === undefined ? undefined : bySubject.get(facts.qid);
  if (same !== undefined) return { topic: same, reason: 'same-subject' };
  const fromSite = siteTopic(page.site, facts.categories);
  if (fromSite !== undefined) return { topic: fromSite, reason: 'site' };
  return undefined;
}

// ---- Steps 5 and 6 ----

/** The fewest neighbours with a topic that step 5 listens to. */
export const MIN_NEIGHBOURS = 3;

/**
 * Step 5: the topic more than half of the neighbours that have one agree on, if at least three
 * have one. Neighbours that have none are not counted. Pure, for the graph build: it takes the
 * topics steps 1 to 4 gave the neighbours, so that the answer does not depend on which page is
 * looked at first.
 */
export function neighbourTopic(neighbours: Iterable<TopicId | undefined>): TopicId | undefined {
  const counts = new Map<TopicId, number>();
  let known = 0;
  for (const topic of neighbours) {
    if (topic === undefined) continue;
    known++;
    counts.set(topic, (counts.get(topic) ?? 0) + 1);
  }
  if (known < MIN_NEIGHBOURS) return undefined;
  for (const [topic, count] of counts) if (count * 2 > known) return topic;
  return undefined;
}

/** Steps 5 and 6 after a page's own steps: its neighbours' majority, or `unsorted`. */
export function finalTopic(own: TopicChoice | undefined, neighbours: Iterable<TopicId | undefined>): TopicChoice {
  if (own !== undefined) return own;
  const majority = neighbourTopic(neighbours);
  return majority === undefined ? { topic: UNSORTED, reason: 'unsorted' } : { topic: majority, reason: 'neighbours' };
}

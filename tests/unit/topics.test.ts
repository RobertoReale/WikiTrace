// Topics (src/core/topics.ts, BRIEF.md section 9): the closed list, Wikimedia's names mapped onto
// it, the tables for Il Post and Treccani, and the choice of one topic per page. The pages and
// scores are invented.

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chooseTopic,
  finalTopic,
  neighbourTopic,
  ownTopic,
  siteTopic,
  subjectTopics,
  TOPICS,
  UNSORTED,
  UPSTREAM_TOPICS,
  upstreamMeaning,
  type TopicPage,
} from '../../src/core/topics';
import type { SiteId, TopicId } from '../../src/core/types';

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Every leaf of Wikimedia's article topic taxonomy, written out here independently of the
 * module (https://www.mediawiki.org/wiki/ORES/Articletopic), with the topic BRIEF.md section 9
 * gives it.
 */
const EXPECTED: Record<string, TopicId | 'biography'> = {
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

function wiki(key: string, rawTopics: Record<string, number>, qid?: string, topic?: TopicId): TopicPage {
  const page: TopicPage = { key, site: 'wikipedia', facts: { rawTopics, categories: [], ...(qid === undefined ? {} : { qid }) } };
  if (topic !== undefined) page.override = { topic };
  return page;
}

function onSite(site: SiteId, key: string, categories: string[], qid?: string): TopicPage {
  return { key, site, facts: { rawTopics: {}, categories, ...(qid === undefined ? {} : { qid }) } };
}

describe('the closed list', () => {
  it('has the eleven topics of BRIEF.md section 9, each once', () => {
    expect(TOPICS.map((topic) => topic.id)).toEqual(['arts', 'media', 'thought', 'history', 'society', 'economy', 'science', 'life', 'tech', 'places', 'sports']);
    expect(new Set(TOPICS.map((topic) => topic.name)).size).toBe(TOPICS.length);
  });
});

describe('upstream names', () => {
  it('maps every name of the 64 in the taxonomy, as the brief says', () => {
    expect(Object.keys(EXPECTED)).toHaveLength(64);
    for (const [name, meaning] of Object.entries(EXPECTED)) expect([name, upstreamMeaning(name)]).toEqual([name, meaning]);
    expect(Object.keys(UPSTREAM_TOPICS).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it('gives every topic of the list at least one upstream name', () => {
    const reached = new Set(Object.values(UPSTREAM_TOPICS));
    for (const topic of TOPICS) expect(reached.has(topic.id)).toBe(true);
  });

  it('logs an unknown name once and ignores it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(upstreamMeaning('STEM.Alchemy')).toBeUndefined();
    expect(ownTopic({ 'STEM.Alchemy': 0.99, 'Culture.Literature': 0.6 })).toEqual({ topic: 'arts', score: 0.6 });
    expect(ownTopic({ 'STEM.Alchemy': 0.99 })).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('STEM.Alchemy');
  });

  it('is not fooled by names of Object.prototype', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(upstreamMeaning('constructor')).toBeUndefined();
    expect(upstreamMeaning('__proto__')).toBeUndefined();
  });
});

describe('step 2: a page\'s own raw topics', () => {
  it('takes the highest score of at least 0.5', () => {
    expect(ownTopic({ 'STEM.Physics': 0.62, 'STEM.Chemistry': 0.91 })).toEqual({ topic: 'science', score: 0.91 });
    expect(ownTopic({ 'STEM.Physics': 0.55, 'Culture.Literature': 0.8 })).toEqual({ topic: 'arts', score: 0.8 });
    expect(ownTopic({ 'STEM.Physics': 0.49 })).toBeUndefined();
    expect(ownTopic({ 'STEM.Physics': 0.5 })).toEqual({ topic: 'science', score: 0.5 });
    expect(ownTopic({})).toBeUndefined();
  });

  it('a battle is history, though it is also Europe, with a higher score', () => {
    const battle = { 'Geography.Regions.Europe.Western_Europe': 0.93, 'History_and_Society.Military_and_warfare': 0.71, 'History_and_Society.History': 0.64 };
    expect(ownTopic(battle)).toEqual({ topic: 'history', score: 0.71 });
    expect(chooseTopic(wiki('wiki:en:Battle of Nowhere', battle), new Map())).toEqual({ topic: 'history', reason: 'own' });
  });

  it('a composer is music, though they are also a biography, with a higher score', () => {
    const composer = { 'Culture.Biography.Biography*': 0.97, 'Culture.Media.Music': 0.66, 'Geography.Regions.Europe.Southern_Europe': 0.58 };
    expect(ownTopic(composer)).toEqual({ topic: 'media', score: 0.66 });
    expect(chooseTopic(wiki('wiki:it:Compositore inventato', composer), new Map())).toEqual({ topic: 'media', reason: 'own' });
  });

  it('places count when nothing else qualifies', () => {
    expect(ownTopic({ 'Geography.Geographical': 0.8, 'STEM.Physics': 0.3 })).toEqual({ topic: 'places', score: 0.8 });
    expect(ownTopic({ 'Geography.Geographical': 0.8, 'Culture.Biography.Biography*': 0.6 })).toEqual({ topic: 'places', score: 0.8 });
  });

  it('a page that is only a biography gets no topic of its own, so the next steps decide', () => {
    expect(ownTopic({ 'Culture.Biography.Biography*': 0.95, 'Culture.Biography.Women': 0.7 })).toBeUndefined();
    expect(ownTopic({ 'Culture.Biography.Biography*': 0.95, 'Geography.Regions.Europe.Southern_Europe': 0.6 })).toBeUndefined();
    const person = wiki('wiki:it:Persona inventata', { 'Culture.Biography.Biography*': 0.95 }, 'Q900000101');
    const english = wiki('wiki:en:Invented Person', { 'Culture.Philosophy_and_religion': 0.7 }, 'Q900000101');
    expect(chooseTopic(person, subjectTopics([person, english]))).toEqual({ topic: 'thought', reason: 'same-subject' });
  });

  it('two upstream names of one topic count by the best of them, not their sum', () => {
    // Summed, physics and chemistry (0.6 + 0.6) would beat literature (0.9).
    expect(ownTopic({ 'STEM.Physics': 0.6, 'STEM.Chemistry': 0.6, 'Culture.Literature': 0.9 })).toEqual({ topic: 'arts', score: 0.9 });
  });

  it('breaks a tie by the order of the list, whatever the order of the names', () => {
    expect(ownTopic({ 'STEM.Physics': 0.7, 'Culture.Literature': 0.7 })?.topic).toBe('arts');
    expect(ownTopic({ 'Culture.Literature': 0.7, 'STEM.Physics': 0.7 })?.topic).toBe('arts');
  });
});

describe('step 3: the Wikipedia article with the same qid', () => {
  it('gives an Italian page without topics the topic of the English article', () => {
    const italian = wiki('wiki:it:Dante inventato', {}, 'Q900000102');
    const english = wiki('wiki:en:Invented Dante', { 'Culture.Philosophy_and_religion': 0.81 }, 'Q900000102');
    const bySubject = subjectTopics([italian, english]);
    expect(chooseTopic(italian, bySubject)).toEqual({ topic: 'thought', reason: 'same-subject' });
    expect(chooseTopic(english, bySubject)).toEqual({ topic: 'thought', reason: 'own' });
  });

  it('gives a Treccani entry matched to the item the topic of its article, before its own categories', () => {
    const article = wiki('wiki:it:Entropia inventata', { 'STEM.Physics': 0.9 }, 'Q900000103');
    const entry = onSite('treccani', 'treccani:enciclopedia/entropia', ['Diritto'], 'Q900000103');
    expect(chooseTopic(entry, subjectTopics([article, entry]))).toEqual({ topic: 'science', reason: 'same-subject' });
  });

  it('prefers an article the owner gave a topic, then the highest score, whatever the order', () => {
    const a = wiki('wiki:it:A', { 'STEM.Physics': 0.6 }, 'Q900000104');
    const b = wiki('wiki:en:B', { 'Culture.Literature': 0.9 }, 'Q900000104');
    const c = wiki('wiki:fr:C', { 'STEM.Physics': 0.95 }, 'Q900000104', 'sports');
    expect(subjectTopics([a, b]).get('Q900000104')).toBe('arts');
    expect(subjectTopics([b, a]).get('Q900000104')).toBe('arts');
    expect(subjectTopics([a, b, c]).get('Q900000104')).toBe('sports');
    expect(subjectTopics([c, b, a]).get('Q900000104')).toBe('sports');
  });

  it('learns nothing from pages of other sites', () => {
    const entry = { ...onSite('treccani', 'treccani:enciclopedia/x', [], 'Q900000105'), override: { topic: 'arts' as const } };
    expect(subjectTopics([entry]).size).toBe(0);
  });
});

describe('step 4: Il Post and Treccani', () => {
  it('reads Il Post\'s main category through its table', () => {
    expect(siteTopic('ilpost', ['Economia'])).toBe('economy');
    expect(siteTopic('ilpost', ['Sport'])).toBe('sports');
    expect(siteTopic('ilpost', ['Video', 'Scienza'])).toBe('science');
    expect(siteTopic('ilpost', ['Video'])).toBeUndefined();
    expect(chooseTopic(onSite('ilpost', 'ilpost:2026/11/30/x', [' tecnologia ']), new Map())).toEqual({ topic: 'tech', reason: 'site' });
  });

  it('reads Treccani\'s cat2 before its cat1', () => {
    expect(siteTopic('treccani', ['Scienze', 'Fisica'])).toBe('science');
    expect(siteTopic('treccani', ['Scienze', 'Botanica'])).toBe('life');
    expect(siteTopic('treccani', ['Diritto', 'Diritto civile'])).toBe('society');
    expect(siteTopic('treccani', ['Storia', 'Storia della pesca inventata'])).toBe('history');
    expect(siteTopic('treccani', ['Categoria inventata'])).toBeUndefined();
  });

  it('keeps each table to its own site', () => {
    expect(siteTopic('treccani', ['Flashback'])).toBeUndefined();
    expect(siteTopic('wikipedia', ['Fisica'])).toBeUndefined();
  });
});

describe('step 1: the owner\'s override', () => {
  it('wins over everything', () => {
    const owned = { ...wiki('wiki:it:Fisica inventata', { 'STEM.Physics': 0.99 }, 'Q900000106'), override: { topic: 'sports' as const } };
    const other = wiki('wiki:en:Invented Physics', { 'STEM.Physics': 0.99 }, 'Q900000106');
    expect(chooseTopic(owned, subjectTopics([other]))).toEqual({ topic: 'sports', reason: 'override' });
    const entry = { ...onSite('treccani', 'treccani:enciclopedia/y', ['Scienze', 'Fisica'], 'Q900000106'), override: { topic: 'arts' as const } };
    expect(chooseTopic(entry, subjectTopics([other]))).toEqual({ topic: 'arts', reason: 'override' });
    const unread: TopicPage = { key: 'ilpost:2026/11/30/z', site: 'ilpost', override: { topic: 'life' } };
    expect(chooseTopic(unread, new Map())).toEqual({ topic: 'life', reason: 'override' });
    expect(finalTopic(chooseTopic(unread, new Map()), ['arts', 'arts', 'arts'])).toEqual({ topic: 'life', reason: 'override' });
  });

  it('an override without a topic (a v1 category kept as text) is no topic', () => {
    const page: TopicPage = { ...wiki('wiki:it:X', { 'STEM.Physics': 0.8 }), override: {} };
    expect(chooseTopic(page, new Map())).toEqual({ topic: 'science', reason: 'own' });
  });
});

describe('steps 5 and 6: neighbours, then unsorted', () => {
  it('takes the majority of at least three neighbours with a topic', () => {
    expect(neighbourTopic(['arts', 'arts', 'science'])).toBe('arts');
    expect(neighbourTopic(['arts', 'arts', undefined, undefined])).toBeUndefined();
    expect(neighbourTopic(['arts', 'arts', 'science', 'science'])).toBeUndefined();
    expect(neighbourTopic(['arts', 'arts', 'science', 'tech'])).toBeUndefined();
    expect(neighbourTopic(['arts', 'arts', 'arts', 'science', 'tech'])).toBe('arts');
    expect(neighbourTopic([])).toBeUndefined();
  });

  it('a page no step gives a topic is unsorted', () => {
    const page = onSite('custom', 'custom:example.org/x', []);
    expect(chooseTopic(page, new Map())).toBeUndefined();
    expect(finalTopic(chooseTopic(page, new Map()), ['tech', 'tech', 'tech'])).toEqual({ topic: 'tech', reason: 'neighbours' });
    expect(finalTopic(chooseTopic(page, new Map()), ['tech'])).toEqual({ topic: UNSORTED, reason: 'unsorted' });
    expect(chooseTopic({ key: 'wiki:it:Y', site: 'wikipedia' }, new Map())).toBeUndefined();
  });
});

// The sentence that says why each connection exists (src/core/reasons.ts, PLAN.md task 5.2,
// invariant 5): every edge type in its singular and plural forms, the inferred forms of a trail,
// from both ends, with names kept apart from the text so that the interface writes them as text.

import { describe, expect, it } from 'vitest';
import { reasonOf, reasonText, times, type Connection, type ReasonPart } from '../../src/core/reasons';

const say = (connection: Connection): string => reasonText(reasonOf(connection));

describe('trail', () => {
  it('says how many times you opened it from the other subject, singular and plural', () => {
    expect(say({ type: 'trail', direction: 'in', other: 'Entropia', times: 1, inferred: 0 })).toBe('You opened it from Entropia once');
    expect(say({ type: 'trail', direction: 'in', other: 'Entropia', times: 2, inferred: 0 })).toBe('You opened it from Entropia twice');
    expect(say({ type: 'trail', direction: 'in', other: 'Entropia', times: 3, inferred: 0 })).toBe('You opened it from Entropia 3 times');
    expect(say({ type: 'trail', direction: 'in', other: 'Entropia', times: 1200, inferred: 0 })).toBe('You opened it from Entropia 1,200 times');
  });

  it('says the other way round when it led to the other subject', () => {
    expect(say({ type: 'trail', direction: 'out', other: 'Calore', times: 1, inferred: 0 })).toBe('You opened Calore from it once');
    expect(say({ type: 'trail', direction: 'out', other: 'Calore', times: 4, inferred: 0 })).toBe('You opened Calore from it 4 times');
  });

  it('says "probably" when every visit of the trail was inferred, singular and plural', () => {
    expect(say({ type: 'trail', direction: 'in', other: 'Entropia', times: 0, inferred: 1 })).toBe('You probably opened it from Entropia once');
    expect(say({ type: 'trail', direction: 'in', other: 'Entropia', times: 0, inferred: 5 })).toBe('You probably opened it from Entropia 5 times');
    expect(say({ type: 'trail', direction: 'out', other: 'Calore', times: 0, inferred: 2 })).toBe('You probably opened Calore from it twice');
  });

  it('adds the inferred visits to the recorded ones as "probably" more', () => {
    expect(say({ type: 'trail', direction: 'in', other: 'Entropia', times: 3, inferred: 1 })).toBe('You opened it from Entropia 3 times, and probably 1 more time');
    expect(say({ type: 'trail', direction: 'in', other: 'Entropia', times: 1, inferred: 2 })).toBe('You opened it from Entropia once, and probably 2 more times');
  });
});

describe('link', () => {
  it('says which article links to which, one way or both', () => {
    expect(say({ type: 'link', direction: 'in', other: 'Dante Alighieri' })).toBe('Dante Alighieri links to it');
    expect(say({ type: 'link', direction: 'out', other: 'Firenze' })).toBe('It links to Firenze');
    // Both ways: two links, the plural verb.
    expect(say({ type: 'link', direction: 'both', other: 'Beatrice' })).toBe('Beatrice and it link to each other');
  });
});

describe('about', () => {
  it('on the article, names the tag and how many other articles have it, singular and plural', () => {
    expect(say({ type: 'about', direction: 'out', other: 'Ucraina', articles: 1 })).toBe('Tagged Ucraina');
    expect(say({ type: 'about', direction: 'out', other: 'Ucraina', articles: 2 })).toBe('Tagged Ucraina, like 1 other article');
    expect(say({ type: 'about', direction: 'out', other: 'Ucraina', articles: 7 })).toBe('Tagged Ucraina, like 6 other articles');
  });

  it('on the subject the tag is, names the article and how many articles have the tag', () => {
    expect(say({ type: 'about', direction: 'in', other: 'Kiev d\'inverno', articles: 1 })).toBe('Kiev d\'inverno is tagged with it');
    expect(say({ type: 'about', direction: 'in', other: 'Kiev d\'inverno', articles: 3 })).toBe('Kiev d\'inverno is tagged with it, one of 3 articles with that tag');
  });
});

describe('shared', () => {
  it('lists the tags shared, singular and plural', () => {
    expect(say({ type: 'shared', other: 'Il grano', tags: ['ucraina'] })).toBe('Shares the tag ucraina with Il grano');
    expect(say({ type: 'shared', other: 'Il grano', tags: ['grano', 'ucraina'] })).toBe('Shares the tags grano and ucraina with Il grano');
    expect(say({ type: 'shared', other: 'Il grano', tags: ['export', 'grano', 'ucraina'] })).toBe('Shares the tags export, grano and ucraina with Il grano');
  });
});

describe('the parts of a sentence', () => {
  it('keeps titles and tags apart from the text, as they were written', () => {
    const title = 'Prova <img src=x onerror=alert(1)>';
    const parts: ReasonPart[] = reasonOf({ type: 'trail', direction: 'in', other: title, times: 2, inferred: 0 });
    expect(parts).toEqual(['You ', 'opened it from ', { name: title }, ' twice']);
    expect(reasonOf({ type: 'shared', other: 'B', tags: ['x', 'y'] })).toEqual(['Shares ', 'the tags ', { name: 'x' }, ' and ', { name: 'y' }, ' with ', { name: 'B' }]);
  });

  it('counts in words up to two', () => {
    expect([1, 2, 3].map(times)).toEqual(['once', 'twice', '3 times']);
  });
});

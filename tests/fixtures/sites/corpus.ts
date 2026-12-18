// The invented content of the fixture sites. Titles are Italian or English, as on the real sites;
// every text, id, score and date is made up. Wikidata ids start at Q900000001, beyond the real
// ones, and no text is copied from a real page.

export type Lang = 'it' | 'en';

export interface WikiArticle {
  title: string;
  pageid: number;
  qid?: string;
  description?: string;
  disambiguation?: boolean;
  /** A free image file name: a page prop the product does not use, which a parser must skip. */
  image?: string;
  /** Wikimedia's article topics with their score out of 1000, as `weighted_tags` holds them. */
  topics: Record<string, number>;
  /** Other `weighted_tags` that are not topics, which a parser must skip. */
  otherTags?: string[];
  /** Paragraphs. `[[Title]]` or `[[Title|text]]` is a link, as in wikitext. */
  text: string[];
}

export interface WikiRedirect {
  title: string;
  pageid: number;
  target: string;
}

export interface Wiki {
  articles: WikiArticle[];
  redirects: WikiRedirect[];
}

/** 1,200 links: more than two calls of `prop=links` at the limit of 500 can carry. */
const quantities = Array.from(
  { length: 1200 },
  (_, i) => `[[Grandezza di prova ${String(i + 1).padStart(4, '0')}]]`,
);

export const wikis: Record<Lang, Wiki> = {
  it: {
    articles: [
      {
        title: 'Entropia',
        pageid: 2001,
        qid: 'Q900000001',
        description: 'grandezza che misura quanto un sistema ha già perso della sua capacità di cambiare',
        topics: { 'STEM.Physics': 912, 'STEM.Chemistry': 431 },
        otherTags: ['recommendation.link/exists|1'],
        text: [
          "L'entropia è una grandezza inventata per questa prova: cresce quando il [[calore]] passa da un corpo caldo a uno freddo.",
          'Se ne occupa la [[Termodinamica]], ma anche la vecchia [[Teoria del calore]] ne parlava. Vedi anche [[Disordine]].',
        ],
      },
      {
        title: 'Calore',
        pageid: 2002,
        qid: 'Q900000002',
        description: 'energia che passa da un corpo a un altro per differenza di temperatura',
        image: 'Ferro_di_prova_arroventato.jpg',
        topics: { 'STEM.Physics': 803 },
        text: [
          'Il calore di questa prova passa sempre dal corpo più caldo al più freddo, e così fa crescere l\'[[Entropia|entropia]].',
          'La sua unità di misura è descritta in [[Unità di misura del calore]].',
        ],
      },
      {
        title: 'Termodinamica',
        pageid: 2003,
        qid: 'Q900000003',
        description: 'ramo della fisica che studia energia, lavoro e calore',
        topics: { 'STEM.Physics': 950, 'STEM.Engineering': 512 },
        text: [
          "La termodinamica di prova ha tre principi; il secondo riguarda l'[[Entropia]] e il passaggio del [[Calore]].",
        ],
      },
      {
        title: 'Disordine',
        pageid: 2005,
        qid: 'Q900000005',
        description: 'pagina di disambiguazione',
        disambiguation: true,
        topics: {},
        text: ['Disordine può riferirsi a:', '[[Entropia]], in fisica;', '[[Disordine (psicologia)]], in psicologia.'],
      },
      {
        title: 'Canto del viandante',
        pageid: 2006,
        qid: 'Q900000006',
        description: 'poemetto anonimo inventato per le prove',
        topics: {},
        text: ['Il Canto del viandante è un poemetto immaginario in dodici strofe, senza autore noto.'],
      },
      {
        title: 'Torre di Valmora',
        pageid: 2007,
        qid: 'Q900000007',
        description: 'torre medievale immaginaria',
        topics: {},
        text: ['La Torre di Valmora è una torre di guardia che esiste solo in queste prove.'],
      },
      {
        title: 'Elenco di grandezze di prova',
        pageid: 2008,
        qid: 'Q900000008',
        topics: { 'STEM.Physics': 700, 'STEM.STEM*': 640 },
        text: [
          "Questo elenco ha più collegamenti di quanti una sola chiamata all'API possa restituire.",
          '[[Entropia]], [[Calore]], [[Teoria del calore]].',
          quantities.join(', ') + '.',
        ],
      },
    ],
    redirects: [{ title: 'Teoria del calore', pageid: 2004, target: 'Calore' }],
  },
  en: {
    articles: [
      {
        title: 'Entropy',
        pageid: 3001,
        qid: 'Q900000001',
        description: 'invented quantity used by the test fixtures',
        topics: { 'STEM.Physics': 930 },
        text: ['In this test fixture, entropy grows whenever [[heat]] flows; see [[Thermodynamics]].'],
      },
      {
        title: 'Heat',
        pageid: 3002,
        qid: 'Q900000002',
        description: 'energy in transit, in the test fixtures',
        topics: { 'STEM.Physics': 790 },
        text: ['Heat, as invented here, always raises the [[Entropy|entropy]] of the whole.'],
      },
      {
        title: 'Thermodynamics',
        pageid: 3003,
        qid: 'Q900000003',
        topics: { 'STEM.Physics': 940 },
        text: ['A made-up branch of physics about [[Entropy]] and [[Heat]].'],
      },
      {
        title: "Wanderer's Song",
        pageid: 3006,
        qid: 'Q900000006',
        description: 'invented anonymous poem',
        topics: { 'Culture.Literature': 880 },
        text: ['An imaginary poem of twelve stanzas, by nobody in particular.'],
      },
    ],
    redirects: [],
  },
};

/** What the per-page topic model answers for pages whose own topics are missing. */
export const modelTopics: Record<string, { topic: string; score: number }[]> = {
  'it:Canto del viandante': [
    { topic: 'Culture.Literature', score: 0.74 },
    { topic: 'Culture.Biography.Biography*', score: 0.12 },
  ],
  'it:Torre di Valmora': [
    { topic: 'Geography.Regions.Europe.Southern_Europe', score: 0.81 },
    { topic: 'History_and_Society.History', score: 0.56 },
  ],
};

export interface TreccaniEntry {
  /** The path segment after `/enciclopedia/`, without the final slash. */
  slug: string;
  title: string;
  opera: string;
  type: string;
  categories: { cat1_label: string; cat2_label: string; cat3_label: string }[];
  tags: { label: string }[];
  /** HTML, with links to other entries. */
  content: string;
}

export const treccaniEntries: TreccaniEntry[] = [
  {
    slug: 'entropia',
    title: 'entropia',
    opera: 'Enciclopedia on line',
    type: 'lemma',
    categories: [{ cat1_label: 'Scienze', cat2_label: 'Fisica', cat3_label: 'Termodinamica' }],
    tags: [{ label: 'termodinamica' }, { label: 'calore' }],
    content:
      '<p>Grandezza inventata per le prove, legata al <a href="/enciclopedia/calore/">calore</a> che passa tra due corpi.</p>',
  },
  {
    slug: 'entropia_(Enciclopedia-della-Scienza-e-della-Tecnica)',
    title: 'Entropia',
    opera: 'Enciclopedia della Scienza e della Tecnica',
    type: 'lemma',
    categories: [{ cat1_label: 'Scienze', cat2_label: 'Fisica', cat3_label: 'Meccanica statistica' }],
    tags: [{ label: 'meccanica statistica' }],
    content:
      '<p>Una seconda voce sullo stesso lemma, in un\'altra opera: vedi <a href="/enciclopedia/entropia/">entropia</a>.</p>',
  },
  {
    slug: 'calore',
    title: 'calore',
    opera: 'Enciclopedia on line',
    type: 'lemma',
    categories: [{ cat1_label: 'Scienze', cat2_label: 'Fisica', cat3_label: 'Termodinamica' }],
    tags: [{ label: 'temperatura' }],
    content: '<p>Energia di prova che fa crescere l\'<a href="/enciclopedia/entropia/">entropia</a>.</p>',
  },
  {
    // Filed under the wrong category on purpose: the real site has such entries.
    slug: 'torre-di-valmora',
    title: 'TORRE DI VALMORA',
    opera: 'Enciclopedia Italiana',
    type: 'lemma',
    categories: [{ cat1_label: 'Diritto', cat2_label: 'Diritto civile', cat3_label: 'Proprietà' }],
    tags: [{ label: 'torri' }, { label: 'medioevo' }],
    content: '<p>Torre immaginaria, descritta solo per le prove.</p>',
  },
];

export interface IlPostArticle {
  /** `/<yyyy>/<mm>/<dd>/<slug>/` */
  path: string;
  title: string;
  mainCategory: string;
  taxonomy: { name: string; taxonomy: 'post_tag' | 'category' }[];
  paragraphs: string[];
}

export const ilPostArticles: IlPostArticle[] = [
  {
    path: '/2026/03/14/fabbrica-di-biciclette-valmora/',
    title: 'Chiude la fabbrica di biciclette di Valmora',
    mainCategory: 'Economia',
    taxonomy: [
      { name: 'biciclette', taxonomy: 'post_tag' },
      { name: 'crisi industria', taxonomy: 'post_tag' },
      { name: 'Economia', taxonomy: 'category' },
    ],
    paragraphs: ['Una notizia inventata per le prove: la fabbrica immaginaria chiuderà a fine anno.'],
  },
  {
    path: '/2026/07/02/estate-calda-termodinamica/',
    title: "Perché d'estate il caffè si raffredda più lentamente",
    mainCategory: 'Scienza',
    taxonomy: [
      { name: 'termodinamica', taxonomy: 'post_tag' },
      { name: 'calore', taxonomy: 'post_tag' },
      { name: 'Scienza', taxonomy: 'category' },
    ],
    paragraphs: ['Una spiegazione inventata per le prove, con poca fisica e molto caffè.'],
  },
];

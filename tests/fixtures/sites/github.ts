// A fake GitHub for sync (PLAN.md task 6.6): the Gist endpoints of api.github.com that sync
// uses, and gist.githubusercontent.com, which serves a file of any revision whole. It keeps state:
// one per bench server, which every browser of a test shares, as two devices share the owner's
// account; and one per unit test, through `fetch`. No test calls the real GitHub.
//
// It answers as the REST API documents (https://docs.github.com/en/rest/gists/gists): files are
// listed by name, the API returns at most `truncateAbove` characters of a file's content, the
// real API one megabyte, with `truncated: true` and a `raw_url` that names the revision; a Gist
// of more than 300 files lists the first 300 and says `truncated` at the top; `null` deletes a
// file; a token it does not know, or one revoked, gets 401.

import { randomBytes } from 'node:crypto';
import { deriveKey, fromBase64 } from '../../../src/core/crypto';
import { MANIFEST_FILE, readManifest, unsealArchive } from '../../../src/core/sync';
import { UnknownRequest, type FixtureRequest, type FixtureResponse } from './site';

export const GITHUB_API_HOST = 'api.github.com';
export const GIST_RAW_HOST = 'gist.githubusercontent.com';
export const GITHUB_HOSTS = [GITHUB_API_HOST, GIST_RAW_HOST] as const;

/** What the API lists of a Gist's files before it says the list is cut. */
const MAX_LISTED_FILES = 300;

interface Revision {
  version: string;
  files: Map<string, string>;
}

interface FakeGist {
  id: string;
  owner: string;
  description: string;
  public: boolean;
  createdAt: string;
  updatedAt: string;
  /** Newest first, as the API's `history`. */
  revisions: Revision[];
}

/** A request the fake received: the bench's log has more, a unit test only this. */
export interface GitHubRequest {
  method: string;
  host: string;
  path: string;
  /** The parsed JSON body of a write. */
  body?: unknown;
}

interface Hold {
  method: string;
  path?: RegExp;
  reached: () => void;
  released: Promise<void>;
}

function reply(status: number, value: unknown, headers: Record<string, string> = {}): FixtureResponse {
  return { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers }, body: JSON.stringify(value) };
}

function hex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class FakeGitHub {
  /** Every request, in order. */
  readonly requests: GitHubRequest[] = [];
  /** Characters of a file's content the API returns; beyond them, `truncated` and the raw address. */
  truncateAbove = 1024 * 1024;
  /** Every Gist ever made, including deleted ones' ids, so that an id is never given twice. */
  private readonly gists = new Map<string, FakeGist>();
  private readonly tokens = new Map<string, string>();
  private readonly holds: Hold[] = [];
  private clock = Date.UTC(2026, 11, 22, 9, 0, 0);

  /** An account and the token that acts for it. */
  addAccount(login: string, token: string): void {
    this.tokens.set(token, login);
  }

  /** The token stops working, as one revoked or expired. */
  revoke(token: string): void {
    this.tokens.delete(token);
  }

  /** The ids of an account's Gists, oldest first. */
  gistsOf(login: string): string[] {
    return [...this.gists.values()].filter((gist) => gist.owner === login).map((gist) => gist.id);
  }

  /** A Gist's files now, by name. */
  files(id: string): Map<string, string> {
    return new Map(this.gist(id).revisions[0]?.files);
  }

  /** How many revisions a Gist has: one more for every write. */
  revisionCount(id: string): number {
    return this.gist(id).revisions.length;
  }

  /** Changes a Gist's files behind the API's back: a test's way to damage one, or delete a part. */
  tamper(id: string, change: (files: Map<string, string>) => void): void {
    const gist = this.gist(id);
    const files = this.files(id);
    change(files);
    this.commit(gist, files);
  }

  /** A Gist that is not the archive's: one of the account's own, with files of its own. */
  addGist(login: string, files: Record<string, string>): string {
    return this.create(login, 'notes', false, new Map(Object.entries(files))).id;
  }

  /**
   * Holds the next request with this method, and a path that matches, until `release` is called:
   * what another device does meanwhile happens between its pull and its push. `reached` resolves
   * when the request arrives.
   */
  hold(method: string, path?: RegExp): { reached: Promise<void>; release: () => void } {
    let reached!: () => void;
    let release!: () => void;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    this.holds.push({ method, ...(path === undefined ? {} : { path }), reached, released });
    return { reached: arrived, release };
  }

  /** Answers a request to either host; throws `UnknownRequest` for anything the fake does not know. */
  async answer(request: FixtureRequest): Promise<FixtureResponse> {
    const path = `${request.url.pathname}${request.url.search}`;
    const logged: GitHubRequest = { method: request.method, host: request.host, path };
    if (request.body !== '') {
      try {
        logged.body = JSON.parse(request.body);
      } catch {
        logged.body = request.body;
      }
    }
    this.requests.push(logged);
    const index = this.holds.findIndex((hold) => hold.method === request.method && (hold.path === undefined || hold.path.test(path)));
    const held = index >= 0 ? this.holds.splice(index, 1)[0] : undefined;
    if (held !== undefined) {
      held.reached();
      await held.released;
    }
    if (request.host === GIST_RAW_HOST) return this.raw(request);
    if (request.host === GITHUB_API_HOST) return this.api(request, logged.body);
    throw new UnknownRequest(`${request.host} is not GitHub`);
  }

  /** `fetch` on the fake, for unit tests: any other host is an error, so nothing reaches the network. */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.protocol !== 'https:' || !(GITHUB_HOSTS as readonly string[]).includes(url.hostname)) throw new Error(`the fake GitHub was asked for ${url.href}`);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => (headers[name] = value));
    const body = typeof init?.body === 'string' ? init.body : '';
    const answer = await this.answer({ method: init?.method ?? 'GET', host: url.hostname, url, headers, body });
    return new Response(answer.body ?? null, { status: answer.status, headers: answer.headers ?? {} });
  };

  // -------------------------------------------------------------------------------------------

  private gist(id: string): FakeGist {
    const gist = this.gists.get(id);
    if (gist === undefined) throw new Error(`no Gist ${id}`);
    return gist;
  }

  /** GitHub's times have whole seconds; each write here takes one, so that times differ. */
  private tick(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  private create(owner: string, description: string, open: boolean, files: Map<string, string>): FakeGist {
    const time = this.tick();
    const gist: FakeGist = { id: hex(16), owner, description, public: open, createdAt: time, updatedAt: time, revisions: [{ version: hex(20), files }] };
    this.gists.set(gist.id, gist);
    return gist;
  }

  private commit(gist: FakeGist, files: Map<string, string>): void {
    gist.revisions.unshift({ version: hex(20), files });
    gist.updatedAt = this.tick();
  }

  private rawUrl(gist: FakeGist, version: string, name: string): string {
    return `https://${GIST_RAW_HOST}/${gist.owner}/${gist.id}/raw/${version}/${encodeURIComponent(name)}`;
  }

  /** A Gist as the API describes it: with its files' content, or, in a list, without. */
  private describe(gist: FakeGist, withContent: boolean): Record<string, unknown> {
    const revision = gist.revisions[0];
    if (revision === undefined) throw new Error('a Gist without a revision');
    const names = [...revision.files.keys()].sort();
    const files: Record<string, unknown> = {};
    for (const name of names.slice(0, MAX_LISTED_FILES)) {
      const text = revision.files.get(name) ?? '';
      const file: Record<string, unknown> = { filename: name, type: 'text/plain', language: 'Text', raw_url: this.rawUrl(gist, revision.version, name), size: Buffer.byteLength(text) };
      if (withContent) {
        const cut = text.length > this.truncateAbove;
        Object.assign(file, { truncated: cut, content: cut ? text.slice(0, this.truncateAbove) : text });
      }
      files[name] = file;
    }
    return {
      id: gist.id,
      url: `https://${GITHUB_API_HOST}/gists/${gist.id}`,
      description: gist.description,
      public: gist.public,
      owner: { login: gist.owner },
      files,
      created_at: gist.createdAt,
      updated_at: gist.updatedAt,
      truncated: names.length > MAX_LISTED_FILES,
      ...(withContent ? { history: gist.revisions.map((entry) => ({ version: entry.version, user: { login: gist.owner } })) } : {}),
    };
  }

  private raw(request: FixtureRequest): FixtureResponse {
    if (request.method !== 'GET') throw new UnknownRequest('the raw host answers only GET');
    const match = /^\/([^/]+)\/([0-9a-f]+)\/raw\/([0-9a-f]+)\/([^/]+)$/.exec(request.url.pathname);
    if (match === null || request.url.search !== '') throw new UnknownRequest('not a raw file address');
    const [, owner, id = '', version, name = ''] = match;
    const gist = this.gists.get(id);
    const text = gist !== undefined && gist.owner === owner ? gist.revisions.find((entry) => entry.version === version)?.files.get(decodeURIComponent(name)) : undefined;
    if (text === undefined) return { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: '404: Not Found' };
    return { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: text };
  }

  private api(request: FixtureRequest, body: unknown): FixtureResponse {
    const authorization = request.headers.authorization;
    const token = typeof authorization === 'string' ? /^(?:Bearer|token) (.+)$/.exec(authorization)?.[1] : undefined;
    if (token === undefined) return reply(401, { message: 'Requires authentication' });
    const login = this.tokens.get(token);
    if (login === undefined) return reply(401, { message: 'Bad credentials' });

    const { pathname, searchParams } = request.url;
    if (pathname === '/gists') {
      if (request.method === 'GET') return this.list(login, searchParams);
      if (request.method === 'POST' && request.url.search === '') return this.post(login, body);
    }
    const one = /^\/gists\/([0-9a-f]+)$/.exec(pathname);
    if (one?.[1] !== undefined && request.url.search === '') {
      const gist = this.gists.get(one[1]);
      if (request.method === 'GET') return gist === undefined ? reply(404, { message: 'Not Found' }) : reply(200, this.describe(gist, true));
      if (request.method === 'PATCH') return gist?.owner === login ? this.patch(gist, body) : reply(404, { message: 'Not Found' });
    }
    throw new UnknownRequest(`${request.method} ${pathname} is not in the fake GitHub`);
  }

  private list(login: string, params: URLSearchParams): FixtureResponse {
    for (const name of params.keys()) if (name !== 'per_page' && name !== 'page') throw new UnknownRequest(`parameter "${name}" is not in the fake GitHub`);
    const perPage = Math.min(Number(params.get('per_page') ?? '30'), 100);
    const page = Number(params.get('page') ?? '1');
    const own = [...this.gists.values()].filter((gist) => gist.owner === login).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return reply(200, own.slice((page - 1) * perPage, page * perPage).map((gist) => this.describe(gist, false)));
  }

  /** The files of a write, or a 422 for what GitHub refuses. */
  private changes(value: unknown): Map<string, string | null> | FixtureResponse {
    if (!isObject(value) || !isObject(value['files'])) return reply(422, { message: 'Validation Failed' });
    const changes = new Map<string, string | null>();
    for (const [name, file] of Object.entries(value['files'])) {
      if (file === null) changes.set(name, null);
      else if (isObject(file) && typeof file['content'] === 'string' && file['content'] !== '') changes.set(name, file['content']);
      else return reply(422, { message: 'Validation Failed', errors: [{ field: name, code: 'missing_field' }] });
    }
    return changes;
  }

  private post(login: string, body: unknown): FixtureResponse {
    const changes = this.changes(body);
    if (!(changes instanceof Map)) return changes;
    if (changes.size === 0 || [...changes.values()].includes(null)) return reply(422, { message: 'Validation Failed' });
    const fields = body as Record<string, unknown>;
    const gist = this.create(login, typeof fields['description'] === 'string' ? fields['description'] : '', fields['public'] === true, changes as Map<string, string>);
    return reply(201, this.describe(gist, true));
  }

  private patch(gist: FakeGist, body: unknown): FixtureResponse {
    const changes = this.changes(body);
    if (!(changes instanceof Map)) return changes;
    const files = this.files(gist.id);
    for (const [name, content] of changes) {
      if (content !== null) files.set(name, content);
      else if (!files.delete(name)) return reply(422, { message: 'Validation Failed', errors: [{ field: name, code: 'missing' }] });
    }
    if (files.size === 0) return reply(422, { message: 'Validation Failed' });
    this.commit(gist, files);
    return reply(200, this.describe(gist, true));
  }
}

/** The archive a Gist holds, opened with the passphrase as sync opens it: a test's way to see what was pushed. */
export async function openGist(files: ReadonlyMap<string, string>, passphrase: string): Promise<unknown> {
  const text = files.get(MANIFEST_FILE);
  if (text === undefined) throw new Error('the Gist holds no manifest');
  const manifest = readManifest(text);
  const key = await deriveKey(passphrase, fromBase64(manifest.kdf.salt), manifest.kdf.iterations);
  return JSON.parse(await unsealArchive(manifest, (name) => files.get(name), key));
}

// The bench's server: one local port that plays every fixture site over HTTPS. Chromium sends
// every host to it (`--host-resolver-rules`), so the Host header says which site is asked.
// It logs every request, can be told to answer 429, and records every request it has no
// fixture for as a violation, which fails the test. GitHub is a fake with state (`github`), one
// per server, which every browser of a test shares.

import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { FakeGitHub, GITHUB_HOSTS } from '../fixtures/sites/github';
import { sites as defaultSites, UnknownRequest, type FixtureResponse, type Site } from '../fixtures/sites/index';
import { selfSignedCertificate } from './cert';

export interface LoggedRequest {
  /** When it arrived, in milliseconds since the epoch, monotonic within a run. */
  readonly time: number;
  readonly host: string;
  readonly method: string;
  /** The path and query string, as sent. */
  readonly path: string;
  /** The status the bench answered with. */
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
}

export interface TooManyRequests {
  /** The `Retry-After` header in seconds; none if left out. */
  retryAfter?: number;
  /** How many of the next requests to the host get 429; all of them if left out. */
  times?: number;
}

/** The first byte of a TLS handshake. Anything else on the port is plain HTTP. */
const TLS_HANDSHAKE = 0x16;

export class BenchServer {
  readonly requests: LoggedRequest[] = [];
  readonly violations: string[] = [];
  readonly hosts: readonly string[];
  /** The fake api.github.com and gist.githubusercontent.com of this server. */
  readonly github = new FakeGitHub();
  /** The certificate's PEM, for Node clients that verify it. */
  readonly certificate: string;
  private readonly sites: Readonly<Record<string, Site>>;
  private readonly throttled = new Map<string, { retryAfter: number | undefined; remaining: number }>();
  private readonly sockets = new Set<Socket>();
  private readonly front = createNetServer((socket) => {
    this.accept(socket);
  });
  private readonly tls;
  private readonly plain = createHttpServer((request, response) => {
    void this.handle(request, response, 'http');
  });

  private constructor(sites: Readonly<Record<string, Site>>) {
    this.sites = sites;
    this.hosts = [...Object.keys(sites), ...GITHUB_HOSTS];
    const { cert, key } = selfSignedCertificate(this.hosts);
    this.certificate = cert;
    this.tls = createHttpsServer({ cert, key }, (request, response) => {
      void this.handle(request, response, 'https');
    });
  }

  /** Starts a server on a free port of 127.0.0.1. */
  static async start(sites: Readonly<Record<string, Site>> = defaultSites): Promise<BenchServer> {
    const server = new BenchServer(sites);
    await new Promise<void>((resolve, reject) => {
      server.front.once('error', reject);
      server.front.listen(0, '127.0.0.1', resolve);
    });
    return server;
  }

  get port(): number {
    return (this.front.address() as AddressInfo).port;
  }

  /** Answers the next requests to `host` with HTTP 429, as Wikimedia did to a burst. */
  tooManyRequests(host: string, options: TooManyRequests = {}): void {
    if (!(host in this.sites)) throw new Error(`${host} is not a fixture host`);
    this.throttled.set(host, { retryAfter: options.retryAfter, remaining: options.times ?? Infinity });
  }

  /** Stops answering 429 to `host`. */
  stopTooManyRequests(host: string): void {
    this.throttled.delete(host);
  }

  /** Throws, naming each, if any request had no fixture. */
  assertClean(): void {
    if (this.violations.length > 0) {
      throw new Error(
        `The bench received ${String(this.violations.length)} request(s) it has no fixture for. ` +
          `Tests must not reach any other host, path or query:\n  ${this.violations.join('\n  ')}`,
      );
    }
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.front.close(() => { resolve(); }));
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
    // Chromium opens speculative connections and drops them: a reset is not an error here.
    socket.on('error', () => undefined);
    socket.once('data', (chunk: Buffer) => {
      socket.pause();
      socket.unshift(chunk);
      (chunk[0] === TLS_HANDSHAKE ? this.tls : this.plain).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
  }

  private async handle(request: IncomingMessage, response: ServerResponse, scheme: 'http' | 'https'): Promise<void> {
    const time = performance.timeOrigin + performance.now();
    const host = (request.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
    const method = request.method ?? 'GET';
    const path = request.url ?? '/';
    const entry = { time, host, method, path, status: 0, headers: request.headers };
    this.requests.push(entry);

    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const answer = await this.answer(scheme, host, method, path, request.headers, Buffer.concat(chunks).toString('utf8'));
    entry.status = answer.status;
    const body = answer.body ?? '';
    response.writeHead(answer.status, { ...answer.headers, 'Content-Length': String(Buffer.byteLength(body)) });
    response.end(body);
  }

  private async answer(
    scheme: 'http' | 'https',
    host: string,
    method: string,
    path: string,
    headers: IncomingHttpHeaders,
    body: string,
  ): Promise<FixtureResponse> {
    const violation = (reason: string, status = 404): FixtureResponse => {
      const message = `${method} ${scheme}://${host}${path}: ${reason}`;
      this.violations.push(message);
      return { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: `WikiTrace bench: ${message}\n` };
    };
    const site = this.sites[host];
    const github = (GITHUB_HOSTS as readonly string[]).includes(host);
    if (site === undefined && !github) return violation('no fixture site for this host');
    if (scheme !== 'https') return violation('plain HTTP: every fixture site is HTTPS only');

    const throttle = this.throttled.get(host);
    if (throttle !== undefined && throttle.remaining > 0) {
      throttle.remaining -= 1;
      const retry: Record<string, string> =
        throttle.retryAfter === undefined ? {} : { 'Retry-After': String(throttle.retryAfter) };
      return { status: 429, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...retry }, body: 'Too Many Requests\n' };
    }

    try {
      const asked = { method, host, url: new URL(path, `https://${host}`), headers, body };
      return site !== undefined ? site(asked) : await this.github.answer(asked);
    } catch (error) {
      if (error instanceof UnknownRequest) return violation(error.message);
      return violation(`the fixture failed: ${error instanceof Error ? error.message : String(error)}`, 500);
    }
  }
}

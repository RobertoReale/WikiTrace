// A self-signed TLS certificate made at test time, so that no key is ever committed.
// Node can create keys and signatures but not certificates, and BRIEF.md section 4 allows no
// library for it, so the few DER structures of an X.509 certificate are encoded here by hand.

import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

export interface Certificate {
  /** The certificate, PEM. */
  cert: string;
  /** Its private key, PKCS #8 PEM. Lives only in memory. */
  key: string;
}

/** A tag-length-value triple, DER. */
function tlv(tag: number, ...contents: Buffer[]): Buffer {
  const body = Buffer.concat(contents);
  let length: Buffer;
  if (body.length < 0x80) {
    length = Buffer.from([body.length]);
  } else {
    const bytes: number[] = [];
    for (let n = body.length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256);
    length = Buffer.from([0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([Buffer.from([tag]), length, body]);
}

const sequence = (...contents: Buffer[]): Buffer => tlv(0x30, ...contents);
const set = (...contents: Buffer[]): Buffer => tlv(0x31, ...contents);
const explicit = (n: number, ...contents: Buffer[]): Buffer => tlv(0xa0 + n, ...contents);

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number);
  const bytes = [40 * first + second];
  for (const arc of rest) {
    const encoded = [arc % 128];
    for (let v = Math.floor(arc / 128); v > 0; v = Math.floor(v / 128)) encoded.unshift(0x80 | v % 128);
    bytes.push(...encoded);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** UTCTime, YYMMDDHHMMSSZ: valid for the years 1950–2049. */
function utcTime(date: Date): Buffer {
  const text = date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z';
  return tlv(0x17, Buffer.from(text, 'ascii'));
}

const ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const COMMON_NAME = '2.5.4.3';
const SUBJECT_ALT_NAME = '2.5.29.17';

/**
 * A certificate for `hosts`, valid from a day ago to a day from now, signed by its own key
 * (ECDSA P-256 with SHA-256).
 */
export function selfSignedCertificate(hosts: readonly string[]): Certificate {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serial = randomBytes(16);
  // Positive and minimally encoded: the first byte is between 0x40 and 0x7f.
  serial[0] = ((serial[0] ?? 0) & 0x3f) | 0x40;
  const name = sequence(
    set(sequence(oid(COMMON_NAME), tlv(0x0c, Buffer.from('WikiTrace test bench', 'utf8')))),
  );
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const tbs = sequence(
    explicit(0, tlv(0x02, Buffer.from([2]))), // version 3
    tlv(0x02, serial),
    sequence(oid(ECDSA_WITH_SHA256)),
    name,
    sequence(utcTime(new Date(now - day)), utcTime(new Date(now + day))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    explicit(
      3,
      sequence(
        sequence(
          oid(SUBJECT_ALT_NAME),
          // dNSName is [2] IMPLICIT IA5String.
          tlv(0x04, sequence(...hosts.map((host) => tlv(0x82, Buffer.from(host, 'ascii'))))),
        ),
      ),
    ),
  );
  // An EC signature from node:crypto is already the DER Ecdsa-Sig-Value X.509 expects.
  const signature = sign('sha256', tbs, privateKey);
  const der = sequence(tbs, sequence(oid(ECDSA_WITH_SHA256)), tlv(0x03, Buffer.from([0]), signature));
  const lines = der.toString('base64').match(/.{1,64}/g) ?? [];
  return {
    cert: ['-----BEGIN CERTIFICATE-----', ...lines, '-----END CERTIFICATE-----', ''].join('\n'),
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

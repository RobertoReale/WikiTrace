// What sync does to the archive before it leaves the browser (BRIEF.md section 13, PLAN.md task
// 6.6): gzip, then AES-GCM with a key derived from the owner's passphrase by PBKDF2-SHA-256, then
// base64, since a Gist holds text. WebCrypto and CompressionStream are web standards that Node
// has too, so this module stays testable in plain Node like the rest of `core/`.

/**
 * PBKDF2 rounds for a new key: what OWASP's Password Storage Cheat Sheet asks of PBKDF2-HMAC-SHA256.
 * About 0.15 s in Node on the owner's machine, once per sync. A Gist stores its own count, so
 * raising this later still opens what was written before.
 */
export const KDF_ITERATIONS = 600_000;
/** The most rounds a stored count may ask for: more would hang the browser on a damaged manifest. */
export const MAX_KDF_ITERATIONS = 10_000_000;
export const SALT_BYTES = 16;
/** AES-GCM's recommended nonce length. A new one for every push: a nonce is never used twice with one key. */
export const IV_BYTES = 12;

type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();

export function utf8(text: string): Bytes {
  return encoder.encode(text);
}

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** The key the passphrase gives with this salt and count; it can encrypt and decrypt, and never be read back. */
export async function deriveKey(passphrase: string, salt: Bytes, iterations: number = KDF_ITERATIONS): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', utf8(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function pipe(data: Bytes, stream: ReadableWritablePair<Bytes, Bytes>): Promise<Bytes> {
  const piped = new Blob([data]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

export function gzip(data: Bytes): Promise<Bytes> {
  return pipe(data, new CompressionStream('gzip'));
}

/** Throws on data that is not gzip. */
export function gunzip(data: Bytes): Promise<Bytes> {
  return pipe(data, new DecompressionStream('gzip'));
}

/** The key or the data is not the one the text was sealed with: AES-GCM cannot tell which. */
export class SealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealError';
  }
}

/**
 * `text`, gzipped, then encrypted with AES-GCM under `key` and `iv`. `bound` is authenticated
 * without being encrypted: the same `bound` must be given to open it.
 */
export async function seal(text: string, key: CryptoKey, iv: Bytes, bound: Bytes): Promise<Bytes> {
  const packed = await gzip(utf8(text));
  return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bound }, key, packed));
}

/** What `seal` sealed. Throws `SealError` for another key, IV or `bound`, or for data changed on the way. */
export async function unseal(data: Bytes, key: CryptoKey, iv: Bytes, bound: Bytes): Promise<string> {
  let packed: Bytes;
  try {
    packed = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: bound }, key, data));
  } catch {
    throw new SealError('the key does not open the data, or the data was changed');
  }
  // Authenticated data that is not gzip was sealed so by its writer: no key opens it better.
  return new TextDecoder('utf-8', { fatal: true }).decode(await gunzip(packed));
}

// Chunks of 32,768 bytes keep `String.fromCharCode`'s argument list far below engines' limits.
const CHUNK = 0x8000;

export function toBase64(data: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < data.length; start += CHUNK) {
    binary += String.fromCharCode(...data.subarray(start, start + CHUNK));
  }
  return btoa(binary);
}

/** The bytes of base64 text; throws on anything else. */
export function fromBase64(text: string): Bytes {
  const binary = atob(text);
  const data = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) data[index] = binary.charCodeAt(index);
  return data;
}

/** SHA-256 of the text's UTF-8 bytes, in lowercase hex. */
export async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(text)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** ASCII text in pieces of at most `size` characters, which are also bytes; one empty piece for empty text. */
export function splitText(text: string, size: number): string[] {
  if (!Number.isInteger(size) || size < 1) throw new RangeError(`a piece cannot hold ${String(size)} characters`);
  const pieces: string[] = [];
  for (let start = 0; start < text.length; start += size) pieces.push(text.slice(start, start + size));
  return pieces.length > 0 ? pieces : [''];
}

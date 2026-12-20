// The fingerprint a cached graph is filed under (PLAN.md task 4.4): a 64-bit hash of everything a
// build reads, so an unchanged archive opens from the cache and any change builds again. It
// hashes values, not their text: on `large`, a JSON text of the archive would take longer to make
// than the hash. Pure, no browser API.
//
// Two 32-bit lanes, each a multiply-xorshift of every 32-bit word fed to it, as cyrb53 does for
// text (src/core/hash.ts). The hash is not for security: it tells one archive from the next, and
// 64 bits leave a chance in about 10^19 that a change goes unnoticed.

/** What a value is, fed before it, so that `"1"`, `1` and `[1]` never hash alike. */
const Tag = {
  Undefined: 1,
  Null: 2,
  False: 3,
  True: 4,
  Number: 5,
  String: 6,
  Array: 7,
  Object: 8,
  Bytes: 9,
  Map: 10,
  Set: 11,
  Bigint: 12,
} as const;

const float = new Float64Array(1);
const words = new Uint32Array(float.buffer);

class Hasher {
  private h1 = 0x9e3779b9;
  private h2 = 0x85ebca6b;

  word(value: number): void {
    this.h1 = Math.imul(this.h1 ^ value, 2654435761);
    this.h1 ^= this.h1 >>> 15;
    this.h2 = Math.imul(this.h2 ^ value, 1597334677);
    this.h2 ^= this.h2 >>> 13;
  }

  number(value: number): void {
    // -0 and 0 are the same number to every reader of the archive; every NaN is the same NaN.
    float[0] = value === 0 ? 0 : Number.isNaN(value) ? Number.NaN : value;
    this.word(words[0] ?? 0);
    this.word(words[1] ?? 0);
  }

  string(value: string): void {
    this.word(value.length);
    for (let i = 0; i < value.length; i++) this.word(value.charCodeAt(i));
  }

  value(value: unknown): void {
    switch (typeof value) {
      case 'undefined':
        this.word(Tag.Undefined);
        return;
      case 'boolean':
        this.word(value ? Tag.True : Tag.False);
        return;
      case 'number':
        this.word(Tag.Number);
        this.number(value);
        return;
      case 'bigint':
        this.word(Tag.Bigint);
        this.string(value.toString(16));
        return;
      case 'string':
        this.word(Tag.String);
        this.string(value);
        return;
      case 'object':
        this.object(value);
        return;
      default:
        // Functions and symbols cannot be stored in IndexedDB.
        throw new TypeError(`Cannot fingerprint a ${typeof value}`);
    }
  }

  private object(value: object | null): void {
    if (value === null) {
      this.word(Tag.Null);
    } else if (ArrayBuffer.isView(value)) {
      // The type's name too: a Float64Array and a BigInt64Array of the same bytes are different values.
      this.word(Tag.Bytes);
      this.string(value.constructor.name);
      this.bytes(value);
    } else if (Array.isArray(value)) {
      this.word(Tag.Array);
      this.word(value.length);
      for (const item of value as unknown[]) this.value(item);
    } else if (value instanceof Map) {
      this.word(Tag.Map);
      this.word(value.size);
      for (const [key, item] of value as Map<unknown, unknown>) {
        this.value(key);
        this.value(item);
      }
    } else if (value instanceof Set) {
      this.word(Tag.Set);
      this.word(value.size);
      for (const item of value as Set<unknown>) this.value(item);
    } else {
      // In key order: a record written by another path may list the same fields in another order.
      this.word(Tag.Object);
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      this.word(keys.length);
      for (const key of keys) {
        this.string(key);
        this.value(record[key]);
      }
    }
  }

  private bytes(view: ArrayBufferView): void {
    const { buffer, byteOffset, byteLength } = view;
    this.word(byteLength);
    const whole = byteLength - (byteLength % 4);
    if (byteOffset % 4 === 0) {
      const wordsOf = new Uint32Array(buffer, byteOffset, whole / 4);
      for (const item of wordsOf) this.word(item);
    } else {
      const data = new DataView(buffer, byteOffset, byteLength);
      for (let i = 0; i < whole; i += 4) this.word(data.getUint32(i, true));
    }
    const tail = new Uint8Array(buffer, byteOffset + whole, byteLength - whole);
    for (const item of tail) this.word(item);
  }

  digest(): string {
    let h1 = this.h1;
    let h2 = this.h2;
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }
}

/**
 * The fingerprint of `parts`, in their order: numbers, strings, booleans, `null`, `undefined`,
 * arrays, plain objects (in key order), typed arrays, maps and sets, nested in any way. Sixteen
 * hexadecimal digits.
 */
export function fingerprint(...parts: readonly unknown[]): string {
  const hasher = new Hasher();
  hasher.value(parts);
  return hasher.digest();
}

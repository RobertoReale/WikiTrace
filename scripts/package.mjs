// @ts-check
// Zips the built extension for the stores: `node scripts/package.mjs [--from <dir>] [--out <dir>]`
// reads `<from>/chrome/` and `<from>/firefox/` (default `build/`) and writes
// `<out>/wikitrace-<browser>-<version>.zip` (default `packages/`, git-ignored). `npm run package`
// builds first. The Chrome zip's manifest has no `key`: the key only fixes the id of an unpacked
// copy during development, and the Chrome Web Store gives the extension its own (decision 7.4).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';
import { BROWSERS } from './manifest.mjs';

const root = resolve(import.meta.dirname, '..');

const { values } = parseArgs({
  options: {
    from: { type: 'string', default: join(root, 'build') },
    out: { type: 'string', default: join(root, 'packages') },
  },
});
const fromRoot = resolve(values.from);
const outRoot = resolve(values.out);

/**
 * Every file under `dir`, by its path relative to `dir` with forward slashes, sorted, so that the
 * same build gives the same zip.
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {string[]}
 */
function filesUnder(dir, prefix = '') {
  /** @type {string[]} */
  const names = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory()) names.push(...filesUnder(join(dir, entry.name), `${name}/`));
    else if (entry.isFile()) names.push(name);
  }
  return names.sort();
}

// Every entry carries 1980-01-01 00:00, the first time a zip can hold, instead of the build's
// time: the zip of one build is the same file whenever it is made.
const DOS_TIME = 0;
// A DOS date is (year - 1980) << 9 | month << 5 | day.
const DOS_DATE = (1 << 5) | 1;
// Bit 11: the names are UTF-8.
const FLAGS = 0x0800;

/**
 * A zip archive of `entries`, in their order: deflated, or stored where deflating does not
 * shrink a file. No directory entries: a file's path names its folders.
 * @param {readonly { name: string, data: Buffer }[]} entries
 * @returns {Buffer}
 */
function zip(entries) {
  /** @type {Buffer[]} */
  const locals = [];
  /** @type {Buffer[]} */
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const deflated = deflateRawSync(data, { level: 9 });
    const stored = deflated.length >= data.length;
    const body = stored ? data : deflated;
    const method = stored ? 0 : 8;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(FLAGS, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    // Extra field, comment, disk, internal and external attributes: all 0.
    central.writeUInt32LE(offset, 42);

    locals.push(local, nameBytes, body);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  // Zip64 is not written: an extension is far from 65,535 files or 4 GiB.
  if (entries.length > 0xffff || offset + directory.length > 0xffffffff) {
    throw new Error('The extension is too large for a zip without Zip64');
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/**
 * @param {string} path
 * @returns {unknown}
 */
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

mkdirSync(outRoot, { recursive: true });
for (const browser of BROWSERS) {
  const dir = join(fromRoot, browser);
  if (!existsSync(join(dir, 'manifest.json'))) {
    throw new Error(`${dir} holds no build: run "npm run build" first`);
  }
  const manifest = /** @type {Record<string, unknown>} */ (readJson(join(dir, 'manifest.json')));
  if (browser === 'chrome') delete manifest['key'];
  const version = manifest['version'];
  if (typeof version !== 'string') throw new Error(`${dir}/manifest.json has no version`);

  const entries = filesUnder(dir).map((name) => ({
    name,
    data: name === 'manifest.json' ? Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) : readFileSync(join(dir, name)),
  }));
  const file = join(outRoot, `wikitrace-${browser}-${version}.zip`);
  writeFileSync(file, zip(entries));
  console.log(`Wrote ${file}`);
}

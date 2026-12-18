// @ts-check
// Copies build/chrome to preview/chrome, the folder the owner's browser loads. The gates rewrite
// build/ all the time; preview/ changes only when the owner runs `npm run preview`.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const from = join(root, 'build', 'chrome');
const to = join(root, 'preview', 'chrome');

if (!existsSync(join(from, 'manifest.json'))) {
  throw new Error(`${from} holds no build: run "npm run build" first`);
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
console.log(`Copied the Chrome build to ${to}: load that folder in chrome://extensions`);

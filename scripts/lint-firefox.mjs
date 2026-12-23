// @ts-check
// `web-ext lint` on the Firefox build: `node scripts/lint-firefox.mjs` builds into `build/`, lints
// `build/firefox` and fails on any error, and on any warning or notice that is not one of those
// explained in docs/decisions.md (task 7.2). A new warning therefore stops the lint gate until
// it is fixed, or explained there and allowed in scripts/firefox-lint-allowed.mjs.
import webExt from 'web-ext';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { explainedFinding } from './firefox-lint-allowed.mjs';

const root = resolve(import.meta.dirname, '..');
const sourceDir = join(root, 'build', 'firefox');

// The lint gate runs before the build gate, so the build it lints is made here.
execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });

// Called as a function, web-ext neither prints its report nor checks npm for a newer version.
const result = await webExt.cmd.lint({ sourceDir, output: 'none' }, { shouldExitProgram: false });

/**
 * @param {string} kind
 * @param {{ code: string, file?: string, line?: number, message: string }} finding
 */
function describe(kind, finding) {
  const where = finding.file === undefined ? 'the manifest' : finding.line === undefined ? finding.file : `${finding.file}:${String(finding.line)}`;
  return `  ${kind} ${finding.code} in ${where}: ${finding.message}`;
}

const unexplainedWarnings = [...result.warnings, ...result.notices].filter((finding) => !explainedFinding(finding));
const explained = result.warnings.length + result.notices.length - unexplainedWarnings.length;

if (result.errors.length > 0 || unexplainedWarnings.length > 0) {
  console.error(`web-ext lint on build/firefox: ${String(result.errors.length)} error(s), and findings not explained in docs/decisions.md:`);
  console.error([...result.errors.map((finding) => describe('error', finding)), ...unexplainedWarnings.map((finding) => describe('warning', finding))].join('\n'));
  process.exit(1);
}
console.log(`web-ext lint on build/firefox: 0 errors, ${String(explained)} warning(s), each explained in docs/decisions.md`);

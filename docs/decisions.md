# Decisions

One line per technical choice the plan left open: date, task, decision, why.

- 2026-12-18, 0.1: TypeScript is pinned to 6.0.3, not the current 7.x, because typescript-eslint 8.76 accepts only `typescript >=4.8.4 <6.1.0` (its peer dependency range).
- 2026-12-18, 0.1: `@types/node` (24.x, matching Node 24) is added as a development dependency, a deviation from BRIEF.md section 4, which is corrected in the same commit. The tests and the build scripts use Node's `fs`, `path`, `crypto` and `child_process`, and task 0.2 needs Node's HTTPS server. Vitest lists the package only as an optional peer, so nothing installed it.
- 2026-12-18, 0.1: one source manifest, `src/manifest.json`. Its common fields are shared, and the `$chrome` and `$firefox` blocks are merged shallowly on top by `scripts/manifest.mjs`, which takes the version from `package.json`. That keeps every manifest field in one file.
- 2026-12-18, 0.1: Chrome gets `background.service_worker` and Firefox gets `background.scripts` (an event page), because Firefox does not run extension service workers. Firefox keeps v1's add-on id and `strict_min_version` for now; task 7.2 reviews them.
- 2026-12-18, 0.1: the fixed Chrome `key` comes from an RSA-2048 pair generated in memory with Node's `crypto.generateKeyPairSync`. Only the SPKI public key was printed and committed; the private key was never written to disk. It gives the extension id `apokomdbmjofpghmkgeenkgcmffnfbgl`, which is the first 32 hex digits of SHA-256(key) mapped to a–p (`extensionIdFromKey`). The end-to-end test checks this against the id Chromium gives.
- 2026-12-18, 0.1: both bundles are esbuild IIFEs (`chrome120`, `firefox142` targets): neither the service worker nor the dashboard needs ES module loading yet.
- 2026-12-18, 0.1: the end-to-end tests use Playwright's full Chromium (`channel: 'chromium'`), because the headless shell cannot load extensions (https://playwright.dev/docs/chrome-extensions). Each test runs on a temporary profile (`launchPersistentContext('')`).
- 2026-12-18, 0.1: ESLint uses typescript-eslint's `strictTypeChecked` and `stylisticTypeChecked` with type information, over `src/`, `tests/` and `scripts/` only. The scripts are `.mjs` files with `// @ts-check` and JSDoc, and are typechecked through `allowJs`/`checkJs`.
- 2026-12-18, 0.1: the toolbar button has no popup yet: clicking it opens the dashboard. That gives the empty extension a way in without any permission.

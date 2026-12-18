# AGENT-RULES.md

Standing rules for any agent working in this repository. `PLAN.md` says what to do, `BRIEF.md`
is the specification each task points into, and this file says how to behave.

## The gates

The same as in PLAN.md section 1 and in `phasekit.json`. From the repository root:

```
phasekit lint          # 0 errors
npm run typecheck      # 0 errors
npm run lint           # 0 errors, 0 warnings
npm test               # 0 failed
npm run build          # exit 0
npm run e2e            # 0 failed (tests build/chrome, so build first)
```

Run them in full once, just before the commit, in the foreground.

## Language

Code, comments, commit messages, documentation, reports and the product's interface are in
English. Titles and tags in fixtures are Italian or English, as on the real sites.

## Reading

`BRIEF.md` and `PLAN.md` are long. Read the section your task names, not the whole file. Never
read `package-lock.json` or anything in `build/`.

## Looking things up

Use `WebSearch` and `WebFetch` when the repository cannot answer: an API that does not behave as
the brief says, a library's current interface, a browser difference. Prefer official
documentation and the installed package's own types. Cite the page in `docs/decisions.md`. The
facts in BRIEF.md section 3 were measured; do not measure them again without a reason.

Do not load-test or crawl the real sites. Wikimedia has already answered 429 once.

## Version 1

`manifest.json`, `background.js`, `content.js`, `dashboard/`, `popup/`, `lib/`, `icons/` and
`dist/` are version 1. The owner's browser may be running it from this folder. Read it, copy from it, and
do not change it before task 7.4.

## The owner's data

- Never open, copy or query a real browser profile: no file under
  `%LOCALAPPDATA%\Google\Chrome`, no installed Chrome. Tests use Playwright's Chromium with a
  temporary profile.
- `preview/` is the copy the owner's browser runs. Only `npm run preview` writes it, and only the
  owner runs that, except to test the script itself in task 0.1.
- `data/` is the owner's and git-ignored. Only task 2.5 may read it, and it reports only counts
  and field names, never a URL or a title.
- Fixtures are invented. Never copy a real article, API reply or history into the repository.

## Code

- `src/core/` and `src/graph/` import no browser API.
- Visits are written only through `recordVisits`. Enrichment calls `fetch` only through
  `src/enrich/http.ts`.
- Never `innerHTML` or its equivalents with text from a page.
- No dependency that BRIEF.md section 4 does not list.
- A comment says why, when the code cannot.

## Tests

- A test fails when the behaviour it names is removed. Check that once while writing it.
- Never weaken a test, a budget or a gate to get green. Never add a blanket retry or a fixed
  sleep: wait for the condition.
- Start anything that listens on a port on port 0, and close it.

## Committing

- One task, one commit, a Conventional Commit message that says **why**.
- **Never** a `Co-authored-by` line or any attribution to Claude or another AI, anywhere.
- Documentation the change invalidated is in the same commit.
- Never commit `node_modules/`, `build/`, `preview/`, `data/`, `.phasekit/`, test output, or a private key.
- Never push, tag, release or publish.

## Deciding and stopping

A technical choice the plan leaves open is yours: decide, write one line in `docs/decisions.md`
(date, task, decision, why) and go on. If a premise of the plan is false, do what the task is
for, record the deviation and correct the plan in the same commit.

**Stop and report** only when going on would break an invariant of PLAN.md section 2, when a
budget of BRIEF.md section 12 cannot be met, or when a gate is red for a reason outside your
change that you cannot fix within this task.

## Windows

The machine runs Windows 11; the gates run in PowerShell. Change files with the edit tools, not
with `sed` or scripts in a heredoc. An open file cannot be deleted, so close servers, browsers
and databases before removing temporary folders. npm scripts must work in any shell: no
`FOO=bar command`.

## Never end the turn waiting

This runs unattended and there is no next turn. Run tests and gates in the foreground and let
them finish.

## Reporting

End with: what you committed; the exact gate results, in numbers; what you decided; what you
noticed and did not act on; what is next. Never report a check you did not run, and never
describe an expected result as an observed one.

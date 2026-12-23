# Performance (PLAN.md task 5.6)

The budgets of BRIEF.md section 12 for the graph, measured by `tests/e2e/performance.spec.ts` on
the synthetic `large` archive (10,000 subjects, 113,980 candidate edges, 44,937 shown) in the built
extension, and on an archive of 20,000 subjects beyond the caps. How each number is taken is in the
spec's header and in docs/decisions.md (5.6).

**Status, 2026-12-22, on the final code: one budget of section 12 is still not met, and the suite
never passed three times in a row.** The longest main-thread task went over 500 ms in the last two
runs (0.54 and 0.54 s on one open of `large`, 0.55 and 0.57 s with 20,000 subjects). Every other
budget was met on the final code (last section below). Earlier the same day, under heavier load,
four runs of four failed with medians of 7.4 to 8.5 s.

So task 5.6's own "Done when" (the suite passes three times in a row) is not met. Its box in
PLAN.md is ticked on the owner's provisional decision of 2026-12-22 (docs/decisions.md): the budgets
and every assertion of the suite stay as written; the suite runs by `npm run perf` instead of in
`npm run e2e`; 5.6 is done once `npm run perf` has run, its numbers are here and every gate passes.
The owner judges the graph's speed in their own Chrome at the pause after 5.6.

## How to run it

```
npm run build
npm run perf
```

`npm run perf` runs `tests/e2e/performance.spec.ts` alone (playwright.perf.config.ts), against
`build/chrome`, in about five minutes: one test on `large`, one on 20,000 subjects. Each prints
its numbers as it goes, and a run that fails a step stops that test there. Add the numbers of each
run to this file, with the machine's state.

## Status on 2026-12-21, superseded

What this file said on 2026-12-21, before the owner's decision, kept as it was then. "The code"
there is the code of that day, which still sent Explore the cached graph early (since withdrawn).

**Not met, and task 5.6 is not done.** On the code of that day, two budgets of section 12 each
failed in at least one run:

- something usable visible with no saved positions, 5 s, median of 5: over it in 4 runs of 11
  (5.12, 5.32, 5.40 and 5.78 s);
- the longest main-thread task, 500 ms: over it in 3 runs, once in each place it is measured. One
  open took 0.54 s, a whole layout had tasks of 2.85 and 5.37 s, and the 20,000-subject run had
  one of 2.59 s.

So the suite did not pass three times in a row, which is what "done" asks: it passed once, then
failed on the median at 5,118 ms. In the gates of the review's fix round it failed again on the
median, at 5,396 ms.

As PLAN.md says for a budget that cannot be met, the task stopped there with these measurements,
and its box in PLAN.md stayed empty. A second round on 2026-12-22, chosen by default for the owner
to review, did not change that (below); the owner's decision later that day did.

## The machine

- 12th Gen Intel Core i7-12700H (14 cores, 20 threads), 16 GB of memory (15.7 GB usable), Intel Iris Xe.
- Windows 11 Pro 10.0.26300. Playwright 1.66.1, its Chromium headless, drawing on the real GPU
  (ANGLE, Direct3D 11).
- Under load from the owner's other programs throughout: 37.5 to 46.0 GB committed on 16 GB
  (commit limit 48.7 GB), 0.3 to 2.2 GB free, and from a few hundred to 67,000 pages read back from
  disk per second. The same step took from one to five times as long from one run to the next.
  Storing `large` took 17 to 22 s in the runs below, against 35 s at the worst of the day.

## The numbers, 2026-12-21

Eleven runs of the `large` test (eight of the suite itself, two of a copy that logs every number
and does not stop at the first failure, one of a copy that also logs each task), and six of the
20,000-subject test.

A run that fails a step stops there, so later budgets were measured in fewer runs.

| Budget (BRIEF.md section 12) | Runs | Failed in | Measured |
|---|---|---|---|
| Something usable visible, no saved positions: 5 s, median of 5 | 11 | **4** | medians 4.03, 4.37, 4.40, 4.44, 4.55, 4.65, 4.96, **5.12, 5.32, 5.40, 5.78** s |
| Longest main-thread task while opening, no saved positions: 500 ms | 11 | **1** | 0.24 to 0.48 s per open in ten runs; **0.54 s** in one, before the graph came |
| Longest main-thread task over a whole layout: 500 ms | 6 | **1** | 0.21 to 0.35 s in five runs; **2.85 and 5.37 s** in one |
| Graph visible with saved positions: 2.5 s, median of 5 | 5 | 0 | medians 1.88 to 2.03 s (1.46 to 2.40); longest task 0.23 to 0.44 s |
| Median frame while panning: 33 ms | 5 | 0 | 6.9 to 7.0 ms over 189 to 217 frames that drew the graph, longest 14 ms |
| Heap after 20 opens and closes: at most +20 % | 4 | 0 | 4.6 or 4.7 MB before, 5.4 MB after: +16.1 to +16.3 %, level from about the 12th |

The long tasks over 500 ms were not traced, so what ran in them is not known. Right after the run
with the 5.37 s task, the machine had 46.0 GB committed, 0.98 GB free, and read back 1,450 to
3,349 pages from disk per second. In the other runs the same steps of the same code stayed at
0.21 to 0.48 s. That is a fact about this machine, not an excuse: the budget is 500 ms whatever
else runs, and those runs failed it.

Beyond the caps, 20,000 subjects: 225,659 candidate edges, 115,347 of them between the 10,000
subjects shown; 66,281 pruned, none over the cap, 49,066 shown; the page says "Showing 10,000 of
20,000 subjects" and shows its note on the caps. The caps held in all 6 runs. Visible after 7.2 to
10.1 s; panning 6.9 to 7.0 ms a frame in all 6. The longest task while it laid out was 0.39 to
0.48 s in five runs and **2.59 s in one**, which failed the 500 ms budget: the page did not stay
usable in that run.

A fifth run read the heap at 21.0 MB before the cycles and 4.8 MB after the first: a graph just
closed was still held for a moment. That baseline was not valid, and the run is not counted above.
The suite now reads the heap only once it has stopped shrinking (decision 5.6).

Before this task, the first measurement was 7.9 s with no saved positions (6.8 to 8.8 s), with one
main-thread task of 1.9 to 2.6 s per open.

## What an open with no saved positions cost, 2026-12-21

From the tab's navigation, in a run on the final code: the worker reads the archive from 0.1 to
0.6 s, which takes 1.3 to 1.8 s (0.55 s on an idle machine, 5 s at the worst); building takes
0.5 to 0.75 s; clustering 0.5 to 0.6 s. Then the page takes 1.0 to 1.2 s to the first picture, in
tasks of 0.1 to 0.36 s: the graph made for sigma, its subjects indexed, its edges indexed, the
first drawing. Reading the archive is the part that grows most when the machine pages, and it
decides whether the median lands under 5 s.

Before the graph comes, the renderer is made with nothing to draw. Sigma compiles its shader
programs in its constructor and waits for each one: about 0.2 s in all on a calm machine. Once, in
the copy that logs each task, while the machine paged heavily, a task there took 0.54 s.

## Second round, 2026-12-22 (chosen by default)

No answer came within 6 h to the question of how to go on, so the arbiter's recommendation was
taken by default, for the owner to review: speed up the worker's archive read and trace the long
tasks, then measure again with memory freed.

What the worker spends, on `large`, in nine opens with marks in the built page and worker:

| Step | Time |
|---|---|
| Page boot until the dashboard's script runs | 72 to 621 ms |
| Until Explore asks for the build | 16 to 93 ms more |
| Until the worker's script runs | 49 to 85 ms more |
| Until the worker starts reading | 8 to 27 ms more |
| Opening IndexedDB | 110 to 403 ms (a second open from the same worker: 0 to 2 ms) |
| `pages`, then `visits`, then `facts` | 205 to 452, 353 to 631, 353 to 537 ms |
| Building, then clustering | 630 to 872, 397 to 635 ms |
| Graph sent until drawn on the page (five opens) | 0.73 to 1.27 s |

- Starting the read as soon as the worker is made, or making the worker sooner, can gain no more
  than the 8 to 27 and 16 to 93 ms above.
- Reading the stores in parallel transactions, in six paired runs in a worker, gave them in the
  same order at about the same times: the browser serves them one after another.
- The build reads every store it is given (`visits` for trails, `facts` for links and
  categories), and their format is outside this task's files.
- So the read is as it was. Louvain's graph now keys its edges by count, which drops graphology's
  key generator, about a fifth of making that graph; the clustering is identical on six archives.
- Three traced opens showed no task on the page over 250 ms. The tasks over 500 ms were never
  caught in a trace.

Memory could not be freed: the owner's browser held 7.3 GB of it, and the agent does not touch
it. At the start of the measurement 43.7 GB was committed and 2.0 GB free; right after it, 43.3 GB
and 0.66 GB.

The suite, once, in that state:

| Budget | Measured | Met |
|---|---|---|
| Something usable visible, no saved positions: 5 s, median of 5 | **7.96 s** (5.49 to 8.41) | no |
| Longest main-thread task while opening: 500 ms | **0.50 to 0.82 s** per open | no |
| 20,000 subjects: longest task while it lays out, 500 ms | **1.34 s**; caps held; panning 7.9 ms | no |

The later steps of the `large` test did not run, since a failed step ends it. The same code gave a
median of 4.0 to 5.8 s on 2026-12-21: the machine decides most of it, and three passes in a row
were not reached.

## Third run of measurements, 2026-12-22, memory freed

The owner closed Chrome's tabs, leftover helper processes and an old run of phasekit:
committed memory went from 47 GB to 40.5 GB, about 1.2 GB of RAM free. Nothing more could be
closed. After the first run, 39.6 GB was committed and 1.46 GB free, with 1,000 to 2,100 pages read
back from disk per second and the processor at 45 to 55 % from other programs. Storing `large`,
which runs none of this task's code, took 27 to 32 s, against 17 to 22 s on 2026-12-21: the
machine was slower as a whole.

The first three runs used `npx playwright test tests/e2e/performance.spec.ts`, the fourth
`npm run perf`, on the same code. Three passes in a row were out of reach after the third.

| Run | No saved positions: median (5 opens) | Longest task per open | 20,000 subjects: longest task | Passed |
|---|---|---|---|---|
| 1 | **7.41 s** (6.51 to 7.96) | **0.83 to 1.07 s** | **1.07 s** | no |
| 2 | **7.85 s** (7.31 to 8.23) | **0.74 to 1.09 s** | **1.09 s** | no |
| 3 | **7.61 s** (6.68 to 7.95) | **0.90 to 1.07 s** | **1.05 s** | no |
| 4 (`npm run perf`) | **8.53 s** (7.79 to 9.38) | **0.71 to 1.12 s** | **1.87 s** | no |

Against the budgets, then: the median with no saved positions was 2.4 to 3.5 s over 5 s, and the
longest task of each run 1.07 to 1.87 s, 0.57 to 1.37 s over 500 ms; no open of any run kept every
task under it (the best open's longest was 0.71 s). Each run stopped the `large` test at its first step, so
saved positions, panning on `large` and the heap were not measured again. With 20,000 subjects,
in every run the caps held (10,000 of 20,000 subjects shown, 49,066 connections of 115,347
candidates), the graph was visible after 11.5 to 14.4 s, and panning took 6.9 to 7.0 ms a frame.

## Fourth run of measurements, 2026-12-22, final code

The review of 2026-12-22 found that sending Explore the cached graph before the archive is read
(`early`) could draw a graph the archive no longer gives, against the task's rule "without changing
what the graph shows". It was withdrawn (docs/decisions.md), so a cached graph is again drawn only
once the archive confirms it. The review also found that saved positions, panning and the heap had
not been measured since the code last changed, as every run that day stopped at its first step.
So every budget was measured again on the final code: once with a copy of the suite whose
assertions are soft, so that a failed step does not stop the rest, then once with `npm run perf`.

The machine was calmer than in the morning: storing `large` took 11.3 and 14.2 s, against 27 to
32 s. During the `npm run perf` run it had 42.6 GB committed, 1.6 GB free, 3,100 to 27,500 pages
read back from disk per second, and the processor at 36 to 56 % from other programs.

| Budget (BRIEF.md section 12) | Soft copy | `npm run perf` | Met |
|---|---|---|---|
| Something usable visible, no saved positions: 5 s, median of 5 | 3.85 s (3.79 to 4.35) | 3.61 s (3.04 to 4.54) | yes |
| Longest main-thread task while opening, no saved positions: 500 ms | **0.54 s** on the first open; 0.35 to 0.45 s on the others | **0.54 s** on one open; 0.41 to 0.42 s on the others | **no** |
| Longest main-thread task over a whole layout: 500 ms | 0.42 s | not reached | yes, once |
| Graph visible with saved positions: 2.5 s, median of 5 | 2.40 s (2.14 to 2.99); longest task 0.31 to 0.45 s | not reached | yes, by 0.1 s |
| Median frame while panning: 33 ms | 7.0 ms over 206 frames that drew the graph | not reached | yes |
| Heap after 20 opens and closes: at most +20 % | 4.6 MB before, 5.4 MB after: +15.9 %; longest task 0.49 s | not reached | yes |
| 20,000 subjects: caps hold | 10,000 of 20,000 subjects, 49,066 connections of 115,347 candidates | the same | yes |
| 20,000 subjects: longest task while it lays out, 500 ms | **0.55 s** | **0.57 s** | **no** |
| 20,000 subjects: median frame while panning, 33 ms | 6.9 ms | 6.9 ms | yes |

"Not reached": the `large` test of `npm run perf` stopped at its first step, on the longest task.
With saved positions the median is 2.40 s against 1.88 to 2.03 s on 2026-12-21 with `early`, and
one open of five took 2.99 s: on a busier machine that budget would fail too.

## 2026-12-23, task 7.3

`npm run perf` was run as the README writes it, before task 7.3 changed any code. Its review then
took the Louvain and ForceAtlas2 libraries out of the dashboard's bundle (`docs/decisions.md`,
7.3), which changes what the dashboard loads as it opens; `npm run perf` was not run again after
that. It failed both tests on the same budget as before, the longest main-thread task;
the machine was not measured.

| Budget (BRIEF.md section 12) | `npm run perf` | Met |
|---|---|---|
| Something usable visible, no saved positions: 5 s, median of 5 | 3.00 s (2.70 to 3.58) | yes |
| Longest main-thread task while opening, no saved positions: 500 ms | **0.53 to 0.73 s** on every open | **no** |
| 20,000 subjects: caps hold | 10,000 of 20,000 subjects, 49,066 connections of 115,347 candidates | yes |
| 20,000 subjects: visible | 4.99 s | |
| 20,000 subjects: longest task while it lays out, 500 ms | **0.64 s** | **no** |
| 20,000 subjects: median frame while panning, 33 ms | 6.9 ms over 149 frames that drew the graph | yes |

Storing `large` took 9.9 s. The `large` test stopped at its first step, so saved positions, a whole
layout's longest task, panning on `large` and the heap were not reached.

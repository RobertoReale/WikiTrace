# PROMPTS.md — WikiTrace 2

`phasekit auto` sends the `task` block below for every target of `autoSequence` in
`phasekit.json`; `phasekit run <task>` does it for one. `{{TASK}}` becomes the target's id and
`{{SECTION}}` its section of PLAN.md.

---

## task — any single task

```
Read AGENT-RULES.md.

The task itself is quoted at the end of this prompt. Do not read all of PLAN.md or
BRIEF.md: read the BRIEF.md sections the task names and PLAN.md section 2 (the
invariants), and grep for anything else.

CHECK FIRST: the working tree is clean, and the target immediately before {{TASK}}
in the autoSequence of phasekit.json is both ticked in the ledger and backed by a
commit in git log (0.1 has no predecessor). Report each; if any fails, STOP and tell
me. Do NOT run the full gates for this check: the previous target was merged only
after phasekit ran every one of them. Run only `phasekit lint` (it takes seconds). If
you later find something red that your change cannot explain, fix it in this task's
commit and say so in the report.

THEN: execute task {{TASK}} and nothing else. Respect every invariant of PLAN.md
section 2. Meet every point of "Done when" with a test or a command you ran, and say
in the report which one covers which point.

NEVER end your turn waiting on something. This runs unattended: there is no next
turn. No notification will reach you, no monitor will fire, nothing will wake you
up — ending the turn ends the process, and takes every background task you started
down with it. So run the gates and the test suites in the FOREGROUND and let the
call block, however long it takes. If you do start something in the background,
poll it to completion inside the same turn. A task whose last words are "I'll report
the result when the run completes" is a task that ends with its work uncommitted.

TIME MATTERS: the full gates are the slowest thing you run, and phasekit runs all of
them again before it merges. So while you work, run only the tests your change
touches. Run the full gates exactly ONCE, just before the commit. Green: commit, and
do not run them again to make sure. Red: fix it, rerun only the failing part until it
passes, then the full gates once more.

One commit. Gates green before it. Documentation updated in the same commit. No
Co-authored-by line and no AI attribution in the message. Tick the ledger in the same
commit. Then stop.

Keep the context small as you work: read the part of a file you need rather than
the whole file, pipe long command output through `tail`, and never read a lock file.

CONTEXT: your conversation is compacted when it grows large, and a compaction keeps
large files only as a path. So keep your working memory on disk, in
.phasekit/notes/phase-{{TASK}}.md (git-ignored): the goal, the files and functions you
must change (path:line and signature), what is done, what is next. Create it after
your first reads and keep it current every few reads. After a compaction or a resume,
phasekit shows you that file: trust it and do not re-read what you already studied.
Write code early, one piece at a time, each with its own tests.

--- the task, quoted from PLAN.md ---

{{SECTION}}
```

---

## resume

```
Read AGENT-RULES.md and PLAN.md. Look at the progress ledger, run the gates, and check
whether the last ticked task is actually reflected in the code — a ticked box with no
matching commit means a session ended early, and uncommitted edits in `git status` mean
one ended mid-task. Then tell me which task is genuinely next and what it involves.
Change nothing.
```

---

## audit

```
Read AGENT-RULES.md, PLAN.md and BRIEF.md, then check the documentation against the code.
Report what is stale, what is untrue, and any invariant with no test covering it.
Cross-check the ledger against the git log: every ticked task should have a commit behind
it. Change nothing.
```

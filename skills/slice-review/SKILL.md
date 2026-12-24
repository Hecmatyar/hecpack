---
name: slice-review
description: Wide review of the project's features, started only by the user, in a project set up by hecpack at standard or deep. With a feature named (/hecpack:slice-review payments) it reviews that feature whole, changed or not; with none (optional scope words such as "without docs") the uncommitted changes only pick the touched features, and each is judged whole. One hecpack:slice-reviewer run per feature judges its graph and data flow (one mechanism, central mechanisms, extra wiring, repeated conversions, cross-feature listeners, one source read at many levels, what can be simpler) plus bugs, contradictions and drifts; one light pass reads the diff no feature takes. Merges the findings into one report and a fix list cut per builder; fixes nothing that changes behaviour without the user's word. Runs no tests and reviews no test code.
argument-hint: "[a feature to review whole, or scope words: what to leave out]"
disable-model-invocation: true
allowed-tools: Bash(git status:*), Bash(git diff:*), Bash(git log:*), Bash(wc:*), Bash(node:*), Read, Grep, Glob, Agent, SendMessage, Write
---

# hecpack slice-review

The per-task `hecpack:reviewer` checks one diff only when the user asks or a brief says `review after`; this skill is the batch's review (`workflow.md` § Builder and review, «Review by default is one»), the wide look the user runs by hand after a batch of tasks: the diff only says which features were touched; each touched feature is then judged whole, on its graph and data flow, not on its diff. Never start it on your own; a request in other words («audit the uncommitted changes», «a vertical and horizontal audit») is the same thing. No step runs tests, typecheck or lint, and no pass reviews test code: the builders' validation covers them, at a fraction of the cost. Reply in the user's language; briefs and the merged file are in English.

It needs a project set up by hecpack at `standard` or `deep` (`level` in `.claude/hecpack/config.json`): without the config, or at `lite` (no builder, no slice reviewer), say so in one line and stop.

## 1. Scope (no diff read)

Two modes, by the user's words. **Named**: they name what to review. **Batch**: they name nothing, or only what to leave out; the uncommitted changes pick the features.

Feature names come from the notes in `.claude/hecpack/features/` and, when the project has an accepted architecture, from its sliced layers (in the `hecpack-arch` block of `.claude/hecpack/architecture.md`, a layer path ending in `/*` names one slice per folder); a feature keeps its name across layers and packages. Without notes or slices, group by folder names that repeat across packages and by the domain words of the paths. A feature's files are its folders in every layer and package, its server side, its screens, its e2e tests and its design spec.

### Named

- Match the words to features yourself; `<feature>/<folder>` for a part of a large one. Several features when the words cover them. Two readings that lead to different code: ask, with the features as options. A concern whose code no note or slice holds together: write its feature note first (`code.md` § One mechanism gives the format, its paths in backticks), then take it by that name.
- The feature is reviewed whole, whatever git says; its uncommitted lines are still named in the brief. Other uncommitted changes stay out.
- Tell the user in one line which features the words became, and after sizing how many passes and ~tokens they are. Over 4 passes for one feature: offer its folders as options beside the whole before § 3.

### Batch

- Base: `git log -1 --format=%h` (HEAD). The batch is `git status --porcelain` (staged, unstaged, untracked) against it. Read-only git only: `status`, `diff`, `log`, `show`. Drop what the user's scope words exclude, generated or ignored folders (build output, native project folders, `tmp/`, lockfiles) and test files (counted apart, not reviewed).
- Each changed path goes to the feature that owns it; what no feature takes (tooling, `.claude`, shared code no note names, app shells, config) forms the other group, by area.
- A batch whose non-test change holds only types and comments (no logic, prompt text or rules) gets the per-task `hecpack:reviewer` instead.
- Plans behind the batch: the backlog's `plans.md` (`paths.backlog` in the config) and the `tmp/handoff/*.md` notes it links or that name the changed paths. They are what DRIFT is judged against.
- Show the user one short table (feature, files, changed paths, ~tokens; the other areas) and go on without waiting unless the scope is a real question.

## 2. Passes

- Never start while a builder still edits the batch's files; wait for its report.
- **Size** every pass by what it will read: `wc -c` of its files, about 4 characters a token. A feature over ~80k tokens is cut into parts along its folders (part k of n); the parts only collect (a graph fragment and candidate findings), and you join short part reports yourself; only long ones go to one `MERGE <feature>` run, whose brief holds all their reports and which alone decides that feature's findings. In batch mode a part whose folders hold no change may be left out; its head says so.
- Small features share a pass: features under ~20k tokens each go to one run, up to ~80k in all, its brief naming each feature and its files. A run's start costs more than its reading; never cut a pass smaller to save reading.
- The other group (batch mode only) gets one light pass, `O <areas>`, that reads the diff against the base (`git diff <base> -- <paths>`, untracked files whole) and the direct callers of what it changes.

## 3. Run

- One `hecpack:slice-reviewer` per pass, all in one message so they run in parallel (in waves of three when the user's plan limits are tight), fresh agents, never forks. Model: with `fable: true` in the config pass `model: "fable"`; while the Fable limit is out, call without a model override (the agent file's Opus at effort xhigh); the hecpack agent-model hook accepts either (`workflow.md` § Models).
- The brief (English) is the same for every pass except its first lines: the pass (`V <feature>`, `V <feature> part k of n`, `O <areas>` or `MERGE <feature>`), its file list with the changed paths marked (for a merge, the parts' reports), and for a named feature «whole feature, named by the user: judge all its code»; then the base commit, the plans and handoff notes that touch it, the sources (`file:line`) the builders' reports gave for claims about libraries and the platform in that feature, the user's scope words as written, and «judge only your files; other sessions edit the tree in parallel». The agent file holds the lenses, the classes and the report format: do not repeat them.
- A pass that returns partial or stuck is continued once with SendMessage naming what it did not reach; still short, the rest goes to the report as not covered.

## 4. Merge (no code read)

- Collect every report into `tmp/handoff/slice-review-<YYYY-MM-DD>.md` (the goal in the user's words, the base, the table, each pass's findings verbatim, then the merge), so a compaction or a fresh session continues from the file; while its fixes wait, it has its line in `plans.md` (`session.md` § Backlog).
- Merge: the same finding from two passes becomes one line naming both. You read no code: each BUG goes on with its pass's evidence, and the fix builder re-checks it at its `file:line` right before fixing (the fix brief says so); one that does not hold is dropped with a line in its report.
- Every finding goes into the fix list by default, DEBT and FLOW included: each was found in one context with its `file:line` and fix, so fixing it now is cheaper than a later session. Only what the user leaves out at the fix step, or what is large (a new design round, a data-shape change, a user decision still open), goes to the backlog's `tech-debt.md` (`session.md` § Backlog); the report names each item added.
- Docs that lie you fix yourself; feature notes the passes proposed or corrected you write at once: they describe the code as it is, not the fixes. Code items are for builders.

## 5. Report and fixes

- Report in the user's language, one screen: the result in one line; the fix list by class (BUGs with severity first, then FLOW, CONTRADICTION and DRIFT, DEBT, comments; the place and one phrase each); what is proposed for the backlog instead, with the reason; contradictions and drifts that need the user's decision, as options; what no pass covered.
- Findings whose fix is invisible to the user (no change to behaviour, look, data shape or access rules) go to builders at once; the report lists them as sent. A finding that changes behaviour, look, data shape or rules, and a contradiction or drift that needs a decision, wait for the user's word (the whole list, or with items left out).
- The fix list goes to `hecpack:builder` grouped by feature or folder, so one builder fixes related items together, and cut as `workflow.md` § Roles says («A brief holds one area and settled choices»: about eight files or one folder a piece). Each brief says to re-check every BUG at its `file:line` before fixing it, and to drop one that does not hold with a line in the report. The last fix builder of the batch runs the combined validation over every file the batch and its fixes changed (named mode: the files the fixes changed): name it, with that list, in that builder's brief (`workflow.md` § Builder and review, «Closing check»). No per-task reviewer follows: the slice review is the batch's review. The e2e runs and the checks by hand that the fixes need go to the user as usual; the `plans.md` line goes once the list is done.

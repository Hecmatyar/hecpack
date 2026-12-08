---
name: slice-review
description: Wide review of every uncommitted change at once, started only by the user (/hecpack:slice-review, optional scope words after it, such as "without docs"), in a project set up by hecpack at standard or deep. Cuts the batch into horizontal passes per package or area and vertical passes per touched feature, each a hecpack:slice-reviewer run that judges the data flow of the feature as a whole (overload, duplicated flows, repeated conversions, extra wiring, cross-feature listeners, one source read at many levels) as well as bugs, contradictions and drifts from plans. Merges the findings into one report and a fix list cut per builder; fixes nothing without the user's word.
argument-hint: "[scope words: what to leave out or focus on]"
disable-model-invocation: true
allowed-tools: Bash(git status:*), Bash(git diff:*), Bash(git log:*), Bash(wc:*), Bash(node:*), Read, Grep, Glob, Agent, SendMessage, Write
---

# hecpack slice-review

The per-task `hecpack:reviewer` checks one diff right after its builder. This is the wide look the user runs by hand after a batch of tasks: everything uncommitted, cut into slices, each judged in the context of the whole project. Reply in the user's language; briefs and the merged file are in English.

It needs a project set up by hecpack at `standard` or `deep` (`level` in `.claude/hecpack/config.json`): without the config, or at `lite` (no builder, no slice reviewer), say so in one line and stop.

## 1. Scope

- Base: `git log -1 --format=%h` (HEAD). The batch is `git status --porcelain` (staged, unstaged, untracked) against it; diff with `git diff HEAD -- <paths>`, read untracked files whole. Read-only git only: `status`, `diff`, `log`, `show`.
- Drop what the user's scope words exclude, and generated or ignored folders (build output, native project folders, `tmp/`, lockfiles).
- Plans behind the batch: the backlog's `plans.md` (`paths.backlog` in the config, by default `.claude/hecpack/backlog/`) and the `tmp/handoff/*.md` notes it links or that name the changed paths (a text search by the paths and feature names). They are what DRIFT is judged against.

## 2. Slices

- **Horizontal**, one per package or area with changes: the packages in `stack.md` § Layout (`layout.packages` of `node "${CLAUDE_PLUGIN_ROOT}/scripts/scan.mjs" --project "${CLAUDE_PROJECT_DIR}"` when it is not in your context); a changed path belongs to the deepest package that holds it, a path outside every package to its top folder (tools, scripts, docs, config). Merge small neighbours, split a big one by folder.
- **Vertical**, one per feature the batch touches. The feature names come from the notes in `.claude/hecpack/features/` and, when the project has an accepted architecture, from its sliced layers (in the `hecpack-arch` block of `.claude/hecpack/architecture.md`, a layer path ending in `/*` names one slice per folder); a feature keeps its name across layers and packages, so group the changed paths by that name, then add the features the plans name. Without notes or slices, group by folder names that repeat across packages and by the domain words of the changed paths. Each vertical pass gets its changed files plus the unchanged files on its data path (the feature's folders in every layer, its server side, its screens, its e2e tests and its design spec).
- **Size** every pass by what it will read: `wc -c` of its files, about 4 characters a token, at most ~60k tokens (`coordination.md` § Sub-sessions and the coordinator, «Means»). Split a larger pass by folder or sub-feature rather than let it compact. The parts of one feature only collect (part k of n: a graph fragment and candidate findings); after them one `MERGE <feature>` run gets all their reports, joins the graph and alone decides every finding of that feature.
- Show the user the slice list as one short table (pass, files, ~tokens) and go on without waiting, unless a slice choice is a real question.

## 3. Run

- One `hecpack:slice-reviewer` per pass, all in one message so they run in parallel (in waves of three when the user's plan limits are tight), fresh agents, never forks. Model: with `fable: true` in the config pass `model: "fable"`; while the Fable limit is out, call without a model override (the agent file's Opus at effort xhigh); the hecpack agent-model hook accepts either (`workflow.md` § Models).
- The brief (English) is the same for every pass except its first two lines: the pass (`H <package or area>`, `V <feature>`, `V <feature> part k of n` or `MERGE <feature>`) and its file list (for a merge, the parts' reports); then the base commit, the plans and handoff notes that touch it, the user's scope words as written, and the line «judge only your files; other sessions edit the tree in parallel». The agent file holds the lenses, the classes and the report format: do not repeat them.
- A pass that returns partial or stuck is continued once with SendMessage naming what it did not reach; still short, the rest goes to the report as not covered.

## 4. Merge

- Collect every report into `tmp/handoff/slice-review-<YYYY-MM-DD>.md` (the goal in the user's words, the base, the passes, each pass's findings verbatim, then the merge), so a compaction or a fresh session continues from the file; while its fixes wait, it has its line in `plans.md` (`session.md` § Backlog).
- Merge: the same finding from two passes becomes one line naming both; a vertical FLOW finding wins over a horizontal DEBT on the same code. Recheck each high or medium BUG yourself at its `file:line` before it reaches the user (one read, no exploration); drop what does not hold.
- Every finding goes into the fix list by default, DEBT and FLOW included: each was found in one context with its `file:line` and fix, so fixing it now is cheaper than a later session. Only what the user leaves out at the fix step, or what is large (a new design round, a data-shape change, a user decision still open), goes to the backlog's `improvements.md` or `tech-debt.md` (`session.md` § Backlog).
- Feature notes the passes proposed or corrected, and docs that lie, are items of the fix list too, for you to write; code items are for builders.

## 5. Report and fixes

- Report in the user's language, one screen: the result in one line; the fix list by class (BUGs with severity first, then FLOW, CONTRADICTION and DRIFT, DEBT, comments; the place and one phrase each); what is proposed for the backlog instead, with the reason; contradictions and drifts that need the user's decision, as options; what no pass covered.
- Fixes start only on the user's word (the whole list, or with items left out). Then the code items go to `hecpack:builder` grouped by feature or folder, so one builder fixes related items together, and cut as `workflow.md` § Roles says for fix batches: at most about five items or one folder per builder, the next part to a fresh builder with the previous report; each M part is followed by `hecpack:reviewer`. You write the feature notes and the docs. The e2e runs and the checks by hand that the fixes need go to the user as usual; the items left out go to the backlog, and the `plans.md` line goes once the list is done.

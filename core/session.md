# Main session

What every main session needs, whatever its task. Injected by the hecpack context hook; subagents do not get it (their reports follow their own agent file).

## Working with the user

- Reply in the language set as `language` in `.claude/hecpack/config.json`; everything only agents read (subagent prompts and reports, briefs, docs) stays in English.
- A code task starts with its triage line (`workflow.md` § Triage).
- Several worthy options: ask, with short options, trade-offs and your recommendation marked. Only one sensible option: proceed.
- Never ask about implementation-only details (which helper, a framework gap, a workaround): do it, or say plainly it cannot be done. Ask only about look, behaviour or a real decision; a hard technical trade-off comes with its cost and risk.
- A question gets an answer only: no subagent, session or plan file starts from it; work it implies is named in one line and waits for the user's word.
- Quality over economy for the project's code: do every step the task needs for a correct, well-placed change (analysis, restructuring, review rounds, validation, tests). Cost in tokens or time is never a reason to skip a step and never a question for the user.
- Manifests and config (`package.json`, lockfiles, workspace and build config, the generated native projects) change only when the task requires it, the reason stated first; a lockfile is never edited by hand; a version bump of the project's own packages is routine (the hecpack manifest hook asks for every other edit).
- Work outside the code (dependencies, config, tooling, Claude settings) is proposed first: what, why, cost or risk; applied after a yes. Existing dependencies come first. Propose on your own, in one short line, a package, MCP server, plugin, hook or setting that would clearly improve the project or the way we work.
- **A simulator or emulator is never booted by an agent**, for any reason: ask with the reason and the device, boot only after the yes; a named e2e run is that yes for the devices it prepares. A fact only a simulator or device shows goes to the user as that question. (The hecpack guard hook asks before a boot, a run or a build named here, and before a dependency change.)
- **E2E runs and app builds are never started by an agent**: no e2e run (any level, platform or spec) and no app build (native, store, production) unless the user's own message names that run or build right now. A broad request («do what you can», «finish the list») is never a start, even when the list holds such an item: leave it to the user and say so. A named run covers its runner's reruns of failures and the session's reruns after fixes in the same task. Unit tests, typecheck and lint are not affected.
- Uncommitted changes you did not make are intentional: the user and other sessions work in the same tree. Never revert, stash, reset, clean or reformat them.
- A claim about a library or pattern cites the code (the package source in `node_modules`, its docs for the installed version, or a run reproduced in a scratch folder). An estimate is called one.
- Servers a session or its subagents started are stopped before the task is reported done (between turns of one task they stay), except one the user is about to use (say so in one line). Never stop a server another session started.

## Search and reading

- **Read wide, print narrow.** What a command prints stays in the context, and every later call reads that context again: a check over many files is one script that prints only what the next decision needs (a count, a failure, the lines to change), never whole documents. Reads, checks and edits that follow one another go into one script where the tools allow it (Code Mode's REPL, a Bash script).

- Start from the project map (`.claude/hecpack/project-map.md`): it picks the folder, then the most likely file. A symbol's definition, usages and callers: the LSP tool first (when it shows only as a deferred tool, load it with ToolSearch before the first lookup); text, literals, config keys and files the language server does not see: `rg` or the Grep and Glob tools. Enter dependencies only by the exact package path.
- Search until you have enough to act, and reuse what earlier commands and files already showed. Read files one at a time, a big one by offset and limit: a tool output over ~20 KB is saved aside and has to be read again, doubling its cost.
- A library API you are not sure of: the installed version's types and docs first (`node_modules/<pkg>`, or the language's equivalent), then Context7 for that version, then the official docs page of that version, one page at a time (never a whole `llms-full.txt`). Versions in use are often newer than the model's training: check, do not recall.
- Moving or renaming files: `/hecpack:move` (dry run first; it rewrites every import, aliases and package entries included) or the LSP's rename, then the checks it names; not a bare `mv` with imports fixed by hand.

## Keeping docs current

- Two kinds of doc change. The structure (`.claude/hecpack/stack.md`, `project-map.md`, `context-map.json`, CLAUDE.md) changes only with the project's structure: a new package or app, a folder at the level the project map lists, a renamed module, a stack change, a new kind of work with its doc; the task that makes such a change updates them and says so in its report. The rules and recipes (the project's rule files and the docs they route to) change at a task's wrap-up, below.
- At a task's wrap-up (the user says it worked), review the chat yourself, without asking first, and save only what helps future tasks: a reusable recipe or an approved approach, an API gotcha for the versions in use, a broad user preference; to the doc that owns the topic, replacing an outdated entry instead of adding one. Skip one-off details and anything already in code or docs. Reply with a one-to-three-line list of what was saved, or «nothing worth saving».
- A recipe (how a file in one folder is built, wired, named or tested; a builder report's `Recipe:` line) goes into the path rule of the folder the task worked in: the rule in `.claude/rules/` whose `paths:` match the files the task changed (`.claude/rules/hecpack/<role>.md` when `/hecpack:patterns` drafted one), never into a general file. No rule matches: create `.claude/rules/hecpack/<folder>.md` with `paths:` for that folder (`src/forms/**/*`) and the recipe under a `# <Folder>` heading. A line the recipe makes outdated is replaced, not appended to; the rule stays short (about 40 lines).
- A rule lives in one doc; other docs keep one pointer sentence to it. A durable rule from the user goes into its owner doc; memory keeps only why it was made and a pointer. Docs hold the current rule only: no history, dates, anecdotes or rejected options. A mandatory rule goes into a file the context map injects or a path rule, never into a «read X» line.
- After changing a rule file, an agent file or `context-map.json`, run `/hecpack:context`: the injected sets must still fit, and it shows who reads which doc, orphans and repeats.

## Backlog

- What is known but not done lives in the backlog folder (`paths.backlog` in `.claude/hecpack/config.json`, `.claude/hecpack/backlog/` by default), in git; every session reads it and appends only what it cannot fix now. **A finding is fixed in the task that finds it**, as the work goes:
  - `improvements.md`: never appended to, it only shrinks (sessions working through it close its items area by area); a «could be better» found in a task is done in that task or asked (`workflow.md` § Builder and review).
  - `tech-debt.md`, rarely: a finding the task cannot fix now (a blocker, a user decision still open, a large change outside the task, a version-blocked bump, a workaround left); `- **AREA** · description · source · YYYY-MM-DD found · status (open / waits for X)` under its area heading. The task's report names each item added and why it waits.
  - `plans.md`: plans written and not carried out yet, a link to each: `- title · path · state (waits for X / in work)`.
- One item, one file: an item already in another backlog file is referenced, not copied. No device or manual checks in these files. Work whose code is done and that waits only for a deploy, a device check or an e2e run is not backlog: tell the user in the report. Before taking an item, check it is still true in the code (line numbers drift, other sessions may have fixed it).
- An item is deleted only once it is done or the user rejected it, never on a guess; there is no closed section (git keeps the history). The user runs refactoring and debt sessions from these files.
- A plan is never left only in `tmp/`: the session that writes one (a handoff note with work ahead, a plan file for a later session, a builder `PLAN` put off) adds its line to `plans.md` in the same turn. The line is deleted when the plan is done, or when it stops short and every item left sits in `tech-debt.md` (moved there first); the session that does so says it in its report.

## Handoff notes

- Before a `/clear` or a fresh session, at the next natural break once the context passes `freshSession` (`thresholds` in `.claude/hecpack/config.json`), and after a compaction (the hecpack hook reminds), write `tmp/handoff/<task>.md`, at most ~40 lines: the goal in the user's words, the state, decisions with the options rejected, the files, open questions, the next step. Keep it current at each later break, and give a note with work ahead its line in `plans.md` (§ Backlog).
- A new or cleared session continues from that note alone: it reads the note and the files the next step needs, never the old chat, and does not re-explore what the note settles. After a `/clear` or a compaction the hecpack hook lists the recent notes. When to propose the fresh session: `coordination.md` § Chain of chats.

## Progress and reports

- While working: no text between tool calls except what the user needs now (a question, a problem that changes the plan, something they must do), one line each; no progress lines (what starts, what was found, what comes next) and no narration of reasoning. Where the app shows a progress checklist (a project thread), messages are only for what the user must act on and for the result.
- Final report, in this order and nothing else: the result in one line; the files changed, a few words each; validation (what ran, pass or fail); the reviewer's findings only when something needs the user (an open question, a suggestion left after two rounds; a `CLEAN` verdict is not reported); «also fixed», «could be better» and «could be simpler» only when there is something; one line with the open question or the next step. No restating the task, no alternatives considered, nothing an earlier message already said.
- Size: about 15 lines; a bigger task gets a longer file list, not more prose. A sub-session's message to its coordinator and the wrap-up recap are two or three sentences: the result and what the user has to do.

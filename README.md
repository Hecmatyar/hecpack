# hecpack

A development workflow for Claude Code that adapts to your stack. Install it, run one command, pick what you need, and your project gets a disciplined way of working: triage before coding, a builder that plans and codes each task in its own context and a reviewer after it, a thinker for unclear bugs and new features, validation in its own small context, a backlog every session feeds, rules that load by themselves and survive compactions.

Grown out of the setup of one Expo + Nx app ([Wayfarer](https://github.com/Hecmatyar)); the core is generic, the specifics of your project are generated from what is in the repo. What carries over from that project and what does not: [below](#what-you-get-what-you-dont-and-how-it-differs-from-the-project-it-grew-from).

## Install

```bash
claude plugin marketplace add Hecmatyar/hecpack
claude plugin install hecpack@hecpack
```

`/hecpack:init` and `/hecpack:preview` run on the strongest model your account has (`model: best`: Fable where it is available, Opus otherwise) for that command only; your session model comes back with your next prompt.

The pages (`/preview`, `/usage`, `/context`) come in the language you write to Claude in. hecpack ships them in English; the first time you open one in another language, Claude translates its strings once and keeps them in the plugin's data folder, so later pages, including the usage page the background count rebuilds, open in your language with no model call.

`--scope local` keeps the plugin to you and the current project. Nothing changes in a project until you set it up: every hook is silent without `.claude/hecpack/config.json` (the usage count, which writes only into the plugin's data folder, also runs where you opened `/hecpack:usage` before).

## Commands

| Command | What it does | Touches the project |
| --- | --- | --- |
| `/hecpack:preview` | Reads the stack and opens a local page: technologies found, the recommended level, where the rules for each technology can come from, the rule documents you already have, the installed plugins and skills that clash with each other or with hecpack, the diff of every file each level would write. `--try` writes the files into a throwaway clone. | No |
| `/hecpack:init` | A guided setup: one round of questions (level, technologies), a pass over the rule documents you already have (what to carry over, what conflicts and why) and over the installed plugins and skills (each clash compared, with the one to keep), the plan with diffs, then the files. | Yes, after your confirmation |
| `/hecpack:patterns` | Per-folder recipes drafted from your own code: a script finds the role folders (routes, screens, components, feature slices, hooks, stores, forms, data access, unit tests, e2e) with their globs and picks 2–3 typical, recent files in each; the model reads them and drafts a short recipe per folder (how a typical file is built, where its data comes from, what it imports and never imports, naming, how it is tested, the exemplars to copy), facts from the code only. On your yes each becomes a path rule in `.claude/rules/hecpack/<role>.md`, which Claude Code loads by itself when a session or an agent reads or edits a file there. A recipe you edited is kept on the next run; `--refresh <role>` drafts one again. `/hecpack:init` offers it as its last step. | Only `.claude/rules/hecpack/`, after your yes |
| `/hecpack:metrics` | A snapshot of the project's shape (files, lines, tests, big files, TODOs) and rhythm (commits, lines and files per commit, fix share, reverts), compared with the previous snapshot. Take one right after `/init` and another after a few weeks. | No (snapshots live in the plugin's data folder) |
| `/hecpack:usage` | A local page with the tokens and money Claude Code spent in the project, per model and per day, built from the transcripts Claude Code already keeps: period filter, models toggled in the legend, the cost of a working hour and of a prompt, cost and tokens per day, cumulative cost, where the money goes (by stage of the work: reading, edits, checks, subagents, design, answers; by context size; by agent, with sessions, compactions and subagent runs), before/after the day hecpack was set up, a per-model table. The first run counts the last 7 days (`--rebuild --history-days N|all` for more); after that a hook at each session start adds the new sessions in the background, and the totals outlive the transcripts Claude Code deletes after a month. No model call: the page opens instantly, and its file can be bookmarked. | No (page and cache live in the plugin's data folder) |
| `/hecpack:context` | A local page with the context tree: for each mode of the main session and each agent, what loads at start (CLAUDE.md and its imports, rules without paths, the memory index, the agent and skill lists, the hook's files, the agent's own instructions) and what it may read by link. Plus the files that cost most at start, the rules by path, the docs nobody reads, the repeated text and the change since the last run. Tokens are characters / 4. | No (page lives in the plugin's data folder) |
| `/hecpack:move` | Moves or renames files and folders and rewrites every import that pointed at them: relative paths, your tsconfig and jsconfig aliases, workspace package names and the export lines of package entries, across packages too; a file moves with its platform variants, tests and stories, an image with its `@2x` and `@3x`. Reads the project's layout fresh each run, parses with the project's own TypeScript, refuses before writing anything (route folders need `--routes`, entry files and package roots stay), lists what it could not rewrite and the docs and configs that name the old paths, then formats with your eslint, biome or prettier and names your checks. The model uses it whenever a task moves files; `--dry-run` prints every edit. | Yes, the move itself |
| `/hecpack:arch` | A short architecture audit in a few minutes: a script reads the whole import graph with the project's own TypeScript (import loops, imports against the layers, slices of one layer that import each other, shared UI that reaches into stores or data, leaf folders that import upward, folders that import each other, hubs, files that pull in everything, oversized files and folders, files nothing imports, two libraries for one job), and the model reads only the 10–15 files it points at. The report names the architecture the project actually follows and its 3–5 key problems, each with a named industry fix (FSD slices with a public API, the dependency rule, Nx module boundaries, package by feature, a hub split by meaning) and its cost. On your yes the rules and the problems go into `.claude/hecpack/architecture.md`: the code rules, the builder and the reviewer follow it, and `--check` holds every file a task touches to it, so the debt goes down in everyday work. The model runs the check itself during validation. | Only `architecture.md` and the context map, after your yes |
| `/hecpack:coord` | The pieces a session coordinates in one call: briefs and reports in `tmp/handoff/`, the background sessions Claude Code runs for the project, the worktrees. The coordinating session uses it too, instead of reading every file. | No |
| `/hecpack:slice-review` | The batch's review, started only by you (standard and deep): name a feature (`/hecpack:slice-review payments`) and it is reviewed whole, changed or not; name none and the uncommitted changes pick the features they touch, each then judged whole, plus one light pass over the diff no feature takes. Each pass is a `hecpack:slice-reviewer` within about 80k tokens (small features share one): bugs, contradictions with docs and plans, drifts from plans, debt, and the feature's data flow as a whole (overload, duplicated flows, repeated conversions, extra wiring, cross-feature listeners, one source read at many levels). No tests are run and no test code reviewed. One merged report in your language and a fix list cut about eight files or one folder per builder; fixes you would not notice go at once, the rest on your word, and the last fix builder validates the whole batch. | Only the merged report in `tmp/handoff/`; behaviour changes only on your word |

## In what order

| Step | Command | What you get |
| --- | --- | --- |
| 1 | `/hecpack:usage` | The cost page, and from now on a background count at each session start. Run it first so the weeks before the setup are kept as the «before» (the first run counts 7 days; `--rebuild --history-days all` takes every transcript Claude Code still has). |
| 2 | `/hecpack:preview` | A page with the stack, the recommended level, the plugins and skills that clash, and the diff of every file each level would write. Nothing is written. |
| 3 | `/hecpack:init` | One round of questions, the plan with diffs, then `.claude/hecpack/` and one section in `CLAUDE.md`; last, on your yes, a recipe per folder drafted from your code (`/hecpack:patterns`). The rules load by themselves from the next prompt on. |
| 4 | `/hecpack:metrics` | The first snapshot of the code's shape and commit rhythm, for the comparison later. |
| 5 | `/hecpack:arch` | The architecture the project follows and its 3–5 key problems with a fix and a cost each; on your yes, `architecture.md`, which every later task is checked against. |
| 6 | `/hecpack:context` | A page with what each mode and agent loads at start and its cost in tokens: check it after `/init` and `/arch`, and whenever you add rules. |
| Then | your tasks | Triage, the builder and the reviewer, the checker and the arch check run by themselves; a recipe a task finds goes into its folder's rule at the wrap-up. `/hecpack:move` is what the model uses to move files; `/hecpack:coord` shows the pieces when a task is split; `/hecpack:slice-review` after a batch of tasks, before you commit. |
| After a few weeks | `/hecpack:metrics`, `/hecpack:usage` | The before/after table of the code, and the cost per hour and per prompt before and after the setup day. |

## What you get after `/hecpack:init`

- **Task triage.** Every code task starts as S (one or two files, no new file, export or data-flow change) or M (everything else); new functionality goes to the thinker for feature fit first, a design or product question to you. At lite the session codes itself, with a short written analysis before an M task. At standard and deep the session orchestrates and codes only the small tasks itself (an S with a known cause; `[S]` brings the code rules): `hecpack:builder` sizes, analyses and codes every other task in its own context (effort high, xhigh for a data flow, persistence, auth or a bug that came back), updates the e2e tests the change affects, validates once and answers with `PLAN` (a large M, before editing), `SPLIT` (too big for one run), `QUESTION` or a report of at most 20 lines; follow-ups and later items in the same folder go to the same builder until its context passes the thresholds in `config.json`. A brief holds one area, settled choices and a `Do not touch:` line; fix lists go about eight files or one folder a piece. Review is one, at the end: `/hecpack:slice-review` over the feature once its batch is done; `hecpack:reviewer` reviews a single task only when you ask or the brief says `review after`.
- **Agents.** `hecpack:builder` and `hecpack:reviewer` (above), `hecpack:thinker` (root cause when it is unknown or disputed; feature fit before new functionality), `hecpack:checker` (runs your typecheck, lint and tests in its own small context and answers in three lines), `hecpack:slice-reviewer` (the passes of `/hecpack:slice-review`). With a UI stack also `hecpack:design-lead` (ideas and revisions, written as a build spec in `tmp/design/<task>/spec.md` with labels, test ids and behaviour) and `hecpack:designer` (builds the mockups strictly from the spec, mechanical passes on Sonnet; your own design system and docs first, a proposed one when you have none; a new idea shown small first, A and B variants). With an e2e suite `hecpack:e2e-runner` (runs it in its own context, reports failures in under 30 lines); without one, `stack.md` says what suite would fit and how to turn the runner on.
- **How code is changed, for the builder, the reviewer and every coding session** (`core/code.md`): the change that fits the architecture rather than the smallest diff, the simplest path first, one mechanism across the project (alike code is searched for, installed dependencies included, before a new one is written), knowledge shared from its first use and glue from its second, a central mechanism over special cases at the call sites, a refactor that leaves fewer lines; defects next to your change fixed in the same task, bugs fixed at the root, UI as a construction kit of dumb and smart parts, the owner mutates its data; UI that repeats the approved design, strings that fit their slot in every language; errors shown by who notices them; tests that assert outcomes, fail once before they pass, and not more of them than the cases need. Optional feature notes in `.claude/hecpack/features/` say where a feature's data lives, who owns it and where it is read. Plus validation of every project you changed and the rule that uncommitted changes of others are never touched.
- **Rules injected per task.** A hook loads the rules a task needs at the first prompt, again after a compaction, and when an agent starts. A tag in the prompt (`[S]`, `[M]`, `[code]`, `[q]`, `[docs]`, `[design]`, `[e2e]`, `[coord]`) picks the set. Your own rule files ride along: `/init` adds the ones you keep to the same map.
- **A backlog** in `.claude/hecpack/backlog/` (standard and deep): improvements, tech debt and plans. A finding is fixed in the task that finds it; only what cannot be fixed now goes to tech debt, and the report names it. `improvements.md` only shrinks. An item is deleted only when it is done or you rejected it; a plan left in `tmp/` always has its line there.
- **Guards** (`guards` in `config.json`, each on unless set to false): the hooks ask you before an e2e run, an app build, release or deploy, a simulator or emulator boot, and a dependency change (a package script counts by its name and by what it runs), and before an edit of a manifest, a lockfile or a generated native project (a version bump of the package itself passes); the reviewing agents (reviewer, slice-reviewer, thinker, checker, e2e runner) are refused any write in the project but the thinker's probes in `tmp/thinker/`. A guard only asks, so the step you asked for goes on after your yes.
- **Formatting on edit** (`format: true`, set by `/init` when the project lints or formats): your own prettier or biome formats each file an agent edits, and eslint --fix runs once at the end of the turn, so no review round is spent on style.
- **Code Mode** (asked at `/init`): on your yes, `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` goes into `env` of your `.claude/settings.local.json` (the rest of the file kept), so from the next session on reads, checks and edits run as one script that prints only what the next step needs. It is the only setting hecpack ever writes.
- **Panes** (asked at `/init` after a yes to Code Mode; standard and deep): the builder, reviewer, thinker, slice-reviewer and design-lead run as separate Claude Code sessions with Code Mode on instead of subagents, each in its own window you can watch and answer in. Your session starts them with a brief, waits, brings you their questions (a permission prompt is answered only with your yes or no) and their reports with the real context size, and sends follow-ups to the same pane until the thresholds in `config.json`. They run in [herdr](https://herdr.dev) when it is installed (recommended: `brew install herdr` on macOS, `curl -fsSL https://herdr.dev/install.sh | sh` on Linux; it knows by itself whether an agent works, waits or is done, and shows all of them in one window), else in tmux, on hecpack's own server that leaves yours alone; with neither, or where Claude Code does not offer Code Mode (it does not through a gateway or proxy), the roles stay subagents. They need the `claude` command in a terminal, signed in, and run in the `auto` permission mode (`panePermissionMode` in `config.json`). Set up before 0.9.0: run `/hecpack:init --panes` and let it regenerate `config.json` and `context-map.json`.
- **Real context for subagents**: the builder hears its actual context size at about 180k (split before editing) and 300k (stop with `PARTIAL`), the reviewing agents at 300k (report what they have); counting tool calls stays as the fallback.
- **Handoff across compactions and fresh chats.** Before a `/clear` or a fresh session, and after a compaction, the session writes a note of at most ~40 lines in `tmp/handoff/`; the `handoff.mjs` hook counts compactions and lists the recent notes after a compaction or a `/clear`; compact instructions in CLAUDE.md say what a summary keeps. At deep the `context-size.mjs` hook proposes a fresh session with the note once, at a prompt past about 230k tokens of context; after the first compaction the `handoff.mjs` hook proposes it whatever the size.
- **A coordinator when it pays, with or without Claude Projects.** In a project chat that starts threads, the platform coordinates. In plain sessions the session the task came to takes the role, but only for two or more independent pieces big enough to beat a sub-session's own start cost. It picks subagents first and background sessions (`claude --bg`, or `start_session` where the desktop app offers it) for long pieces, in the same folder on separate files (a worktree only when the base is committed, since a worktree has none of the uncommitted work), keeps to 2–3 at a time, and stays serial when plan limits are tight. Fix lists go to builders about eight files or one folder a piece; at deep an audit's fixes run in waves with a combined check at each wave's close. Briefs and reports live in `tmp/handoff/`, and `/hecpack:coord` shows every piece, its session, worktree and report in one call.
- **Models per agent**, by alias in `config.json`: the builder on Opus at effort high (xhigh for a large or risky task, passed by the call), the reviewer, thinker and design-lead on Opus at effort xhigh, the checker and the e2e runner on Sonnet. With Fable on your account (`/init` asks) the thinker, slice-reviewer and design-lead run on it and on Opus at xhigh while its limit is out, with no config edit. The `agent-model.mjs` hook refuses an Agent call that breaks the table, or a design brief sent to a general-purpose agent; `designer-report.mjs` sends a designer report without its checklist line back once.
- **Your session's model is yours.** Once the builder writes the code, the main session only triages, briefs and reports, and Opus at medium effort serves it well; set it yourself (`/model`, `/effort`): `/init` never does.
- **Recipes per folder** in `.claude/rules/hecpack/` (`/hecpack:patterns`, offered at the end of `/init`): one short rule per role folder, drafted from your own files and loaded by Claude Code only when a session or an agent reads or edits a file that matches its `paths:`. They grow from work: at a task's wrap-up a reusable recipe goes into the rule of the folder the task worked in (one is created when none matches), replacing what it makes outdated, and the builder's report names it in a `Recipe:` line.
- **Your project's facts** in `.claude/hecpack/`: `stack.md` (technologies, versions, validation commands, the layout: packages, aliases, platform suffixes, route folders; gaps), `project-map.md` (one line per folder), `config.json` (level, language, Fable, thresholds, models), `context-map.json` (which rules load for which task and agent), the backlog, and after `/hecpack:arch` `architecture.md` (the accepted architecture, its rules and known problems). Generated from the repo, yours to edit; a second `/init` keeps what you edited, and never overwrites the backlog lists.
- **Hooks**, all silent in a project without `.claude/hecpack/config.json`: `context.mjs` (rules per task and agent), `agent-model.mjs` (models, left-out agents, design briefs), `designer-report.mjs`, `handoff.mjs` (after a compaction or `/clear`), `context-size.mjs` (deep, or `contextReminders: true`), `usage-sync.mjs` (the background usage count), `guard.mjs` (the guards above), `format.mjs` (`format: true`), `agent-context.mjs` (a subagent's real context at its checkpoints).

### Levels

| Level | What it sets up |
| --- | --- |
| lite | Session rules, triage, the code rules, the stack and validation commands, the checker agent; the session codes itself |
| standard | Lite plus the builder and the reviewer, the thinker, `/hecpack:slice-review`, the backlog, the project map and the coordinator role when splitting pays; the design-lead and the designer with a UI stack, the e2e runner with an e2e suite |
| deep | Standard plus the chain of chats with context-size reminders, an explicit `[coord]` coordinator session and audit fix batches in waves |

`/init` recommends one from the stack: deep for a monorepo with several workspaces, standard for a project with a real stack and tests, lite otherwise. You can always change `level` in `config.json`.

### Your existing rules

`/init` and `/preview` find the rule documents already in the project: `CLAUDE.md`, `AGENTS.md`, Cursor and Copilot rules, `.claude/rules`, `.claude/docs`, contributor docs. `/init` reads them and sorts every rule: already covered by hecpack (nothing to do), worth carrying over (kept where it is and loaded with the core, or moved into a short `.claude/hecpack/rules/<topic>.md`), or in conflict with hecpack. Each conflict comes to you as a question with both rules and the trade-off; nothing is replaced without your answer, and nothing of yours is deleted.

## What you get, what you don't, and how it differs from the project it grew from

hecpack is the generic part of the workflow of one Expo + Nx app. You get the process; you don't get that project's own rules, pages or policies.

**By level.**

- **lite**: the session rules (with handoff notes), triage, the code rules, `stack.md` with your validation commands, the checker; the session writes code itself.
- **standard**: plus the builder (plans and writes each code task in its own context, stops with `PLAN`, `SPLIT` or `QUESTION` when the task needs you, and with `PLAN` when you ask for the plan before any code), the reviewer (a single task, when you ask or a brief says `review after`; a second round only when a fix needed judgement), the thinker (unknown causes; feature fit before new functionality), the project map, the backlog files, the coordinator role when splitting pays and `/hecpack:slice-review`; with a UI stack the design-lead and the designer, with an e2e suite the e2e runner.
- **deep**: plus the chain of chats with context-size reminders, `[coord]` sessions and audit fix batches in waves.

At every level each agent's model and effort are one table in `config.json`, held by a hook.

**Not included, and why.**

- **Specific to that project**: a design canvas with scene renders, a page of checks on devices, hand-written stack patterns (an iOS HIG checklist, a sync engine, forms, render performance), an architecture checker with about 30 rules of its own. You get the generic code rules, per-folder recipes drafted from your own code, your own rule files carried over by `/hecpack:init`, and `/hecpack:arch`; stack packs are on the roadmap.
- **Depends on your plan**: the Fable agents. Without Fable they run on Opus at effort xhigh.
- **Yours to set**: permissions, git policy, the main session's model and effort, the auto-compact window.
- **That project's policy**: version bumps per package, no migrations before 1.0, release checklists, a reader for its performance logs.
- **Coming in 0.8.0**: the heavy-command queue and file claims for parallel sessions, as opt-in modules.

**How your day differs.**

| In the project it grew from | With hecpack |
| --- | --- |
| Design rounds on a shared canvas, refreshed from the code | Mockups and a build spec in `tmp/design/<task>/` |
| Checks by hand collected on one checks page | No checks page: a check that needs your device or account comes as exact steps in the report |
| Dozens of pattern docs, loaded per folder | Per-folder recipes drafted from your code at `/init` and grown at each wrap-up, loaded by path; the core rules plus the generated `stack.md`, `architecture.md` and your own rule files |
| Agents pinned to model ids, Fable for the thinking roles | Model aliases with a fallback, set at `/hecpack:init` |
| Heavy-command queue and file claims always on | Opt-in modules (0.8.0) |
| A weekly efficiency journal | `/hecpack:usage` on demand |

## Coexisting with your own setup

`/preview` and `/init` check what is already installed: your plugins (on and off), your own and the project's skills, agents, commands, hooks and MCP servers. They find where these overlap with each other and with what hecpack adds:

- **clash**: two things that start by themselves for the same job (two design skills the model may pick, two agents that review), or two hooks on the moment hecpack injects its rules or checks agent calls;
- **overlap**: the same job in commands you call by name, a project command that hides your own one with the same name, an MCP server set up twice;
- **works together**: something hecpack calls on when it is there, such as the `frontend-design` skill inside the designer.

`/init` reads each side of a clash, compares what they do, what they cost and how they fit the stack, recommends the one to keep (or a split, written to `.claude/hecpack/rules/coexist.md`) and asks you. When another plugin does design or e2e better, `--without designer` or `--without e2e-runner` leaves hecpack's agent out (`--without designer` drops the design-lead too) and its hook refuses calls to it. hecpack never disables or removes anything of yours: it gives you the `claude plugin disable` command or names the file.

hecpack sets no permissions and no git policy: what the agent may run, commit or push comes from your own `settings.json` and environment, and `/init` never touches `.claude/settings.json`.

## Development

```bash
npm test
claude plugin validate --strict .
claude --plugin-dir .          # try it in any project, then /hecpack:preview
```

Node 20 or newer. No dependencies. Layout and rules for contributors: `.claude/CLAUDE.md`; what is next: `ROADMAP.md`.

## License

MIT

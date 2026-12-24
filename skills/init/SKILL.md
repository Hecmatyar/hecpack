---
name: init
description: Set hecpack up in this project through a short guided choice. Scans the stack, proposes a level and the hecpack packs that fit, reads the rule documents the project already has and says what to carry over and what conflicts, checks the installed plugins, skills, agents and hooks against each other and against hecpack and recommends what to keep, then writes .claude/hecpack/ and one section in CLAUDE.md, and offers per-folder recipes drafted from the code. Use when the user runs /hecpack:init or asks to set hecpack up here.
argument-hint: "[--level lite|standard|deep] [--techs id,id] [--without designer,e2e-runner] [--fable] [--code-mode] [--panes] [--yes]"
disable-model-invocation: true
model: best
allowed-tools: Bash(node:*), Read, Glob, Grep, AskUserQuestion, Edit, Write
---

# hecpack init

A guided setup in eight short steps. The user picks; you do not decide for them, and you do not go deeper than they ask. Keep every message short: the choices, one line of reason each, your recommendation marked. Reply in the user's language; the files you write stay in English.

Nothing is written before step 5, and the only files written are the ones the plan lists, plus the recipes of step 7 after their own yes. Never run `/init`, never install, disable or uninstall a plugin yourself (give the command), never touch `.claude/settings.json`, never delete or rewrite a project file: `CLAUDE.md` gets one section, the rest is new under `.claude/hecpack/` and, for the recipes, `.claude/rules/hecpack/`.

## 1. Scan

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/scan.mjs" --project "${CLAUDE_PROJECT_DIR}"
```

Read the JSON. If `claude.hecpack` is true, say that hecpack is already set up here and that this run will refresh the generated files while keeping edited ones; go on.

## 2. Ask: level, techs, Fable and Code Mode

One `AskUserQuestion` with the first four questions, then the panes question on its own when it applies (skip a question the arguments already answer; `--yes` takes every recommendation without asking). hecpack sets no permissions and no git policy: those stay with the user's own environment and settings. The only setting it may write is the Code Mode key below, and only on a yes.

- **Level**: the three levels with one line each (`lite`: session rules, triage, the code rules, stack and checks, the checker agent; the session codes itself. `standard`: plus the builder, which plans and codes each task while the session orchestrates, the reviewer for M tasks, the thinker, `/hecpack:slice-review`, the backlog files and the project map; with a UI stack the design-lead and the designer, with an e2e suite the e2e runner. `deep`: plus the chain of chats with context-size reminders, sub-sessions with a coordinator and audit fix batches), the `recommended.level` marked with its `reason`.
- **Technologies**: multi-select of `techs`, all preselected; each with its version and where its rules would come from (`sources`). The user unticks what hecpack should ignore.
- **Fable** (standard and deep only; skip when `--fable` was given): does the account have the Fable model? Yes: the thinker, slice-reviewer and design-lead run on it, and on Opus at effort xhigh while its limit is out, with no config edit; pass `--fable` in step 5. No (the default): they run on Opus at effort xhigh.
- **Code Mode** (skip when `--code-mode` was given): Claude Code's experimental Code Mode runs reads, checks and edits as one script that prints only what the next step needs, so the context grows far slower on long tasks (hecpack's «read wide, print narrow»). Yes (recommended): pass `--code-mode` in step 5; it adds `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` to `env` in `.claude/settings.local.json` (the user's own file, not committed; everything else in it is kept) and takes effect in the next session. No: nothing is written.
- **Panes** (standard and deep, after a yes to Code Mode; skip when `--panes` was given or `panes.claude` in the scan is false, which means no `claude` command in the terminal: say that in one line): the builder, reviewer, thinker, slice-reviewer and design-lead run as separate Claude Code sessions with Code Mode on instead of subagents, each in a window the user can watch and answer in; the session starts them, waits and brings the report. They need herdr (recommended) or tmux. herdr (https://herdr.dev, open source) is made for agents: it knows by itself whether one works, waits for an answer or is done, and shows all of them in one window; tmux does the job with hecpack's own hook telling the state. The options by `panes` in the scan:
  - `engine: "herdr"`: yes in herdr (recommended), or no.
  - `engine: "tmux"`: install herdr (recommended; show `panes.install.command` for the user to run in a terminal, then go on: hecpack picks herdr up by itself the moment it is there, tmux until then), stay on tmux, or no panes.
  - `engine: null`: install herdr (recommended, the same command) or no panes; until it is installed the roles run as subagents, so a yes is safe.
  Any yes: pass `--panes` in step 5. You never run the install command yourself. `--yes` turns panes on only when an engine is there, and still names herdr's command when it is missing.

## 3. Go through the rules the project already has

`docs` lists the rule documents found (CLAUDE.md, AGENTS.md, Cursor or Copilot rules, `.claude/rules`, `.claude/docs`, contributor docs) with their headings and the hecpack topics each one touches. Read each one (Read; for a file over 400 lines read the sections whose headings touch a hecpack topic). Read hecpack's core rules once: `${CLAUDE_PLUGIN_ROOT}/core/session.md`, `workflow.md`, `code.md`, `coordination.md`.

Sort every rule you find into three groups, and report them as one compact list, grouped:

- **Already covered**: hecpack says the same (one line, no action).
- **To carry over**: a project rule hecpack has nothing on (stack specifics, folder rules, naming, a tool to run, a product rule). Proposal: keep the file where it is and load it with the code rules, that is pass it in `--rules`; a rule buried in a long file that mostly duplicates hecpack is better moved into a short new file `.claude/hecpack/rules/<topic>.md` (write it in step 5 with the user's yes, and list it in `--rules`).
- **Conflicts**: the project says one thing and hecpack's core another (the reply language, when to ask the user, triage or review steps, how reports look, git or dependency policy, which model does what). For each: the project's rule and hecpack's in one line each, then the advantage and the cost of each side in one line, then your pick. Put the conflicts to the user in one `AskUserQuestion` (one question per conflict, two options: keep the project's rule, take hecpack's; your pick as the first option). A kept project rule goes into `--rules` (or into `.claude/hecpack/rules/`); when hecpack wins, say which lines of which file the user may now delete; you do not delete them.

No documents found: say so in one line and go on.

## 4. Go through what is already installed

`audit` lists the installed plugins (`enabled` false is off), the user's and the project's own skills, agents, commands and hooks, and `conflicts`. Each conflict has a `kind` (`role`: the same job; `hook`: hooks on the moment hecpack injects its rules or checks agent calls; `name`: the same bare name twice; `mcp`: one server from two sources), a `severity` (`clash`: both can start by themselves, so the model may pick either for the same task, or both hooks run; `overlap`: they run only when called by name, or a name is shadowed; `together`: hecpack calls on the other one, nothing to choose) and its `items`, each with its `file`.

No conflicts: one line, go on. Otherwise, for each `clash` and each `overlap` with hecpack, read the items' files (a SKILL.md, an agent or command file, the hook's settings or script; at most the first 120 lines each) and compare them on what they actually do: what each covers that the other does not, how well each fits this stack, how each starts (by itself or by name), and what it costs (a hook or an always-on skill costs tokens on every prompt; one called by name costs nothing until used). Report each conflict in three or four lines: one line per item, then your pick for this project with the reason, which may be a split when each is better at a part. Overlaps without hecpack and `together` get one line each, no question.

Put the clashes to the user in one `AskUserQuestion` (one question per clash, at most four; your pick first). What each answer does:

- **hecpack's designer or e2e runner gives way**: pass `--without designer` (or `e2e-runner`) in step 5; config.json records it and hecpack's agent-model hook refuses calls to it, so the other plugin does that job.
- **Another plugin gives way**: give `claude plugin disable <name>` for the user to run, and say what else that plugin brings (`plugins[].counts`), since the whole plugin goes off. A user or project skill, agent or command: name its file, which the user may move or delete; you do not.
- **Both stay, each with a part**: one line per split in `.claude/hecpack/rules/coexist.md` (written in step 5, listed in `--rules`), such as `Design: hecpack:designer makes the boards and variants; expo-design-system sets up the tokens in code.`
- **hecpack's builder, reviewer, checker or thinker**: they carry the level and cannot be left out. When the user prefers another reviewer or planner, offer the split, or the lite level, which has none of them but the checker. Leaving the designer out leaves the design-lead out with it.
- **Two hooks on the same moment**: read what the other one injects. The same rules as hecpack's: keep one source and point the user to the file to edit. Different content: both stay; say the token cost.

## 5. Plan, confirm, write

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/init.mjs" --project "${CLAUDE_PROJECT_DIR}" --level <level> --techs <ids> --rules <paths> --without <agents> --fable --code-mode --panes --lang <code>
```

(`--lang` is the code of the language the user writes in, such as `en` or `de`, saved as the reply language in `config.json`; drop an empty `--techs`, `--rules` or `--without`, `--fable` unless the user said the account has Fable, and `--code-mode` and `--panes` unless they said yes to each.) Show the file list with its actions and the diff of every `update` (CLAUDE.md, an existing generated file). Files marked `kept` were edited since generation: tell the user and offer `--force` only if they want them regenerated. One confirmation (AskUserQuestion, or implied by `--yes`), then the same command with `--write`. Write the rule files from steps 3 and 4 first, so `--rules` finds them.

## 6. Fill the project map

At `standard` and `deep`, `.claude/hecpack/project-map.md` has an empty description per folder. Fill each line yourself from what the folder holds (its index or main files, its package.json description; one line per folder, what lives there, nothing else), with Edit. Skip a folder you cannot name in one line and leave its line empty.

## 7. Recipes per folder

Offer the recipes in one `AskUserQuestion`: a short recipe per role folder (screens, components, stores, hooks, data access, tests…), drafted from the project's own files and kept as a path rule that loads only when a session or an agent works in that folder. Recommended at standard and deep, optional at lite (two options: draft them now, or later with `/hecpack:patterns`). `--yes` takes the recommendation and still shows the drafts before writing. On a yes, read `${CLAUDE_PLUGIN_ROOT}/skills/patterns/SKILL.md` and follow its steps 1–4 (its own confirmation before anything is written; edited recipes are kept). A no: one line that `/hecpack:patterns` does it later.

## 8. Report

Report, in this order, about ten lines: the level and techs chosen; the agents now available (`agentModels` in the written config.json, with the models they run on; name the design-lead and the designer when the stack has UI and the e2e runner when it has a suite, and when it has none, the one-line suggestion from `stack.md` § E2E); with panes on, which engine runs them now, herdr's install command again when it is still missing, and how to watch them (`herdr`, or the `look=` line the first pane prints); the files written (at standard and deep, the backlog files in `.claude/hecpack/backlog/`, which every session appends to); one line of advice: once the builder writes the code (the session codes only the small tasks itself), the main session orchestrates and runs well on Opus at medium effort, set by the user (`/model`, `/effort`), never by hecpack; the layout in one line from the scan's `layout` (packages, aliases, platform suffixes, route folders: what `/hecpack:move` works from, fixed under `layout` in config.json when wrong); the project rules carried over and the conflicts settled; the recipes written in step 7 (or that `/hecpack:patterns` drafts them later); what was decided about the installed plugins and the commands left for the user; one line that `/hecpack:arch` gives a short architecture audit (the architecture the project has, its 3–5 key problems with a fix each) and, on a yes, the rules every later task is checked against, that `/hecpack:slice-review` (standard and deep, started by the user) is the batch's review: it judges each feature the uncommitted changes touch as a whole, or a feature the user names, that the guard hooks ask before an e2e run, an app build, a simulator boot, a dependency change or a manifest edit (`guards` in config.json turns one off) and, when `format` is true, that the project's own formatters run on every edited file, that `/hecpack:metrics` takes the first snapshot for a later comparison, that `/hecpack:usage` shows tokens and money per model with the last 7 days as the before (counted in the background from the next session start on), and that `/hecpack:preview` shows the whole picture on a page. Everything loads by itself from the next prompt on; nothing to restart.

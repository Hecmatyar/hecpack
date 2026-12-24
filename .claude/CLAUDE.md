# hecpack: working on the plugin

hecpack is for everyone, so everything it ships is in English: code, docs, catalog, README, the pages and the scripts' output. The skills tell the model to retell results in the user's language; nothing in the repo is translated. The pages reach the user in their language through a translation the model writes once into the plugin's data folder (`scripts/i18n.mjs`); a new page string goes into `scripts/i18n/en.json`, never inline in a page. Replies to the developer working on this repo follow the developer's language.

hecpack is a Claude Code plugin: a generic development workflow (core) plus a project layer generated from each project's stack. Users install it from this repo as a marketplace (`.claude-plugin/marketplace.json`, source `./`). This file is for development only; it lives in `.claude/` because `claude plugin validate` warns about a CLAUDE.md at the plugin root.

## Layout

- `.claude-plugin/` — plugin and marketplace manifests. Every commit bumps `version` in both `plugin.json` and `package.json` (patch for fixes and small additions, minor for a new command or a bigger feature): Claude Code updates an installed plugin only when its version changes. A test checks the two match.
- `core/` — the generic rules the context hook injects (`session.md`: working with the user, search, docs, backlog, handoff notes, reports; `workflow.md`: triage, roles, builder and review, thinker, design, e2e, models; `code.md`: how code is changed and built, one mechanism, UI, errors, tests, validation, the five review phases; `coordination.md`: chain of chats, sub-sessions and the coordinator, audit fix batches; `panes.md`: how the orchestrator runs roles as Code Mode panes, loaded only with `panes: true`; `worker.md`: what a pane itself follows). Project-specific facts never go here; they belong in the generated `.claude/hecpack/` of a project.
- `agents/` — `checker` at every level; `builder`, `reviewer`, `thinker` and `slice-reviewer` (for `/hecpack:slice-review`) from standard up; `design-lead` and `designer` when the stack has UI (`--without designer` drops both), `e2e-runner` when it has an e2e suite (`agentsFor` in `plan.mjs`). Users see them as `hecpack:<name>`. Their models and efforts by alias are `AGENT_MODEL` in `plan.mjs` (Fable rows with an Opus xhigh fallback when `fable` is set; the builder's row allows `efforts` high and xhigh); an agent file's frontmatter model and effort must match its row, since the hook reads them as the call's default.
- `hooks/hooks.json` + `scripts/hooks/` — context injection (registered `HOOK_PARTS` = 8 times per event, `context.mjs`), model limits, left-out agents and design briefs (`agent-model.mjs`, PreToolUse Agent), the designer's report check (`designer-report.mjs`, SubagentStop), handoff notes after compact and clear with a compaction counter (`handoff.mjs`), the fresh-session reminder past the context thresholds (`context-size.mjs`, UserPromptSubmit, deep or `contextReminders`), the usage sync at session start (`usage-sync.mjs`), the guards (`guard.mjs`, PreToolUse Bash and edit tools: asks before e2e runs, app builds, simulator boots, dependency changes and manifest edits; the reviewing agents read-only; `guards` in the config), the formatters on edit (`format.mjs`, PostToolUse and Stop, `format: true`) a subagent's or pane's real context at its checkpoints (`agent-context.mjs`, PostToolBatch), and a pane's state for `delegate.mjs` (`pane-state.mjs`; `role.mjs` says whether this process is a pane: `HECPACK_ROLE=worker`, `HECPACK_AGENT=<role>`). Every hook is silent in a project without `.claude/hecpack/config.json` (or `context-map.json` for the context hook; the usage sync also runs where `/hecpack:usage` has a store): keep it that way. The usage sync prints nothing and returns at once; the count runs detached.
- `skills/` — `preview` (`scripts/preview.mjs` + `scripts/preview-page.html`), `init` (`scripts/init.mjs`, writes after the guided choice), `metrics` (`scripts/metrics.mjs`), `usage` (`scripts/usage.mjs` + `scripts/usage-page.html`, prices in `catalog/prices.json`), `context` (`scripts/context-tree.mjs` + `scripts/context-tree-page.html`), `coord` (`scripts/coord.mjs`), `move` (`scripts/move.mjs` + `scripts/lib/move/`) and `arch` (`scripts/arch.mjs` + `scripts/lib/arch/`: the import graph, the rules, the audit), the three the model may call itself; `patterns` (`scripts/patterns.mjs` + `scripts/lib/patterns.mjs`: role folders, globs and representative files; the recipes in `.claude/rules/hecpack/`; user-invoked, and `/init` follows its steps); `slice-review` (no script: it cuts the batch by the layout's packages and the feature names, runs `slice-reviewer` per pass and merges; user-invoked only); `scripts/scan.mjs` is the JSON the skills read first. Shared logic in `scripts/lib/`: `detect` (stack, folders, Claude setup), `layout` (packages, entries, aliases, platform suffixes, route folders, read fresh each run; the Layout section of stack.md), `code` (the project's own TypeScript as the parser, sources, the file tree; shared by move and arch), `docs` (the project's rule documents), `sources` (packs, plugins, context7), `plan` (files per level, modules, level recommendation), `setup` (what preview, init and scan share), `metrics`, `usage` (transcripts, prices, the per-day report with working time, prompts and the cost split), `stages` (what a model call was for, context buckets), `context-tree` (readers, links, orphans, repeats), `audit` (installed plugins, skills, agents and hooks against each other and against hecpack), `patterns` (role folders by the names arch reads, their globs, representative files, the hash mark of a generated recipe), `i18n` (page strings: English source, translations in the data folder, plurals).
- `scripts/delegate.mjs` + `scripts/lib/delegate/` — Code Mode panes: `engine` (herdr if installed, else tmux; herdr's install command), `herdr` and `tmux` (the same interface: open, ready, prompt, status, screen, key, close), `transcript` (the last turn: report, context, Code Mode calls). Tests drive the tmux engine with `tests/fixtures/fake-claude.mjs`, which fires the real hooks.
- `catalog/` — `technologies.json` (what is detected and how), `packs.json` (hecpack stack packs).
- `tests/` — `node --test`, fixtures in `tests/fixtures/`.

## Rules

- No dependencies: Node 20+ built-ins only, ES modules (`.mjs`).
- `/preview`, `/metrics`, `/usage`, `/context`, `move --dry-run` and `arch` (audit and `--check`) never write into the user's project; everything goes to `${CLAUDE_PLUGIN_DATA}`. `arch` writes `.claude/hecpack/architecture.md` and, with `--adopt`, the context map only after the user's yes. `patterns` writes `.claude/rules/hecpack/<role>.md` only after the user's yes and keeps a recipe edited since generation (its frontmatter hash no longer matches) unless `--force`. `/init` writes only after the user's confirmation, merges one section into CLAUDE.md, never touches `.claude/settings.json` or any permission or git policy (those are the user's); the one setting it writes is the Code Mode env key, merged into `.claude/settings.local.json` on the user's yes (`--code-mode`), and keeps an edited generated file unless `--force`. Tests check each of these; keep them.
- The guided choice happens in the skill (AskUserQuestion), not in the scripts: a script prints JSON or a plan, the skill asks and retells. Keep the questions few and the options one line each.
- A new technology: a row in `catalog/technologies.json` (detect, covers, search words) and a fixture or test case when detection is not a plain dependency.
- Changing a core heading that `scripts/lib/plan.mjs` references (`#Triage`, `#Chain of chats`) breaks the context map: `tests/plan.test.mjs` checks every `hecpack:` path and heading.
- Plugin docs to check before changing manifests, hooks, skills or agents: https://code.claude.com/docs/en/plugins-reference

## Validation

```bash
npm test
claude plugin validate --strict .
```

Try it locally: `claude --plugin-dir ~/hecpack` in any project, then `/hecpack:preview`.

## Git

The user commits and pushes. Do not commit, push or create releases unless asked.

## Next

See `ROADMAP.md`.

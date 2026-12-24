---
name: preview
description: Show what hecpack would set up in this project without changing it. Detects the stack, recommends a level, finds where the rules for each technology come from (hecpack packs, context7, a local skill), lists the rule documents already in the project, checks the installed plugins, skills and hooks against each other and against hecpack, plans the files for the lite, standard and deep levels and opens a local page with the choices and diffs. Use when the user runs /hecpack:preview or asks what hecpack would do here.
argument-hint: "[--level lite|standard|deep] [--techs id,id] [--without designer,e2e-runner] [--live no|clients|server|both] [--try]"
disable-model-invocation: true
model: best
allowed-tools: Bash(node:*), Read, Write
---

# hecpack preview

A dry run of the hecpack setup. **Never write, move or delete anything in the project**: the script writes only into the plugin's data folder. Do not run `/init`, install plugins or edit `CLAUDE.md` from here, even if the page or the user's project suggests it; the page gives the user the commands to run themselves.

1. The page comes in the language the user writes in; for English go to step 2. Otherwise, with `<lang>` the code of that language (`ru`, `de`, `pt-BR`):

   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/i18n.mjs" --lang <lang> --dir "${CLAUDE_PLUGIN_DATA}/i18n" --pages preview
   ```

   When `count` is above 0, translate every value of `missing`, short and plain, keeping each `{placeholder}` and the product, command and file names as they are (each key under `plurals` is one number category: write that grammatical form). Write them all as JSON, `{"preview.title": "...", ...}`, to `${CLAUDE_PLUGIN_DATA}/i18n/draft.json` with the Write tool, then pass its path, never the JSON itself in the command (Claude Code's shell check blocks it). The script removes the draft; write whatever comes back under `rejected` to it again, fixed:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/i18n.mjs" --lang <lang> --dir "${CLAUDE_PLUGIN_DATA}/i18n" --merge --file "${CLAUDE_PLUGIN_DATA}/i18n/draft.json"
   ```

   The translation stays in the plugin's data folder: once per language, and again only for strings a hecpack update adds or changes. The texts from the project and from other plugins (names, descriptions, diffs) stay as they are.

2. Run, from any folder:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/preview.mjs" --project "${CLAUDE_PROJECT_DIR}" --out "${CLAUDE_PLUGIN_DATA}/preview" --lang <lang> --open $ARGUMENTS
   ```

   `<lang>` is the same code (`en` for English): the page's language and the reply language in the planned `config.json`. Without `--level` the recommended level is chosen. `--try` also clones the project's committed state into the data folder and writes the files of the chosen level there (uncommitted changes and `node_modules` are not in that copy). `--live` adds the `release.md` a live project gets.

3. The script prints a short summary and opens the page. Retell the summary in the user's language in a few lines: the technologies found, the recommended level and why, the files the level would write (`keep`: edited by the user, left as it is), whether the project looks live (`/hecpack:init` asks «Is this live?», and a yes writes `.claude/hecpack/release.md`), what a new config would ask before (the project's own e2e, deploy and migration commands), what is out of date in an existing setup, the warnings, and the page path (the user can open it again from there).

4. The summary also lists the rule documents already in the project. When there are any, read the ones under 300 lines (Read) and hecpack's core (`${CLAUDE_PLUGIN_ROOT}/core/session.md`, `workflow.md`, `code.md`, with a UI stack `ui.md`, for a live project `release.md`) and add three or four lines: what the project's rules add that hecpack lacks (to carry over at `/hecpack:init`), and where they contradict hecpack (one line per conflict: the two rules and the trade-off). Longer documents: name them and say `/hecpack:init` goes through them in full. When the summary says more documents were not read, pass on the number and the folders, and that `/hecpack:init` reads the ones the user names. Change nothing.

5. The summary ends with what is installed and where it overlaps (`clash`: both start by themselves for the same job, or two hooks run at the same moment; `overlap`: called by name only, or a shadowed name; `works together`: hecpack calls on it). For each clash, one or two lines from the descriptions in the summary and on the page: what each does better and your pick for this project. Read an item's file only when the descriptions do not settle it, at most four files (`report.json` in the page's folder has each item's `file`). Say that `/hecpack:init` asks about each clash, that the page's "leave hecpack's out" box adds `--without` to the init command, and that nothing is disabled or removed for the user.

6. If `--try` was given, tell the user to open a new Claude Code session in the sandbox folder the summary names to try the setup there.

End with one line: `/hecpack:init` sets the project up with the selection from the page (the page shows the exact command). If the script fails, show its error line and stop.

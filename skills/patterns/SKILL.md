---
name: patterns
description: Draft per-folder recipes from this project's own code (screens, routes, components, feature slices, hooks, stores, forms, data access, unit tests, e2e) and, after the user's yes, keep each as a path-scoped rule in .claude/rules/hecpack/<role>.md that Claude Code loads whenever a session or a subagent reads or edits a file in that folder. Use when the user runs /hecpack:patterns; /hecpack:init runs the same steps.
argument-hint: "[--refresh <role>] [--force]"
disable-model-invocation: true
allowed-tools: Bash(node:*), Read, Write, Glob, Grep, AskUserQuestion
---

# hecpack patterns

A recipe says how a typical file of one folder is built in this project, so the next task there follows the code instead of guessing. A script finds the folders and picks the files to read; you read them and write the recipes; nothing is written before the user's yes. Reply in the user's language; the recipes stay in English.

## 1. List the folders

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/patterns.mjs" --project "${CLAUDE_PROJECT_DIR}" $ARGUMENTS
```

The listing writes nothing (`--force` only matters in step 4). The JSON has `roles` (each with `id`, `label`, `rule` (its file), `paths` (the globs it loads for), `files`, `dirs`, `lines` (median and max), `tested` (files with a test of their own), for feature slices `slices` and `shared` (the subfolders most slices have), `representatives` (2–3 typical, recent files, each with its `test` when it has one) and `status`: `missing`, `generated` (as hecpack wrote it, safe to replace) or `edited` (changed since, kept unless `--force`)), `small` (roles with fewer than two files of their main type: no recipe unless the user names one) and `projectRules` (the project's own path rules, with their globs). No roles: say so in one line, name the `small` ones, and stop.

A `small` role the user names is drafted too: run the listing again with `--refresh <role>`, which gives its representatives however few files it has.

Skip a role whose `status` is `edited` unless `--refresh` names it, and a role a project rule already covers (its globs match the same folders): one line each in the report.

## 2. Read

For each remaining role read its representatives and the `test` of one of them, in full (offset and limit for a file over 300 lines). Read at most two more files of a role, only when the representatives disagree on something a recipe would state (then the majority rule is the fact; a split is stated as a split). About 30 reads in all; a role that would need more gets the facts you have.

## 3. Draft

One recipe per role, at most about 40 lines, in this shape; leave out a section the code says nothing about:

```markdown
# <Label>

<One line: what lives here and the exemplars to copy, `path` and `path`.>

## A typical file
- <the order of its parts: imports, types, the component or function, helpers, exports; default or named export; file and folder per unit; platform variants or co-located styles>

## Data
- <where data comes from: props, a hook, a store selector, a query, a loader; who mutates it>

## Imports
- <what it imports (the shared kit, an alias, the domain), and what it never imports (seen in none of the files)>

## Naming
- <file, folder, export, hook, test id names as the files show them>

## Tests
- <where the test sits, what it renders or calls, the helpers it uses; or that this folder has none>
```

Facts only, each seen in the code you read (in two of the files, or stated as true of the exemplar). A role with one file: the recipe says it was read from that file alone, and states nothing as the folder's habit. No rule the code does not show, nothing hecpack's core rules or the project's rules already say, no advice. Paths and names exactly as in the files.

## 4. Confirm and write

Show the drafts, each under its file path and globs, then one `AskUserQuestion`: write them all (recommended), choose which, or not now. A role whose glob looks wrong to the user takes their globs (`paths` in its draft). On a yes, write the chosen ones as JSON to `${CLAUDE_PLUGIN_DATA}/patterns/drafts.json` with the Write tool (when a write there is refused, `tmp/hecpack-patterns.json` in the project), each role a string or an object with its own `paths`:

```json
{"components": "# Components\n\n…", "hooks": {"body": "# Hooks\n\n…", "paths": ["src/hooks/**/*"]}}
```

Then pass its path, never the JSON itself in the command (Claude Code's shell check blocks it):

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/patterns.mjs" --project "${CLAUDE_PROJECT_DIR}" [--refresh <role>] --write --drafts "${CLAUDE_PLUGIN_DATA}/patterns/drafts.json" [--force]
```

`--force` only when the user asked to replace an edited recipe. Each recipe gets a `hecpack:` line in its frontmatter (Claude Code ignores the field and strips it before loading): its hash, so a later run sees an edit and keeps the file.

Report in about five lines: the recipes written, kept or skipped with their globs; that each loads by itself when a session or an agent reads or edits a file in its folder, at no cost elsewhere; that they grow at each task's wrap-up (a reusable recipe goes into its folder's rule); and that `/hecpack:patterns --refresh <role>` drafts one again. Suggest `/hecpack:context` to see them among the rules by path.

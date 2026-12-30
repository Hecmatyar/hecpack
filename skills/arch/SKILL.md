---
name: arch
description: A short architecture audit of a JavaScript or TypeScript project (import loops, imports against the layers, shared UI that reaches into data, tangled folders, hubs, oversized files and folders, unused files, two libraries for one job) with the 3–5 problems worth fixing and an industry fix for each, then the accepted rules in .claude/hecpack/architecture.md; and the check of the files a task changed against those rules. Use when the user runs /hecpack:arch or asks what is tangled in the architecture, and run its check yourself during validation when .claude/hecpack/architecture.md exists.
argument-hint: "[--check [--fast] <files> | --check --changed | --check --diff <range>]"
allowed-tools: Bash(node:*), Read, Glob, Grep, AskUserQuestion, Write
---

# hecpack arch

Two modes. The script reads the whole import graph in seconds with the project's own TypeScript; you read only what it points at. Reply in the user's language; architecture.md stays in English.

## Check, during a task

When `.claude/hecpack/architecture.md` exists, or a feature note holds a contract, validation includes:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/arch.mjs" --check <the files the task changed> --out "${CLAUDE_PLUGIN_DATA}/arch"
```

Instead of the files: `--changed` (git's uncommitted files) or `--diff <range>` (`main`, `a..b`, `a...b`), each with folders to narrow it. What the script reads of each file is kept in `--out` by content, so a repeated run parses only what changed.

`--check --fast <files>`, while editing: only what a touched file answers by itself (its imports against the layers, its folder, its comments and literals), with no import graph; its last line names the rules it left to the full check. Never the closing check.

Exit 1 means errors: a break in a file the task touched is fixed in the same task (the code rules' «neighbours» rule), or, when the user agrees it is right, gets an `allow` entry with its why in the block. Warnings never fail the check: `kit-size`, `folder-size` and `kit-markup-late` (markup far below the component's start) are split by meaning when the task is already changing that file; the signals ask a question, and a good answer is reason enough to leave one:

- `one-caller`: an exported hook, thin wrapper or store with one caller; inline it or keep it private there.
- `hook-depth`: a chain of hooks over the limit; `stray-exports`: a name no file imports, entries and routes apart.
- `central-helpers`: a raw pattern the block's `centralHelpers` says a helper replaces.
- `comments`: on changed lines, one over two lines or one that says what the next line says.
- `token-literals`: a colour, or a spacing in pixels, written out by hand in a package that has design tokens; `entry-only-index`: an index inside a package; `deep-import`: an import past another package's entry.
- `test-shape`: a test file with six or more of the project's modules mocked, or over 100 lines of setup; `test-growth` (`--changed` and `--diff` only): tests grew over twice the source.

Errors beside the import rules, each only when the project has the thing:

- `locale-parity`: the JSON or YAML translation files of a set differ in keys or placeholders, or lack a plural form their language needs; one touched file checks the whole set.
- `doc-paths`: a path in backticks in the agent docs (CLAUDE.md files, `.claude/rules/`, `.claude/hecpack/`, what the context map lists) does not exist; in a doc the task left alone, only a path the task deleted or moved.
- `platform-pairs`: a file and its platform variants (`.ios`, `.web` …) export different runtime names, or a variant imports itself.
- `module-contract`: the code goes against the contract a slice review accepted in a feature note (`code.md` § One mechanism): a private name taken from outside its module, data written or listened to past its owner, a link the contract calls wrong, a name it points at that is gone. It runs without an accepted architecture too, then alone. Fix the code; a name that only moved gets its new path in the note, any other line changes on the user's word.

Name the changed docs and translation files too, not only the code. The validation line of your report gives the counts.

## Audit, when the user asks

Budget: about five minutes and some fifteen file reads. Do not open every finding.

1. `node "${CLAUDE_PLUGIN_ROOT}/scripts/arch.mjs" --out "${CLAUDE_PLUGIN_DATA}/arch"`: JSON with `rules` (from architecture.md, or inferred from folder names), `layers`, `sharedUi`, `breaks` per rule (count and top entries), `signals` (the same for the warnings above), `cycles`, `twoWayPackages` and `twoWayUnits` (folders that import each other: `against` is the likely wrong direction), `hubs`, `pullsEverything`, `bigFiles`, `unused`, `twoTools`, `docs`, `readFirst`, and `proposedRules` when none are accepted yet, its kit limits taken from the sizes of the project's own components (`proposedLimits` when the accepted block has no `limits`). A refusal for a missing TypeScript package: tell the user the line it prints and stop. A `note` instead of the graph means the project has no JavaScript or TypeScript: pass on the note and the `breaks` it lists (translations, doc paths), propose no rules and stop.
2. Read the `docs` first (the project's own architecture docs and map), then the `readFirst` files, in parts when long. At most three more files, only for a question the summary cannot answer.
3. Judge. Inferred rules are guesses from folder names: a break is real only when it goes against how the project actually works (its docs, the direction most of its imports take). Drop the false ones and say why in a few words.
4. Report, about 40 lines at most:
   - **The architecture this is**, in 2–4 lines: the scheme it follows in fact (feature-sliced, layered by technical role, Nx libraries per layer, package by feature, hexagonal, MVC) and where it departs from it.
   - **3–5 key problems**, biggest first, each with: what (the count and one or two paths), why it hurts (what breaks or slows down because of it), the fix by a named industry practice adapted to this project (layers with a public API per slice as in FSD; the dependency rule of clean and hexagonal architecture; module boundaries by tags in Nx; package by feature; a shared kernel extracted; a dependency inverted through a callback or interface; a hub split by meaning), and its cost (S, M or L, and the files; moves go through `/hecpack:move`).
   - **Smaller things** in one line, and which problem to start with.
   Only problems that change how the code is worked on; not a list of every finding.
5. One `AskUserQuestion`: adopt the rules and the problem list (recommended), the rules only, or not now.
6. On a yes, write `.claude/hecpack/architecture.md` from the template below (the `hecpack-arch` block is `proposedRules` or the accepted block, corrected by your judgment: layers named as the project names them, false layers out, the accepted exceptions under `allow` with their why), then run `node "${CLAUDE_PLUGIN_ROOT}/scripts/arch.mjs" --adopt` (it loads the file into code sessions, the builder and the reviewer) and `--check` once to confirm the block reads; give the counts. Tell the user the problems get fixed in the tasks that touch them, or in a task per problem when they ask.

This command changes no code.

~~~markdown
# Architecture

Accepted on <date> after /hecpack:arch. The code rules, the builder and the reviewer follow it; `/hecpack:arch --check` checks the files a task touches against the block at the end. It changes with the user's word when the architecture changes.

## What this project is

<2–4 lines: the scheme, the layers and what each holds>

## Rules

- <one line per rule, then its why>

## Known problems

Fixed in the tasks that touch them, biggest first; a fixed one is deleted.

- <problem>: <paths>. Fix: <the fix>. Cost: <S|M|L>.

## Check

```hecpack-arch
{
  "layers": [{ "name": "<top layer>", "paths": ["<folder>/*"], "isolated": false }],
  "roles": true,
  "sharedUi": ["<shared UI folder>"],
  "allow": [{ "from": "<glob>", "to": "<glob>", "why": "<reason>" }],
  "centralHelpers": [{ "pattern": "<regular expression>", "use": "<helper> from <its file>", "why": "<reason>" }],
  "limits": { "kitLines": 210, "kitImports": 18, "folderModules": 15 }
}
```
~~~

Layers go top to bottom; a trailing `/*` makes each folder below a slice, and `isolated` keeps the slices of a layer from importing each other. `roles` keeps role folders in one direction (components → hooks → store → api → lib → constants → types). `sharedUi` folders import no store, api or feature code. `centralHelpers` holds only helpers the project already has (else leave it out); the file named in `use` and the globs in `except` are not checked. `"rules": { "<rule>": false }` switches a rule off, an `allow` row with a `rule` and no `to` spares the files of `from` from it. In an `allow` row for `doc-paths`, `from` is the doc and `to` the path it may name.

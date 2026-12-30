---
name: move
description: Move or rename files and folders in a JavaScript or TypeScript project and rewrite every import that pointed at them (relative paths, tsconfig aliases, package entries and their export lines, across packages), or rename an export in every place that uses it, with a dry run first. Use whenever a task moves, renames or regroups source files or folders, or renames a function, component, hook, type or constant used in several files, instead of mv, search and replace or hand edits, or when the user runs /hecpack:move.
allowed-tools: Bash(node:*)
---

# hecpack move

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/move.mjs" --dry-run <from> <to> [<from> <to> …]
node "${CLAUDE_PLUGIN_ROOT}/scripts/move.mjs" <from> <to> [<from> <to> …]
node "${CLAUDE_PLUGIN_ROOT}/scripts/move.mjs" [--dry-run] --rename <path>#<name> <new name>
```

Paths are relative to the working directory; the project is its git work tree (`--project <dir>` for another). It reads the project's layout fresh each time (packages, aliases, platform suffixes, route folders; the Layout section of `.claude/hecpack/stack.md` shows it) and parses with the project's own TypeScript.

## Moving files and folders

- `<to>` is the full new path, never a folder to drop the file into. A file, or a module path without extension, moves its group: platform variants (`Foo.ios.tsx`), same-base tests and stories, an image's `@2x` and `@3x`; a new base name renames them all, and `Foo.ts` → `Foo.tsx` (or back) changes that one file's extension in place. Moves that belong together go in one call, so the links between them stay right.
- Run `--dry-run` first when the move crosses packages or touches more than a few files; read the edits, then run it for real.
- Exit 2: refused, nothing written. Fix the arguments as the message says. In a route folder the file paths are URLs: a move that keeps the address (into or out of a group such as `(tabs)`) goes through as it is, one that changes it needs the user's yes, then `--routes`; an entry file or a package root moves by hand with its config.
- Exit 1: `todo:` lines are links it could not rewrite safely (an import that now reaches into another package's internals, a namespace import of moved names). Settle each the way the architecture wants it (export it from that package's entry, move the dependency too, or keep the file where it was); none stays open.
- `mention (not rewritten):` lines are the moved paths in docs, configs and tool settings. Update the ones that are references (the project map, rule files, jest, metro or vite configs) in the same task.
- After the move, run the `next:` command (the project's checks; the task's one validation covers it when that comes right after) and list the moved files apart for the review: old → new, with only their imports changed.

## Renaming an export

- `<path>` is the file that declares the export, `<name>` its present name. It renames the declaration, its platform variants, every import, re-export and use across packages, as TypeScript resolves them, never by text; the new texts are checked in memory first, and nothing is written when a reference would be lost.
- Run `--dry-run` first for a name used in more than a few files: `declared` lines are the declarations found, `edit` lines the files with their counts.
- `mention` lines are the old name where no type reaches: a mock factory's key, strings, comments, docs. Update those that mean the export, in the same task.
- Exit 1: `todo:` lines are files or packages TypeScript does not read (a `.vue` file, a script outside every tsconfig, a package read from its build output): settle each by hand; or `the check failed: nothing written`, with the lines that would not have matched: rename by hand and count the places before and after.
- Exit 2: refused, nothing written, with the cause: the new name is already taken in a file or a module's exports, the file only re-exports the name (give the one that declares it), it is a default export (it has no name to rename), another session claims one of the files. Fix the cause and run it again.
- Run the `next:` lines: the project's checks, and the move of the file itself when it was named after the export.

## Both

- No TypeScript package found: say so to the user with the line the refusal prints (adding a dev dependency is their call) and move with the LSP's rename meanwhile.

When the user ran the command, retell the result in their language: what moved or was renamed, what was rewritten, and what is left to them.

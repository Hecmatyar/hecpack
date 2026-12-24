#!/usr/bin/env node
// The code map: a folder's modules, their exports and the first sentence of each export's leading
// comment, with the project's own TypeScript as the parser. Read-only.
//
//   node map.mjs [--project <dir>] [--all] <path> [<path> …]    a folder, a module or a workspace package name
//   node map.mjs --missing <path> [<path> …]                    only the exports without a comment
//
// The project is the git work tree of the working directory (or --project); paths are relative to the
// working directory, else to the project. A folder that is a package prints its entry's exports first;
// a large folder prints each subfolder as one line, unless --all. Without TypeScript its own files are listed
// by name only; Python and Go files need no parser. Exit code 0, or 2 on an unknown path, a wrong argument, or --missing without TypeScript.

import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readTree } from './lib/code/tree.mjs';
import { loadTypeScript, TYPESCRIPT_MISSING } from './lib/code/typescript.mjs';
import { findWorkspaces, readJson } from './lib/detect.mjs';
import { readLayout, within } from './lib/layout.mjs';
import { mapLines, needsParser, UnknownPathError } from './lib/map.mjs';

const USAGE = 'usage: map.mjs [--missing] [--all] [--project <dir>] <path> [<path> …]';

const workTree = (cwd) => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};

export const parseOptions = (argv, workingDir = process.cwd()) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { missing: { type: 'boolean', default: false }, all: { type: 'boolean', default: false }, project: { type: 'string' } },
  });
  if (!positionals.length) throw new Error('expected a folder');
  const cwd = realpathSync(workingDir);
  const root = realpathSync(resolve(cwd, values.project ?? workTree(cwd) ?? cwd));
  // A path that is not there from the working directory is left as given: a repo path or a package name.
  const repoPath = (path) => {
    const inside = relative(root, resolve(cwd, path)).split('\\').join('/');
    return existsSync(resolve(cwd, path)) && !inside.startsWith('..') ? inside : path;
  };
  return { root, paths: positionals.map(repoPath), missing: values.missing, all: values.all };
};

// → { exitCode, lines }. parse: whether loadTypeScript found a parser.
export const run = ({ root, paths, missing = false, all = false, parse = true }) => {
  const layout = readLayout(root, findWorkspaces(root, readJson(join(root, 'package.json'))));
  const tree = readTree(root);
  // Only JavaScript and TypeScript need the parser; a package name counts as code that does.
  const unread = !parse && tree.files.some((file) => needsParser(file) && paths.some((path) => !(tree.dirs.has(path) || tree.fileSet.has(path)) || within(file, path || '.')));
  if (missing && unread) return { exitCode: 2, lines: ['map: --missing ' + TYPESCRIPT_MISSING] };
  const lines = [];
  let exitCode = 0;
  for (const path of paths) {
    try {
      lines.push(...mapLines({ root, layout, tree, path, all, missing, parse }));
    } catch (error) {
      if (!(error instanceof UnknownPathError)) throw error;
      lines.push('map: ' + error.message);
      exitCode = 2;
    }
  }
  if (unread && !exitCode) lines.push('map: file names only for JavaScript and TypeScript; reading the exports ' + TYPESCRIPT_MISSING);
  return { exitCode, lines };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error('map: ' + error.message + '\n' + USAGE);
    process.exit(2);
  }
  const { exitCode, lines } = run({ ...options, parse: !!loadTypeScript(options.root) });
  console.log(lines.join('\n'));
  process.exitCode = exitCode;
}

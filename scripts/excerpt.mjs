#!/usr/bin/env node
// A look-up of a reading: one declaration, one section of a doc or the names of a file, with line numbers, instead of the
// whole file. How a file is read: lib/review/excerpt.mjs.
//
//   node excerpt.mjs <path>#<name>[,<name>…]…     the declaration of each name with the comment above it, at any depth: an
//                                                 inner function, a method, cart.add for the one inside cart
//   node excerpt.mjs <doc>.md#<heading>…          the section under the heading that is this text or starts with it
//   node excerpt.mjs --names <path>…              the names a file can be asked for, with their lines and ~tokens
//
// Every declaration of the name is printed, the top-level ones first; code carries its marks against HEAD (⟨changed⟩, the
// lost lines quoted). A declaration over 150 lines comes without the functions inside it, and the line under it says which
// were cut. [--project <dir>], else the git work tree of the working directory; a path is relative to either. Read-only.
// Exit code 0, or 2 on a wrong argument, a missing file or an unknown name (the near ones are named, the rest is printed).

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadTypeScript } from './lib/code/typescript.mjs';
import { readChanges } from './lib/review/changes.mjs';
import { entryBlock, excerptsOf, namesLines, repoPath, rootOf, seedOf } from './lib/review/excerpt.mjs';

const USAGE = 'usage: excerpt.mjs [--project <dir>] <path>#<name>[,<name>…]… | <doc>.md#<heading>… | --names <path>…';

export const parseOptions = (argv, cwd = process.cwd()) => {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { names: { type: 'boolean', default: false }, project: { type: 'string' } } });
  if (!positionals.length) throw new Error(values.names ? 'expected a file' : 'expected <path>#<name>');
  const root = rootOf(cwd, values.project);
  const seeds = positionals.map((seed) => (values.names ? { path: repoPath(root, cwd, seed) } : seedOf(seed, { root, cwd })));
  return { root, names: values.names, seeds };
};

// → { exitCode, lines, errors }.
export const run = ({ root, names = false, seeds }) => {
  loadTypeScript(root);
  const errors = [];
  const isFile = (path) => existsSync(join(root, path)) && statSync(join(root, path)).isFile();
  const files = seeds.filter(({ path }) => isFile(path) || (errors.push(`no file ${path}`), false)).map((seed) => ({ ...seed, text: readFileSync(join(root, seed.path), 'utf8') }));
  if (names) return { exitCode: errors.length ? 2 : 0, errors, lines: files.flatMap(({ path, text }) => namesLines(path, text)) };
  // A doc is read for what it says today: no marks.
  const marks = files.some(({ path }) => !/\.mdx?$/.test(path)) ? readChanges(root)?.marks : null;
  const lines = files.flatMap(({ path, text, wanted }) => {
    const { blocks, unknown } = excerptsOf({ path, text, wanted });
    errors.push(...unknown);
    return blocks.map((entry) => entryBlock({ path, text, entry, marks: entry.isSection ? undefined : marks?.get(path) }));
  });
  return { exitCode: errors.length ? 2 : 0, errors, lines };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`excerpt: ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  const { exitCode, lines, errors } = run(options);
  if (lines.length) console.log(lines.join('\n').trimEnd());
  for (const error of errors) console.error(`excerpt: ${error}`);
  process.exitCode = exitCode;
}

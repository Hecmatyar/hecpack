#!/usr/bin/env node
// A look-up of a reading: who uses an export, through barrels and package entries, with the lines it stands on. How the
// users are found: lib/review/callers.mjs, on the import graph of the architecture check.
//
//   node callers.mjs <path>#<name>[,<name>…]…            the files that take it, then the files that only pass it on
//   node callers.mjs --tests <path>#<name>[,<name>…]…    the test files instead: those that take it, and those that only
//                                                        write it (a mock, a string, an e2e flow)
//
// <path>: a file, or a package or alias as an import writes it. `default` asks for the default export; types count like
// values and are marked; the files of a platform pair are one module. In another language, or without the project's
// TypeScript, the files are found by the word, and the answer says so. [--project <dir>], else the git work tree of the
// working directory. Read-only. Exit code 0, or 2 on a wrong argument or a name the file does not export (the near ones
// are named, the rest is answered).

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { callersLines, callersOf, createUsers } from './lib/review/callers.mjs';
import { namesIn, rootOf, seedOf } from './lib/review/excerpt.mjs';
import { loadProject } from './lib/review/project.mjs';

const USAGE = 'usage: callers.mjs [--tests] [--project <dir>] <path>#<name>[,<name>…]…';

export const parseOptions = (argv, cwd = process.cwd()) => {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { tests: { type: 'boolean', default: false }, project: { type: 'string' } } });
  if (!positionals.length) throw new Error('expected <path>#<name>');
  const root = rootOf(cwd, values.project);
  const seeds = positionals.flatMap((seed) => {
    const { path, wanted } = seedOf(seed, { root, cwd });
    return namesIn(wanted).map((name) => ({ path, name }));
  });
  return { root, seeds, tests: values.tests };
};

// → { exitCode, lines, errors }.
export const run = ({ root, seeds, tests = false }) => {
  const project = loadProject(root);
  const users = project.parsed ? createUsers(project) : null;
  const answers = seeds.map((seed) => callersOf(project, seed, users));
  const errors = answers.flatMap(({ error }) => error ?? []);
  return { exitCode: errors.length ? 2 : 0, errors, lines: answers.filter(({ error }) => !error).flatMap((answer) => callersLines(project, answer, { tests })) };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`callers: ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  const { exitCode, lines, errors } = run(options);
  if (lines.length) console.log(lines.join('\n'));
  for (const error of errors) console.error(`callers: ${error}`);
  process.exitCode = exitCode;
}

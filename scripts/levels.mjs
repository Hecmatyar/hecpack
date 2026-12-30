#!/usr/bin/env node
// The first step of a slice review: the uncommitted change by feature and module, each module with the hint of the level it
// is read at. The session shows the user this list, corrected by the doubts, before a reading starts.
//
//   node levels.mjs [--without '<glob>']…                             the table
//   node levels.mjs --doubts <feature>[/<module>]… [--without …]…     the lines the doubts of these modules stand on, whole
//
//   the change: 12 files, ~14k tokens · 2 features · base 1a2b3c4
//   notes · slice · change ~9k in 8 files · whole code ~54k · contract accepted
//     list · 2 flow · 3 files · ~4k
//       src/features/notes/list/save.ts:12 writes collection:notes new        what decided the level
//       in doubt: only the body changed: useNotes → row, @search              what lifts nothing: look at it yourself
//       paths: src/features/notes/list/{save.ts, useNotes.ts}
//   other, no feature takes them (3 files): …    flow by itself, no feature takes it: …
//   tests, not reviewed: …    dropped: …    out of scope: …
//
// The hint judges what changed, from the syntax tree of the text at HEAD and the text now: 0 simple (looks, texts, comments,
// a formula or a condition inside a function), 1 module (what a module takes or returns, or when it fires), 2 flow (a
// dependency between modules, who writes or reads data, the shape of stored data, merging, sync, access rules). 3, the whole
// feature, is only the user's word. A module in another language, or every one without the project's TypeScript, says «judge
// by the diff». How it judges: lib/review/levels*.mjs.
//
// --without: paths out of scope; * stays inside a folder, ** is any depth, a folder takes all under it. The project is the
// git work tree of the working directory, or --project <dir>. Read-only. Exit code 0, or 2 on a wrong argument, outside git,
// a glob no file matches or a target of --doubts with no change (the others are still printed).

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readChanges } from './lib/review/changes.mjs';
import { rootOf } from './lib/review/excerpt.mjs';
import { doubtLines, levelsOf, tableLines } from './lib/review/levels.mjs';
import { loadProject, matcherOf, normalize } from './lib/review/project.mjs';

const USAGE = "usage: levels.mjs [--without '<glob>']… [--project <dir>] | --doubts <feature>[/<module>]… [--without '<glob>']…";

export const parseOptions = (argv, cwd = process.cwd()) => {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { doubts: { type: 'boolean', default: false }, without: { type: 'string', multiple: true, default: [] }, project: { type: 'string' } } });
  if (positionals.length && !values.doubts) throw new Error(`the table is of the whole change: unexpected ${positionals[0]}`);
  if (values.doubts && !positionals.length) throw new Error('--doubts takes a <feature> or a <feature>/<module> of the table');
  return { root: rootOf(cwd, values.project), without: values.without, doubts: values.doubts ? positionals : null };
};

const targetOf = (text) => {
  const [feature, ...module] = text.split('/').filter(Boolean);
  return { text, key: normalize(feature ?? ''), module: module.join('/') || null };
};

// → { exitCode, lines, errors }.
export const run = ({ root, without = [], doubts = null }) => {
  const changes = readChanges(root);
  if (!changes) return { exitCode: 2, lines: [], errors: [`${root} is in no git work tree`] };
  const project = loadProject(root);
  const idle = without.filter((glob) => ![...changes.paths, ...project.tree.files].some(matcherOf([glob])));
  if (idle.length) return { exitCode: 2, lines: [], errors: idle.map((glob) => `--without '${glob}' matches no file`) };
  if (!changes.paths.length) return { exitCode: 0, lines: [`the change: nothing against ${changes.base}`], errors: [] };
  const levels = levelsOf(project, changes, { without, asked: doubts?.map(targetOf) ?? null });
  const blind = project.parsed ? [] : ['no TypeScript of the project to read with: sizes and paths alone, judge by the diff'];
  if (!doubts) return { exitCode: 0, lines: [...blind, ...tableLines(levels)], errors: [] };
  const there = levels.features.flatMap(({ name, modules }) => modules.map((module) => `${name}/${module.name}`));
  const errors = levels.unknown.map((target) => `no change in ${target}; there is: ${there.join(', ') || 'no feature with a change'}`);
  return { exitCode: errors.length ? 2 : 0, lines: doubtLines(levels), errors };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`levels: ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  const { exitCode, lines, errors } = run(options);
  if (lines.length) console.log(lines.join('\n'));
  for (const error of errors) console.error(`levels: ${error}`);
  process.exitCode = exitCode;
}

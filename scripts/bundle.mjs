#!/usr/bin/env node
// The review bundles of a feature: its contract, modules, links, data and code in markdown, so a reader judges those files
// instead of tracing the feature. What stands in one: lib/bundle.mjs.
//
//   node bundle.mjs <feature>[/<module>]… [--level module|flow|feature] [--whole] [--without '<glob>']… [--out <folder>] [--project <dir>]
//
// <feature>/<module>: a module by its name in the bundle's `## Modules` ('cart/(features)' quoted, or cart/features), else a
// folder, which narrows the feature. <feature> alone: every module; at the levels module and flow those with a change.
//   --level module    these modules and their callers
//   --level flow      these modules and the rest of the path of their data, the feature's other modules included
//   --level feature   (the default) every module, its callers and the other places of its data
//   --whole           the code as it is, changed or not: no lost line is quoted, the head says the user named it
//   --without         files left out of the code and the changes; one the code needs stays context, marked out of scope.
//                     * stays inside a folder, ** is any depth, a folder takes all under it
//
// Writes tmp/handoff/slice-<feature>[-<module>…]-bundle.md, over the budget …-<n>-bundle.md (or into --out, relative to the
// working directory), removing the bundles an earlier run left there for the same target, and nothing else. Prints a line
// a file, the paths of the project relative to its root:
//   <path> ~<n>k tokens · <feature> <i>/<count> · <level> · <module>, <module>[ (part <k> of <n>)] · <n> files, <n> changed
// The project is the git work tree of the working directory (or --project). Exit code 2 on an unknown feature, module or
// folder (with the names there are) or a wrong argument.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildBundles, LEVELS, targetsOf } from './lib/bundle.mjs';
import { TYPESCRIPT_MISSING } from './lib/code/typescript.mjs';
import { readChanges } from './lib/review/changes.mjs';
import { HANDOFF, loadProject, matcherOf, UnknownFeature } from './lib/review/project.mjs';

const USAGE = "usage: bundle.mjs <feature>[/<module>]… [--level module|flow|feature] [--whole] [--without '<glob>']… [--out <folder>] [--project <dir>]";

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
    options: {
      level: { type: 'string', default: 'feature' },
      whole: { type: 'boolean', default: false },
      without: { type: 'string', multiple: true, default: [] },
      out: { type: 'string' },
      project: { type: 'string' },
    },
  });
  if (!positionals.length) throw new Error('expected a feature');
  if (!LEVELS.includes(values.level)) throw new Error(`--level is one of ${LEVELS.join(', ')}`);
  const cwd = realpathSync(workingDir);
  const root = realpathSync(resolve(cwd, values.project ?? workTree(cwd) ?? cwd));
  return { root, targets: positionals, level: values.level, whole: values.whole, without: values.without, out: values.out ? resolve(cwd, values.out) : join(root, HANDOFF) };
};

// A target's own name in its files: two readings of one feature at different levels keep both.
const NAMED_MODULES = 4;
const fileKey = ({ feature, modules }) => {
  const named = modules ? [...modules.slice(0, NAMED_MODULES), ...(modules.length > NAMED_MODULES ? [`and-${modules.length - NAMED_MODULES}`] : [])] : [];
  return [feature.name, ...named].join('-').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/-{2,}/g, '-').replace(/-$/, '');
};
const shownPath = (root, file) => {
  const path = relative(root, file).split('\\').join('/');
  return path.startsWith('../') ? file : path;
};

// → { exitCode, lines }: a line a bundle written.
export const run = ({ root, targets, level = 'feature', whole = false, without = [], out = join(root, HANDOFF), budget }) => {
  const project = loadProject(root);
  let found;
  try {
    found = targetsOf(project, targets);
  } catch (error) {
    if (!(error instanceof UnknownFeature)) throw error;
    return { exitCode: 2, lines: [`bundle: ${error.message}`] };
  }
  const idle = without.filter((glob) => !project.tree.files.some(matcherOf([glob])));
  if (idle.length) return { exitCode: 2, lines: idle.map((glob) => `bundle: no file matches --without ${glob}`) };
  const changes = readChanges(root);
  const lines = project.parsed ? [] : [`bundle: files only, no graph, importers and the locale files that name a feature found by text: it ${TYPESCRIPT_MISSING}`];
  mkdirSync(out, { recursive: true });
  for (const target of found) {
    const { bundles } = buildBundles(project, target, { changes, level, whole, without, ...(budget && { budget }) });
    const key = fileKey(target);
    const stale = new RegExp(`^slice-${key}(?:-\\d+)?-bundle\\.md$`);
    for (const file of existsSync(out) ? readdirSync(out) : []) if (stale.test(file)) rmSync(join(out, file));
    bundles.forEach((bundle, index) => {
      const file = join(out, `slice-${key}${bundles.length > 1 ? `-${index + 1}` : ''}-bundle.md`);
      writeFileSync(file, bundle.text);
      const modules = `${bundle.modules.join(', ')}${bundle.part ? ` (part ${bundle.part.index} of ${bundle.part.count})` : ''}`;
      lines.push(`${shownPath(root, file)} ~${Math.ceil(bundle.tokens / 1000)}k tokens · ${target.feature.name} ${index + 1}/${bundles.length} · ${level} · ${modules} · ${bundle.files} files, ${bundle.changed} changed`);
    });
  }
  return { exitCode: 0, lines };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`bundle: ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  const { exitCode, lines } = run(options);
  console[exitCode ? 'error' : 'log'](lines.join('\n'));
  process.exitCode = exitCode;
}

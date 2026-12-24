#!/usr/bin/env node
// The review bundle of a feature: its graph, its links, its reads and its code in one markdown file, so a
// reviewer reads that file instead of tracing the feature.
//
//   node bundle.mjs --feature <name>[/<folder>] [--out <file>] [--max-kb <n>] [--project <dir>]
//   node bundle.mjs --changed [--max-kb <n>] [--project <dir>]
//
// --feature takes the feature whole, changed or not. --changed writes one bundle per feature the uncommitted
// files touch and lists the changed files no feature takes. Writes tmp/handoff/slice-<feature>-bundle.md in
// the project (or --out, relative to the working directory) and nothing else; prints one line per bundle.
// The project is the git work tree of the working directory (or --project). Exit code 2 on an unknown
// feature (with the names there are) or a wrong argument.

import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildBundle, DEFAULT_MAX_KB, findFeature, groupChanges, HANDOFF, loadProject, readChanges, UnknownFeature } from './lib/bundle.mjs';
import { TYPESCRIPT_MISSING } from './lib/code/typescript.mjs';

const USAGE = 'usage: bundle.mjs --feature <name>[/<folder>] [--out <file>] | --changed  [--max-kb <n>] [--project <dir>]';

const workTree = (cwd) => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};

export const parseOptions = (argv, workingDir = process.cwd()) => {
  const { values } = parseArgs({
    args: argv,
    options: {
      feature: { type: 'string' },
      changed: { type: 'boolean', default: false },
      out: { type: 'string' },
      'max-kb': { type: 'string', default: String(DEFAULT_MAX_KB) },
      project: { type: 'string' },
    },
  });
  if (!values.feature === !values.changed) throw new Error('expected --feature <name> or --changed');
  if (values.out && values.changed) throw new Error('--out goes with --feature: --changed writes a file per feature');
  const maxKb = Number(values['max-kb']);
  if (!(maxKb > 0)) throw new Error('--max-kb wants a number above 0');
  const cwd = realpathSync(workingDir);
  const root = realpathSync(resolve(cwd, values.project ?? workTree(cwd) ?? cwd));
  return { root, feature: values.feature ?? null, out: values.out ? resolve(cwd, values.out) : null, maxKb };
};

// → { exitCode, lines }: one line per bundle written, then what no feature takes.
export const run = ({ root, feature, out, maxKb }) => {
  const changes = readChanges(root);
  if (!feature && !changes) return { exitCode: 2, lines: ['bundle: --changed needs a git work tree'] };
  const project = loadProject(root);
  const lines = project.parsed ? [] : [`bundle: files only, no graph, importers and the locale and e2e files that name a feature found by text: it ${TYPESCRIPT_MISSING}`];
  const groups = feature ? null : groupChanges(project, changes.paths);
  for (const asked of feature ? [feature] : groups.features) {
    let found;
    try {
      found = findFeature(project, asked);
    } catch (error) {
      if (!(error instanceof UnknownFeature)) throw error;
      if (feature) return { exitCode: 2, lines: [`bundle: ${error.message}`] };
      // Every file of the feature is deleted, or its note names no code.
      lines.push(`${project.labels.get(asked) ?? asked}: changed, but no code of it is left to bundle`);
      continue;
    }
    const bundle = buildBundle(project, found, { changes, maxKb });
    const file = out ?? join(root, HANDOFF, `slice-${found.name.replace(/[^\p{L}\p{N}_-]+/gu, '-')}-bundle.md`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bundle.text);
    const size = Buffer.byteLength(bundle.text);
    const shown = relative(root, file).split('\\').join('/');
    lines.push(
      `${shown.startsWith('../') ? file : shown} · ${Math.ceil(size / 1024)} KB (~${Math.ceil(size / 4000)}k tokens) · ${found.name}: ${bundle.files} files, ${bundle.changed} changed` +
        (bundle.cut.length ? `, ${bundle.cut.length} cut to fit` : '') +
        (bundle.over ? `, still over ${maxKb} KB` : ''),
    );
  }
  if (groups) {
    if (!groups.features.length) lines.push('no feature touched');
    if (groups.other.length) lines.push(`no feature takes (${groups.other.length}):`, ...groups.other.map((path) => `  ${path}`));
    if (groups.tests.length) lines.push(`tests, left out: ${groups.tests.length}`);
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
  console.log(lines.join('\n'));
  process.exitCode = exitCode;
}

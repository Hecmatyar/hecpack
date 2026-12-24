#!/usr/bin/env node
// The validation of a change in one call: the project's checks for the packages the changed files reach, the
// tests that reach them, and the architecture check when the project has accepted rules.
//
//   node validate.mjs --files <file> …       the changed files (a deleted one too)
//   node validate.mjs --changed [<path> …]   what git shows as uncommitted (under the paths given)
//     --plan                                 what it would run; nothing is started
//     --project <dir>                        another project than the working directory's git work tree
//
// One verdict line per check, and only the failing lines of a failed one; the full output is in a log file per
// check outside the project. NOT RUN, with its reason: the check's tool is missing or has no config, which says
// nothing about the code. Exit 0 when all pass (or nothing is to run), 1 on a failure, 3 when none failed but some
// were NOT RUN, 2 for bad arguments.
// It writes nothing into the project itself; the project's own commands do what they always do.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createProjectChecks } from './lib/arch/project.mjs';
import { CODE_FILE, createSources } from './lib/code/source.mjs';
import { readTree } from './lib/code/tree.mjs';
import { loadTypeScript } from './lib/code/typescript.mjs';
import { findWorkspaces, readJson } from './lib/detect.mjs';
import { readLayout } from './lib/layout.mjs';
import { ARCHITECTURE, failureLines, gitChanged, headText, notStarted, planValidation, quote, readChecks, readImporters, runCommand } from './lib/validate.mjs';

const USAGE = 'usage: validate.mjs --files <file> … | --changed [<path> …] [--plan] [--project <dir>]';
const ARCH = fileURLToPath(new URL('./arch.mjs', import.meta.url));
const CATALOG = fileURLToPath(new URL('../catalog/technologies.json', import.meta.url));

const workTree = (cwd) => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};

// The real path of a file that may be gone: its nearest folder's.
const real = (path) => {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(real(parent), basename(path));
};

export const parseOptions = (argv, workingDir = process.cwd()) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      files: { type: 'boolean', default: false },
      changed: { type: 'boolean', default: false },
      plan: { type: 'boolean', default: false },
      project: { type: 'string' },
    },
  });
  if (values.files === values.changed) throw new Error('give either --files or --changed');
  if (values.files && !positionals.length) throw new Error('--files needs the changed files');
  const cwd = realpathSync(workingDir);
  const root = realpathSync(resolve(cwd, values.project ?? workTree(cwd) ?? cwd));
  // From the working directory, else from the root.
  const paths = positionals.map((path) => {
    const near = resolve(cwd, path);
    const inside = relative(root, real(existsSync(near) || !existsSync(resolve(root, path)) ? near : resolve(root, path)));
    if (inside.startsWith('..') || resolve(inside) === inside) throw new Error(`${path} is outside ${root}`);
    return inside.split('\\').join('/') || '.';
  });
  return { root, changed: values.changed, plan: values.plan, paths };
};

// The changed files with a deleted mark; a path git never had is a typo, not a deletion.
const changedFiles = ({ root, changed, paths }) => {
  const list = changed ? gitChanged(root, paths) : paths;
  if (!list) throw new Error('--changed needs a git work tree; name the files with --files');
  return [...new Set(list)].flatMap((path) => {
    const full = join(root, path);
    if (existsSync(full)) {
      if (statSync(full).isFile()) return [{ path, deleted: false }];
      if (changed) return [];
      throw new Error(`${path} is a folder: name its files, or use --changed ${path}`);
    }
    if (!changed && headText(root, path) === null) throw new Error(`no such file: ${path}`);
    return [{ path, deleted: true }];
  });
};

// → { files, runs, notes, uncovered }
export const planFor = (options) => {
  const { root } = options;
  const files = changedFiles(options);
  const workspaces = findWorkspaces(root, readJson(join(root, 'package.json')));
  const layout = readLayout(root, workspaces);
  const tree = readTree(root);
  const parser = !!loadTypeScript(root);
  const deleted = files.filter((file) => file.deleted).map((file) => file.path);
  // In a single package the runner finds the related tests itself; other packages and deleted files need the graph.
  const needed = files.length > 0 && (workspaces.length > 0 || deleted.length > 0);
  const importers = !needed ? new Map() : parser ? readImporters({ layout, tree, source: createSources(root), deleted }) : null;
  const plan = planValidation({ root, files, layout, tree, importers, ...readChecks(root, workspaces, readJson(CATALOG)) });
  if (files.length && existsSync(join(root, ARCHITECTURE))) {
    // Code, the agent docs and translations the check reads, and whatever is gone, which a doc may still name.
    // Without TypeScript the check itself says which of its rules ran.
    const checks = createProjectChecks({ root, layout, tree });
    const read = files.filter(({ path, deleted: gone }) => gone || CODE_FILE.test(path) || checks.concerns(path)).map((file) => file.path);
    // With --changed the check reads the diff itself, for the signals only a diff shows (a file that grew).
    const scope = options.changed ? ['--changed', ...options.paths] : read;
    if (read.length) plan.runs.push({ check: 'architecture', command: [process.execPath, ARCH, '--check', '--project', '.', ...scope].map(quote).join(' '), cwd: '.', shown: `arch.mjs --check${options.changed ? ' --changed' : ''}, ${read.length} files` });
    plan.uncovered = plan.uncovered.filter((path) => CODE_FILE.test(path) || !read.includes(path));
  }
  return { files, ...plan };
};

const describe = ({ check, command, shown, cwd, why }) => `${check}: ${shown ?? command}${cwd === '.' ? '' : ` (in ${cwd})`}${why ? ` [${why}]` : ''}`;

// Prints as it goes, so a call cut short still shows the checks that ended. → the exit code
export const validate = async (options, print = console.log) => {
  const { root } = options;
  const { files, runs, notes, uncovered } = planFor(options);
  const rest = notes.map((note) => `not run: ${note}`);
  if (uncovered.length) rest.push(`no check covers: ${uncovered.slice(0, 20).join(', ')}${uncovered.length > 20 ? ` and ${uncovered.length - 20} more` : ''}`);
  if (options.plan || !runs.length) {
    const head = !files.length ? 'no changed files' : runs.length ? `${runs.length} checks for ${files.length} files` : 'nothing to run';
    print([`validate: ${head}`, ...runs.map(describe), ...rest].join('\n'));
    return 0;
  }
  const logs = mkdtempSync(join(tmpdir(), 'hecpack-validate-'));
  let failed = 0;
  let absent = 0;
  for (const [at, run] of runs.entries()) {
    const log = join(logs, `${at + 1}-${run.check.replace(/[^\w-]+/g, '-')}.log`);
    const started = Date.now();
    const exit = await runCommand(root, run, log);
    const reason = exit && run.check !== 'architecture' ? notStarted(root, run, exit, readFileSync(log, 'utf8')) : null;
    if (reason) {
      absent += 1;
      print(`NOT RUN ${describe(run)}, ${reason}, log ${log}`);
      continue;
    }
    if (exit) failed += 1;
    print(`${exit ? 'FAIL' : 'PASS'} ${describe(run)} ${((Date.now() - started) / 1000).toFixed(1)}s${exit ? `, exit ${exit}, log ${log}` : ''}`);
    // The architecture check's lines are short, and its warnings are for the reviewer even when it passes.
    const lines = run.check === 'architecture' ? readFileSync(log, 'utf8').trim().split('\n').filter((line) => exit || !/^arch: (?:\d+ errors|no changed)/.test(line)) : exit ? failureLines(readFileSync(log, 'utf8')) : [];
    if (lines.length) print(lines.map((line) => `  ${line}`).join('\n'));
  }
  print([...rest, `validate: ${failed ? `${failed} of ${runs.length} checks failed` : `${runs.length - absent} checks passed`}${absent ? `, ${absent} NOT RUN` : ''} (logs: ${logs})`].join('\n'));
  return failed ? 1 : absent ? 3 : 0;
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await validate(parseOptions(process.argv.slice(2)));
  } catch (error) {
    console.error(`validate: ${error.message}\n${USAGE}`);
    process.exitCode = 2;
  }
}

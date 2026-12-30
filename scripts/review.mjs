#!/usr/bin/env node
// The run of a slice review: what each reading is sent, what the readings found, the files before a builder, and the record
// of what it took. The skill /hecpack:slice-review leads it; bundle.mjs cuts the code, contract.mjs keeps the contracts.
//
//   node review.mjs packs <bundles file>…          a line a reading: <n> · <feature> · ~<n>k tokens · <level> · <modules> ·
//                                                  <bundle> · bugs: yes|no (<why>): whether a second, bugs-only reading pays
//   node review.mjs read <feature> [--pack <n>] [--bugs] --words "<the scope in the user's words>" [--save]
//   node review.mjs continue <feature> <report> [--save]     the brief of a reading, or of one that goes on where <report>
//                                                  (read-1) stopped. --save writes it to <F>/<task>-brief.md and prints
//                                                  «brief: <file>» and «report: <file>» instead
//   node review.mjs findings <feature>… [--out <builder report>]…      the index: clear, disputed, held, open questions, not
//                                                  reached, files two reports name; with --out what no builder report names
//   node review.mjs contract <feature> [--out <builder report>]…      what the readings give its contract, one text for
//                                                  contract.mjs accept; --out: with that builder's `Contract:` lines in it
//   node review.mjs snapshot <folder> --file <path>…          copies the files before a builder edits them
//   node review.mjs snapshot <folder> --diff [--file <path>]… writes <folder>.diff, what changed since; --file: a new file
//   node review.mjs show | table <feature>         its steps with their cost; the cost as a table
//   node review.mjs note <feature> held|failed|change "…"     the three notes a review ends with; with the third its entry
//                                                  goes into .claude/hecpack/review/history.md
//   node review.mjs after <feature> "<one phrase>" [--transcript <file>]   a work after the review
//   node review.mjs coverage [--json]              what was read whole, in part, never; code no feature takes
//
// Only with Claude Code panes (modules.panes; lib/review/panes.mjs, jobs in its head):
//   node review.mjs run <feature> [--jobs <file>] [--cap <n>] | collect <feature> | stop <feature>
//
// <F> is the run folder tmp/handoff/slice-<feature>/, or --folder. bundles.txt there is what bundle.mjs printed:
//   mkdir -p <F> && node bundle.mjs <feature> --out <F> > <F>/bundles.txt
// A reading as a subagent writes its report to <F>/<task>.md itself (its brief says so); every command works from those
// files, so nothing else is kept. Writes in the run folder and .claude/hecpack/review/history.md only. The project is the
// git work tree of the working directory (or --project); paths are the project's.
// Exit code 0; 1 when the readings' contract blocks clash (contract); 2 on a wrong argument or when what a command works on is
// not there, one line why; run and collect: 3 when a job of the call is still owed.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { coverageLines, coverageOf } from './lib/review/coverage.mjs';
import { loadProject } from './lib/review/project.mjs';
import { addAfter, addNote, showText, tableText } from './lib/review/record.mjs';
import { snapshot } from './lib/review/snapshot.mjs';
import { continueStage, contractText, findingsText, folderOf, packLines, readStage, Refused, textIn } from './lib/review/stage.mjs';

const TEXT = { type: 'string' };
const FLAG = { type: 'boolean' };
const MANY = { type: 'string', multiple: true };
// What each command takes: how many words after it, and its options.
const COMMANDS = {
  packs: { words: [1, Infinity], options: {}, usage: 'packs <bundles file>…' },
  read: { words: [1, 1], options: { pack: TEXT, bugs: FLAG, words: TEXT, save: FLAG }, usage: 'read <feature> [--pack <n>] [--bugs] --words "…" [--save]' },
  continue: { words: [2, 2], options: { save: FLAG }, usage: 'continue <feature> <report> [--save]' },
  findings: { words: [1, Infinity], options: { out: MANY }, usage: 'findings <feature>… [--out <builder report>]…' },
  contract: { words: [1, 1], options: { out: MANY }, usage: 'contract <feature> [--out <builder report>]…' },
  snapshot: { words: [1, Infinity], options: { file: MANY, diff: FLAG }, usage: 'snapshot <folder> --file <path>… | --diff [--file <path>]…' },
  show: { words: [1, 1], options: {}, usage: 'show <feature>' },
  table: { words: [1, 1], options: {}, usage: 'table <feature>' },
  note: { words: [3, 3], options: {}, usage: 'note <feature> held|failed|change "…"' },
  after: { words: [2, 2], options: { transcript: TEXT }, usage: 'after <feature> "<one phrase>" [--transcript <file>]' },
  coverage: { words: [0, 0], options: { json: FLAG }, usage: 'coverage [--json]' },
  run: { words: [1, 1], options: { jobs: TEXT, cap: TEXT }, usage: 'run <feature> [--jobs <file>] [--cap <n>]' },
  collect: { words: [1, 1], options: {}, usage: 'collect <feature>' },
  stop: { words: [1, 1], options: {}, usage: 'stop <feature>' },
};
const USAGE = `usage: review.mjs ${Object.values(COMMANDS).map(({ usage }) => usage).join('\n       review.mjs ')}\n       each with [--project <dir>], those of a feature with [--folder <run folder>]`;

const workTree = (cwd) => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};

const count = (name, value) => {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`--${name}: a number from 1`);
  return Number(value);
};

export const parseOptions = (argv, workingDir = process.cwd()) => {
  const [command = ''] = argv;
  if (!Object.hasOwn(COMMANDS, command)) throw new Error(`expected ${Object.keys(COMMANDS).join(', ')} first`);
  const { words, options, usage } = COMMANDS[command];
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ...options, project: TEXT, folder: TEXT } });
  const given = positionals.slice(1);
  if (given.length < words[0] || given.length > words[1]) throw new Error(`expected ${usage}`);
  const cwd = realpathSync(workingDir);
  const root = realpathSync(resolve(cwd, values.project ?? workTree(cwd) ?? cwd));
  // A path of the project, by the place it is named from: the project's root, or the working directory below it.
  const inProject = (path) => {
    const at = [resolve(root, path), resolve(cwd, path)].find((each) => existsSync(each)) ?? resolve(root, path);
    const own = relative(root, isAbsolute(path) ? path : at).replaceAll('\\', '/').replace(/\/$/, '');
    if (!own || own.startsWith('../') || isAbsolute(own)) throw new Refused(`${path} is outside the project`);
    return own;
  };
  if (values.folder && given.length > 1 && command === 'findings') throw new Error('--folder goes with one feature');
  if (values.out && given.length > 1) throw new Error('--out goes with one feature: a builder has one');
  return {
    ...values,
    root,
    command,
    given,
    inProject,
    pack: count('pack', values.pack),
    cap: count('cap', values.cap),
    folder: values.folder === undefined ? undefined : inProject(values.folder),
  };
};

const reportText = (root, path) => {
  const text = textIn(root, path);
  if (!text) throw new Refused(`no report ${path}`);
  return text;
};

const briefLines = (root, { task, folder, text }, isSaved) => {
  if (!isSaved) return [text.trimEnd()];
  const path = `${folder}/${task}-brief.md`;
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, path), text);
  return [`brief: ${path}`, `report: ${folder}/${task}.md`];
};

// Command → { exitCode, lines }. deps: what run and collect reach the panes through, for the tests.
export const run = async (options, deps) => {
  const { root, command, given, folder, inProject } = options;
  const [feature] = given;
  const own = { feature, folder };
  const lines = (...texts) => ({ exitCode: 0, lines: texts.flat() });
  const outs = () => (options.out ?? []).map((path) => ({ name: path, text: reportText(root, inProject(path)) }));
  switch (command) {
    case 'packs':
      return lines(given.flatMap((path) => packLines(root, reportText(root, inProject(path)))));
    case 'read':
      return lines(briefLines(root, readStage(root, { ...own, n: options.pack, bugs: options.bugs, words: options.words }), options.save));
    case 'continue':
      return lines(briefLines(root, continueStage(root, { ...own, from: given[1] }), options.save));
    case 'findings':
      return lines(given.map((name) => findingsText(root, { feature: name, folder, outs: outs().map(({ text }) => text) })).join('\n\n'));
    case 'contract': {
      const { text, problems } = contractText(root, { ...own, outs: outs() });
      return problems.length ? { exitCode: 1, lines: problems } : lines(text);
    }
    case 'snapshot': {
      // `--file a b c` and `--file a --file b` say the same.
      const files = [...(options.file ?? []), ...given.slice(1)];
      return lines(snapshot(root, { folder: feature, files: files.length ? files : undefined, diff: options.diff }));
    }
    case 'show':
      return lines(showText(root, own));
    case 'table':
      return lines(tableText(root, own));
    case 'note':
      return lines(addNote(root, { ...own, kind: given[1], words: given[2] }));
    case 'after':
      return lines(addAfter(root, { ...own, words: given[1], transcript: options.transcript && resolve(options.transcript) }));
    case 'coverage': {
      const coverage = coverageOf(loadProject(root));
      return lines(options.json ? JSON.stringify(coverage, null, 2) : coverageLines(coverage));
    }
    default: {
      // The panes' part is loaded only where panes run.
      const { conduct } = await import('./lib/review/panes.mjs');
      return conduct({ root, command, feature, folder: folder ?? folderOf(feature), jobs: options.jobs && inProject(options.jobs), cap: options.cap }, deps);
    }
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`review: ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  try {
    const { exitCode, lines } = await run(options);
    if (lines.length) console.log(lines.join('\n'));
    process.exitCode = exitCode;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(`review: ${error.message}`);
    process.exitCode = 2;
  }
}

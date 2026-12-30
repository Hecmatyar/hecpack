#!/usr/bin/env node
// The accepted contract of a feature's modules: one `contract` block in its note, .claude/hecpack/features/<feature>.md.
// The lines of a block: lib/review/contract.mjs; what a report may give: lib/review/accept.mjs.
//
//   node contract.mjs accept <feature> <report> [--answered] [--agreed]   into the note, the one way into force
//   node contract.mjs check <feature>              the accepted contract against the code; a draft is only named
//   node contract.mjs check <feature> <report>     what accept would write, against the code: nothing is written, a wrong
//                                                  link the code has is named and refuses nothing
//   node contract.mjs lines <file>…                each file's module and its contract lines
//
// accept makes the note when there is none. A holds line whose path is gone (a file moved since the report) is dropped
// with a printed line. A block that is wrong in itself (a line of no kind, a module or name the code lacks, data another
// feature's contract owns) is never written. Else it is refused, nothing written, while
//   the code breaks it             no flag: the fixes come first
//   a wrong link is in the code    --agreed: the user leaves it, its line gets ` left`
//   the report has a disputed line --answered: the user answered them
//   it goes against the accepted   --agreed: the user's word. It may add names, data, modules and wrong lines; dropping or
//                                  changing a line, reads aside, or widening what a module holds is against it; a name
//                                  moved to another file is no change
//
// Writes that note and nothing else. The project is the git work tree of the working directory (or --project); a report
// and the files are relative to the working directory. Exit code 0, 1 on a problem or a refusal (one line each), 2 on
// a wrong argument.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { acceptContract, checkContract, checkReport, fileLines } from './lib/review/accept.mjs';
import { loadProject } from './lib/review/project.mjs';

const USAGE = 'usage: contract.mjs accept <feature> <report> [--answered] [--agreed] | check <feature> [<report>] | lines <file>…  [--project <dir>]';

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
    options: { answered: { type: 'boolean', default: false }, agreed: { type: 'boolean', default: false }, project: { type: 'string' } },
  });
  const [command, ...given] = positionals;
  const right = { accept: given.length === 2, check: given.length === 1 || given.length === 2, lines: given.length > 0 }[command];
  if (!right) throw new Error('expected accept <feature> <report>, check <feature> [<report>] or lines <file>…');
  if ((values.answered || values.agreed) && command !== 'accept') throw new Error('--answered and --agreed go with accept');
  const cwd = realpathSync(workingDir);
  const root = realpathSync(resolve(cwd, values.project ?? workTree(cwd) ?? cwd));
  if (command === 'lines') return { root, command, files: given.map((path) => relative(root, resolve(cwd, path)).split('\\').join('/')) };
  const [feature, report] = given;
  if (report && !existsSync(resolve(cwd, report))) throw new Error(`no report: ${report}`);
  return { root, command, feature, report: report ? resolve(cwd, report) : null, answered: values.answered, agreed: values.agreed };
};

// → { exitCode, lines }.
export const run = ({ root, command, files, feature, report, answered, agreed, date = new Date().toLocaleDateString('sv') }) => {
  const project = loadProject(root);
  if (command === 'lines') return { exitCode: 0, lines: fileLines({ project, files }) };
  if (!report) {
    const { refused, lines } = checkContract({ project, feature });
    return { exitCode: refused ? 1 : 0, lines };
  }
  const asked = { project, feature, report: readFileSync(report, 'utf8'), date };
  if (command === 'check') {
    const { refused, lines } = checkReport(asked);
    return { exitCode: refused ? 1 : 0, lines };
  }
  const { refused, note, text, lines } = acceptContract({ ...asked, answered, agreed });
  if (refused) return { exitCode: 1, lines };
  const isNew = !existsSync(join(root, note));
  mkdirSync(dirname(join(root, note)), { recursive: true });
  writeFileSync(join(root, note), text);
  return { exitCode: 0, lines: [...lines, ...(isNew ? [`contract: a new note, git add ${note}`] : [])] };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`contract: ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  const { exitCode, lines } = run(options);
  console[exitCode ? 'error' : 'log'](lines.join('\n'));
  process.exitCode = exitCode;
}

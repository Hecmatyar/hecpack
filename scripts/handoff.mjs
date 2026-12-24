#!/usr/bin/env node
// Keeps tmp/handoff/ to the notes still in use.
//
//   node handoff.mjs archive <task>… [--dry-run] [--project <dir>]   a finished task's note, brief, plan, reports
//   node handoff.mjs sweep [--dry-run] [--project <dir>]             what nobody touched for a week
//
// Both move to tmp/handoff/archive/. The sweep leaves a note that the backlog's plans.md, a CLAUDE.md or
// another note in use names, and deletes what has lain in the archive for two weeks; the SessionStart hook
// (hooks/handoff.mjs) runs it. The project is the git work tree of the working directory (or --project).
// Prints one line per file. Exit code 1 when archive found nothing by a name, 2 on a wrong argument.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ARCHIVE, archiveTask, HANDOFF, sweep } from './lib/handoff.mjs';
import { BACKLOG_DIR } from './lib/plan.mjs';

const USAGE = 'usage: handoff.mjs archive <task>… | sweep  [--dry-run] [--project <dir>]';

const workTree = () => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
  } catch {
    return undefined;
  }
};

export const parseOptions = (argv) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { 'dry-run': { type: 'boolean', default: false }, project: { type: 'string' } },
  });
  const [command, ...tasks] = positionals;
  if (command === 'archive' ? !tasks.length || tasks.some((task) => !task.trim()) : command !== 'sweep' || tasks.length) throw new Error('expected archive <task> or sweep');
  return { command, tasks, dryRun: values['dry-run'], root: resolve(values.project ?? workTree() ?? '.') };
};

// An unreadable config throws: without the plans file's place no note may be judged unused.
const backlogOf = (root) => {
  const file = join(root, '.claude/hecpack/config.json');
  return (existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).paths?.backlog) || BACKLOG_DIR;
};

export const run = ({ command, tasks, dryRun, root }) => {
  const backlog = backlogOf(root);
  const verb = (done, planned) => (dryRun ? `would ${planned}` : done);
  const archivedLine = (name) => `${verb('archived', 'archive')} ${HANDOFF}/${name}`;
  if (command === 'sweep') {
    const { archived, kept, deleted } = sweep({ root, backlog, dryRun });
    const lines = [
      ...archived.map(archivedLine),
      ...kept.map(({ name, why }) => `kept ${HANDOFF}/${name}: ${why}`),
      ...deleted.map((name) => `${verb('deleted', 'delete')} ${HANDOFF}/${ARCHIVE}/${name}`),
    ];
    return { exitCode: 0, lines: lines.length ? lines : ['nothing to sweep'] };
  }
  const lines = [];
  let exitCode = 0;
  for (const task of tasks) {
    const { archived, namedIn, similar } = archiveTask({ root, task, backlog, dryRun });
    if (!archived.length) {
      exitCode = 1;
      lines.push(`nothing in ${HANDOFF}/ by the name ${task}`);
    }
    lines.push(...archived.map(archivedLine));
    if (namedIn.length) lines.push(`still named in ${namedIn.join(', ')}: update that line`);
    if (similar.length) lines.push(`left, name them if they are this task's: ${similar.join(', ')}`);
  }
  return { exitCode, lines };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`handoff: ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  try {
    const { exitCode, lines } = run(options);
    console.log(lines.join('\n'));
    process.exitCode = exitCode;
  } catch (error) {
    console.error(`handoff: ${error.message}`);
    process.exitCode = 1;
  }
}

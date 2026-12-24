#!/usr/bin/env node
// Shows the heavy-command queue of the project (`modules.queue` in .claude/hecpack/config.json; hooks/queue.mjs
// fills it).
//
//   node queue.mjs status [--project <dir>]   each lane: what holds it, for how long, and what waits in order
//
// Exit code 2 on a wrong argument or where the queue is off.

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { moduleOn, projectRoot } from './lib/claims.mjs';
import { describe, laneOrder, status } from './lib/queue.mjs';

const USAGE = 'usage: queue.mjs status [--project <dir>]';

export const parseOptions = (argv, cwd = process.cwd()) => {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { project: { type: 'string' } } });
  if (positionals.join(' ') !== 'status') throw new Error('expected status');
  const root = projectRoot(values.project ?? cwd);
  const modules = root && moduleOn(root, 'queue');
  if (!modules) throw new Error('the queue is off here ("modules": { "queue": true } in .claude/hecpack/config.json turns it on)');
  return { root, modules };
};

export const run = ({ root, modules }) =>
  status(root, laneOrder(modules)).flatMap(({ lane, held, waiting }) => [
    `${lane}: ${held.length ? held.map((item) => describe(item)).join('; ') : 'free'}`,
    ...waiting.map((item) => `  waits: ${describe(item)}`),
  ]);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(run(parseOptions(process.argv.slice(2))).join('\n'));
  } catch (error) {
    console.error(`queue: ${error.message}\n${USAGE}`);
    process.exitCode = 2;
  }
}

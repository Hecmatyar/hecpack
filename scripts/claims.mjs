#!/usr/bin/env node
// Claims files before parallel sessions edit them (`modules.claims` in .claude/hecpack/config.json).
//
//   node claims.mjs claim <path|glob> … --note "<what>"   all of them, or none when another live session holds one
//     --wait <minutes>   try again every two seconds for that long; run it in the background, its end is notified
//   node claims.mjs release <path|glob> … | --all
//   node claims.mjs list
//     --session <id>     another session than this one (CLAUDE_CODE_SESSION_ID, shared with its subagents)
//     --project <dir>    another project than the working directory's
//
// A path is a file, or a folder with all under it; a glob (quoted) takes * ? ** and {a,b}. The hook
// (hooks/claims.mjs) refuses other sessions' edits there until the release or the end of the session.
// Exit code: 0 done, 1 refused (held by another session) or nothing to release, 2 on a wrong argument.

import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { claim, describe, isAlive, listClaims, moduleOn, processes, projectRoot, release, sessionProcess, toClaim } from './lib/claims.mjs';

const USAGE = 'usage: claims.mjs claim <path|glob> … --note "<what>" [--wait <minutes>] | release (<path|glob> … | --all) | list  [--session <id>] [--project <dir>]';

export const parseOptions = (argv, { cwd = process.cwd(), env = process.env } = {}) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { note: { type: 'string' }, wait: { type: 'string' }, all: { type: 'boolean', default: false }, session: { type: 'string' }, project: { type: 'string' } },
  });
  const [command, ...paths] = positionals;
  if (!['claim', 'release', 'list'].includes(command)) throw new Error('expected claim, release or list');
  const root = projectRoot(values.project ?? cwd);
  if (!root || !moduleOn(root, 'claims')) throw new Error('file claims are off here ("modules": { "claims": true } in .claude/hecpack/config.json turns them on)');
  if (command === 'list') return { command, root };
  const session = values.session ?? env.CLAUDE_CODE_SESSION_ID;
  if (!/^[\w-]+$/.test(session ?? '')) throw new Error('no session id: run it from a Claude Code session or pass --session <id>');
  if (command === 'claim' && (!paths.length || !values.note?.trim())) throw new Error('claim needs its paths and --note');
  if (command === 'release' && values.all === paths.length > 0) throw new Error('release needs its paths or --all');
  if (values.wait !== undefined && (command !== 'claim' || !(Number(values.wait) > 0))) throw new Error('--wait takes a number of minutes and goes with claim');
  return { command, root, session, note: values.note, waitMs: values.wait ? Number(values.wait) * 60000 : 0, wanted: values.all ? undefined : paths.map((path) => toClaim(root, cwd, path)) };
};

const RETRY_MS = 2000;

export const run = async ({ command, root, session, note, wanted, waitMs = 0 }) => {
  if (command === 'list') {
    const held = listClaims(root);
    return { exitCode: 0, lines: held.length ? held.map((item) => describe(item)) : ['no claims'] };
  }
  if (command === 'release') {
    const { freed, left } = release(root, { session, wanted });
    const lines = [freed.length ? `released ${freed.map((item) => item.path || '.').join(', ')}` : 'nothing to release by that name'];
    if (left.length) lines.push(`still claimed: ${left.map((item) => item.path || '.').join(', ')}`);
    return { exitCode: freed.length || !wanted ? 0 : 1, lines: !freed.length && !wanted ? ['no claims to release'] : lines };
  }
  const owner = sessionProcess(processes(), { named: true });
  const attempt = (table = processes()) => (owner && table && !isAlive(table, owner) ? undefined : claim(root, { session, wanted, note, table, owner }));
  const deadline = Date.now() + waitMs;
  let held = attempt();
  const waited = held?.length > 0;
  while (held?.length && Date.now() < deadline) {
    await delay(Math.min(RETRY_MS, waitMs));
    held = attempt();
  }
  if (!held) return { exitCode: 1, lines: ['the session that waited for the claim has ended'] };
  if (held.length) return { exitCode: 1, lines: [...held.map((item) => `held: ${describe(item)}`), 'refused, nothing was claimed: work on other files, or tell the user whose release you wait for'] };
  return { exitCode: 0, lines: [`claimed ${wanted.map((item) => item.path || '.').join(', ')}${waited ? ' after its holder released it: read these files again before editing' : ''}`] };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`claims: ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  try {
    const { exitCode, lines } = await run(options);
    console.log(lines.join('\n'));
    process.exitCode = exitCode;
  } catch (error) {
    console.error(`claims: ${error.message}`);
    process.exitCode = 1;
  }
}

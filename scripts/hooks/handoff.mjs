#!/usr/bin/env node
// SessionStart. Every start: sweeps tmp/handoff/ in the background (scripts/handoff.mjs sweep), detached and
// printing nothing. After compact and clear: lists the newest handoff notes of the last two days, so the session
// continues from its own note rather than from the summary or the old chat. It also counts the session's compactions (auto
// and manual alike: each summary loses as much); from the first one on it asks to bring the task's note up to
// date and, unless a fresh session was proposed already, to propose one at the next natural break
// (coordination.md § Chain of chats). A clear starts the count again. A pane (role.mjs) keeps no notes: after a
// compaction, which can come in the middle of its turn, it is told to read its role's rules again. Nothing to say, or a project not set up
// by hecpack: silent.
// A start or a resume, at most once a day per project (a stamp in the data folder): one line, to the user and the
// session, when the generated files are behind the project or the plugin (drift in lib/setup.mjs).

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { paneAgent } from './role.mjs';
import { HANDOFF, notesSince } from '../lib/handoff.mjs';

const SWEEP = fileURLToPath(new URL('../handoff.mjs', import.meta.url));

const WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
// More names would hide the task's own note.
const LISTED = 15;
// Counters of sessions untouched for a week are removed when any session compacts or clears.
const STALE_MS = 7 * 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

const dataDir = (name) => join(process.env.CLAUDE_PLUGIN_DATA ?? join(tmpdir(), 'hecpack-data'), name);
export const stateDir = () => dataDir('sessions');

// The session's compaction count after this event: +1 on a compaction, 0 after a clear.
export const countCompactions = (session, source) => {
  if (!/^[\w-]+$/.test(session)) return 0;
  const dir = stateDir();
  const file = join(dir, `${session}.compactions`);
  if (existsSync(dir)) {
    const stale = Date.now() - STALE_MS;
    for (const name of readdirSync(dir)) if (statSync(join(dir, name)).mtimeMs < stale) rmSync(join(dir, name), { force: true });
  }
  if (source === 'clear') {
    rmSync(file, { force: true });
    return 0;
  }
  const count = (Number.parseInt(existsSync(file) ? readFileSync(file, 'utf8') : '0', 10) || 0) + 1;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, String(count));
  return count;
};

export const recentNotes = (root, now = Date.now()) => notesSince(root, now - WINDOW_MS).slice(0, LISTED);

export const paneText = (agent, pluginRoot = resolve(process.env.CLAUDE_PLUGIN_ROOT ?? fileURLToPath(new URL('../..', import.meta.url)))) =>
  `The context was just compacted. You are a pane that plays ${agent}: before anything else read ${join(pluginRoot, 'agents', `${agent.slice('hecpack:'.length)}.md`)}, ${join(pluginRoot, 'core/worker.md')} and the files agents["${agent}"] lists in .claude/hecpack/context-map.json (\`hecpack:\` is ${pluginRoot}/). Then finish the file you are in and report what is done and what is left (a builder: PARTIAL); a fresh pane takes the rest.`;

export const handoffText = ({ source, notes, compactions }) => {
  const list = notes.join('\n');
  if (source === 'clear') {
    return notes.length
      ? `The session was just cleared. Handoff notes from the last two days, newest first:\n${list}\nIf the user's next message continues one of these tasks, read that note and continue from it alone: not the old chat, and no re-exploring what the note settles. Otherwise ignore them.`
      : '';
  }
  const lines = [];
  if (notes.length) {
    lines.push(`The context was just compacted. Handoff notes from the last two days, newest first:\n${list}\nIf one of them is this task's note (the path you wrote earlier, or the one the summary names), read it now and continue from it rather than from the summary; ignore the others.`);
  }
  if (compactions >= 1) {
    const which = compactions === 1 ? 'First compaction' : `Compaction ${compactions}`;
    lines.push(`${which} of this session: bring this task's handoff note (tmp/handoff/<task>.md) up to date now; if you have not proposed a fresh session in this session yet, propose one from the note at the next natural break, whatever the context size (hecpack coordination.md § Chain of chats, «After a compaction»); a sub-session tells its coordinator instead; a coordinator (a main chat that runs panes or sub-sessions) brings tmp/handoff/coordinator.md up to date and, with none of them waiting on it, asks the user whether to clear its context (§ Sub-sessions and the coordinator).`);
  }
  return lines.join('\n');
};

const startSweep = (root) => {
  if (!existsSync(join(root, HANDOFF))) return;
  spawn(process.execPath, ['--no-warnings', SWEEP, 'sweep', '--project', root], { detached: true, stdio: 'ignore' }).unref();
};

const report = (root, { source, session_id: session }) => {
  const compactions = countCompactions(String(session ?? ''), source);
  const text = handoffText({ source, notes: recentNotes(root), compactions });
  if (!text) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }));
};

const reportDrift = async (root) => {
  const dir = dataDir('drift');
  const stamp = join(dir, createHash('sha1').update(root).digest('hex').slice(0, 12));
  if (Date.now() - (statSync(stamp, { throwIfNoEntry: false })?.mtimeMs ?? 0) < DAY_MS) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(stamp, '');
  // Loaded only when due: it reads the project's whole stack.
  const { drift, driftLine } = await import('../lib/setup.mjs');
  const line = driftLine(drift(root));
  if (line) process.stdout.write(JSON.stringify({ systemMessage: line, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: line } }));
};

const main = async () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  if (!existsSync(join(root, '.claude/hecpack/config.json'))) return;
  const pane = paneAgent();
  if (pane) {
    if (input.source === 'compact') process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: paneText(pane) } }));
    return;
  }
  if (input.source === 'clear' || input.source === 'compact') report(root, input);
  // Last, so the sweep moves no note while the list is read.
  startSweep(root);
  if (input.source === 'startup' || input.source === 'resume') await reportDrift(root);
};

// A hook failure never blocks the session: report to stderr and exit 0.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`hecpack handoff hook: ${error.message}`);
  }
}

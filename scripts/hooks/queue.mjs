#!/usr/bin/env node
// PreToolUse, PostToolUse and PostToolUseFailure (Bash), where `modules.queue` is true in
// .claude/hecpack/config.json: a heavy command (typecheck, lint, tests; e2e; a build; the config's own
// `modules.queueLanes`) waits here until its lanes are free, takes a lease on them and runs as it was written; any other
// runs at once. The wait is the hook's and not a runner's in front of the command, so the project's own permission
// rules, allow and deny, go on judging what the agent wrote, and the command's own timeout starts with the command. The
// Post events free the lease.
// Refused, with the reason: a loop that polls (polls), a run that throws the task cache away and does not say why
// (skipsCache), a command that needs a lane before one the same turn's running command holds, and one whose wait
// outlasted WAIT_MS (kept under the hook's own timeout, past which the call would run unqueued).
// A failure lets the command run unqueued and tells the user so.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, moduleOn } from '../lib/claims.mjs';

const WAIT_MS = 570 * 1000;

const POLL =
  'hecpack: not run. This line polls: a loop that sleeps and looks again at a background command, a process or the queue, or runs a heavy command again. ' +
  'Run the heavy command once, in the foreground with a long timeout: it waits for its lane by itself. ' +
  'If it was moved to the background, go on with other work or end the turn: its end is notified; read its output once after that.';
const NO_CACHE =
  'hecpack: not run. It throws the task cache away, which returns what did not change at once, and holds the lane longer for every session. ' +
  'Drop the flag, or, when the cache itself is in doubt, say so at the end of the line: `# why: <reason>`.';

const refuse = (permissionDecisionReason) =>
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } }));

const main = async (input, root) => {
  const modules = moduleOn(root, 'queue');
  const { command, timeout, run_in_background: background } = input.tool_input ?? {};
  const id = input.tool_use_id;
  if (!modules || typeof command !== 'string' || !id) return;
  // Loaded only where the queue is on: the lanes need the project's detection.
  const { acquire, describe, laneOrder, lanesOf, polls, release, skipsCache } = await import('../lib/queue.mjs');
  if (input.hook_event_name !== 'PreToolUse') {
    release(root, id, { background: background === true || Boolean(input.tool_response?.backgroundTaskId) });
    return;
  }
  const cwd = input.cwd ?? root;
  if (polls(root, command, cwd, modules)) return refuse(POLL);
  const lanes = lanesOf(root, command, cwd, modules);
  if (!lanes.length) return;
  if (skipsCache(command, cwd)) return refuse(NO_CACHE);
  const answer = await acquire(
    root,
    { id, session: String(input.session_id ?? ''), agent: input.agent_id, lanes, command, limit: timeout },
    { order: laneOrder(modules), waitMs: WAIT_MS },
  );
  if (answer.status === 'granted') return;
  const by = answer.by.map((item) => describe(item)).join('; ');
  refuse(
    answer.status === 'refused'
      ? `hecpack: not run. It needs the lane ${lanes.join(', ')} while your own running command holds a later one (${by}): run it after that command ends.`
      : `hecpack: not run. The lane ${lanes.join(', ')} stayed taken for ${WAIT_MS / 60000} minutes: ${by}. Run the same command again to go on waiting; if the holder looks hung, tell the user.`,
  );
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let root = process.env.CLAUDE_PROJECT_DIR;
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    root = resolve(root ?? input.cwd ?? '.');
    await main(input, root);
  } catch (error) {
    if (root && existsSync(join(root, CONFIG))) process.stdout.write(JSON.stringify({ systemMessage: `hecpack queue hook failed (${String(error.message).split('\n')[0]}): this command runs outside the queue.` }));
  }
}

#!/usr/bin/env node
// PreToolUse, PostToolUse and PostToolUseFailure (Bash), where `modules.queue` is true in
// .claude/hecpack/config.json: a heavy command (typecheck, lint, tests; e2e; a build; the config's own
// `modules.queueLanes`) waits here until its lanes are free, takes a lease on them and runs as it was written: the
// call's input is never changed, so the permission rules judge what the agent wrote. The Post events free the
// lease. Refused, with the reason: a command that needs a lane before one the same turn's running command holds,
// and one whose wait outlasted WAIT_MS (kept under the hook's own timeout, past which the call would run unqueued).
// A failure lets the command run unqueued.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { moduleOn } from '../lib/claims.mjs';

const WAIT_MS = 570 * 1000;

const main = async () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  const modules = moduleOn(root, 'queue');
  const { command, timeout, run_in_background: background } = input.tool_input ?? {};
  const id = input.tool_use_id;
  if (!modules || typeof command !== 'string' || !id) return;
  // Loaded only where the queue is on: the lanes need the project's detection.
  const { acquire, describe, laneOrder, lanesOf, release } = await import('../lib/queue.mjs');
  if (input.hook_event_name !== 'PreToolUse') {
    release(root, id, { background: background === true || Boolean(input.tool_response?.backgroundTaskId) });
    return;
  }
  const lanes = lanesOf(root, command, input.cwd ?? root, modules);
  if (!lanes.length) return;
  const answer = await acquire(
    root,
    { id, session: String(input.session_id ?? ''), agent: input.agent_id, lanes, command, limit: timeout },
    { order: laneOrder(modules), waitMs: WAIT_MS },
  );
  if (answer.status === 'granted') return;
  const by = answer.by.map((item) => describe(item)).join('; ');
  const permissionDecisionReason =
    answer.status === 'refused'
      ? `hecpack: not run. It needs the lane ${lanes.join(', ')} while your own running command holds a later one (${by}): run it after that command ends.`
      : `hecpack: not run. The lane ${lanes.join(', ')} stayed taken for ${WAIT_MS / 60000} minutes: ${by}. Run the same command again to go on waiting; if the holder looks hung, tell the user.`;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } }));
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`hecpack queue hook: ${error.message}`);
  }
}

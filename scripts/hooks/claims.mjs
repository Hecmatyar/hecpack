#!/usr/bin/env node
// PreToolUse (Edit, Write, MultiEdit, NotebookEdit) and SessionEnd, where `modules.claims` is true in
// .claude/hecpack/config.json: an edit of a file another live session claims (scripts/claims.mjs) is refused with
// the holder and its note; the session's own claims, its subagents' edits (one session id) and unclaimed files
// pass. An edit keeps the session's own claims live; the end of the session, a /clear too, releases them.
// Only edit tools are judged, not what a Bash line writes. A failure lets the call through and tells the user so.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, describe, heldByOthers, inProject, moduleOn, release, touch } from '../lib/claims.mjs';

const main = (input, root) => {
  const session = String(input.session_id ?? '');
  if (!moduleOn(root, 'claims') || !session) return;
  if (input.hook_event_name === 'SessionEnd') {
    release(root, { session });
    return;
  }
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (typeof target !== 'string') return;
  const path = inProject(root, resolve(input.cwd ?? root, target));
  if (path === undefined) return;
  const held = heldByOthers(root, session, [{ path, glob: false, folder: false }]);
  if (held.length) {
    const permissionDecisionReason = `hecpack: ${path} is claimed by another session (${held.map((item) => describe(item)).join('; ')}). Leave the file: do the rest of the work, then tell the user what waits for that session, or wait for it in the background (claims.mjs claim … --wait <minutes>). Once it is released, read the file again before editing.`;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } }));
  }
  touch(root, session);
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let root = process.env.CLAUDE_PROJECT_DIR;
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    root = resolve(root ?? input.cwd ?? '.');
    main(input, root);
  } catch (error) {
    if (root && existsSync(join(root, CONFIG))) process.stdout.write(JSON.stringify({ systemMessage: `hecpack claims hook failed (${String(error.message).split('\n')[0]}): this call was not checked against the claims.` }));
  }
}

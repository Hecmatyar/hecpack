#!/usr/bin/env node
// SessionStart, UserPromptSubmit, PostToolBatch, Notification, Stop and StopFailure, in a pane started by
// scripts/delegate.mjs only: writes what the pane is doing to tmp/delegate/<session>.state.json (idle, working
// or blocked, with its transcript path and the count of prompts it took), which is how `delegate.mjs wait` follows a tmux
// pane without reading its screen. herdr knows these states itself.
// PermissionRequest there: notes the call the pane asks about, a helper subagent's too, for `delegate.mjs` to show whole
// (lib/delegate/requests.mjs). It never decides: nothing goes to stdout. Outside a pane: silent.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noteRequest } from '../lib/delegate/requests.mjs';
import { paneAgent } from './role.mjs';

const ASKING = new Set(['permission_prompt', 'elicitation_dialog']);

/** The state an event puts the pane in; undefined when it changes nothing. */
export const stateOf = ({ hook_event_name: event, notification_type: type, source }) => {
  // A compaction happens in the middle of a turn.
  if (event === 'SessionStart') return source === 'compact' ? undefined : 'idle';
  if (event === 'UserPromptSubmit' || event === 'PostToolBatch') return 'working';
  if (event === 'Notification') return ASKING.has(type) ? 'blocked' : undefined;
  if (event === 'Stop' || event === 'StopFailure') return 'idle';
  return undefined;
};

const main = () => {
  if (!paneAgent()) return;
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const session = String(input.session_id ?? '');
  if (!/^[\w-]+$/.test(session)) return;
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  if (input.hook_event_name === 'PermissionRequest') return noteRequest({ root, session }, { tool: input.tool_name, input: input.tool_input });
  const state = stateOf(input);
  if (input.agent_id || !state) return;
  const dir = join(root, 'tmp/delegate');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${session}.state.json`);
  // A turn can be over before anyone looks, so a prompt is known to be taken by the count, not by «working».
  const before = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')).prompts ?? 0) : 0;
  const prompts = before + (input.hook_event_name === 'UserPromptSubmit' ? 1 : 0);
  // Renamed into place, so a reader never sees half a file.
  writeFileSync(`${file}.${process.pid}`, JSON.stringify({ state, transcript: input.transcript_path, prompts }));
  renameSync(`${file}.${process.pid}`, file);
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`hecpack pane-state hook: ${error.message}`);
  }
}

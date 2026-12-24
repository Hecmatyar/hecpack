#!/usr/bin/env node
// UserPromptSubmit: once the main session's context passes `freshSession` (`thresholds` in
// .claude/hecpack/config.json), one reminder to write the task's handoff note and propose a fresh session at
// the next natural break, once per session (coordination.md § Chain of chats; the other occasion, the first
// compaction, is the handoff hook's). Re-armed when the context falls back under about 150k (a clear or a
// compaction). The context is read from the last model call of the main session in the transcript. On only
// where `contextReminders` is true (deep by default); a project without the config is not set up by hecpack:
// the hook stays silent.

import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDir } from './handoff.mjs';
import { paneAgent } from './role.mjs';

const DEFAULT_THRESHOLD = 230000;
const REARM = 150000;
// A transcript can be tens of megabytes: the last model call is looked for in its tail.
const TAIL_BYTES = 2 * 1024 * 1024;
// A prompt that wakes the session with another session's message is not the user's: the reminder waits for one.
const WAKE = /Another Claude session sent a message|you started \(local_[^)]*\) finished a turn/;

// The reminder for this context and what is reminded after it; undefined when nothing is due. `reminded`
// lists the threshold already reminded since the last re-arm.
export const contextReminder = ({ context, thresholds = {}, reminded = [] }) => {
  const threshold = thresholds.freshSession ?? DEFAULT_THRESHOLD;
  // Re-arm below both 150k and the threshold, so a lowered threshold does not remind on every prompt.
  if (context < Math.min(REARM, threshold - 30000)) return { reminded: [] };
  if (context < threshold || reminded.includes(threshold)) return { reminded };
  return {
    reminded: [threshold],
    text: [
      `Session context ~${Math.round(context / 1000)}k (past ~${Math.round(threshold / 1000)}k).`,
      "Per hecpack coordination.md § Chain of chats: at the next natural break, with real work still ahead, write or update this task's tmp/handoff/<task>.md and propose continuing in a fresh session from it (start_session where the app offers it, else /clear and continue from the note), once per session: skip it if you already proposed one. A sub-session finishes its part and tells its coordinator instead.",
    ].join('\n'),
  };
};

// Everything the model read on the last main-session call (not a subagent, not a `<synthetic>` stub).
export const lastContext = (path, { sidechain = false } = {}) => {
  if (typeof path !== 'string' || !existsSync(path)) return undefined;
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - TAIL_BYTES);
    const tail = Buffer.alloc(size - start);
    readSync(fd, tail, 0, tail.length, start);
    const lines = tail.toString('utf8').split('\n');
    // The tail starts mid-line.
    if (start > 0) lines.shift();
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const usage = mainUsage(lines[index], sidechain);
      if (usage) return (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
};

// A subagent's own transcript holds only its sidechain records: `sidechain` reads those.
const mainUsage = (line, sidechain = false) => {
  if (!line.includes('"usage"')) return undefined;
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    // A line still being written: look further back.
    return undefined;
  }
  const message = record.message;
  return record.type === 'assistant' && Boolean(record.isSidechain) === sidechain && message?.usage && message.model !== '<synthetic>' ? message.usage : undefined;
};

const main = () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  // A subagent's turn: its context is not the session's. A pane has its own checkpoints (agent-context.mjs).
  if (input.agent_id || paneAgent()) return;
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  const file = join(root, '.claude/hecpack/config.json');
  if (!existsSync(file)) return;
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (!(config.contextReminders ?? config.level === 'deep')) return;
  if (WAKE.test(String(input.prompt ?? ''))) return;
  const session = String(input.session_id ?? '');
  if (!/^[\w-]+$/.test(session)) return;
  const context = lastContext(input.transcript_path);
  if (context === undefined) return;
  const stateFile = join(stateDir(), `${session}.context.json`);
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { reminded: [] };
  const next = contextReminder({ context, thresholds: config.thresholds, reminded: state.reminded });
  if (next.reminded.join() !== state.reminded.join()) {
    mkdirSync(stateDir(), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ reminded: next.reminded }));
  }
  if (!next.text) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: next.text } }));
};

// A hook failure never blocks the prompt: report to stderr and exit 0.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`hecpack context-size hook: ${error.message}`);
  }
}

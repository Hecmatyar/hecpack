#!/usr/bin/env node
// UserPromptSubmit, and PostToolBatch through agent-context.mjs, where `contextReminders` is on (by default above
// lite). Three lines, each once:
// - at the user's prompt past `freshSession`: write the task's handoff note and propose a fresh session at the next natural break
//   (coordination.md § Chain of chats; the other occasion, the first compaction, is the handoff hook's);
// - a coordinator, a session that started agents, panes or sessions in this conversation, in place of the line above:
//   ask the user whether to clear its context (coordination.md § Sub-sessions and the coordinator), past
//   `coordinatorClear` at a prompt or when a piece reports (a message of its session, `delegate.mjs result`), and past
//   `freshSession` once more on any of its turns, since its context also grows by its own work between the reports;
// - at the first prompt: `builderFollowUp` and `builderPlan` in tokens, which the session compares itself.
// Re-armed when the context falls back (a clear or a compaction). The context and the model are read from the
// last model call of the main session in the transcript. `thresholds` in .claude/hecpack/config.json are shares
// of the compaction point, or tokens; a project without the config is not set up by hecpack: silent.

import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THRESHOLDS } from '../lib/plan.mjs';
import { stateDir } from './handoff.mjs';
import { paneAgent } from './role.mjs';

const SMALL_WINDOW = 200000;
const LARGE_WINDOW = 1000000;
// Claude Code's own auto-compact window on a 1M model, the smallest it accepts, and how far below its window a
// context is compacted (code.claude.com/docs/en/model-config, «Default auto-compact thresholds»).
const AUTO_WINDOW = 400000;
const MIN_WINDOW = 100000;
const HEADROOM = 33000;
const DEFAULT_POINT = AUTO_WINDOW - HEADROOM;
// The reminders are armed again below this share of the compaction point.
const REARM = 0.4;
// A transcript can be tens of megabytes: the last model call is looked for in its tail.
const TAIL_BYTES = 2 * 1024 * 1024;
// The Bash lines that start or drive other sessions' work: a background session, a pane, a slice review's panes.
const DRIVES = /\bclaude\b[^|;&\n]*\s--bg\b|\bdelegate\.mjs["']?\s+(send|wait|result)\b|\breview\.mjs["']?\s+run\b/;
const READS_REPORT = /\bdelegate\.mjs["']?\s+result\b/;
// A prompt that wakes the session with another session's message is not the user's: the reminder waits for one.
const WAKE = /Another Claude session sent a message|you started \(local_[^)]*\) finished a turn/;

// A window in tokens: a number, or text as the environment variable takes it (200000, 200k, 1M).
const tokens = (value) => {
  const [, number, unit] = /^\s*(\d+(?:\.\d+)?)\s*([km]?)\s*$/i.exec(String(value ?? '')) ?? [];
  const size = Number(number) * ({ k: 1000, m: 1000000 }[unit?.toLowerCase()] ?? 1);
  return size > 0 ? Math.max(size, MIN_WINDOW) : undefined;
};

// The first version of each family with a 1M window by default; an alias (`opus`) is its newest model.
const LARGE_SINCE = { fable: 0, mythos: 0, opus: 4.7, sonnet: 5, haiku: 5.5 };
const isLarge = (model) => {
  if (/\[1m\]/i.test(model)) return true;
  if (Object.hasOwn(LARGE_SINCE, model)) return true;
  // The minor version has one or two digits: a longer number is a snapshot date.
  const [, family, major, minor = '0'] = /claude-(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(model) ?? [];
  return family !== undefined && Number(`${major}.${minor}`) >= LARGE_SINCE[family];
};

// Where the context of this model gets compacted: from `thresholds.window` in the config, else
// CLAUDE_CODE_AUTO_COMPACT_WINDOW, else the model's own window. The transcript names a model without its [1m]
// suffix, so a context already past 200k also shows a 1M window.
export const compactionPoint = ({ model = '', context = 0, thresholds, env = process.env }) => {
  const own = tokens(thresholds?.window);
  if (own) return own - HEADROOM;
  const large = context > SMALL_WINDOW || (isLarge(model) && !/^(1|true)$/i.test(env.CLAUDE_CODE_DISABLE_1M_CONTEXT ?? ''));
  const set = tokens(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  const window = set ? Math.min(set, large ? LARGE_WINDOW : SMALL_WINDOW) : large ? AUTO_WINDOW : SMALL_WINDOW;
  return window - HEADROOM;
};

// One threshold in tokens: a share of the compaction point, or the project's own number.
export const thresholdAt = (name, thresholds, point = DEFAULT_POINT) => {
  const value = thresholds?.[name] ?? THRESHOLDS[name];
  return value <= 1 ? Math.round(value * point) : value;
};

const k = (count) => `~${Math.round(count / 1000)}k`;

// The reminder for this context and what is reminded after it; undefined text when nothing is due. `reminded`
// lists what was reminded since the last re-arm; `event`: the user's `prompt`, a `wake` (a piece reports) or a `batch`
// of tool calls, the last two for a coordinator only.
export const contextReminder = ({ context, thresholds, point = DEFAULT_POINT, reminded = [], coordinator = () => false, event = 'prompt' }) => {
  const fresh = thresholdAt('freshSession', thresholds, point);
  const clear = thresholdAt('coordinatorClear', thresholds, point);
  // Below the lower threshold too, so a lowered one does not remind on every prompt.
  if (context < Math.min(REARM * point, 0.85 * Math.min(fresh, clear))) return { reminded: [] };
  const pastFresh = context >= fresh && !reminded.includes('fresh');
  const pastClear = context >= clear && !reminded.includes('coordinator') && !reminded.includes('fresh');
  if (!pastFresh && (!pastClear || event === 'batch')) return { reminded };
  if (coordinator()) {
    return {
      reminded: [...new Set([...reminded, 'coordinator', ...(pastFresh ? ['fresh'] : [])])],
      text: [
        `Session context ${k(context)} (past ${k(pastFresh ? fresh : clear)}), and it started agents, panes or sessions.`,
        `Per hecpack coordination.md: once none of them waits on you, bring the state (tmp/handoff/coordinator.md, or the task's note when there is one task) up to date and ask the user whether to clear this context and continue from that file${pastFresh ? ', also after an earlier no: this is the last reminder' : ''}.`,
      ].join('\n'),
    };
  }
  if (!pastFresh || event !== 'prompt') return { reminded };
  return {
    reminded: [...reminded, 'fresh'],
    text: [
      `Session context ${k(context)} (past ${k(fresh)}).`,
      "Per hecpack coordination.md § Chain of chats: at the next natural break, with real work still ahead, write or update this task's tmp/handoff/<task>.md and propose continuing in a fresh session from it (start_session where the app offers it, else /clear and continue from the note), once per session: skip it if you already proposed one. A sub-session finishes its part and tells its coordinator instead.",
    ].join('\n'),
  };
};

// The builder's thresholds in tokens, for its own model; nothing when the config already gives them so.
export const builderLine = (config, env = process.env) => {
  const alias = config.agentModels?.['hecpack:builder']?.model;
  const { thresholds } = config;
  if (!alias || !['builderFollowUp', 'builderPlan'].some((name) => thresholds?.[name] <= 1)) return undefined;
  const point = compactionPoint({ model: env[`ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`] ?? alias, thresholds, env });
  const at = (name) => k(thresholdAt(name, thresholds, point));
  return `hecpack: the builder's context is compacted near ${k(point)}, so \`builderFollowUp\` is ${at('builderFollowUp')} and \`builderPlan\` ${at('builderPlan')} tokens (workflow.md § Roles).`;
};

// Whether the main session of this transcript started an agent, a pane or a session.
export const startedOthers = (path) =>
  readFileSync(path, 'utf8')
    .split('\n')
    .some((line) => /"(Agent|Task)"|start_session"|--bg\b|\b(delegate|review)\.mjs/.test(line) && toolCalls(line).some(startsOther));

const toolCalls = (line) => {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return [];
  }
  const content = record.type === 'assistant' && !record.isSidechain ? record.message?.content : undefined;
  return Array.isArray(content) ? content.filter((block) => block.type === 'tool_use') : [];
};

const startsOther = ({ name, input }) =>
  name === 'Agent' || name === 'Task' || /(^|__)start_session$/.test(name) || (name === 'Bash' && DRIVES.test(String(input?.command ?? '')));

// The last main-session call (not a subagent, not a `<synthetic>` stub): its model and everything it read.
export const lastCall = (path, { sidechain = false } = {}) => {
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
      const message = modelCall(lines[index], sidechain);
      if (!message) continue;
      const { usage, model } = message;
      return { model, context: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) };
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
};

// A subagent's own transcript holds only its sidechain records: `sidechain` reads those.
const modelCall = (line, sidechain = false) => {
  if (!line.includes('"usage"')) return undefined;
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    // A line still being written: look further back.
    return undefined;
  }
  const message = record.message;
  return record.type === 'assistant' && Boolean(record.isSidechain) === sidechain && message?.usage && message.model !== '<synthetic>' ? message : undefined;
};

/** One prompt or tool batch of the main session: prints the reminder due. */
export const sessionReminder = (input) => {
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  const file = join(root, '.claude/hecpack/config.json');
  if (!existsSync(file)) return;
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (!(config.contextReminders ?? (config.level === 'standard' || config.level === 'deep'))) return;
  const session = String(input.session_id ?? '');
  if (!/^[\w-]+$/.test(session)) return;
  const stateFile = join(stateDir(), `${session}.context.json`);
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
  const save = (next) => {
    mkdirSync(stateDir(), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ ...state, ...next }));
  };
  const batch = input.hook_event_name === 'PostToolBatch';
  const made = batch ? (input.tool_calls ?? []).map((call) => ({ name: call.tool_name, input: call.tool_input })) : [];
  const started = state.started === true || made.some(startsOther);
  // Every step of any session is a batch: the transcript is read only for a known coordinator.
  if (batch && !started) return;
  const isReport = batch ? made.some(({ name, input: args }) => name === 'Bash' && READS_REPORT.test(String(args?.command ?? ''))) : WAKE.test(String(input.prompt ?? ''));
  const event = isReport ? 'wake' : batch ? 'batch' : 'prompt';
  // No model call yet at a session's first prompt.
  const { context = 0, model } = lastCall(input.transcript_path) ?? {};
  const { thresholds } = config;
  const next = contextReminder({
    context,
    thresholds,
    point: compactionPoint({ model: input.model ?? model, context, thresholds }),
    reminded: state.reminded,
    coordinator: () => started || startedOthers(input.transcript_path),
    event,
  });
  if (batch) {
    if (!state.started || next.text || next.reminded.length !== (state.reminded ?? []).length) save({ reminded: next.reminded, started });
    print('PostToolBatch', next.text);
    return;
  }
  // A context half the last one was compacted: the summary may have lost the builder's line.
  const told = Boolean(state.told) && context >= (state.context ?? 0) / 2;
  const line = told || event === 'wake' ? undefined : builderLine(config);
  save({ reminded: next.reminded, told: told || line !== undefined, context });
  print('UserPromptSubmit', [line, next.text].filter(Boolean).join('\n'));
};

const print = (hookEventName, additionalContext) => {
  if (additionalContext) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } }));
};

const main = () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  // A subagent's turn: its context is not the session's. A pane has its own checkpoints (agent-context.mjs).
  if (!input.agent_id && !paneAgent()) sessionReminder(input);
};

// A hook failure never blocks the prompt: report to stderr and exit 0.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`hecpack context-size hook: ${error.message}`);
  }
}

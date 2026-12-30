#!/usr/bin/env node
// PostToolBatch, in a hecpack subagent or pane (role.mjs) only: tells the agent its real context at its checkpoints, which it
// cannot see itself (workflow.md § Builder and review; the agent files' checkpoints). The builder hears at
// `builderSplit` (its SPLIT check before the first edit) and at `agentCheckpoint` (finish the file, validate,
// PARTIAL); the read-only agents (reviewer, slice-reviewer, thinker, design-lead) hear at `agentCheckpoint` (report what
// they have, with what they did not reach). `thresholds` in .claude/hecpack/config.json, by default shares of
// the point where the agent's own model gets compacted. Each line once per agent run; the context is the last model call of the agent's own transcript
// (<session>/subagents/agent-<id>.jsonl beside the session's; a pane's is its session's). The main session's own tool
// batches go to context-size.mjs, which reminds a coordinator. Other agents and a project without the config: silent.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compactionPoint, lastCall, sessionReminder, thresholdAt } from './context-size.mjs';
import { stateDir } from './handoff.mjs';
import { paneAgent } from './role.mjs';

const READ_ONLY_RULE = {
  'hecpack:thinker': 'stop here and send your Stuck report (what you did not reach goes under «Still open»); the caller decides the next round.',
  'hecpack:reviewer': 'finish the file in hand, then end with your report: every finding made so far, none cut to save room, and a «Not reached:» line naming only what you had not begun; the caller hands the rest to a fresh reviewer.',
  'hecpack:slice-reviewer': 'finish the item in hand, then end with your report: every finding made so far, none cut to save room, and as not reached only what you had not begun; the caller hands the rest on.',
  'hecpack:design-lead': 'finish the screen in hand, then end with your report: the spec file as it stands and the screens it does not cover yet; the caller hands the rest to a fresh design-lead.',
};

// The reminder due for this agent at this context, and the lines reminded after it; undefined text when none.
export const agentReminder = ({ agent, context, thresholds, point, reminded = [] }) => {
  const split = thresholdAt('builderSplit', thresholds, point);
  const checkpoint = thresholdAt('agentCheckpoint', thresholds, point);
  const k = Math.round(context / 1000);
  if (context >= checkpoint && !reminded.includes('checkpoint')) {
    const rule =
      agent === 'hecpack:builder'
        ? 'finish the file you are in, validate once and return PARTIAL: what is done, what is left in plan order; the caller sends the rest to a fresh builder. A run summarized mid-edit loses its plan.'
        : READ_ONLY_RULE[agent];
    if (!rule) return { reminded };
    return { reminded: [...reminded, 'checkpoint'], text: `hecpack: your context is ~${k}k (past the ~${Math.round(checkpoint / 1000)}k checkpoint, before auto-compaction): ${rule}` };
  }
  if (agent === 'hecpack:builder' && context >= split && context < checkpoint && !reminded.includes('split')) {
    return {
      reminded: [...reminded, 'split'],
      text: `hecpack: your context is ~${k}k (past the ~${Math.round(split / 1000)}k SPLIT check). If you have not edited yet, go on only when the plan is one piece whose edits finish before ~${Math.round(checkpoint / 1000)}k (say so in the report); else do not edit: write the full analysis and its pieces to tmp/handoff/<task>-plan.md and return SPLIT (PLAN for one piece). Already editing: go on.`,
    };
  }
  return { reminded };
};

// The agent's own transcript: given by Claude Code, or beside the session's.
export const agentTranscript = (input) => {
  if (typeof input.agent_transcript_path === 'string') return input.agent_transcript_path;
  if (typeof input.transcript_path !== 'string' || !/^[\w-]+$/.test(String(input.agent_id ?? ''))) return undefined;
  const session = String(input.session_id ?? '');
  return join(dirname(input.transcript_path), session, 'subagents', `agent-${input.agent_id}.jsonl`);
};

const main = () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  // A pane is its role itself; a helper subagent of a pane is not.
  const pane = input.agent_id ? undefined : paneAgent();
  const agent = pane ?? input.agent_type;
  if (!input.agent_id && !pane) return sessionReminder(input);
  if (agent !== 'hecpack:builder' && !READ_ONLY_RULE[agent]) return;
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  const file = join(root, '.claude/hecpack/config.json');
  if (!existsSync(file)) return;
  const call = pane ? lastCall(input.transcript_path) : lastCall(agentTranscript(input), { sidechain: true });
  if (!call) return;
  const { context } = call;
  const { thresholds } = JSON.parse(readFileSync(file, 'utf8'));
  const point = compactionPoint({ model: input.model ?? call.model, context, thresholds });
  const stateFile = join(stateDir(), `agent-${String(input.agent_id ?? input.session_id).replace(/[^\w-]/g, '')}.context.json`);
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { reminded: [] };
  const next = agentReminder({ agent, context, thresholds, point, reminded: state.reminded });
  if (!next.text) return;
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ reminded: next.reminded }));
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolBatch', additionalContext: next.text } }));
};

// A hook failure never blocks the agent: report to stderr and exit 0.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`hecpack agent-context hook: ${error.message}`);
  }
}

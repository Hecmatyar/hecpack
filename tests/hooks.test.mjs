import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { HOOK_PARTS, planParts, promptTypes, renderPart } from '../scripts/hooks/context.mjs';
import { reportReason } from '../scripts/hooks/designer-report.mjs';
import { agentDefaults, designReason, modelReason, retired } from '../scripts/hooks/agent-model.mjs';
import { contextReminder, lastContext } from '../scripts/hooks/context-size.mjs';
import { handoffText } from '../scripts/hooks/handoff.mjs';
import { PLUGIN, scratch } from './helpers.mjs';

const manifest = {
  limit: 10000, untagged: 'code',
  tags: { q: 'q', s: 'code', coord: 'coord' }, keywords: { coord: ['coordinator'] },
  types: { q: ['hecpack:core/session.md'], code: ['hecpack:core/session.md', 'hecpack:core/workflow.md'], coord: ['hecpack:core/coordination.md'] },
  agents: { 'hecpack:checker': ['notes.md'] },
};

test('tags pick types; untagged prompts get the default plus keyword types', () => {
  assert.deepEqual(promptTypes('[q] why?', manifest), ['q']);
  assert.deepEqual(promptTypes('fix the button', manifest), ['code']);
  assert.deepEqual(promptTypes('act as coordinator', manifest), ['code', 'coord']);
});

test('parts stay under the limit and plugin paths resolve into the plugin', () => {
  const parts = planParts({ manifest, specs: manifest.types.code, root: scratch() });
  assert.ok(parts.every((part) => part.length <= manifest.limit));
  assert.match(renderPart({ parts, part: 1, count: 4, label: 'code work' }), /=== hecpack:core\/session.md ===/);
  // The rules name the arch check as a plain command, with the plugin's path filled in as in agent files.
  const code = planParts({ manifest, specs: ['hecpack:core/code.md#Validation'], root: scratch() }).join('\n');
  assert.ok(code.includes(`node "${join(PLUGIN, 'scripts/arch.mjs')}" --check`), 'plugin root substituted');
  assert.ok(!code.includes('${CLAUDE_PLUGIN_ROOT}'));
});

test('the hooks are silent in a project hecpack has not set up', () => {
  const root = scratch();
  const input = JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'hi', session_id: 's', cwd: root });
  for (const script of ['context.mjs', 'agent-model.mjs', 'handoff.mjs', 'context-size.mjs', 'designer-report.mjs', 'guard.mjs', 'agent-context.mjs', 'format.mjs']) {
    const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks', script), '--part', '1'], { input, env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    assert.equal(out.toString(), '', script);
  }
});

test('the context hook injects for a set-up project and for its agents', () => {
  const root = scratch();
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  writeFileSync(join(root, '.claude/hecpack/context-map.json'), JSON.stringify(manifest));
  writeFileSync(join(root, 'notes.md'), '# Notes\nvalidation: npm test\n');
  const run = (input, part = 1) => {
    const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks/context.mjs'), '--part', String(part)], {
      input: JSON.stringify({ session_id: 's1', cwd: root, ...input }), env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    }).toString();
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  // Each part is its own process, as Claude Code runs them: together they carry the whole set.
  const prompt = Array.from({ length: HOOK_PARTS }, (_, i) => run({ hook_event_name: 'UserPromptSubmit', prompt: '[s] fix it' }, i + 1)).join('\n');
  assert.match(prompt, /# Main session/);
  assert.match(prompt, /# Workflow/);
  assert.ok(!/More mandatory rules did not fit/.test(prompt));
  const agent = run({ hook_event_name: 'SubagentStart', agent_type: 'hecpack:checker' });
  assert.match(agent, /validation: npm test/);
});

test('model and effort overrides must fit agentModels', () => {
  const config = {
    agentModels: {
      'hecpack:checker': { model: 'sonnet' },
      'hecpack:builder': { model: 'opus', effort: 'high', efforts: ['high', 'xhigh'] },
      'hecpack:designer': { model: 'opus', models: ['opus', 'sonnet'] },
    },
  };
  const builder = agentDefaults('hecpack:builder');
  assert.deepEqual(builder, { model: 'opus', effort: 'high' }, 'read from the agent file');
  assert.equal(modelReason(config, 'hecpack:checker', { model: 'sonnet' }), false);
  assert.match(modelReason(config, 'hecpack:checker', { model: 'opus' }), /runs on sonnet/);
  assert.equal(modelReason(config, 'hecpack:builder', {}, builder), false);
  assert.equal(modelReason(config, 'hecpack:builder', { model: 'claude-opus-5-5' }, builder), false, 'a full id counts as its alias');
  assert.equal(modelReason(config, 'hecpack:builder', { effort: 'xhigh' }, builder), false, 'xhigh for a risky task');
  assert.match(modelReason(config, 'hecpack:builder', { effort: 'medium' }, builder), /effort high or xhigh/);
  // A config from an older hecpack still names xhigh alone: the agent file's new default passes too.
  const old = { agentModels: { 'hecpack:builder': { model: 'opus', effort: 'xhigh' } } };
  assert.equal(modelReason(old, 'hecpack:builder', {}, builder), false);
  assert.equal(modelReason(old, 'hecpack:builder', { effort: 'xhigh' }, builder), false);
  assert.match(modelReason(old, 'hecpack:builder', { effort: 'low' }, builder), /effort xhigh or high/);
  assert.equal(modelReason(config, 'hecpack:designer', { model: 'sonnet' }, agentDefaults('hecpack:designer')), false);
  assert.equal(modelReason(config, 'other', { model: 'haiku' }), false);
  assert.equal(modelReason(config, 'fork', { model: 'haiku' }), false);
});

test('a Fable agent runs on Fable, or on Opus at xhigh while its limit is out, with no config edit', () => {
  const row = { model: 'fable', fallback: { model: 'opus', effort: 'xhigh' } };
  const thinker = agentDefaults('hecpack:thinker');
  const on = { fable: true, agentModels: { 'hecpack:thinker': row } };
  assert.equal(modelReason(on, 'hecpack:thinker', { model: 'fable' }, thinker), false);
  assert.equal(modelReason(on, 'hecpack:thinker', {}, thinker), false, 'no override: the agent file\'s Opus at xhigh, the fallback');
  assert.equal(modelReason(on, 'hecpack:thinker', { model: 'opus' }, thinker), false, 'the fallback, explicitly');
  assert.match(modelReason(on, 'hecpack:thinker', { effort: 'high' }, thinker), /on opus runs at effort xhigh/);
  assert.match(modelReason(on, 'hecpack:thinker', { model: 'opus', effort: 'medium' }, thinker), /effort xhigh/);
  assert.match(modelReason(on, 'hecpack:thinker', { model: 'sonnet' }, thinker), /runs on fable or opus at effort xhigh/);
  const out = { fable: false, agentModels: { 'hecpack:thinker': row } };
  assert.equal(modelReason(out, 'hecpack:thinker', {}, thinker), false, 'Fable off: the agent file\'s Opus at xhigh');
  assert.match(modelReason(out, 'hecpack:thinker', { model: 'fable' }, thinker), /runs on opus at effort xhigh/);
  const none = { fable: false, agentModels: { 'hecpack:thinker': { model: 'opus', effort: 'xhigh' } } };
  assert.match(modelReason(none, 'hecpack:thinker', { model: 'fable' }, thinker), /runs on opus/);
});

test('a [design] brief to a general-purpose agent is refused where the design agents exist', () => {
  const models = { 'hecpack:designer': { model: 'opus' } };
  for (const type of [undefined, 'general-purpose', 'Plan', 'Explore']) {
    assert.match(designReason(models, type, '[design] three directions for the settings screen'), /hecpack:design-lead/, String(type));
  }
  assert.equal(designReason(models, 'hecpack:design-lead', '[design] three directions'), false);
  assert.equal(designReason(models, 'general-purpose', 'review the design doc wording'), false, 'only the tag counts');
  assert.equal(designReason({}, 'general-purpose', '[design] a mockup'), false, 'a project without the design agents');
  const root = scratch();
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify({ agentModels: models }));
  const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks/agent-model.mjs')], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: root, tool_input: { subagent_type: 'general-purpose', prompt: '[design] a mockup' } }), env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  }).toString();
  assert.equal(JSON.parse(out).hookSpecificOutput.permissionDecision, 'deny');
});

test('an agent this version no longer ships passes, even when an older config still has its row', () => {
  assert.equal(retired('hecpack:architect'), true);
  assert.equal(retired('hecpack:builder'), false);
  assert.equal(retired('general-purpose'), false);
  const root = scratch();
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  const agentModels = { 'hecpack:architect': { model: 'opus', effort: 'xhigh' }, 'hecpack:builder': { model: 'opus', effort: 'xhigh' } };
  writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify({ agentModels }));
  const call = (tool) => execFileSync('node', [join(PLUGIN, 'scripts/hooks/agent-model.mjs')], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: root, tool_input: tool }), env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  }).toString();
  assert.equal(call({ subagent_type: 'hecpack:architect', prompt: 'plan it' }), '');
  assert.equal(call({ subagent_type: 'hecpack:architect', model: 'haiku', prompt: 'plan it' }), '');
  assert.equal(JSON.parse(call({ subagent_type: 'hecpack:builder', model: 'haiku', prompt: 'code it' })).hookSpecificOutput.permissionDecision, 'deny');
});

test('the handoff hook lists notes after compact and clear and counts compactions per session', () => {
  const root = scratch();
  const data = scratch();
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  writeFileSync(join(root, '.claude/hecpack/config.json'), '{}');
  const run = (source, session = 's1') => {
    const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks/handoff.mjs')], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', source, session_id: session, cwd: root }), env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_DATA: data },
    }).toString();
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  assert.match(run('compact'), /^First compaction of this session: bring this task's handoff note[\s\S]*if you have not proposed a fresh session/);
  mkdirSync(join(root, 'tmp/handoff'), { recursive: true });
  writeFileSync(join(root, 'tmp/handoff/task.md'), '# Task\n');
  const second = run('compact');
  assert.match(second, /just compacted[\s\S]*tmp\/handoff\/task\.md[\s\S]*Compaction 2 of this session/);
  assert.match(run('clear'), /just cleared[\s\S]*tmp\/handoff\/task\.md/);
  assert.match(run('compact'), /First compaction/, 'a clear starts the count again');
  assert.match(run('compact', 's2'), /First compaction/, 'counted per session');
  assert.equal(handoffText({ source: 'compact', notes: [], compactions: 0 }), '', 'no compaction counted, no notes: nothing to say');
  assert.equal(handoffText({ source: 'clear', notes: [], compactions: 0 }), '');
});

test('the context-size reminder fires once past freshSession and re-arms under ~150k', () => {
  const thresholds = { freshSession: 230000 };
  let state = contextReminder({ context: 200000, thresholds });
  assert.equal(state.text, undefined);
  state = contextReminder({ context: 235000, thresholds, reminded: state.reminded });
  assert.match(state.text, /~235k \(past ~230k\)\.\n.*fresh session.*once per session/);
  assert.equal(contextReminder({ context: 260000, thresholds, reminded: state.reminded }).text, undefined, 'once');
  assert.equal(contextReminder({ context: 160000, thresholds, reminded: state.reminded }).text, undefined);
  state = contextReminder({ context: 120000, thresholds, reminded: state.reminded });
  assert.deepEqual(state.reminded, [], 're-armed');
  assert.match(contextReminder({ context: 240000, thresholds, reminded: state.reminded }).text, /past ~230k/);
  assert.match(contextReminder({ context: 235000 }).text, /past ~230k/, 'the default threshold');
  assert.deepEqual(contextReminder({ context: 110000, thresholds: { freshSession: 100000 }, reminded: [100000] }).reminded, [100000], 'a lowered threshold re-arms below itself');

  const root = scratch();
  const data = scratch();
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  const transcript = join(root, 'transcript.jsonl');
  const call = (tokens, extra = {}) => JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: tokens, cache_creation_input_tokens: 0 } }, ...extra });
  writeFileSync(transcript, [call(100000), call(240000), call(400000, { isSidechain: true }), '{"type":"assistant","message":{"usage"'].join('\n'));
  assert.equal(lastContext(transcript), 240010, 'the last main-session call, past a subagent line and a line being written');
  const run = (config, prompt = 'next step') => {
    writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify(config));
    const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks/context-size.mjs')], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, session_id: 's1', transcript_path: transcript, cwd: root }), env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_DATA: data },
    }).toString();
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  assert.equal(run({ level: 'standard', thresholds }), '', 'off below deep');
  assert.equal(run({ level: 'deep', thresholds }, 'Another Claude session sent a message: done'), '', 'not on a wake');
  assert.match(run({ level: 'deep', thresholds }), /past ~230k/);
  assert.equal(run({ level: 'deep', thresholds }), '', 'once');
  assert.match(run({ level: 'standard', contextReminders: true, thresholds: { freshSession: 235000 } }), /past ~235k/, 'the flag turns it on');
});

test('hooks.json registers the context hook once per part, and the designer check for the designer only', () => {
  const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks/hooks.json'), 'utf8')).hooks;
  const commands = (event, matcher) => hooks[event].filter((group) => group.matcher === matcher).flatMap((group) => group.hooks.map((hook) => hook.command));
  assert.ok(commands('SessionStart', 'compact|clear').some((command) => command.includes('scripts/hooks/handoff.mjs')));
  assert.ok(commands('UserPromptSubmit', undefined).some((command) => command.includes('scripts/hooks/context-size.mjs')));
  for (const event of ['UserPromptSubmit', 'SubagentStart']) {
    const parts = hooks[event][0].hooks.map((hook) => Number(hook.command.match(/--part (\d+)/)?.[1]));
    assert.deepEqual(parts, Array.from({ length: HOOK_PARTS }, (_, i) => i + 1), event);
  }
  assert.equal(hooks.SubagentStop[0].matcher, '^hecpack:designer$');
  assert.equal(renderPart({ parts: ['a', 'b', 'c'], part: 3, count: 2, label: 'x' }), '', 'a part past the count prints nothing');
});

test('a designer report without the checklist line goes back once', () => {
  const report = 'Boards in tmp/design/form/.\nChecklist: checked touch targets, contrast — all pass';
  assert.equal(reportReason({ agent_type: 'hecpack:designer', last_assistant_message: report }), false);
  assert.match(reportReason({ agent_type: 'hecpack:designer', last_assistant_message: 'Boards done.' }), /Checklist: checked/);
  assert.equal(reportReason({ agent_type: 'hecpack:designer', last_assistant_message: 'Boards done.', stop_hook_active: true }), false);
  assert.equal(reportReason({ agent_type: 'Explore', last_assistant_message: 'Found it.' }), false);
  const root = scratch();
  const run = (cwd) => execFileSync('node', [join(PLUGIN, 'scripts/hooks/designer-report.mjs')], {
    input: JSON.stringify({ hook_event_name: 'SubagentStop', agent_type: 'hecpack:designer', last_assistant_message: 'Boards done.', cwd }), env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
  }).toString();
  assert.equal(run(root), '', 'silent where hecpack is not set up');
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  writeFileSync(join(root, '.claude/hecpack/config.json'), '{}');
  assert.equal(JSON.parse(run(root)).decision, 'block');
});

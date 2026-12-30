import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { HOOK_PARTS, planParts, promptTypes, renderPart } from '../scripts/hooks/context.mjs';
import { reportReason } from '../scripts/hooks/designer-report.mjs';
import { agentDefaults, designReason, modelReason, retired } from '../scripts/hooks/agent-model.mjs';
import { builderLine, compactionPoint, contextReminder, lastCall, startedOthers, thresholdAt } from '../scripts/hooks/context-size.mjs';
import { handoffText } from '../scripts/hooks/handoff.mjs';
import { init } from '../scripts/init.mjs';
import { BUDGETS, modelRow } from '../scripts/lib/plan.mjs';
import { claudeHome, FIXTURES, PLUGIN, scratch } from './helpers.mjs';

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

test('a file the project may not have yet is skipped, any other missing one is an error', () => {
  const root = scratch();
  writeFileSync(join(root, 'a.md'), '# A\n');
  const specs = ['.claude/hecpack/release.md', 'a.md', '.claude/hecpack/patterns/README.md'];
  assert.deepEqual(planParts({ manifest, specs, root }), ['=== a.md ===\n# A\n']);
  assert.throws(() => planParts({ manifest, specs: ['none.md'], root }), /none\.md/);
});

test('the rules flow through the parts: nothing is lost, no heading is left without its text', () => {
  const root = scratch();
  const items = (name, count) => Array.from({ length: count }, (_, i) => `- ${name}${i} ${'word '.repeat(20)}end`).join('\n');
  writeFileSync(join(root, 'a.md'), `# A\n\n${items('a', 100)}\n\n## Second\n\n${items('b', 60)}\n`);
  writeFileSync(join(root, 'b.md'), `# B\n\n${items('c', 60)}\n`);
  const parts = planParts({ manifest, specs: ['a.md', 'b.md', 'a.md'], root });
  const all = parts.join('\n');
  for (const [name, count] of [['a', 100], ['b', 60], ['c', 60]]) for (let i = 0; i < count; i += 1) assert.equal(all.split(`- ${name}${i} `).length, 2, `${name}${i} once`);
  assert.equal(parts.length, Math.ceil(all.length / (manifest.limit - 200)), 'no part closes early');
  for (const part of parts) {
    assert.ok(part.length <= manifest.limit - 200);
    assert.doesNotMatch(part.trimEnd().split('\n').at(-1), /^#/);
  }
  assert.match(renderPart({ parts, part: 1, count: 1, label: 'x' }), /read them now: a\.md, b\.md\n/);
  assert.match(renderPart({ parts, part: 2, count: 14, label: 'x' }), /\(part 2 of \d; parts may arrive in any order, read them by number\)/);
  assert.doesNotMatch(renderPart({ parts: ['a'], part: 1, count: 14, label: 'x' }), /any order/);
});

test('the hooks are silent in a project hecpack has not set up', () => {
  const root = scratch();
  const input = JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'hi', session_id: 's', cwd: root });
  for (const script of ['context.mjs', 'agent-model.mjs', 'handoff.mjs', 'context-size.mjs', 'designer-report.mjs', 'guard.mjs', 'agent-context.mjs', 'format.mjs', 'queue.mjs', 'claims.mjs', 'pane-state.mjs']) {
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

test('budgets: the agent files hold the full column; below it a refusal names the model and effort to pass', () => {
  const agents = readdirSync(join(PLUGIN, 'agents')).map((name) => `hecpack:${name.replace('.md', '')}`);
  const reason = (budget, agent, call = {}) => modelReason({ budget, fable: false, agentModels: { [agent]: modelRow(agent, { budget }) } }, agent, call, agentDefaults(agent));
  for (const agent of agents) {
    const { model, effort } = modelRow(agent);
    assert.deepEqual(agentDefaults(agent), { model, effort }, agent);
    for (const budget of BUDGETS) {
      const row = modelRow(agent, { budget });
      assert.equal(reason(budget, agent, { model: row.model, effort: row.effort }), false, `${budget} ${agent}`);
    }
  }
  assert.match(reason('balanced', 'hecpack:builder'), /runs at effort xhigh .*; pass model: "sonnet" with effort: "high", or model: "opus" with effort: "xhigh"\.$/);
  assert.equal(reason('balanced', 'hecpack:builder', { effort: 'xhigh' }), false, 'a risky task: the agent file\'s Opus');
  assert.match(reason('balanced', 'hecpack:reviewer'), /runs at effort high .*pass model: "opus" with effort: "high"/, 'the file\'s xhigh is not let through');
  assert.match(reason('balanced', 'hecpack:checker'), /runs on haiku .*pass model: "haiku"/);
  assert.match(reason('light', 'hecpack:thinker', { model: 'opus' }), /runs on sonnet at effort high/);
  assert.match(reason('full', 'hecpack:checker', { model: 'opus' }), /drop the model override/);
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

test('a start says once a day that the generated files are behind', () => {
  const root = scratch();
  cpSync(join(FIXTURES, 'ts-vite'), root, { recursive: true });
  init({ project: root, claudeHome: claudeHome(), level: 'standard', rules: [], modules: [], write: true });
  const data = scratch();
  const start = (source = 'startup') => {
    const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks/handoff.mjs')], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', source, session_id: 's1', cwd: root }), env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_DATA: data },
    }).toString();
    return out ? JSON.parse(out).systemMessage : '';
  };
  const nextDay = () => {
    const [stamp] = readdirSync(join(data, 'drift'));
    utimesSync(join(data, 'drift', stamp), 0, 0);
  };
  assert.equal(start(), '', 'a fresh setup is current');
  mkdirSync(join(root, 'src/stores'), { recursive: true });
  assert.equal(start(), '', 'looked today already');
  nextDay();
  assert.equal(start('resume'), 'hecpack: project-map.md is behind: 1 folder; /hecpack:init refreshes it.');
  assert.equal(start(), '');
});

test('the compaction point: the config window, the environment, then the model', () => {
  const at = (model, extra = {}) => compactionPoint({ model, env: {}, ...extra });
  for (const model of ['claude-opus-5-6', 'claude-opus-4-7', 'us.anthropic.claude-sonnet-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-4-6[1m]', 'opus']) assert.equal(at(model), 367000, model);
  for (const model of ['claude-haiku-4-5-20251001', 'claude-opus-4-6', 'claude-opus-4-20250514', 'claude-3-5-sonnet-20241022', 'some-model', undefined]) assert.equal(at(model), 167000, String(model));
  assert.equal(at('claude-opus-4-6', { context: 250000 }), 367000, 'a context past 200k shows the 1M window');
  assert.equal(at('claude-opus-5-6', { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '350000' } }), 317000);
  assert.equal(at('claude-opus-5-6', { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1M' } }), 967000);
  assert.equal(at('claude-haiku-4-5', { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '350k' } }), 167000, 'capped at the model');
  assert.equal(at('claude-opus-5-6', { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: 'auto' } }), 367000, 'an unusable value is ignored');
  assert.equal(at('claude-opus-5-6', { env: { CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' } }), 167000);
  assert.equal(at('some-model', { thresholds: { window: 500000 }, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' } }), 467000, 'the config first');
});

test('a threshold is a share of the compaction point or the project\'s own tokens; each fires before the compaction', () => {
  assert.equal(thresholdAt('freshSession', undefined, 167000), 105210);
  assert.equal(thresholdAt('freshSession', { freshSession: 90000 }, 167000), 90000);
  assert.equal(thresholdAt('freshSession', { freshSession: 0.5 }, 200000), 100000);
  for (const point of [67000, 167000, 367000, 967000]) assert.ok(thresholdAt('agentCheckpoint', undefined, point) < point);
  const config = { agentModels: { 'hecpack:builder': { model: 'opus' } }, thresholds: { builderFollowUp: 0.55, builderPlan: 0.5 } };
  assert.match(builderLine(config, {}), /near ~367k.*`builderFollowUp` is ~202k and `builderPlan` ~184k/);
  assert.match(builderLine(config, { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-6' }), /near ~167k/);
  assert.equal(builderLine({ ...config, thresholds: { builderFollowUp: 200000, builderPlan: 150000 } }, {}), undefined, 'the config already says tokens');
  assert.equal(builderLine({ thresholds: config.thresholds }, {}), undefined, 'no builder');
});

test('the context-size reminder fires once past freshSession and re-arms after a compaction', () => {
  let state = contextReminder({ context: 200000 });
  assert.equal(state.text, undefined);
  state = contextReminder({ context: 235000, reminded: state.reminded });
  assert.match(state.text, /~235k \(past ~231k\)\.\n.*fresh session.*once per session/);
  assert.equal(contextReminder({ context: 260000, reminded: state.reminded }).text, undefined, 'once');
  assert.deepEqual(contextReminder({ context: 160000, reminded: state.reminded }).reminded, ['fresh']);
  assert.deepEqual(contextReminder({ context: 120000, reminded: state.reminded }).reminded, [], 're-armed');
  assert.match(contextReminder({ context: 110000, point: 167000 }).text, /past ~105k/, 'a 200k model hears it before its compaction');
  assert.deepEqual(contextReminder({ context: 110000, thresholds: { freshSession: 100000 }, reminded: ['fresh'] }).reminded, ['fresh'], 'a lowered threshold re-arms below itself');
});

test('a coordinating session hears at coordinatorClear, also on a wake, and once more past freshSession', () => {
  const coordinator = () => true;
  assert.equal(contextReminder({ context: 190000 }).text, undefined, 'not a session that started nothing');
  const first = contextReminder({ context: 190000, coordinator, event: 'wake' });
  assert.match(first.text, /past ~184k.*started agents[\s\S]*ask the user whether to clear/);
  assert.equal(contextReminder({ context: 200000, coordinator, reminded: first.reminded }).text, undefined, 'once');
  const last = contextReminder({ context: 240000, coordinator, reminded: first.reminded });
  assert.match(last.text, /past ~231k[\s\S]*last reminder/);
  assert.equal(contextReminder({ context: 250000, coordinator, reminded: last.reminded }).text, undefined);
  assert.equal(contextReminder({ context: 240000, event: 'wake' }).text, undefined, 'the fresh session waits for the user\'s prompt');
  assert.equal(contextReminder({ context: 190000, coordinator, event: 'batch' }).text, undefined, 'its own work: only the last one');
  assert.match(contextReminder({ context: 240000, coordinator, event: 'batch' }).text, /last reminder/);

  const path = join(scratch(), 't.jsonl');
  const started = (name, input = {}, extra = {}) => {
    writeFileSync(path, `${JSON.stringify({ type: 'user', message: { content: 'use "Agent" and claude --bg' } })}\n${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] }, ...extra })}\n{"type":"assis`);
    return startedOthers(path);
  };
  for (const [name, input] of [['Agent'], ['mcp__app__start_session'], ['Bash', { command: 'claude --bg "Read x.md and do it"' }], ['Bash', { command: 'node "/p/scripts/delegate.mjs" send --role builder' }]]) assert.equal(started(name, input), true, name);
  assert.equal(started('Bash', { command: 'echo --bg' }), false);
  assert.equal(started('Agent', {}, { isSidechain: true }), false, 'a subagent\'s own call');
});

test('the context-size hook: on above lite, by the transcript\'s model and context', () => {
  const data = scratch();
  const transcript = join(scratch(), 'transcript.jsonl');
  const call = (tokens, extra = {}, model = 'claude-opus-5-5') => JSON.stringify({ type: 'assistant', message: { model, usage: { input_tokens: 10, cache_read_input_tokens: tokens, cache_creation_input_tokens: 0 } }, ...extra });
  writeFileSync(transcript, [call(100000), call(240000), call(400000, { isSidechain: true }), '{"type":"assistant","message":{"usage"'].join('\n'));
  assert.deepEqual(lastCall(transcript), { model: 'claude-opus-5-5', context: 240010 }, 'the last main-session call, past a subagent line and a line being written');
  const root = scratch();
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  const { CLAUDE_CODE_AUTO_COMPACT_WINDOW: _window, CLAUDE_CODE_DISABLE_1M_CONTEXT: _off, ANTHROPIC_DEFAULT_OPUS_MODEL: _opus, ...env } = process.env;
  const run = (config, { prompt = 'next step', session = 's1', path = transcript } = {}) => {
    writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify(config));
    const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks/context-size.mjs')], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, session_id: session, transcript_path: path, cwd: root }), env: { ...env, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_DATA: data },
    }).toString();
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  assert.equal(run({ level: 'lite' }), '', 'off at lite');
  assert.equal(run({ level: 'standard', contextReminders: false }), '', 'the flag turns it off');
  assert.equal(run({ level: 'standard' }, { prompt: 'Another Claude session sent a message: done' }), '', 'not on a wake');
  assert.match(run({ level: 'standard' }), /past ~231k/);
  assert.equal(run({ level: 'standard' }), '', 'once');
  assert.match(run({ level: 'lite', contextReminders: true, thresholds: { freshSession: 235000 } }, { session: 's2' }), /past ~235k/, 'the flag turns it on; own tokens');
  writeFileSync(transcript, call(110000, {}, 'claude-haiku-4-5'));
  assert.match(run({ level: 'deep' }, { session: 's3' }), /past ~105k/, 'a 200k model');
  // The builder's thresholds in tokens: at the first prompt, before any transcript, and again after a compaction.
  const config = { level: 'standard', agentModels: { 'hecpack:builder': { model: 'opus' } }, thresholds: { builderFollowUp: 0.55, builderPlan: 0.5 } };
  assert.match(run(config, { session: 's4', path: join(root, 'none.jsonl') }), /^hecpack: the builder's context.*~202k/);
  assert.equal(run(config, { session: 's4', path: join(root, 'none.jsonl') }), '', 'once');
  writeFileSync(transcript, call(90000));
  assert.equal(run(config, { session: 's4' }), '');
  writeFileSync(transcript, call(40000));
  assert.match(run(config, { session: 's4' }), /builderFollowUp/);
});

test('a coordinator hears on its own tool batches; any other session is not read there', () => {
  const root = scratch();
  const transcript = join(root, 't.jsonl');
  const at = (tokens) => writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-6', usage: { input_tokens: tokens } } }));
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify({ level: 'standard', thresholds: { coordinatorClear: 180000, freshSession: 230000, window: 400000 } }));
  const batch = (command, input = {}) => {
    const { HECPACK_ROLE: _role, ...env } = process.env;
    const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks/agent-context.mjs')], {
      input: JSON.stringify({ hook_event_name: 'PostToolBatch', session_id: 's1', transcript_path: transcript, cwd: root, tool_calls: [{ tool_name: 'Bash', tool_input: { command } }], ...input }),
      env: { ...env, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_DATA: join(root, 'data') },
    }).toString();
    return out ? JSON.parse(out).hookSpecificOutput : undefined;
  };
  at(240000);
  assert.equal(batch('npm test'), undefined, 'started nothing');
  at(100000);
  assert.equal(batch('node "/p/scripts/delegate.mjs" send --role builder --task a --brief b.md'), undefined);
  at(190000);
  assert.equal(batch('npm test'), undefined, 'its own work below the last threshold');
  assert.equal(batch('ls', { agent_id: 'a1' }), undefined, 'a subagent of it');
  assert.match(batch('node "/p/scripts/delegate.mjs" result --pane w1:p2').additionalContext, /past ~180k/, 'a pane reported');
  at(235000);
  const last = batch('npm test');
  assert.equal(last.hookEventName, 'PostToolBatch');
  assert.match(last.additionalContext, /last reminder/);
  assert.equal(batch('npm test'), undefined, 'once');
});

test('hooks.json registers the context hook once per part, and the designer check for the designer only', () => {
  const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks/hooks.json'), 'utf8')).hooks;
  const commands = (event, matcher) => hooks[event].filter((group) => group.matcher === matcher).flatMap((group) => group.hooks.map((hook) => hook.command));
  assert.ok(commands('SessionStart', 'compact|clear').some((command) => command.includes('scripts/hooks/handoff.mjs')));
  assert.ok(commands('SessionStart', 'startup|resume').some((command) => command.includes('scripts/hooks/handoff.mjs')), 'the sweep');
  assert.ok(commands('UserPromptSubmit', undefined).some((command) => command.includes('scripts/hooks/context-size.mjs')));
  for (const event of ['UserPromptSubmit', 'SubagentStart']) {
    const parts = hooks[event][0].hooks.map((hook) => Number(hook.command.match(/--part (\d+)/)?.[1]));
    assert.deepEqual(parts, Array.from({ length: HOOK_PARTS }, (_, i) => i + 1), event);
  }
  for (const [event, matcher, file, timeout] of [
    ['PreToolUse', 'Bash', 'queue', 600], ['PostToolUse', 'Bash', 'queue', 20], ['PostToolUseFailure', 'Bash', 'queue', 20],
    ['PreToolUse', 'Edit|Write|MultiEdit|NotebookEdit', 'claims', 20], ['SessionEnd', undefined, 'claims', 10],
    ['PermissionRequest', undefined, 'pane-state', 10], ['PreToolUse', 'Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__Claude_Code_iOS_Simulator__control', 'guard', 10],
  ]) {
    const hook = hooks[event].filter((group) => group.matcher === matcher).flatMap((group) => group.hooks).find((item) => item.command.includes(`scripts/hooks/${file}.mjs`));
    assert.equal(hook?.timeout, timeout, `${event} ${file}`);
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

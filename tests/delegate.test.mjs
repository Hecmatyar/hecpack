import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { followUpRefusal, paneModel, run } from '../scripts/delegate.mjs';
import { paneSpecs } from '../scripts/hooks/context.mjs';
import { paneReason } from '../scripts/hooks/agent-model.mjs';
import { stateOf } from '../scripts/hooks/pane-state.mjs';
import { paneAgent } from '../scripts/hooks/role.mjs';
import { asksOnScreen, cleanEnv, findBinary, findEngine } from '../scripts/lib/delegate/engine.mjs';
import { tmuxEngine } from '../scripts/lib/delegate/tmux.mjs';
import { parseTurn } from '../scripts/lib/delegate/transcript.mjs';

const PLUGIN = resolve(import.meta.dirname, '..');
const FAKE = join(PLUGIN, 'tests/fixtures/fake-claude.mjs');
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'hecpack-delegate-')));
// The thresholds in tokens, so the environment's own compaction window changes nothing.
const config = { thresholds: { builderFollowUp: 200000, agentCheckpoint: 300000 }, agentModels: { 'hecpack:builder': { model: 'opus', effort: 'high', efforts: ['high', 'xhigh'] }, 'hecpack:thinker': { model: 'fable', fallback: { model: 'opus', effort: 'xhigh' } } } };

test('a pane is known by its environment, starts no roles and gets its role, the pane rules and the rule set', () => {
  assert.equal(paneAgent({ HECPACK_ROLE: 'worker', HECPACK_AGENT: 'builder' }), 'hecpack:builder');
  assert.equal(paneAgent({ HECPACK_AGENT: 'builder' }), undefined);
  assert.equal(paneAgent({ HECPACK_ROLE: 'worker', HECPACK_AGENT: 'checker' }), undefined);
  assert.ok(paneReason('hecpack:builder', 'hecpack:reviewer'));
  assert.ok(!paneReason('hecpack:builder', 'hecpack:checker'));
  assert.ok(!paneReason(undefined, 'hecpack:reviewer'));
  assert.deepEqual(paneSpecs('hecpack:builder', { agents: { 'hecpack:builder': ['a.md'] } }), ['hecpack:agents/builder.md', 'hecpack:core/worker.md', 'a.md']);
  assert.equal(stateOf({ hook_event_name: 'Notification', notification_type: 'idle_prompt' }), undefined);
  assert.equal(stateOf({ hook_event_name: 'SessionStart', source: 'compact' }), undefined);
});

test('the model and effort come from the role row, and an override outside it is refused', () => {
  assert.deepEqual(paneModel(config, 'builder'), { model: 'opus', effort: 'high' });
  assert.deepEqual(paneModel(config, 'builder', { effort: 'xhigh' }), { model: 'opus', effort: 'xhigh' });
  assert.deepEqual(paneModel(config, 'thinker'), { model: 'fable', effort: 'high' });
  assert.deepEqual(paneModel(config, 'thinker', { model: 'opus' }), { model: 'opus', effort: 'xhigh' });
  const balanced = { budget: 'balanced', agentModels: { 'hecpack:builder': { model: 'sonnet', effort: 'high', risky: { model: 'opus', effort: 'xhigh' } } } };
  assert.deepEqual(paneModel(balanced, 'builder'), { model: 'sonnet', effort: 'high' });
  assert.deepEqual(paneModel(balanced, 'builder', { model: 'opus' }), { model: 'opus', effort: 'xhigh' });
  assert.throws(() => paneModel(config, 'builder', { model: 'haiku' }), /runs on opus/);
  assert.throws(() => paneModel(config, 'builder', { effort: 'low' }), /high or xhigh/);
});

test('follow-ups stop at the thresholds of the config, shares of the compaction point or tokens', () => {
  const at = (context, text, thresholds) => followUpRefusal(context, text, thresholds, 367000);
  assert.equal(at(150000, 'x'), undefined);
  assert.match(at(210000, 'x'), /size: S/);
  assert.equal(at(210000, 'rename it\nsize: S\n'), undefined);
  assert.match(at(280000, 'size: S'), /fresh pane/);
  assert.match(at(110000, 'x', { builderFollowUp: 100000 }), /size: S/);
  assert.match(followUpRefusal(100000, 'x', undefined, 167000), /size: S/);
});

test('only a list in the place of the input line is a question', () => {
  assert.ok(asksOnScreen('Do it?\n ❯ 1. Yes\n   2. No'));
  assert.ok(!asksOnScreen('❯ 1. fix the button\n   2. and the list\n● Working\n❯ \n'));
});

test('the engine is herdr when it is there, else tmux, with the install command when herdr is missing', () => {
  const dir = temp();
  const add = (name) => {
    writeFileSync(join(dir, name), '');
    chmodSync(join(dir, name), 0o755);
  };
  const options = { path: dir, extra: [] };
  assert.equal(findEngine(options).engine, null);
  assert.match(findEngine(options).install.command, /herdr/);
  add('tmux');
  assert.equal(findEngine(options).engine, 'tmux');
  add('herdr');
  assert.equal(findEngine(options).engine, 'herdr');
  assert.equal(findEngine(options).install, undefined);
  assert.deepEqual(cleanEnv({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', ANTHROPIC_API_KEY: 'k', CLAUDE_CONFIG_DIR: 'c' }), { ANTHROPIC_API_KEY: 'k', CLAUDE_CONFIG_DIR: 'c' });
});

test('the last turn: its report, context and Code Mode calls, subagents and synthetic records aside', () => {
  const usage = { input_tokens: 10, cache_read_input_tokens: 90 };
  const lines = [
    { type: 'user', origin: {}, message: { content: 'go' } },
    { type: 'assistant', message: { id: 'a', content: [{ type: 'tool_use', name: 'REPL' }], usage } },
    { type: 'assistant', isSidechain: true, message: { id: 's', content: [{ type: 'text', text: 'side' }], usage: { input_tokens: 9 } } },
    { type: 'assistant', uuid: 'u1', message: { id: 'b', content: [{ type: 'text', text: 'DONE' }], usage } },
    { type: 'assistant', uuid: 'u2', message: { id: 'b', content: [{ type: 'text', text: 'more' }], usage } },
    { type: 'assistant', message: { id: 'c', model: '<synthetic>', content: [], usage: { input_tokens: 1 } } },
  ].map((line) => JSON.stringify(line));
  assert.deepEqual(parseTurn(lines.join('\n')), { context: 100, text: 'DONE\n\nmore', reply: 'u2', codeMode: 1 });
});

// The rest runs real tmux windows with a stand-in for claude that fires hecpack's real hooks.
const tmux = findBinary('tmux');
const socket = `hecpack-test-${process.pid}`;
after(() => tmux && spawnSync(tmux, ['-L', socket, 'kill-server']));

const project = (mode) => {
  const root = temp();
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify(config));
  writeFileSync(join(root, 'stack.md'), '# Stack\n');
  writeFileSync(join(root, '.claude/hecpack/context-map.json'), JSON.stringify({ limit: 10000, untagged: 'code', tags: { s: 'code' }, types: { code: ['hecpack:core/session.md'] }, agents: { 'hecpack:builder': ['stack.md'] } }));
  const claudeDir = temp();
  // Through a wrapper: the tmux server keeps the environment of its first start.
  const claude = join(claudeDir, 'claude');
  writeFileSync(claude, `#!/bin/sh\nCLAUDE_CONFIG_DIR='${claudeDir}' CLAUDE_PLUGIN_DATA='${claudeDir}/data' FAKE_CLAUDE_MODE='${mode ?? ''}' exec '${process.execPath}' '${FAKE}' "$@"\n`);
  chmodSync(claude, 0o755);
  const call = async (...argv) => {
    const lines = [];
    const code = await run(argv, { root, config, engine: () => tmuxEngine({ binary: tmux, socket }), claude, claudeDir, out: (line) => lines.push(line), times: { start: 15000, poll: 100, grace: 1200, screen: 2500 } });
    return { code, out: lines.join('\n') };
  };
  const open = async (brief) => {
    writeFileSync(join(root, 'brief.md'), brief);
    const sent = await call('send', '--role', 'builder', '--task', 'demo', '--brief', join(root, 'brief.md'));
    return { ...sent, pane: sent.out.match(/pane=(\S+)/)?.[1] };
  };
  return { root, call, open };
};
const panes = { skip: tmux ? false : 'no tmux here' };

test('a brief goes in whole, the pane gets its rules, and the report comes back; a follow-up too', panes, async () => {
  const { root, call, open } = project();
  const { code, out, pane } = await open("1. [S] Fix «it's» $HOME\n\n  `x`\n; rm -rf nothing");
  assert.equal(code, 0, out);
  assert.match(out, /role=builder model=opus effort=high\nlook=tmux -L \S+ attach -t hecpack-/);
  assert.equal((await call('wait', '--pane', pane)).out, 'state=done');
  const first = await call('result', '--pane', pane);
  assert.equal(first.code, 0);
  assert.match(first.out, /^context=42k code_mode=used calls=1\nDONE lines=4 first=1\. \[S\] Fix «it's» \$HOME\n/);
  // The role, not what the tag [S] picks for a session.
  assert.match(first.out, /rules=hecpack:agents\/builder\.md .*hecpack:core\/worker\.md stack\.md\n/);
  assert.ok(!first.out.includes('core/session.md'));
  assert.match(first.out, /--model opus --effort high --permission-mode auto --plugin-dir /);

  assert.equal((await call('send', '--pane', pane, '--message', '/compact is not a command here')).code, 0);
  assert.equal((await call('wait', '--pane', pane)).out, 'state=done');
  const second = await call('result', '--pane', pane);
  assert.match(second.out, /first=Task: \/compact is not/);
  assert.match(second.out, /rules=\n/, 'the rules load once');
  assert.match((await call('list')).out, /role=builder task=demo state=idle context=42k/);

  assert.equal((await call('close', '--pane', pane)).code, 0);
  assert.equal((await call('list')).out, 'none');
  assert.deepEqual(readdirSync(join(root, 'tmp/delegate')), []);
});

test('a question blocks the pane: yes goes on, no ends the turn', panes, async () => {
  const { call, open } = project();
  const { pane } = await open('ASK first');
  const asked = await call('wait', '--pane', pane);
  assert.equal(asked.code, 3);
  assert.match(asked.out, /state=blocked[\s\S]*Run npm run build\?[\s\S]*1\. Yes/);
  assert.match((await call('send', '--pane', pane, '--message', 'x')).out, /refused: state=blocked/);
  assert.equal((await call('answer', '--pane', pane, '--choice', 'yes')).code, 0);
  assert.equal((await call('wait', '--pane', pane)).out, 'state=done');
  assert.match((await call('result', '--pane', pane)).out, /DONE/);

  await call('send', '--pane', pane, '--message', 'ASK again');
  assert.equal((await call('wait', '--pane', pane)).code, 3);
  assert.equal((await call('answer', '--pane', pane, '--choice', 'no')).code, 0);
  assert.match((await call('wait', '--pane', pane)).out, /^state=declined/);
  assert.match((await call('answer', '--pane', pane, '--choice', 'yes')).out, /refused: state=idle/);
  assert.equal((await call('send', '--pane', pane, '--message', 'do it another way')).code, 0);
  assert.equal((await call('wait', '--pane', pane)).out, 'state=done');
});

test('an interim message, no reply, an ended claude and a timeout are told apart', panes, async () => {
  const { call, open } = project();
  const { pane } = await open('INTERIM');
  await call('wait', '--pane', pane);
  assert.equal((await call('result', '--pane', pane)).code, 5);
  await call('send', '--pane', pane, '--message', 'SILENT');
  const silent = await call('wait', '--pane', pane);
  assert.equal(silent.code, 1);
  assert.match(silent.out, /state=stalled/);
  await call('send', '--pane', pane, '--message', 'ASK CONTEXT=250000');
  await call('wait', '--pane', pane);
  await call('answer', '--pane', pane, '--choice', 'yes');
  await call('wait', '--pane', pane);
  assert.match((await call('send', '--pane', pane, '--message', 'more')).out, /refused: context=250k/);
  await call('send', '--pane', pane, '--message', 'CRASH\nsize: S');
  const gone = await call('wait', '--pane', pane);
  assert.equal(gone.code, 1);
  assert.match(gone.out, /state=gone/);
  assert.equal((await call('close', '--pane', pane)).code, 0);
  assert.equal((await call('wait', '--pane', pane)).code, 1);
});

test('no brief goes to a pane without Code Mode or hecpack; a dialog at the start is a question', panes, async () => {
  const off = await project('no-code-mode').open('x');
  assert.equal(off.code, 1);
  assert.match(off.out, /state=code_mode_off/);

  const trust = project('trust');
  const opened = await trust.open('x');
  assert.equal(opened.code, 3);
  assert.match(opened.out, /Do you trust/);
  await trust.call('answer', '--pane', opened.pane, '--choice', 'yes');
  assert.equal((await trust.call('send', '--pane', opened.pane, '--message', join(trust.root, 'brief.md'))).code, 0);
  assert.equal((await trust.call('wait', '--pane', opened.pane)).out, 'state=done');
});

test('wrong arguments say how to call it', async () => {
  const lines = [];
  const ctx = { root: temp(), config, engine: () => assert.fail('no engine needed'), out: (line) => lines.push(line) };
  assert.equal(await run(['send', '--role', 'checker'], ctx), 2);
  assert.equal(await run(['wait'], ctx), 2);
  assert.equal(await run(['nope'], ctx), 2);
  assert.equal(await run(['wait', '--pane', '%9'], ctx), 1);
  assert.match(lines.at(-1), /unknown_pane/);
  assert.ok(existsSync(FAKE) && readFileSync(join(PLUGIN, 'core/panes.md'), 'utf8').includes('delegate.mjs'));
});

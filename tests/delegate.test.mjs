import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { followUpRefusal, paneModel, run } from '../scripts/delegate.mjs';
import { paneSpecs } from '../scripts/hooks/context.mjs';
import { paneReason } from '../scripts/hooks/agent-model.mjs';
import { stateOf } from '../scripts/hooks/pane-state.mjs';
import { paneAgent } from '../scripts/hooks/role.mjs';
import { asksOnScreen, cleanEnv, EngineError, findBinary, findEngine } from '../scripts/lib/delegate/engine.mjs';
import { herdrEngine } from '../scripts/lib/delegate/herdr.mjs';
import { requestsOn } from '../scripts/lib/delegate/requests.mjs';
import { denyRules } from '../scripts/lib/delegate/start.mjs';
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
  assert.deepEqual(parseTurn(lines.join('\n')), { context: 100, text: 'DONE\n\nmore', reply: 'u2', interrupted: false, resumed: false, codeMode: 1 });
  // A refused question or Escape: Claude Code's own record, with no origin, newer than any text.
  const interrupt = JSON.stringify({ type: 'user', uuid: 'u3', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } });
  const cut = parseTurn([...lines, interrupt].join('\n'));
  assert.deepEqual([cut.interrupted, cut.resumed, cut.reply, cut.text], [true, false, 'u3', 'DONE\n\nmore']);
  assert.equal(parseTurn([...lines, interrupt, lines[0]].join('\n')).resumed, true, 'a newer prompt');
  assert.equal(parseTurn([...lines, interrupt, lines[3]].join('\n')).interrupted, false, 'answered since');
});

test('the question on screen is told by the command it shows, or named as one of several', () => {
  const rule = '╌'.repeat(40);
  const bash = (body) => `text\n Bash command\n${rule}\n${body}\n${rule}\n Do you want to proceed?\n ❯ 1. Yes`;
  const [old, long, edit] = [
    { tool: 'Bash', input: { command: 'npm run build' } },
    { tool: 'Bash', input: { command: `npx eas-cli build --message "${'word '.repeat(20)}end"` } },
    { tool: 'Write', input: { file_path: 'package.json' } },
  ];
  const wrapped = ` │ ${long.input.command.slice(0, 40)}\n │ ${long.input.command.slice(40)}`;
  assert.deepEqual(requestsOn(bash(wrapped), [old, long, edit]), [long], 'wrapped');
  assert.deepEqual(requestsOn(bash(wrapped).split('\n').slice(4).join('\n'), [old, long, edit]), [long], 'cut at the top');
  assert.deepEqual(requestsOn(bash(' something else'), [old, long, edit]), [], 'none is it');
  assert.deepEqual(requestsOn(bash(' (value cannot be shown in full)'), [old, long, edit]), [old, long]);
  assert.deepEqual(requestsOn(' Create file\n ❯ 1. Yes', [old, long, edit]), [edit]);
});

test('the deny rules of a read-only pane leave only its own output writable', () => {
  const root = temp();
  for (const dir of ['src', 'tmp/design', 'tmp/thinker']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{}');
  assert.deepEqual(denyRules(root), [`Edit(/${root}/**)`]);
  assert.deepEqual(denyRules(root, 'tmp/thinker/').map((rule) => rule.replace(`/${root}/`, '')), ['Edit(package.json)', 'Edit(src/**)', 'Edit(tmp/design/**)', 'Edit(*.*)']);
});

// A pane in memory: `pane` is what the engine shows of it and what it was given.
const memory = ({ config: own = config, times } = {}) => {
  const root = temp();
  mkdirSync(join(root, 'tmp/handoff'), { recursive: true });
  const transcript = join(root, 'transcript.jsonl');
  const pane = { status: 'idle', screen: 'Code Mode (experimental) is on', ready: 'ready', hooks: true, sent: [], keys: [], closed: 0 };
  const engine = {
    name: 'fake',
    look: (_root, pane) => `fake attach ${pane}`,
    open: async ({ command, env }) => {
      if (pane.openError) throw pane.openError;
      const session = command[command.indexOf('--session-id') + 1];
      Object.assign(pane, { command, env, session });
      mkdirSync(join(root, 'tmp/delegate'), { recursive: true });
      if (pane.hooks) writeFileSync(join(root, `tmp/delegate/${session}.state.json`), JSON.stringify({ state: 'idle', transcript }));
      return '%1';
    },
    ready: async () => {
      if (pane.ready instanceof Error) throw pane.ready;
      return pane.ready;
    },
    status: async () => pane.status,
    screen: async () => pane.screen,
    prompt: async (_state, text) => {
      pane.sent.push(text);
      record({ type: 'user', origin: {}, message: { content: text } });
    },
    key: async (_state, key) => {
      pane.keys.push(key);
      pane.status = 'idle';
      if (key === 'escape') record({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } });
    },
    close: async () => {
      pane.closed += 1;
    },
  };
  let count = 0;
  const record = (entry) => appendFileSync(transcript, `${JSON.stringify({ uuid: `u${(count += 1)}`, ...entry })}\n`);
  const says = (text, tokens = 42000) => record({ type: 'assistant', message: { id: `m${count}`, content: [{ type: 'text', text }], usage: { input_tokens: tokens } } });
  const call = async (...argv) => {
    const lines = [];
    const code = await run(argv, { root, config: own, engine: () => engine, claude: 'claude', claudeDir: join(root, 'claude'), out: (line) => lines.push(line), times: { start: 100, poll: 10, grace: 60, screen: 60, banner: 60, ...times } });
    return { code, out: lines.join('\n'), last: lines.at(-1) };
  };
  const note = (name, text = 'x') => {
    writeFileSync(join(root, 'tmp/handoff', name), text);
    return join(root, 'tmp/handoff', name);
  };
  const open = (role = 'builder') => call('send', '--role', role, '--task', 'cart', '--brief', note('cart-brief.md', 'the brief'));
  const files = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).sort() : []);
  const ask = (tool, input) => spawnSync('node', [join(PLUGIN, 'scripts/hooks/pane-state.mjs')], {
    input: JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: pane.session, tool_name: tool, tool_input: input, cwd: root }),
    env: { ...process.env, ...pane.env, CLAUDE_PROJECT_DIR: root }, encoding: 'utf8',
  });
  return { root, pane, call, note, open, says, record, files, ask };
};

test('a role starts lean and read-only by its kind, and close leaves nothing behind', async () => {
  const start = async (role, own) => {
    const one = memory({ config: { ...config, ...own } });
    assert.equal((await one.open(role)).code, 0);
    const { command, env } = one.pane;
    assert.deepEqual([env.HECPACK_ROLE, env.HECPACK_AGENT], ['worker', role]);
    const file = command.includes('--settings') && command[command.indexOf('--settings') + 1];
    const found = { lean: command.includes('--disable-slash-commands') && command.includes('--strict-mcp-config'), deny: file ? JSON.parse(readFileSync(file, 'utf8')).permissions.deny : undefined };
    await one.call('close', '--pane', '%1');
    assert.deepEqual(one.files('tmp/delegate'), []);
    return found;
  };
  assert.deepEqual(await start('builder'), { lean: false, deny: undefined });
  const reviewer = await start('reviewer');
  assert.ok(reviewer.lean && reviewer.deny.length === 1 && reviewer.deny[0].endsWith('/**)'));
  assert.equal((await start('slice-reviewer')).deny.length, 1, 'its report is its last message');
  const lead = await start('design-lead');
  assert.ok(!lead.lean && lead.deny.length > 1);
  assert.deepEqual(await start('thinker', { guards: { readOnlyAgents: false } }), { lean: true, deny: undefined });
});

test('a question only the user can answer is not answered, and both lines name the command that opens the pane', async () => {
  const { pane, call, open } = memory();
  assert.match((await open('reviewer')).out, /^look=fake attach %1$/m);
  Object.assign(pane, { status: 'blocked', screen: ' ❯ No, exit\n   Yes, I trust this folder' });
  const { code, out } = await call('answer', '--pane', '%1', '--choice', 'yes');
  assert.equal(code, 1);
  assert.match(out, /^refused: .*\(fake attach %1\)$/m);
  assert.deepEqual(pane.keys, []);
});

test('a pane that did not start is closed and says why; one that came up wrong stays open', async () => {
  for (const broken of [{ ready: new EngineError('agent_pane_busy', 'the shell is not ready') }, { openError: new EngineError('agent_exited', 'claude ended at once') }]) {
    const one = memory();
    Object.assign(one.pane, broken);
    const { code, last } = await one.open('reviewer');
    assert.equal(code, 1);
    assert.match(last, /^state=start_failed: agent_(pane_busy|exited): /);
    assert.equal(one.pane.closed, broken.ready ? 1 : 0);
    assert.deepEqual(one.files('tmp/delegate').filter((name) => !name.endsWith('.state.json')), []);
  }
  for (const [wrong, state] of [[{ ready: 'stuck' }, 'startup_stuck'], [{ screen: 'plain' }, 'code_mode_off'], [{ hooks: false }, 'plugin_off']]) {
    const one = memory();
    Object.assign(one.pane, wrong);
    const { code, out } = await one.open();
    assert.equal(code, 1);
    assert.match(out, new RegExp(`^state=${state} pane=%1`, 'm'));
    assert.deepEqual([one.pane.sent.length, one.pane.closed], [0, 0]);
    assert.equal((await one.call('wait', '--pane', '%1')).code, 1, 'no brief yet');
  }
});

test('a blocked pane names the whole call; yes goes on, a no or Escape is an interrupted turn', async () => {
  const { pane, call, open, says, record, ask, files } = memory();
  await open();
  const command = `npx eas-cli build --message "${'word '.repeat(60)}"`;
  Object.assign(pane, { status: 'blocked', screen: ' Bash command\n (value cannot be shown in full)\n ❯ 1. Yes\n   2. No' });
  assert.equal(ask('Bash', { command }).stdout, '', 'the hook never decides');
  const asked = await call('wait', '--pane', '%1');
  assert.equal(asked.code, 3);
  assert.ok(asked.out.startsWith(`state=blocked pane=%1\nrequest=Bash: ${command}\n`), asked.out);
  ask('Bash', { command: 'npm publish' });
  assert.match((await call('wait', '--pane', '%1')).out, /requests=2: .*\nrequest=Bash: npx.*\nrequest=Bash: npm publish\n/);
  assert.equal((await call('answer', '--pane', '%1', '--choice', 'yes')).code, 0);
  assert.ok(!files('tmp/delegate').some((name) => name.endsWith('.ask')));
  says('DONE one');
  assert.equal((await call('wait', '--pane', '%1')).out, 'state=done');

  await call('send', '--pane', '%1', '--message', 'more');
  assert.match((await call('result', '--pane', '%1')).out, /^context=42k code_mode=unused\nstate=stalled: /, 'never the older report');
  assert.match((await call('wait', '--pane', '%1')).out, /^state=stalled pane=%1/);
  pane.status = 'blocked';
  await call('answer', '--pane', '%1', '--choice', 'no');
  const refused = await call('wait', '--pane', '%1');
  assert.equal(refused.code, 1);
  assert.match(refused.out, /^state=interrupted: /);
  assert.equal((await call('result', '--pane', '%1')).code, 1);
  assert.deepEqual(pane.keys, ['enter', 'escape']);

  // Escape in the pane itself fires no hook, so the engine may still call it working.
  await call('send', '--pane', '%1', '--message', 'another way');
  pane.status = 'working';
  record({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
  assert.match((await call('wait', '--pane', '%1')).out, /^state=interrupted: /);
  await call('send', '--pane', '%1', '--message', 'x');
  assert.equal(pane.sent.length, 3, 'still at work for its engine: wait first');
});

test('close archives the notes of a pane whose work is over', async () => {
  const { call, note, open, says, files } = memory();
  await open();
  says('PLAN\nsteps');
  for (const name of ['cart.md', 'cart-plan.md', 'cart-report.md']) note(name);
  await call('send', '--pane', '%1', '--message', note('findings.md', 'fix it'));
  says('**DONE** all');
  const { out } = await call('close', '--pane', '%1');
  assert.equal(out, 'closed pane=%1\narchived=cart-brief.md,cart-report.md,findings.md');
  assert.deepEqual(files('tmp/handoff'), ['archive', 'cart-plan.md', 'cart.md']);

  const partial = memory();
  await partial.open();
  partial.says('PARTIAL\nleft: b');
  assert.equal((await partial.call('close', '--pane', '%1')).out, 'closed pane=%1');
  assert.deepEqual(partial.files('tmp/handoff'), ['cart-brief.md']);
});

test('herdr: the agent starts once the shell of its pane is ready, and the prompt goes through the socket as it is', { skip: process.platform === 'win32' }, async () => {
  const dir = temp();
  const log = join(dir, 'calls');
  const binary = join(dir, 'herdr');
  // Replies as herdr's CLI does; the first start finds the shell busy.
  writeFileSync(binary, `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync('${log}', JSON.stringify(args) + '\\n');
const starts = readFileSync('${log}', 'utf8').split('\\n').filter((line) => line.startsWith('["agent","start"')).length;
const reply = { 'workspace list': { workspaces: [] }, 'workspace create': { tab: { tab_id: 't1' }, root_pane: { pane_id: 'w1:p1' } }, 'agent get': { agent: { agent_status: 'idle' } } }[args.slice(0, 2).join(' ')] ?? {};
if (args[1] === 'start' && starts < 2) { console.error(JSON.stringify({ error: { code: 'agent_pane_busy', message: 'busy' } })); process.exit(1); }
console.log(args[1] === 'read' ? 'plain' : JSON.stringify({ result: reply }));
`);
  chmodSync(binary, 0o755);
  const socket = join(dir, 's');
  const got = [];
  const server = createServer((client) => client.on('data', (data) => {
    got.push(JSON.parse(String(data)));
    client.end('{"result":{}}\n');
  })).listen(socket);
  const { HERDR_SOCKET_PATH: before } = process.env;
  process.env.HERDR_SOCKET_PATH = socket;
  try {
    const engine = herdrEngine({ binary });
    const pane = await engine.open({ root: dir, title: 'builder:cart', env: { HECPACK_ROLE: 'worker' }, command: ['claude'] });
    const state = { pane, role: 'builder', task: 'cart', session: 'abcd-1', root: dir };
    assert.equal(engine.look(dir, pane), 'herdr agent attach w1:p1');
    assert.equal(await engine.ready(state, 1000, ['claude', '--model', 'opus']), 'ready');
    const starts = readFileSync(log, 'utf8').split('\n').filter((line) => line.includes('"start"')).map((line) => JSON.parse(line));
    assert.equal(starts.length, 2);
    assert.deepEqual(starts[1], ['agent', 'start', 'builder-cart-abcd', '--kind', 'claude', '--pane', 'w1:p1', '--timeout', '1000', '--', '--model', 'opus']);
    await engine.prompt(state, '--help me');
    assert.equal(got[0].params.text, '--help me');
  } finally {
    server.close();
    if (before === undefined) delete process.env.HERDR_SOCKET_PATH;
    else process.env.HERDR_SOCKET_PATH = before;
  }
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
    const code = await run(argv, { root, config, engine: () => tmuxEngine({ binary: tmux, socket }), claude, claudeDir, out: (line) => lines.push(line), times: { start: 15000, poll: 100, grace: 1200, screen: 2500, banner: 2500 } });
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
  assert.match(asked.out, /state=blocked.*\nrequest=Bash: npm run build\n[\s\S]*1\. Yes/);
  assert.match((await call('send', '--pane', pane, '--message', 'x')).out, /refused: state=blocked/);
  assert.equal((await call('answer', '--pane', pane, '--choice', 'yes')).code, 0);
  assert.equal((await call('wait', '--pane', pane)).out, 'state=done');
  assert.match((await call('result', '--pane', pane)).out, /DONE/);

  await call('send', '--pane', pane, '--message', 'ASK again');
  assert.equal((await call('wait', '--pane', pane)).code, 3);
  assert.equal((await call('answer', '--pane', pane, '--choice', 'no')).code, 0);
  assert.match((await call('wait', '--pane', pane)).out, /^state=interrupted/);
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

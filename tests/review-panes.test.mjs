// The pane part of a slice review (lib/review/panes.mjs, jobs.mjs) over panes in memory: delegate.mjs's words and exit codes, no
// real pane.

import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { run as delegateRun } from '../scripts/delegate.mjs';
import { conduct, paneDeps } from '../scripts/lib/review/panes.mjs';
import { scratch } from './helpers.mjs';

// turnOf({ task, text }): what a prompt that goes in comes to: a report's text, or { interim }, { asks }, { timeout }, { stalled };
// startOf(task): how a new pane fails to start, null for a good one.
const fakePanes = (root, { turnOf = () => 'DONE', startOf = () => null } = {}) => {
  const panes = new Map();
  const calls = [];
  let count = 0;
  const begin = (pane, text) => {
    writeFileSync(pane.transcript, `${existsSync(pane.transcript) ? readFileSync(pane.transcript, 'utf8') : ''}${text}\n`);
    pane.briefed = true;
    pane.turn = turnOf({ task: pane.task, text });
  };
  const textOf = (given) => (existsSync(join(root, given)) ? readFileSync(join(root, given), 'utf8') : given);
  const commands = {
    list: () => [0, [...panes].map(([id, { task }]) => `pane=${id} role=x task=${task} state=idle context=9k`).join('\n') || 'none'],
    send: ({ pane: id, message, task, role, brief }) => {
      if (id) {
        if (!panes.has(id)) return [1, 'error=unknown_pane: gone'];
        begin(panes.get(id), textOf(message));
        return [0, `pane=${id} context=9k`];
      }
      const pane = `w1:p${(count += 1)}`;
      const fault = startOf(task, count);
      if (fault === 'start_failed') return [1, 'state=start_failed: no shell'];
      panes.set(pane, { task, role, briefed: false, transcript: join(root, `s${count}.jsonl`), turn: {} });
      if (fault === 'asks') return [3, `state=blocked pane=${pane}\nTrust this folder?`];
      if (fault) return [1, `pane=${pane} engine=x\nstate=${fault}: no`];
      begin(panes.get(pane), textOf(brief));
      return [0, `pane=${pane} engine=x role=${role} model=m effort=e\nlook=x`];
    },
    wait: ({ pane: id }) => {
      const { turn } = panes.get(id) ?? {};
      if (!turn) return [1, 'state=gone: no agent'];
      if (turn.asks) return [3, `state=blocked pane=${id}\nrequest=Bash: ${turn.asks}`];
      if (turn.timeout) return [4, 'state=timeout'];
      return turn.stalled ? [1, 'state=stalled: no reply'] : [0, 'state=done'];
    },
    result: ({ pane: id }) => {
      const { turn } = panes.get(id);
      return turn.interim ? [5, `context=150k code_mode=used\nstate=interim: no status\n${turn.interim}`] : [0, `context=150k code_mode=used\n${turn}`];
    },
  };
  const delegate = async ([name, ...flags]) => {
    const options = {};
    for (let at = 0; at < flags.length; at += 2) options[flags[at].slice(2)] = flags[at + 1];
    calls.push([name, options]);
    const [code, out] = commands[name](options);
    return { code, out };
  };
  return { panes, calls, sent: () => calls.filter(([name]) => name === 'send').map(([, { task, pane }]) => task ?? pane), deps: { delegate, pane: (id) => panes.get(id) ?? null } };
};

const HEAD = (feature) => `# Slice bundle: ${feature}\n\nBase: abc1234 · 2 code files in the feature\nLevel: module · judge\n\n## Contract: none accepted\n\n#### src/${feature}/a.ts\n`;
const line = (feature, n, of) => `tmp/handoff/slice-${feature}/slice-${feature}-${n}-bundle.md ~40k tokens · ${feature} ${n}/${of} · module · m${n} · 1 files, 1 changed`;

const project = (t, { features = ['cart'], bundles = 2, ...panes } = {}) => {
  const root = scratch();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const all = Array.from({ length: bundles }, (_, at) => at + 1);
  for (const feature of features) {
    for (const n of all) put(`tmp/handoff/slice-${feature}/slice-${feature}-${n}-bundle.md`, HEAD(feature));
    put(`tmp/handoff/slice-${feature}/bundles.txt`, all.map((n) => line(feature, n, bundles)).join('\n'));
  }
  const fake = fakePanes(root, panes);
  const F = (feature) => `tmp/handoff/slice-${feature}`;
  const call = async (command, { feature = 'cart', jobs, cap, ...deps } = {}) => {
    const printed = [];
    if (jobs) put(`${F(feature)}/jobs.json`, JSON.stringify(jobs));
    let tick = 0;
    const { exitCode } = await conduct(
      { root, command, feature, folder: F(feature), jobs: jobs && `${F(feature)}/jobs.json`, cap },
      { ...fake.deps, print: (text) => printed.push(text), pause: () => new Promise((done) => setTimeout(done, 5)), now: () => new Date(Date.now() + (tick += 1)).toISOString(), ...deps },
    );
    return { exitCode, printed };
  };
  return { root, put, fake, call, text: (path) => readFileSync(join(root, path), 'utf8'), record: (task, feature = 'cart') => JSON.parse(readFileSync(join(root, F(feature), 'stage', `${task}.json`), 'utf8')) };
};

const words = 'the cart';
const READS = [{ read: 1, words }, { read: 2, words }];

test('the readings go out with their briefs, and each report lands in the run folder', async (t) => {
  const { fake, call, text, record } = project(t, { turnOf: ({ task }) => `DONE · ${task}\n\nNot reached: none` });
  const { exitCode, printed } = await call('run', { jobs: READS });

  assert.equal(exitCode, 0);
  assert.equal(printed.at(-1), 'nothing is owed');
  assert.deepEqual(fake.sent(), ['slice-cart.read-1', 'slice-cart.read-2']);
  assert.match(text('tmp/handoff/slice-cart/read-1-brief.md'), /^READ cart · modules m1\n[\s\S]*Your last message is the report/);
  assert.match(text('tmp/handoff/slice-cart/read-2.md'), /^DONE · slice-cart\.read-2\n/);
  assert.ok(printed.includes('read-1 · w1:p1 · tmp/handoff/slice-cart/read-1.md · DONE · slice-cart.read-1 · context=150k'));
  const { state, status, stage, role, transcript } = record('read-1');
  assert.deepEqual([state, status, stage, role, existsSync(transcript)], ['done', 'DONE', 'READ', 'slice-reviewer', true]);
  assert.match(text('tmp/handoff/slice-cart/status.txt'), /read-2 · w1:p2 · sent\n/);

  const again = await call('run', { jobs: READS });
  assert.equal(again.exitCode, 0);
  assert.equal(fake.sent().length, 2);
});

test('a question of a pane is owed to the user, never answered; the same call goes on with the open pane', async (t) => {
  const turns = [{ asks: 'npm run build' }, 'DONE'];
  const { fake, call } = project(t, { bundles: 1, turnOf: () => turns[0] });
  const first = await call('run', { jobs: [READS[0]] });

  assert.equal(first.exitCode, 3);
  assert.match(first.printed.at(-2), /^read-1 · w1:p1 · state=blocked pane=w1:p1 request=Bash: npm run build$/);
  assert.equal(first.printed.at(-1), 'owed: read-1 (blocked, w1:p1)');
  assert.equal(fake.calls.some(([name]) => name === 'answer'), false);

  fake.panes.get('w1:p1').turn = turns[1];
  const collected = await call('collect');
  assert.equal(collected.exitCode, 0);
  assert.equal(fake.sent().length, 1);
});

test('a pane that asks before its brief gets the brief once it is there; one that fails to start is started once more', async (t) => {
  const asks = project(t, { bundles: 1, startOf: () => 'asks' });
  assert.equal((await asks.call('run', { jobs: [READS[0]] })).exitCode, 3);
  assert.equal((await asks.call('collect')).exitCode, 3);
  assert.equal(asks.fake.sent().length, 1);
  assert.equal((await asks.call('run')).exitCode, 0);
  assert.deepEqual(asks.fake.sent(), ['slice-cart.read-1', 'w1:p1']);

  const once = project(t, { bundles: 1, startOf: (_, count) => (count === 1 ? 'start_failed' : null) });
  assert.equal((await once.call('run', { jobs: [READS[0]] })).exitCode, 0);
  assert.equal(once.fake.sent().length, 2);

  const never = project(t, { bundles: 1, startOf: () => 'startup_stuck' });
  const { exitCode, printed } = await never.call('run', { jobs: [READS[0]] });
  assert.deepEqual([exitCode, printed.at(-1), never.fake.sent().length], [3, 'owed: read-1 (startup_stuck)', 1]);
});

test('an interim message is owed, one with its status under a sentence is the report', async (t) => {
  const { fake, call, text } = project(t, { turnOf: ({ task }) => (task.endsWith('1') ? { interim: 'I wait for a command.' } : { interim: 'Here it is.\n\nPARTIAL · cart' }) });
  const { exitCode, printed } = await call('run', { jobs: READS });

  assert.equal(exitCode, 3);
  assert.equal(printed.at(-1), 'owed: read-1 (interim, w1:p1)');
  assert.match(text('tmp/handoff/slice-cart/read-2.md'), /PARTIAL · cart/);
  fake.panes.get('w1:p1').turn = 'DONE';
  assert.equal((await call('run')).exitCode, 0);
  assert.equal(fake.sent().length, 2);
});

test('after waits for a whole report; a snapshot is taken before the builder and its diff before the reviewer', async (t) => {
  const { root, put, call, fake, text, record } = project(t, {
    turnOf: ({ task }) => {
      if (task.endsWith('.fix')) writeFileSync(join(root, 'src/a.ts'), 'after\n');
      return task.endsWith('.review') ? 'CLEAN' : 'DONE';
    },
  });
  put('src/a.ts', 'before\n');
  const before = 'tmp/handoff/slice-cart/before';
  const { exitCode } = await call('run', {
    jobs: [
      { task: 'review', message: 'review it', role: 'reviewer', after: ['fix'], snapshot: { folder: before, diff: true } },
      { task: 'fix', message: 'fix it', role: 'builder', snapshot: { folder: before, files: ['src/a.ts'] }, effort: 'high' },
    ],
  });

  assert.equal(exitCode, 0);
  assert.deepEqual(fake.sent(), ['slice-cart.fix', 'slice-cart.review']);
  assert.match(text(`${before}.diff`), /-before\n\+after\n/);
  assert.equal(record('review').stage, 'REVIEW');
  assert.equal(fake.calls.find(([, { task }]) => task === 'slice-cart.fix')[1].effort, 'high');
});

test('a report that leaves its work open holds what waits for it, and a turn into its pane goes on', async (t) => {
  let answer = 'QUESTION\n\nwhich?';
  const { call, fake, text } = project(t, { turnOf: () => answer });
  const fix = { task: 'fix', message: 'fix it', role: 'builder' };
  const review = { task: 'review', message: 'look', role: 'reviewer', after: ['fix'] };
  const first = await call('run', { jobs: [fix, review] });
  assert.deepEqual([first.exitCode, first.printed.at(-1)], [3, 'owed: review (waits for fix: QUESTION)']);

  answer = 'DONE';
  const next = await call('run', { jobs: [{ task: 'fix-2', message: 'the first', pane: 'fix' }, { ...review, after: ['fix-2'] }] });
  assert.equal(next.exitCode, 0);
  assert.deepEqual(fake.sent(), ['slice-cart.fix', 'w1:p1', 'slice-cart.review']);
  assert.match(text('tmp/handoff/slice-cart/fix-2-brief.md'), /^the first\n\n\(turn slice-cart\.fix-2\)\n$/);
  assert.equal(text('tmp/handoff/slice-cart/fix.md'), 'QUESTION\n\nwhich?\n');
});

test('a killed call leaves all on disk: an open pane is found by its task, a turn in the transcript is not sent again', async (t) => {
  const { root, call, fake, record } = project(t, { bundles: 1 });
  const die = async (args) => {
    const reply = await fake.deps.delegate(args);
    if (args[0] === 'send') throw new Error('killed');
    return reply;
  };
  assert.equal((await call('run', { jobs: [READS[0]], delegate: die })).exitCode, 3);
  assert.equal(record('read-1').pane, null);
  assert.equal((await call('run')).exitCode, 0);
  assert.equal(fake.sent().length, 1);

  assert.equal((await call('run', { jobs: [{ task: 'more', message: 'and this', pane: 'read-1' }], delegate: die })).exitCode, 3);
  assert.equal((await call('run')).exitCode, 0);
  assert.equal(fake.sent().length, 2);
  assert.ok(existsSync(join(root, 'tmp/handoff/slice-cart/more.md')));
});

test('a cap counts the panes at work, a blocked one too; stop sends nothing more', async (t) => {
  const capped = project(t, { bundles: 3, turnOf: ({ task }) => (task.endsWith('1') ? { asks: 'x' } : 'DONE') });
  const { exitCode, printed } = await capped.call('run', { jobs: [...READS, { read: 3, words }], cap: 1 });
  assert.deepEqual([exitCode, capped.fake.sent().length], [3, 1]);
  assert.equal(printed.at(-1), 'owed: read-1 (blocked, w1:p1), read-2 (not sent), read-3 (not sent)');

  const stopped = project(t);
  const delegate = async (args) => {
    if (args[0] === 'wait') await stopped.call('stop');
    return stopped.fake.deps.delegate(args);
  };
  assert.equal((await stopped.call('run', { jobs: READS, cap: 1, delegate, now: () => new Date().toISOString() })).exitCode, 3);
  assert.equal(stopped.fake.sent().length, 1);
});

test('at most three features are read at once: a fourth waits by itself, its builder does not', async (t) => {
  const features = ['a', 'b', 'c', 'd'];
  const { call, fake } = project(t, { features, bundles: 1 });
  let open;
  const gate = new Promise((done) => (open = done));
  const delegate = async (args) => {
    if (args[0] === 'wait' && /\.read-1$/.test(fake.panes.get(args[2]).task) && !fake.panes.get(args[2]).task.includes('-d.')) await gate;
    return fake.deps.delegate(args);
  };
  const calls = features.slice(0, 3).map((feature) => call('run', { feature, jobs: [{ read: 1, words }], delegate }));
  while (fake.sent().length < 3) await new Promise((done) => setTimeout(done, 5));
  const fourth = call('run', { feature: 'd', jobs: [{ read: 1, words }, { task: 'fix', message: 'x', role: 'builder' }], delegate });
  while (fake.sent().length < 4) await new Promise((done) => setTimeout(done, 5));
  assert.equal(fake.sent().at(-1), 'slice-d.fix');
  open();
  await Promise.all(calls);
  const { exitCode, printed } = await fourth;
  assert.equal(exitCode, 0);
  assert.equal(printed.filter((text) => /^read-1 · waits, 3 features are being read: /.test(text)).length, 1);
  assert.equal(fake.sent().at(-1), 'slice-d.read-1');
});

test('a wrong job is refused before any is saved', async (t) => {
  const { root, put, call, fake } = project(t);
  const why = async (...jobs) => {
    const error = await call('run', { jobs }).then(() => null, (fault) => fault);
    return error?.message;
  };
  const fix = { task: 'fix', message: 'x', role: 'builder' };

  assert.match(await why(READS[0], { ...fix, colour: 1 }), /^job fix: no field colour$/);
  assert.match(await why({ ...fix, role: 'thinker' }), /role: slice-reviewer \| builder \| reviewer/);
  assert.match(await why({ ...fix, pane: 'read-1' }), /a role or into a pane/);
  assert.match(await why({ task: 'more', message: 'x', pane: 'read-1' }), /no open pane read-1/);
  assert.match(await why({ ...fix, after: ['nobody'] }), /after: no job nobody/);
  assert.match(await why({ ...fix, after: ['two'] }, { ...fix, task: 'two', after: ['fix'] }), /a circle: fix → two → fix/);
  assert.match(await why(fix, { ...fix, message: 'y' }), /fix stands twice/);
  assert.match(await why({ read: 9, words }), /--pack: 1 to 2/);
  assert.match(await why({ read: 1 }), /--words/);
  assert.match(await why({ continue: 'read-1' }), /no report tmp\/handoff\/slice-cart\/read-1\.md/);
  assert.match(await why({ ...fix, snapshot: { folder: 'x' } }), /snapshot: /);
  put('tmp/handoff/slice-cart/fix.md', 'DONE');
  assert.match(await why(fix), /fix\.md is there already/);
  assert.equal(fake.calls.length, 0);
  assert.equal(existsSync(join(root, 'tmp/handoff/slice-cart/stage/read-1.json')), false);
});

test('a reading that goes on is sent once the first is in, with what that one left', async (t) => {
  const { call, text } = project(t, {
    bundles: 1,
    turnOf: ({ text: brief }) => (brief.startsWith('CONTINUE') ? 'DONE\n\nNot reached: none' : 'DONE\n\n3. BUG (low) · `src/a.ts:1` · x · quick · clear\n\nNot reached:\n- N1 · reading · whether it frees the lock · rests: 3 · files: `src/b.ts`'),
  });
  const { exitCode } = await call('run', { jobs: [{ continue: 'read-1', after: ['read-1'] }, READS[0]] });

  assert.equal(exitCode, 0);
  assert.match(text('tmp/handoff/slice-cart/read-1-more-brief.md'), /^CONTINUE cart\n[\s\S]*- N1 · whether it frees the lock · rests: 3 · files: `src\/b\.ts`\n[\s\S]*numbered on from 4;/);
});

test('the real delegate.mjs over a terminal in memory: its words, its files and its list are the ones read here', async (t) => {
  const { root, call, text, record } = project(t);
  mkdirSync(join(root, 'tmp/delegate'), { recursive: true });
  const sessions = [];
  const line = (session, entry) => appendFileSync(join(root, `${session}.jsonl`), `${JSON.stringify({ uuid: `u${Math.random()}`, ...entry })}\n`);
  const engine = {
    name: 'fake',
    look: () => 'x',
    open: async ({ command }) => {
      const session = command[command.indexOf('--session-id') + 1];
      sessions.push(session);
      writeFileSync(join(root, `tmp/delegate/${session}.state.json`), JSON.stringify({ state: 'idle', transcript: join(root, `${session}.jsonl`) }));
      return `w1:p${sessions.length}`;
    },
    ready: async () => 'ready',
    status: async () => 'idle',
    screen: async () => 'Code Mode (experimental) is on',
    prompt: async ({ session }, prompt) => {
      line(session, { type: 'user', origin: {}, message: { content: prompt } });
      const said = prompt.startsWith('CONTINUE') || prompt.includes('(turn ') ? 'DONE\n\nNot reached: none' : 'Here it is.\n\nDONE · cart\n\nNot reached: none';
      line(session, { type: 'assistant', message: { id: `m${Math.random()}`, content: [{ type: 'text', text: said }], usage: { input_tokens: 42_000 } } });
    },
    close: async () => {},
  };
  const delegate = async (args) => {
    const out = [];
    const times = { start: 100, poll: 5, grace: 50, screen: 50, banner: 50 };
    const code = await delegateRun(args, { root, config: {}, engine: () => engine, claude: 'claude', claudeDir: join(root, 'claude'), out: (each) => out.push(each), times });
    return { code, out: out.join('\n') };
  };
  const deps = { delegate: (args) => delegate(args.map((word) => (word.startsWith('tmp/') ? join(root, word) : word))), pane: paneDeps(root).pane };
  const first = await call('run', { jobs: [READS[0]], ...deps });
  assert.deepEqual([first.exitCode, first.printed.at(-2)], [0, 'read-1 · w1:p1 · tmp/handoff/slice-cart/read-1.md · DONE · cart · context=42k']);
  assert.equal(record('read-1').transcript, join(root, `${sessions[0]}.jsonl`));

  // A turn sent by a call that was killed: found in the transcript, taken, not sent again.
  const die = async (args) => {
    const reply = await deps.delegate(args);
    if (args[0] === 'send') throw new Error('killed');
    return reply;
  };
  await call('run', { jobs: [{ task: 'more', message: 'go on', pane: 'read-1' }], ...deps, delegate: die });
  assert.equal((await call('collect', deps)).exitCode, 0);
  assert.match(text('tmp/handoff/slice-cart/more.md'), /^DONE\n/);
  assert.equal(readFileSync(join(root, `${sessions[0]}.jsonl`), 'utf8').match(/\(turn slice-cart\.more\)/g).length, 1);
  assert.match((await delegate(['list'])).out, /^pane=w1:p1 role=slice-reviewer task=slice-cart\.read-1 state=/);
});

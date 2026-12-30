import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { processes } from '../scripts/lib/claims.mjs';
import { acquire, laneOrder, lanesOf, polls, release, request, skipsCache, status } from '../scripts/lib/queue.mjs';
import { PLUGIN, scratch } from './helpers.mjs';

const project = (modules = { queue: true }) => {
  const root = realpathSync(scratch());
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  mkdirSync(join(root, 'e2e'));
  writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify({ modules }));
  writeFileSync(join(root, '.claude/hecpack/stack.md'), '## Validation\n\n- all: `make check`\n\n## E2E\n\n- `node suites/go.mjs`, web (from x).\n- What must be up: `npm run dev`.\n');
  writeFileSync(join(root, 'e2e/run.mjs'), '');
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ scripts: { dev: 'vite', test: 'vitest run', verify: 'tsc --noEmit && vitest run', bundle: 'vite build', 'test:e2e': 'playwright test', seed: 'node seed.mjs' } }),
  );
  return root;
};

const hook = (root, input, session = 's1') =>
  execFileSync('node', [join(PLUGIN, 'scripts/hooks/queue.mjs')], {
    input: JSON.stringify({ session_id: session, cwd: root, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', ...input }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  }).toString();

const ask = (id, lanes, more = {}) => ({ id, session: id, agent: '', lanes, label: id, needle: '', limit: 1000, ...more });
const heldIn = (root, lane) => status(root).find((item) => item.lane === lane).held.map((item) => item.id);

test('a line needs the lanes of what it runs in the project', () => {
  const root = project();
  const lanes = (line) => lanesOf(root, line, root).join();
  for (const line of ['npm test', 'npm run verify', 'npx tsc --noEmit -p src', 'cd src && npx eslint .', 'npx vitest related a.ts --run', 'make check', 'make check FAST=1', 'node "/p/scripts/validate.mjs" --files a.ts', 'cargo test'])
    assert.equal(lanes(line), 'checks', line);
  for (const line of ['npm run test:e2e', 'npx playwright test', 'node e2e/run.mjs --level 1', 'node suites/go.mjs']) assert.equal(lanes(line), 'e2e', line);
  for (const line of ['npm run bundle', 'npx next build', 'xcodebuild -scheme App']) assert.equal(lanes(line), 'build', line);
  assert.equal(lanes('npx vite build && npx playwright test; npm test'), 'checks,e2e,build', 'in the order of the lanes');
  for (const line of ['npm run dev', 'npm run seed', 'git status', 'rg "npm test" src', 'npx tsc --version', 'npx vitest --watch', 'npx prettier --check .', 'cd /elsewhere && npm test', 'npm --prefix /elsewhere test', 'node /p/scripts/validate.mjs --plan --changed'])
    assert.equal(lanes(line), '', line);
});

test('the config adds lanes and takes commands out', () => {
  const root = project();
  const modules = { queue: true, queueLanes: [{ pattern: 'seed\\.mjs', lane: 'db' }, { pattern: '^npm test$', lane: 'none' }] };
  assert.deepEqual(laneOrder(modules), ['checks', 'e2e', 'build', 'db']);
  assert.deepEqual(lanesOf(root, 'npm run seed && npx tsc', root, modules), ['checks', 'db']);
  assert.deepEqual(lanesOf(root, 'npm test', root, modules), []);
});

test('a poll is a loop that sleeps and looks again at a job, or runs a heavy command again', () => {
  const root = project();
  for (const [poll, passes] of [
    ['until grep -q done /tmp/c/tasks/b1.output; do sleep 5; done', 'sleep 5; tail -4 /tmp/c/tasks/b1.output'],
    ['O=/tmp/c/tasks/b1.output; for i in 1 2; do grep -q ok $O && break; sleep 8; done', 'O=/tmp/c/tasks/b1.output; sleep 1; tail $O'],
    ['while kill -0 42; do sleep 1; done', 'until curl -sf localhost:3000; do sleep 1; done'],
    ['until [ -z "$(pgrep -f vitest)" ]; do sleep 5; done', 'echo "left: $(pgrep -f vitest)"; sleep 5'],
    ["bash -c 'while pgrep -f x; do sleep 2; done'", "ssh host 'while pgrep -f x; do sleep 2; done'"],
    ['while node "/p/scripts/queue.mjs" status | grep -q pid; do sleep 9; done', 'node "/p/scripts/queue.mjs" status'],
    ['for i in 1 2; do npm test; sleep 60; done', 'for p in a b; do npx vitest run $p; done'],
    ['while ps -p 42; do sleep 2; done', 'until [ -s out.log ]; do sleep 2; done'],
  ]) {
    assert.ok(polls(root, poll, root), poll);
    assert.ok(!polls(root, passes, root), passes);
  }
  assert.ok(skipsCache('npx nx run-many -t test --skip-nx-cache', root));
  assert.ok(skipsCache('turbo run test --force', root));
  for (const line of ['npx nx run-many -t test --skip-nx-cache # why: a flaky cache', 'npx nx run-many -t test', 'echo --skip-nx-cache', 'git push --force']) assert.ok(!skipsCache(line, root), line);
});

test('a lane goes to one call at a time, in the order they came; other lanes run beside it', () => {
  const root = project();
  const now = Date.now();
  const go = (item) => request(root, item, { table: null, now }).status;
  assert.equal(go(ask('a', ['checks'])), 'granted');
  assert.equal(go(ask('b', ['checks', 'e2e'])), 'waiting');
  assert.equal(go(ask('c', ['build'])), 'granted');
  assert.equal(go(ask('d', ['e2e'])), 'waiting', 'b came first');
  release(root, 'a');
  assert.equal(go(ask('d', ['e2e'])), 'waiting');
  assert.equal(go(ask('b', ['checks', 'e2e'])), 'granted');
  release(root, 'b');
  assert.equal(go(ask('d', ['e2e'])), 'granted');
  assert.equal(request(root, ask('e', ['e2e']), { table: null, now: now + 10 * 60 * 1000 }).status, 'granted', 'without ps a lease ends by its time');
});

test('a turn is refused a lane before the one its running command holds', () => {
  const root = project();
  const now = Date.now();
  const go = (item) => request(root, item, { table: null, now }).status;
  go(ask('a', ['e2e'], { session: 's1' }));
  assert.equal(go(ask('b', ['checks'], { session: 's1' })), 'refused');
  assert.equal(go(ask('c', ['build'], { session: 's1' })), 'granted');
  assert.equal(go(ask('d', ['checks'], { session: 's1', agent: 'x' })), 'granted', 'a subagent is a turn of its own');
});

test('a lease lives by the process of its command', async (t) => {
  if (!processes()) return t.skip('ps does not answer here');
  const root = project();
  const command = "sleep 30; echo 'queue mark'";
  const wait = { waitMs: 0 };
  assert.equal((await acquire(root, { id: 'a', session: 's1', lanes: ['checks'], command }, wait)).status, 'granted');
  const child = spawn('/bin/sh', ['-c', command], { stdio: 'ignore', detached: true });
  const later = Date.now() + 5 * 60 * 1000;
  try {
    const blocked = await acquire(root, { id: 'b', session: 's2', lanes: ['checks'], command: 'x' }, wait);
    assert.equal(blocked.status, 'waiting');
    assert.equal(blocked.by[0].run.pid, child.pid);
    // A call whose wait ran out keeps its place for a minute, for the same command of the same turn.
    assert.deepEqual(status(root)[0].waiting.map((item) => item.id), ['b']);
    assert.equal(request(root, ask('c', ['checks'], { session: 's3' }), {}).by.length, 2);
    await acquire(root, { id: 'b2', session: 's2', lanes: ['checks'], command: 'x' }, wait);
    assert.deepEqual(status(root)[0].waiting.map((item) => item.id), ['b2', 'c']);
    assert.deepEqual(status(root, undefined, Date.now() + 2 * 60 * 1000)[0].waiting.map((item) => item.id), ['c']);
    request(root, ask('c', ['e2e'], { session: 's3' }), {});
    release(root, 'a', { background: true });
    assert.equal(request(root, ask('b', ['checks']), { now: later }).status, 'waiting', 'moved to the background, still running');
  } finally {
    process.kill(-child.pid, 'SIGKILL');
    await once(child, 'exit');
  }
  assert.equal(request(root, ask('b', ['checks']), {}).status, 'granted');
  assert.deepEqual(heldIn(root, 'checks'), ['b']);
  assert.equal(request(root, ask('c', ['checks']), { now: later }).status, 'granted', 'a call that never started (denied) lets go');
  release(root, 'c', { background: true });
  assert.deepEqual(heldIn(root, 'checks'), [], 'a background call already over');
});

test('the hook takes the lease and frees it, and never touches the input', () => {
  const root = project();
  const call = { tool_input: { command: 'npm test' } };
  assert.equal(hook(root, { tool_input: { command: 'ls' } }), '');
  assert.ok(!existsSync(join(root, 'tmp')), 'a light command writes nothing');
  assert.equal(hook(root, call), '');
  assert.deepEqual(heldIn(root, 'checks'), ['t1']);
  const cli = (...args) => spawnSync('node', [join(PLUGIN, 'scripts/queue.mjs'), ...args], { cwd: root, encoding: 'utf8' });
  assert.match(cli('status').stdout, /^checks: `npm test` of session s1, 0 min\ne2e: free\nbuild: free\n$/);
  assert.equal(cli('stop').status, 2);
  const refused = (command) => JSON.parse(hook(root, { tool_use_id: 't2', tool_input: { command } })).hookSpecificOutput;
  assert.match(refused('while kill -0 42; do sleep 1; done').permissionDecisionReason, /polls/);
  assert.match(refused('npx nx run-many -t test --skip-nx-cache').permissionDecisionReason, /# why: <reason>/);
  hook(root, { ...call, hook_event_name: 'PostToolUseFailure' });
  assert.deepEqual(heldIn(root, 'checks'), []);

  writeFileSync(join(root, '.claude/hecpack/config.json'), '{}');
  hook(root, call);
  assert.deepEqual(heldIn(root, 'checks'), [], 'off without the module');
  assert.equal(cli('status').status, 2);
  assert.equal(hook(scratch(), call), '', 'no config');
  writeFileSync(join(root, '.claude/hecpack/config.json'), '{');
  assert.match(JSON.parse(hook(root, call)).systemMessage, /^hecpack queue hook failed .*runs outside the queue/);
});

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claim, heldByOthers, listClaims, meets, processes, release, toClaim } from '../scripts/lib/claims.mjs';
import { PLUGIN, scratch } from './helpers.mjs';

const project = (modules = { claims: true }) => {
  const root = realpathSync(scratch());
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  mkdirSync(join(root, 'src/cart'), { recursive: true });
  writeFileSync(join(root, 'src/cart/[id].tsx'), '');
  writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify({ modules }));
  return root;
};

const cli = (root, session, ...args) => {
  const { status, stdout, stderr } = spawnSync('node', [join(PLUGIN, 'scripts/claims.mjs'), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_SESSION_ID: session } });
  return { status, text: stdout + stderr };
};

const hook = (root, session, input) => {
  const out = execFileSync('node', [join(PLUGIN, 'scripts/hooks/claims.mjs')], {
    input: JSON.stringify({ session_id: session, cwd: root, hook_event_name: 'PreToolUse', tool_name: 'Edit', ...input }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  }).toString();
  return out ? JSON.parse(out).hookSpecificOutput : undefined;
};
const edits = (root, session, path) => hook(root, session, { tool_input: { file_path: join(root, path) } });

test('two claims meet when some path is in both', () => {
  const at = (path) => ({ path, glob: /[*?{]/.test(path), folder: !/\.[^/]*$/.test(path) });
  const both = (a, b) => {
    assert.equal(meets(at(a), at(b)), meets(at(b), at(a)), `${a} and ${b} both ways`);
    return meets(at(a), at(b));
  };
  for (const [a, b] of [
    ['src', 'src/a.ts'], ['', 'src/a.ts'], ['src/*.ts', 'src/a.ts'], ['src/**/*.ts', 'src/a.ts'], ['src/**/*.ts', 'src/x/y/a.ts'], ['src/**', 'src/x/a.css'],
    ['src/**/*.ts', 'src/cart'], ['src/**/*.test.ts', 'src/cart/**'], ['src/{cart,home}/**', 'src/home/a.ts'], ['src/a?.ts', 'src/*1.ts'], ['src/features/*', 'src/features/cart/a.ts'],
  ]) assert.ok(both(a, b), `${a} and ${b}`);
  for (const [a, b] of [
    ['src/a.ts', 'src/a.tsx'], ['src', 'src2/a.ts'], ['src/*.ts', 'src/x/a.ts'], ['src/*.ts', 'src/*.css'], ['src/{cart,home}/**', 'src/menu/a.ts'], ['src/**/*.ts', 'lib/**'], ['src/a?.ts', 'src/a.ts'], ['src/**/*.css', 'src/x/a.ts'], ['src/**/*.css', 'src/**/*.ts'],
  ]) assert.ok(!both(a, b), `${a} and ${b}`);
});

test('an existing path with brackets is taken as it is, and nothing outside the project is claimed', () => {
  const root = project();
  assert.deepEqual(toClaim(root, join(root, 'src'), 'cart/[id].tsx'), { path: 'src/cart/[id].tsx', glob: false, folder: false });
  assert.deepEqual(toClaim(root, root, 'src/**/*.ts'), { path: 'src/**/*.ts', glob: true, folder: false });
  assert.throws(() => toClaim(root, root, '../other'), /outside/);
});

test('a claim refuses the other sessions, edits and claims, until its release', () => {
  const root = project();
  assert.equal(edits(root, 's2', 'src/cart/a.ts'), undefined, 'unclaimed');
  assert.ok(!existsSync(join(root, 'tmp')), 'an edit without claims writes nothing');
  assert.deepEqual(cli(root, 's1', 'claim', 'src/cart', 'src/**/*.css', '--note', 'cart rework'), { status: 0, text: 'claimed src/cart, src/**/*.css\n' });
  assert.equal(readFileSync(join(root, 'tmp/hecpack/.gitignore'), 'utf8'), '*\n');

  const denied = edits(root, 's2', 'src/cart/a.ts');
  assert.equal(denied.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /src\/cart: «cart rework», session s1/);
  assert.match(edits(root, 's2', 'src/home/x.css').permissionDecisionReason, /cart rework/);
  assert.equal(edits(root, 's2', 'src/home/x.ts'), undefined);
  assert.equal(edits(root, 's1', 'src/cart/a.ts'), undefined, 'the session itself and its subagents');

  const refused = cli(root, 's2', 'claim', 'src/home', 'src/cart/a.ts', '--note', 'mine');
  assert.equal(refused.status, 1);
  assert.match(refused.text, /held: src\/cart: .*nothing was claimed/s);
  assert.doesNotMatch(cli(root, 's2', 'list').text, /mine/, 'all or none');

  assert.match(cli(root, 's1', 'release', 'src/cart').text, /released src\/cart\nstill claimed: src\/\*\*\/\*\.css/);
  assert.equal(edits(root, 's2', 'src/cart/a.ts'), undefined);
  assert.equal(cli(root, 's1', 'release', 'src/cart').status, 1);
  assert.equal(cli(root, 's1', 'release', '--all').status, 0);
  assert.equal(cli(root, 's1', 'list').text, 'no claims\n');
});

test('a claim can wait for the holder to release it', async () => {
  const root = project();
  cli(root, 's1', 'claim', 'src', '--note', 'first');
  assert.equal(cli(root, 's2', 'claim', 'src', '--note', 'x', '--wait', 'soon').status, 2);
  assert.match(cli(root, 's2', 'claim', 'src', '--note', 'x', '--wait', '0.001').text, /held: src: .*first/, 'the time ran out');
  const child = spawn('node', [join(PLUGIN, 'scripts/claims.mjs'), 'claim', 'src', '--note', 'second', '--wait', '1'], { cwd: root, env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's2' } });
  let text = '';
  child.stdout.on('data', (chunk) => (text += chunk));
  setTimeout(() => cli(root, 's1', 'release', '--all'), 500);
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  assert.match(text, /^claimed src after its holder released it: read these files again/);
  assert.deepEqual(listClaims(root).map((item) => item.session), ['s2']);
});

test('the claims of a session that ended block nobody', (t) => {
  const root = project();
  const wanted = [toClaim(root, root, 'src')];
  const path = [{ path: 'src/a.ts', glob: false, folder: false }];
  assert.deepEqual(claim(root, { session: 's1', wanted, note: 'x' }), []);
  hook(root, 's1', { hook_event_name: 'SessionEnd', reason: 'clear' });
  assert.deepEqual(listClaims(root), [], 'released by the hook');

  claim(root, { session: 's1', wanted, note: 'x', now: Date.now() - 2 * 60 * 60 * 1000 });
  assert.deepEqual(heldByOthers(root, 's2', path), [], 'no process known, not seen for long');

  const table = processes();
  if (!table) return t.skip('ps does not answer here');
  const { pid, start } = table.get(process.pid);
  claim(root, { session: 's1', wanted, note: 'x', owner: { pid, start }, now: Date.now() - 2 * 60 * 60 * 1000 });
  assert.equal(heldByOthers(root, 's2', path).length, 1, 'idle for long, its process alive');
  claim(root, { session: 's1', wanted, note: 'x', owner: { pid, start: start - 60000 } });
  assert.deepEqual(heldByOthers(root, 's2', path), [], 'the pid is another process now');
  assert.deepEqual(claim(root, { session: 's2', wanted, note: 'y' }), []);
  assert.deepEqual(release(root, { session: 's1' }), { freed: [], left: [] });
});

test('off without the module: the hook is silent, the script says so', () => {
  const root = project();
  claim(root, { session: 's1', wanted: [toClaim(root, root, 'src')], note: 'x' });
  writeFileSync(join(root, '.claude/hecpack/config.json'), JSON.stringify({ level: 'standard' }));
  assert.equal(edits(root, 's2', 'src/a.ts'), undefined);
  assert.equal(edits(scratch(), 's2', 'src/a.ts'), undefined, 'no config');
  const off = cli(root, 's2', 'list');
  assert.equal(off.status, 2);
  assert.match(off.text, /claims are off/);
});

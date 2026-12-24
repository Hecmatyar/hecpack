import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { recentNotes } from '../scripts/hooks/handoff.mjs';
import { PLUGIN, scratch } from './helpers.mjs';

const DAY = 86400000;
const BACKLOG = 'notes/backlog/';

// files: path → text, or [text, age in days]; a set-up project with its backlog elsewhere than the default.
const project = (files) => {
  const root = scratch();
  const all = { '.claude/hecpack/config.json': JSON.stringify({ paths: { backlog: BACKLOG } }), ...files };
  for (const [path, value] of Object.entries(all)) {
    const [text, days = 0] = [value].flat();
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    const time = new Date(Date.now() - days * DAY);
    utimesSync(join(root, path), time, time);
  }
  return root;
};
const list = (root, dir = 'tmp/handoff') => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((name) => name.endsWith('.md')).sort() : []);
const cli = (root, ...args) => {
  const { status, stdout, stderr } = spawnSync('node', [join(PLUGIN, 'scripts/handoff.mjs'), ...args, '--project', root], { encoding: 'utf8' });
  return { status, out: stdout + stderr };
};

test('archive moves the files of the task and names the ones that only begin like it', () => {
  const files = ['sync.md', 'sync-plan.md', 'sync-brief.md', 'sync.report.md', 'sync-report-2.md', 'sync-engine.md', 'other.md'];
  const root = project({
    ...Object.fromEntries(files.map((name) => [`tmp/handoff/${name}`, ['# note\n', 30]])),
    'tmp/handoff/archive/sync.md': 'an earlier one\n',
    [`${BACKLOG}plans.md`]: '- sync: tmp/handoff/sync-plan.md\n',
  });
  const dry = cli(root, 'archive', 'sync', '--dry-run');
  assert.match(dry.out, /would archive tmp\/handoff\/sync-plan\.md/);
  assert.equal(list(root).length, files.length, 'a dry run moves nothing');

  const { status, out } = cli(root, 'archive', 'tmp/handoff/sync.md');
  assert.equal(status, 0);
  assert.deepEqual(list(root), ['other.md', 'sync-engine.md']);
  assert.deepEqual(list(root, 'tmp/handoff/archive'), ['sync-2.md', 'sync-brief.md', 'sync-plan.md', 'sync-report-2.md', 'sync.md', 'sync.report.md']);
  assert.equal(readFileSync(join(root, 'tmp/handoff/archive/sync.md'), 'utf8'), 'an earlier one\n', 'nothing is replaced');
  assert.ok(Date.now() - statSync(join(root, 'tmp/handoff/archive/sync-2.md')).mtimeMs < DAY, 'its time in the archive starts now');
  assert.match(out, /still named in notes\/backlog\/plans\.md/);
  assert.match(out, /left.*: sync-engine\.md/);

  assert.equal(cli(root, 'archive', 'nope').status, 1);
  assert.equal(cli(root, 'archive').status, 2);
  assert.equal(cli(root, 'sweep', 'sync').status, 2);
});

test('sweep archives the stale notes nothing in use names and empties the old archive', () => {
  const root = project({
    'tmp/handoff/fresh.md': 'goes on from tmp/handoff/named-by-fresh.md.\n',
    'tmp/handoff/named-by-fresh.md': ['see chained.md\n', 10],
    'tmp/handoff/chained.md': ['# note\n', 10],
    'tmp/handoff/planned.md': ['# note\n', 10],
    'tmp/handoff/planned.report.md': ['Status: done\n', 10],
    'tmp/handoff/ruled.md': ['# note\n', 10],
    'tmp/handoff/one.md': ['see two.md\n', 10],
    'tmp/handoff/two.md': ['see one.md\n', 10],
    'tmp/handoff/note.md': ['# note\n', 10],
    'tmp/handoff/slice-cart-bundle.md': ['# cart\n', 10],
    'tmp/handoff/data.json': ['{}', 10],
    'tmp/handoff/archive/old.md': ['# note\n', 15],
    'tmp/handoff/archive/recent.md': ['# note\n', 13],
    [`${BACKLOG}plans.md`]: '- plan: tmp/handoff/planned.md; my-note.md\n',
    'packages/ui/CLAUDE.md': 'Read tmp/handoff/ruled.md first.\n',
  });
  const before = list(root);
  assert.match(cli(root, 'sweep', '--dry-run').out, /would delete tmp\/handoff\/archive\/old\.md/);
  assert.deepEqual(list(root), before);
  assert.deepEqual(list(root, 'tmp/handoff/archive'), ['old.md', 'recent.md']);

  const { out } = cli(root, 'sweep');
  assert.deepEqual(list(root), ['chained.md', 'fresh.md', 'named-by-fresh.md', 'planned.md', 'planned.report.md', 'ruled.md']);
  assert.deepEqual(list(root, 'tmp/handoff/archive'), ['note.md', 'one.md', 'recent.md', 'slice-cart-bundle.md', 'two.md']);
  assert.ok(existsSync(join(root, 'tmp/handoff/data.json')), 'only notes move');
  assert.match(out, /kept tmp\/handoff\/ruled\.md: named in packages\/ui\/CLAUDE\.md/);
  assert.match(cli(scratch(), 'sweep').out, /nothing to sweep/);
});

test('a config that cannot be read stops the sweep', () => {
  const root = project({ '.claude/hecpack/config.json': '{', 'tmp/handoff/note.md': ['# note\n', 10] });
  assert.equal(cli(root, 'sweep').status, 1);
  assert.deepEqual(list(root), ['note.md']);
});

test('the list of recent notes skips the archive and the review bundles', () => {
  const root = project({ 'tmp/handoff/task.md': '# t\n', 'tmp/handoff/slice-cart-bundle.md': '# c\n', 'tmp/handoff/archive/done.md': '# d\n' });
  assert.deepEqual(recentNotes(root), ['tmp/handoff/task.md']);
  assert.deepEqual(recentNotes(scratch()), []);
});

test('the hook sweeps at a session start and says nothing', async () => {
  const start = (root) =>
    execFileSync('node', [join(PLUGIN, 'scripts/hooks/handoff.mjs')], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 's1', cwd: root }), env: { ...process.env, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_DATA: join(root, 'data') },
    }).toString();
  const root = project({ 'tmp/handoff/note.md': ['# note\n', 10] });
  assert.equal(start(root), '');
  for (let i = 0; i < 100 && list(root).length; i += 1) await sleep(50);
  assert.deepEqual(list(root, 'tmp/handoff/archive'), ['note.md']);
  assert.ok(!existsSync(join(root, 'data/sessions')), 'a start is not counted as a compaction');

  const foreign = scratch();
  mkdirSync(join(foreign, 'tmp/handoff'), { recursive: true });
  assert.equal(start(foreign), '');
});

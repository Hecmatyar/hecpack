import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { droppedDocs, findDocs, MAX_DOCS, topicsOf } from '../scripts/lib/docs.mjs';
import { preview, summary } from '../scripts/preview.mjs';
import { scan } from '../scripts/scan.mjs';
import { claudeHome, scratch } from './helpers.mjs';

const write = (root, path, text) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
};

test('instruction files, rule folders, recipes, then agents and skills are found once each, in that order', () => {
  const root = scratch();
  write(root, 'CLAUDE.md', '# Rules\n\nReply in English. Run `npm test` before a commit.\n\n## Git\n\nNever push.\n');
  write(root, 'AGENTS.md', '# Agents\n');
  write(root, '.cursorrules', 'Use tabs.');
  write(root, '.claude/rules/naming.md', '# Naming\n\nkebab-case folders.\n');
  write(root, '.claude/agents/reviewer.md', '---\nname: reviewer\n---\nReview.');
  write(root, '.claude/skills/deploy/SKILL.md', '---\nname: deploy\n---\nDeploy.');
  write(root, 'docs/CONTRIBUTING.md', '# Contributing\n\nOpen a pull request.\n');
  write(root, 'docs/changelog.md', '# Changelog\n');
  write(root, 'apps/web/AGENTS.md', '# Web agents\n');
  write(root, 'node_modules/x/CLAUDE.md', 'nope');
  const docs = findDocs(root, ['apps/web']);
  assert.deepEqual(docs.map((doc) => doc.path), [
    'CLAUDE.md', 'AGENTS.md', '.cursorrules', 'apps/web/AGENTS.md', '.claude/rules/naming.md',
    'docs/CONTRIBUTING.md', '.claude/agents/reviewer.md', '.claude/skills/deploy/SKILL.md',
  ]);
  const claude = docs[0];
  assert.equal(claude.kind, 'instructions');
  assert.deepEqual(claude.headings, ['Rules', 'Git']);
  assert.ok(claude.topics.includes('language') && claude.topics.includes('git') && claude.topics.includes('validation'));
  assert.equal(docs.find((doc) => doc.path === '.claude/rules/naming.md').kind, 'rules');
  assert.equal(docs.find((doc) => doc.path === 'docs/CONTRIBUTING.md').kind, 'doc');
});

test('topics are found in Russian too', () => {
  assert.deepEqual(topicsOf('Отвечай на русском. Коммит делает пользователь.'), ['language', 'git']);
});

test('a project without documents gives an empty list', () => {
  assert.deepEqual(findDocs(scratch()), []);
  assert.deepEqual(droppedDocs(scratch()), { count: 0, kinds: {}, folders: {} });
});

test('past the limit the specs and dated files go first, and the rest is counted for the scan and the preview', () => {
  const root = scratch();
  write(root, 'package.json', '{"name":"large"}');
  write(root, 'CLAUDE.md', '# Rules\n');
  write(root, '.claude/rules/naming.md', '# Naming\n');
  for (let i = 10; i < 80; i += 1) write(root, `.claude/docs/design-proposals/screen-${i}.md`, '# Screen\n');
  for (let i = 10; i < 40; i += 1) write(root, `.claude/docs/code/patterns/pattern-${i}.md`, '# Pattern\n');
  write(root, '.claude/docs/code/patterns/release-notes.md', '# A recipe about notes\n');
  write(root, '.claude/docs/session.md', '# Session\n');
  write(root, '.claude/docs/2026-01-15-session.md', '# One day\n');
  write(root, '.claude/docs/archive/old-rules.md', '# Old\n');
  const paths = findDocs(root).map((doc) => doc.path);
  assert.equal(paths.length, MAX_DOCS);
  assert.deepEqual(paths.slice(0, 2), ['CLAUDE.md', '.claude/rules/naming.md']);
  assert.ok(paths.slice(2, 33).every((path) => path.startsWith('.claude/docs/code/patterns/')), 'every recipe is in');
  assert.equal(paths[33], '.claude/docs/session.md');
  assert.equal(paths[34], '.claude/docs/2026-01-15-session.md', 'then the records, shallow first');
  assert.ok(!paths.some((path) => path.includes('archive')));
  const dropped = { count: 45, kinds: { 'specs, plans and notes': 45 }, folders: { '.claude/docs/design-proposals': 45 } };
  assert.deepEqual(droppedDocs(root), dropped);
  const args = { project: root, claudeHome: claudeHome() };
  assert.deepEqual(scan(args).docsDropped, dropped);
  assert.match(summary(preview({ ...args, out: scratch(), level: 'lite' })), /45 more rule documents were not read \(specs, plans and notes 45\), in: \.claude\/docs\/design-proposals 45\./);
});

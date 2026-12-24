import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { parseArgs, preview, summary } from '../scripts/preview.mjs';
import { claudeHome, FIXTURES, scratch } from './helpers.mjs';

const snapshot = (dir) => {
  const out = {};
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(dir, path)] = readFileSync(path, 'utf8');
    }
  };
  walk(dir);
  return out;
};

test('arguments', () => {
  assert.deepEqual(parseArgs(['deep', '--techs', 'expo,nx', '--lang=ru']), { level: 'deep', lang: 'ru', try: false, open: false, techs: ['expo', 'nx'], without: [] });
  assert.deepEqual(parseArgs(['--without', 'designer']).without, ['hecpack:designer']);
  assert.throws(() => parseArgs(['--without', 'reviewer']), /only hecpack:designer/);
  assert.throws(() => parseArgs(['--level', 'max']));
});

test('preview never touches the project and writes the page, report and diffs', () => {
  const project = join(FIXTURES, 'nx-expo');
  const before = snapshot(project);
  const out = scratch();
  const report = preview({ project, out, level: 'standard', lang: 'ru', claudeHome: claudeHome() });
  assert.deepEqual(snapshot(project), before);
  assert.ok(Array.isArray(report.audit.conflicts) && Array.isArray(report.audit.plugins), 'the report carries the audit');
  const html = readFileSync(report.paths.page, 'utf8');
  assert.ok(html.includes('"lang":"ru"') && !html.includes('/*__REPORT__*/'));
  assert.doesNotMatch(html.split('const REPORT = ')[1].split('\n')[0], /<\//, 'the inline report cannot close the script');
  const claude = report.levels.standard.files.find((file) => file.path === '.claude/CLAUDE.md');
  assert.match(claude.diff, /^\+## hecpack$/m);
  assert.equal(claude.removed, 0);
  assert.equal(report.levels.lite.files.length, 4);
  assert.ok(report.levels.lite.files.every((file) => file.path !== '.claude/settings.json'), 'hecpack never plans settings');
  assert.ok(report.docs.some((doc) => doc.path === '.claude/CLAUDE.md'));
  assert.equal(report.recommended.level, 'deep');
  assert.ok(existsSync(join(report.paths.out, 'deep/files/.claude/hecpack/context-map.json')));
});

test('the report lists only the sources that are there', () => {
  const report = preview({ ...parseArgs([]), project: join(FIXTURES, 'ts-vite'), out: scratch(), claudeHome: claudeHome() });
  const sources = report.techs.flatMap((tech) => tech.sources);
  assert.ok(sources.every((source) => source.status !== 'planned' && source.written !== false && source.enabled !== false), JSON.stringify(sources));
  assert.doesNotMatch(summary(report), /local-skill|Optional modules/);
});

test('an unknown tech in --techs is an error', () => {
  assert.throws(() => preview({ project: join(FIXTURES, 'ts-vite'), out: scratch(), level: 'lite', techs: ['cobol'], claudeHome: claudeHome() }), /cobol/);
});

test('--try writes the level into a clone, not into the project', () => {
  const project = scratch();
  cpSync(join(FIXTURES, 'ts-vite'), project, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', project, ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const report = preview({ project, out: scratch(), level: 'lite', try: true, claudeHome: claudeHome() });
  assert.ok(existsSync(join(report.paths.sandbox, '.claude/hecpack/config.json')));
  assert.ok(!existsSync(join(project, '.claude')));
});

test('--live plans release.md; the page counts the rule documents that were not read', () => {
  const report = preview({ project: join(FIXTURES, 'ts-vite'), out: scratch(), level: 'standard', live: 'clients', claudeHome: claudeHome() });
  assert.ok(report.levels.standard.files.some((file) => file.path === '.claude/hecpack/release.md'));
  assert.match(summary(report), /^Live: clients\.$/m);
  assert.match(summary(report), /A new config\.json asks before what starts the e2e suite/);
  const html = readFileSync(report.paths.page, 'utf8');
  assert.ok(html.includes('REPORT.docsDropped') && html.includes('more rule documents were not read'));
  assert.throws(() => parseArgs(['--live', 'maybe']), /--live must be one of/);
});

test('a project without a UI is not told of an e2e suggestion or of guards it lacks', () => {
  const project = scratch();
  writeFileSync(join(project, 'package.json'), '{"dependencies":{"express":"5.0.0"}}');
  const text = summary(preview({ ...parseArgs(['--out', scratch()]), project, claudeHome: claudeHome() }));
  assert.match(text, /E2E: no suite found\.\n/);
  assert.match(text, /A new config\.json has no guards of the project's own/);
});

import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { init, parseArgs } from '../scripts/init.mjs';
import { run as patterns } from '../scripts/patterns.mjs';
import { scan } from '../scripts/scan.mjs';
import { recommendLevel } from '../scripts/lib/plan.mjs';
import { detect } from '../scripts/lib/detect.mjs';
import { catalog, claudeHome, FIXTURES, scratch } from './helpers.mjs';

const copy = (fixture) => {
  const project = scratch();
  cpSync(join(FIXTURES, fixture), project, { recursive: true });
  return project;
};

test('arguments', () => {
  const args = parseArgs(['--level', 'lite', '--techs', 'react, vite', '--rules=docs/a.md', '--modules', 'format-hooks', '--write']);
  assert.equal(args.level, 'lite');
  assert.deepEqual(args.techs, ['react', 'vite']);
  assert.deepEqual(args.rules, ['docs/a.md']);
  assert.deepEqual(args.modules, ['format-hooks']);
  assert.equal(args.write, true);
  assert.deepEqual(args.without, []);
  assert.deepEqual(parseArgs(['--without', 'designer,e2e-runner']).without, ['hecpack:designer', 'hecpack:e2e-runner']);
  assert.equal(args.fable, false);
  assert.equal(parseArgs(['--fable']).fable, true);
  assert.throws(() => parseArgs(['--level', 'huge']));
});

test('the level is recommended from the stack', () => {
  assert.equal(recommendLevel(detect(join(FIXTURES, 'nx-expo'), catalog())).level, 'deep');
  assert.equal(recommendLevel(detect(join(FIXTURES, 'ts-vite'), catalog())).level, 'standard');
  assert.equal(recommendLevel({ techs: [{ id: 'python' }], workspaces: [] }).level, 'lite');
});

test('without --write nothing changes and every file has its diff', () => {
  const project = copy('ts-vite');
  const result = init({ project, claudeHome: claudeHome(), rules: [], modules: [], date: '2026-11-03' });
  assert.equal(result.level, 'standard');
  assert.ok(!existsSync(join(project, '.claude')));
  assert.ok(result.files.every((file) => file.result === 'create' && file.diff.startsWith('--- a/')));
});

test('--write creates the files; a second run keeps an edited generated file and leaves the rest alone', () => {
  const project = copy('ts-vite');
  const args = { project, claudeHome: claudeHome(), level: 'lite', rules: [], modules: [], write: true, date: '2026-11-03' };
  const first = init(args);
  assert.deepEqual(first.files.map((file) => file.result), ['written', 'written', 'written', 'written']);
  assert.ok(!existsSync(join(project, '.claude/settings.json')), 'hecpack never writes settings');
  assert.match(readFileSync(join(project, 'CLAUDE.md'), 'utf8'), /^## hecpack$/m);

  writeFileSync(join(project, '.claude/hecpack/stack.md'), '# Stack\n\nedited by hand\n');
  const second = init(args);
  const byPath = Object.fromEntries(second.files.map((file) => [file.path, file.result]));
  assert.equal(byPath['.claude/hecpack/stack.md'], 'kept');
  assert.equal(byPath['CLAUDE.md'], 'same');
  assert.equal(readFileSync(join(project, '.claude/hecpack/stack.md'), 'utf8'), '# Stack\n\nedited by hand\n');

  const forced = init({ ...args, force: true });
  assert.equal(forced.files.find((file) => file.path === '.claude/hecpack/stack.md').result, 'written');
});

test('project rule files go into the context map and the config; a missing one is an error', () => {
  const project = copy('nx-expo');
  mkdirSync(join(project, '.claude/hecpack/rules'), { recursive: true });
  writeFileSync(join(project, '.claude/hecpack/rules/naming.md'), '# Naming\n\n- kebab-case files\n');
  const result = init({ project, claudeHome: claudeHome(), level: 'standard', rules: ['.claude/hecpack/rules/naming.md'], modules: [], write: true, date: '2026-11-03' });
  const map = JSON.parse(readFileSync(join(project, '.claude/hecpack/context-map.json'), 'utf8'));
  assert.ok(map.types.code.includes('.claude/hecpack/rules/naming.md'));
  assert.ok(map.agents['hecpack:builder'].includes('.claude/hecpack/rules/naming.md') && map.agents['hecpack:reviewer'].includes('.claude/hecpack/rules/naming.md'));
  assert.match(readFileSync(join(project, '.claude/hecpack/stack.md'), 'utf8'), /## Project rules\n\n.*\n\n- `\.claude\/hecpack\/rules\/naming\.md`/);
  assert.equal(result.files.length, 9);
  assert.throws(() => init({ project, claudeHome: claudeHome(), rules: ['docs/none.md'], modules: [] }), /rule file not found/);
  assert.throws(() => init({ project, claudeHome: claudeHome(), rules: [], modules: ['format'] }), /unknown module/);
});

test('the backlog is written at standard and up, and its lists are kept even with --force', () => {
  const project = copy('ts-vite');
  const args = { project, claudeHome: claudeHome(), level: 'standard', rules: [], modules: [], write: true, date: '2026-11-03' };
  init(args);
  const backlog = join(project, '.claude/hecpack/backlog');
  for (const name of ['README.md', 'improvements.md', 'tech-debt.md', 'plans.md']) assert.ok(existsSync(join(backlog, name)), name);
  assert.match(readFileSync(join(backlog, 'README.md'), 'utf8'), /core\/session\.md` § Backlog/);
  assert.ok(!existsSync(join(project, '.claude/settings.json')), 'hecpack never writes settings');
  writeFileSync(join(backlog, 'improvements.md'), '# Improvements\n\n- ui · Card.tsx · split the header · shorter file · quick\n');
  writeFileSync(join(backlog, 'README.md'), '# Backlog\n\nedited\n');
  const forced = Object.fromEntries(init({ ...args, force: true }).files.map((file) => [file.path, file.result]));
  assert.equal(forced['.claude/hecpack/backlog/improvements.md'], 'kept');
  assert.equal(forced['.claude/hecpack/backlog/README.md'], 'written');
  assert.match(readFileSync(join(backlog, 'improvements.md'), 'utf8'), /split the header/);
  const config = JSON.parse(readFileSync(join(project, '.claude/hecpack/config.json'), 'utf8'));
  assert.equal(config.paths.backlog, '.claude/hecpack/backlog/');
  const lite = copy('ts-vite');
  init({ ...args, project: lite, level: 'lite' });
  assert.ok(!existsSync(join(lite, '.claude/hecpack/backlog')), 'lite has no backlog');
});

test('scan lists the rule documents with their topics and the recommendation', () => {
  const result = scan({ project: join(FIXTURES, 'nx-expo'), claudeHome: claudeHome() });
  assert.equal(result.recommended.level, 'deep');
  const doc = result.docs.find((item) => item.path === '.claude/CLAUDE.md');
  assert.equal(doc.kind, 'instructions');
  assert.ok(result.docs.some((item) => item.path === '.claude/agents/reviewer.md' && item.kind === 'agent'));
  assert.ok(result.techs.every((tech) => Array.isArray(tech.sources)));
});

test('init writes no recipe; the recipes step writes only after the yes (--write) and keeps an edited recipe', () => {
  const project = copy('ts-vite');
  for (const name of ['Button', 'Card', 'Modal']) writeFileSync(join(project, `src/components/${name}.tsx`), 'export const x = 1;\n'.repeat(20));
  const args = { project, claudeHome: claudeHome(), level: 'standard', rules: [], modules: [], write: true, date: '2026-11-03' };
  init(args);
  assert.ok(!existsSync(join(project, '.claude/rules')), 'init itself writes no recipe');
  const listing = patterns({ root: project });
  assert.deepEqual(listing.roles.map((role) => role.id), ['components']);
  assert.ok(!existsSync(join(project, '.claude/rules')), 'drafting writes nothing');

  patterns({ root: project, write: true, drafts: { components: '# Components\n\nNamed exports.\n' }, date: '2026-11-03' });
  const recipe = join(project, '.claude/rules/hecpack/components.md');
  writeFileSync(recipe, `${readFileSync(recipe, 'utf8')}- Edited by hand.\n`);
  init(args);
  const again = patterns({ root: project, write: true, drafts: { components: '# Components\n\nDefault exports.\n' }, date: '2026-11-04' });
  assert.equal(again.written[0].result, 'kept');
  assert.match(readFileSync(recipe, 'utf8'), /Edited by hand/);
  assert.ok(!existsSync(join(project, '.claude/settings.json')), 'hecpack never writes settings');
});

test('--code-mode adds only the Code Mode env key to the local settings, keeping what is there', () => {
  const project = copy('ts-vite');
  const args = { project, claudeHome: claudeHome(), level: 'lite', rules: [], modules: [], write: true, date: '2026-11-03' };
  init(args);
  assert.ok(!existsSync(join(project, '.claude/settings.local.json')), 'nothing without a yes');
  writeFileSync(join(project, '.claude/settings.local.json'), JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] }, env: { FOO: 'bar' } }));
  const result = init({ ...args, codeMode: true });
  assert.equal(result.files.find((file) => file.path === '.claude/settings.local.json').result, 'written');
  const settings = JSON.parse(readFileSync(join(project, '.claude/settings.local.json'), 'utf8'));
  assert.deepEqual(settings, { permissions: { allow: ['Bash(ls:*)'] }, env: { FOO: 'bar', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } });
  assert.ok(!existsSync(join(project, '.claude/settings.json')), 'the shared settings stay untouched');
  assert.equal(init({ ...args, codeMode: true }).files.find((file) => file.path === '.claude/settings.local.json').result, 'same');
  assert.equal(parseArgs(['--code-mode']).codeMode, true);
});

test('--panes loads the pane rules for the orchestrating sessions, above lite only', () => {
  const read = (project, name) => JSON.parse(readFileSync(join(project, '.claude/hecpack', name), 'utf8'));
  const args = { claudeHome: claudeHome(), rules: [], modules: [], write: true, date: '2026-11-03' };
  const off = copy('ts-vite');
  init({ ...args, project: off, level: 'standard' });
  assert.equal(read(off, 'config.json').panes, false);
  assert.ok(!JSON.stringify(read(off, 'context-map.json')).includes('core/panes.md'));
  const on = copy('ts-vite');
  init({ ...args, project: on, level: 'deep', panes: parseArgs(['--panes']).panes });
  assert.equal(read(on, 'config.json').panes, true);
  const { types, agents } = read(on, 'context-map.json');
  for (const type of ['code', 'small', 'coord']) assert.ok(types[type].includes('hecpack:core/panes.md'), type);
  assert.ok(!JSON.stringify([types.q, types.docs, agents]).includes('panes.md'));
  const lite = copy('ts-vite');
  init({ ...args, project: lite, level: 'lite', panes: true });
  assert.equal(read(lite, 'config.json').panes, false);
});

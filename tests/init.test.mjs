import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { init, parseArgs, summary } from '../scripts/init.mjs';
import { run as patterns } from '../scripts/patterns.mjs';
import { scan } from '../scripts/scan.mjs';
import { runAdopt } from '../scripts/arch.mjs';
import { contextTree } from '../scripts/lib/context-tree.mjs';
import { markSections, recommendLevel, stampJson } from '../scripts/lib/plan.mjs';
import { drift } from '../scripts/lib/setup.mjs';
import { detect } from '../scripts/lib/detect.mjs';
import { catalog, claudeHome, FIXTURES, PLUGIN, scratch } from './helpers.mjs';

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
  assert.throws(() => parseArgs(['--live', 'installed apps']), /--live must be one of no, clients, server, both, not «installed apps»/);
  assert.equal(parseArgs(['--source-language', 'pt-BR']).sourceLanguage, 'pt-BR');
  assert.throws(() => parseArgs(['--source-language', 'the German one']), /--source-language takes a language code/);
  assert.deepEqual(parseArgs(['--keywords', 'design=entwurf, layout;coord=leitung']).keywords, { design: ['entwurf', 'layout'], coord: ['leitung'] });
  assert.equal(parseArgs(['--design=https://figma.com/x?a=b']).design, 'https://figma.com/x?a=b');
});

test('the level is recommended from the stack', () => {
  assert.equal(recommendLevel(detect(join(FIXTURES, 'nx-expo'), catalog())).level, 'deep');
  assert.equal(recommendLevel(detect(join(FIXTURES, 'ts-vite'), catalog())).level, 'standard');
  assert.equal(recommendLevel({ techs: [{ id: 'python' }], workspaces: [] }).level, 'lite');
  assert.equal(recommendLevel({ techs: [{ id: 'python' }], workspaces: [], hasTests: true }).level, 'standard');
  assert.doesNotMatch(recommendLevel({ techs: [{ id: 'python' }, { id: 'fastapi' }, { id: 'docker' }], workspaces: [] }).reason, /tests/);
});

test('without --write nothing changes and every file has its diff', () => {
  const project = copy('ts-vite');
  const result = init({ project, claudeHome: claudeHome(), rules: [], modules: [], date: '2026-11-03' });
  assert.equal(result.level, 'standard');
  assert.ok(!existsSync(join(project, '.claude')));
  assert.ok(result.files.every((file) => file.result === 'create' && file.diff.startsWith('--- a/')));
});

test('--write creates the files; a second run keeps what was edited by hand and leaves the rest alone', () => {
  const project = copy('ts-vite');
  const args = { project, claudeHome: claudeHome(), level: 'lite', rules: [], modules: [], write: true, date: '2026-11-03' };
  const first = init(args);
  assert.deepEqual(first.files.map((file) => file.result), ['written', 'written', 'written', 'written']);
  assert.ok(!existsSync(join(project, '.claude/settings.json')), 'hecpack never writes settings');
  assert.match(readFileSync(join(project, 'CLAUDE.md'), 'utf8'), /^## hecpack$/m);

  writeFileSync(join(project, '.claude/hecpack/stack.md'), '# Stack\n\nedited by hand\n');
  const second = init(args);
  const byPath = Object.fromEntries(second.files.map((file) => [file.path, file.result]));
  assert.equal(byPath['.claude/hecpack/stack.md'], 'written', 'the generated sections are added to the hand-written file');
  assert.equal(byPath['CLAUDE.md'], 'same');
  assert.match(readFileSync(join(project, '.claude/hecpack/stack.md'), 'utf8'), /^# Stack\n\nedited by hand\n\n## Technologies\n/);
  const config = join(project, '.claude/hecpack/config.json');
  writeFileSync(config, readFileSync(config, 'utf8').replace('"userRuns": true', '"userRuns": false'));
  assert.equal(init({ ...args, level: 'standard' }).files.find((file) => file.id === 'config').result, 'kept', 'an edited config stays');

  const forced = init({ ...args, force: true });
  assert.equal(forced.files.find((file) => file.path === '.claude/hecpack/stack.md').result, 'written');
  assert.doesNotMatch(readFileSync(join(project, '.claude/hecpack/stack.md'), 'utf8'), /edited by hand/);
  assert.equal(JSON.parse(readFileSync(config, 'utf8')).guards.userRuns, false, 'the guards of the user outlive --force');
});

test('project rule files go into the context map and the config; a missing one is an error', () => {
  const project = copy('nx-expo');
  mkdirSync(join(project, '.claude/hecpack/rules'), { recursive: true });
  writeFileSync(join(project, '.claude/hecpack/rules/naming.md'), '# Naming\n\n- kebab-case files\n');
  const result = init({ project, claudeHome: claudeHome(), level: 'standard', rules: ['.claude/hecpack/rules/naming.md'], modules: [], write: true, date: '2026-11-03' });
  const map = JSON.parse(readFileSync(join(project, '.claude/hecpack/context-map.json'), 'utf8'));
  assert.ok(map.types.code.includes('.claude/hecpack/rules/naming.md'));
  assert.ok(map.agents['hecpack:builder'].includes('.claude/hecpack/rules/naming.md') && map.agents['hecpack:reviewer'].includes('.claude/hecpack/rules/naming.md'));
  assert.match(readFileSync(join(project, '.claude/hecpack/stack.md'), 'utf8'), /## Project rules\n<!-- .* -->\n\n.*\n\n- `\.claude\/hecpack\/rules\/naming\.md`/);
  assert.equal(result.files.length, 9);
  assert.throws(() => init({ project, claudeHome: claudeHome(), rules: ['docs/none.md'], modules: [], write: true }), /rule file not found: docs\/none\.md/);
  assert.throws(() => init({ project, claudeHome: claudeHome(), rules: [], modules: ['format'] }), /unknown module/);
});

test('the plan lists a rule file the skill has yet to write; --write needs it', () => {
  const project = copy('ts-vite');
  const rule = '.claude/hecpack/rules/coexist.md';
  const args = { project, claudeHome: claudeHome(), level: 'standard', rules: [`./${rule}`], modules: [], date: '2026-11-03' };
  const dry = init(args);
  assert.deepEqual(dry.rulesToWrite, [rule]);
  assert.match(summary(dry), /^- to be written by the skill: \.claude\/hecpack\/rules\/coexist\.md;/m);
  assert.match(dry.files.find((file) => file.id === 'contextMap').diff, /rules\/coexist\.md/);
  assert.throws(() => init({ ...args, write: true }), /rule file not found/);
  assert.ok(!existsSync(join(project, '.claude')), 'the failed run writes nothing');
  mkdirSync(join(project, '.claude/hecpack/rules'), { recursive: true });
  writeFileSync(join(project, rule), '# Coexist\n');
  const written = init({ ...args, write: true });
  assert.deepEqual([written.rulesToWrite, written.rules], [[], [rule]]);
});

test('what Claude Code loads by itself stays out of the context map, also when an earlier run saved it', () => {
  const project = copy('ts-vite');
  const put = (path, text) => {
    mkdirSync(join(project, path, '..'), { recursive: true });
    writeFileSync(join(project, path), text);
  };
  put('CLAUDE.md', '# Rules\n');
  put('AGENTS.md', '# Agents\n');
  put('.claude/rules/all.md', '# All\n\npaths: in the text is no scope\n');
  put('.claude/rules/ui.md', '---\npaths:\n  - "src/**"\n---\n# UI\n');
  const args = { project, claudeHome: claudeHome(), level: 'standard', modules: [], date: '2026-11-03' };
  const result = init({ ...args, rules: ['CLAUDE.md', 'AGENTS.md', '.claude/rules/all.md', '.claude/rules/ui.md'], write: true });
  assert.deepEqual(result.rules, ['AGENTS.md', '.claude/rules/ui.md']);
  assert.match(summary(result), /^Left out of the context map, since Claude Code loads them by itself: CLAUDE\.md, \.claude\/rules\/all\.md\.$/m);
  const map = readFileSync(join(project, '.claude/hecpack/context-map.json'), 'utf8');
  assert.ok(map.includes('"AGENTS.md"') && !map.includes('"CLAUDE.md"') && !map.includes('rules/all.md'));
  const config = join(project, '.claude/hecpack/config.json');
  writeFileSync(config, JSON.stringify({ rules: ['CLAUDE.md', 'AGENTS.md'] }));
  const again = init({ ...args, rules: [] });
  assert.deepEqual([again.rules, again.rulesLoaded], [['AGENTS.md'], ['CLAUDE.md']]);
});

test('design none and the source language are recorded and not asked again', () => {
  const project = copy('ts-vite');
  mkdirSync(join(project, 'src/locales'), { recursive: true });
  for (const language of ['de', 'fr']) writeFileSync(join(project, `src/locales/${language}.json`), '{"a": "b"}');
  const home = claudeHome();
  assert.equal(scan({ project, claudeHome: home }).sourceLanguage, 'unclear');
  const args = { project, claudeHome: home, level: 'standard', rules: [], modules: [], write: true, date: '2026-11-03' };
  init({ ...args, design: 'None', sourceLanguage: 'de' });
  init(args);
  const { answers } = JSON.parse(readFileSync(join(project, '.claude/hecpack/config.json'), 'utf8'));
  assert.deepEqual(answers, { design: 'none', sourceLanguage: 'de' });
  const stack = readFileSync(join(project, '.claude/hecpack/stack.md'), 'utf8');
  assert.match(stack, /- No approved design source: the design-lead proposes one\./);
  assert.match(stack, /- Source language: de \(the user's answer\)\./);
  assert.doesNotMatch(stack, /not named yet|the code does not say/);
  assert.equal(scan({ project, claudeHome: home }).sourceLanguage, 'de');
});

test('the backlog is written at standard and up, its lists are kept even with --force, and an old improvements.md is left alone', () => {
  const project = copy('ts-vite');
  const args = { project, claudeHome: claudeHome(), level: 'standard', rules: [], modules: [], write: true, date: '2026-11-03' };
  init(args);
  const backlog = join(project, '.claude/hecpack/backlog');
  assert.deepEqual(readdirSync(backlog).sort(), ['README.md', 'checks.md', 'plans.md', 'tech-debt.md']);
  const readme = () => readFileSync(join(backlog, 'README.md'), 'utf8');
  assert.match(readme(), /core\/session\.md` § Backlog/);
  assert.doesNotMatch(readme(), /improvements/);
  assert.ok(!existsSync(join(project, '.claude/settings.json')), 'hecpack never writes settings');
  // What a version before 0.11.0 wrote and the user filled in.
  const improvements = '# Improvements\n\n- ui · Card.tsx · split the header · shorter file · quick\n';
  writeFileSync(join(backlog, 'improvements.md'), improvements);
  writeFileSync(join(backlog, 'tech-debt.md'), '# Tech debt\n\n- mine\n');
  writeFileSync(join(backlog, 'README.md'), '# Backlog\n\nedited\n');
  const forced = Object.fromEntries(init({ ...args, force: true }).files.map((file) => [file.path, file.result]));
  assert.equal(forced['.claude/hecpack/backlog/tech-debt.md'], 'kept');
  assert.ok(!('.claude/hecpack/backlog/improvements.md' in forced));
  assert.equal(forced['.claude/hecpack/backlog/README.md'], 'written');
  assert.equal(readFileSync(join(backlog, 'improvements.md'), 'utf8'), improvements);
  assert.match(readme(), /- `improvements\.md`: .*it only shrinks/, 'named while the file is there');
  const config = JSON.parse(readFileSync(join(project, '.claude/hecpack/config.json'), 'utf8'));
  assert.equal(config.paths.backlog, '.claude/hecpack/backlog/');
  const lite = copy('ts-vite');
  init({ ...args, project: lite, level: 'lite' });
  assert.ok(!existsSync(join(lite, '.claude/hecpack/backlog')), 'lite has no backlog');
});

test('the record a slice review keeps and the feature notes are no orphans of the context tree', () => {
  const project = copy('ts-vite');
  init({ project, claudeHome: claudeHome(), level: 'standard', rules: [], modules: [], write: true, date: '2026-11-03' });
  const review = join(project, '.claude/hecpack/review');
  assert.ok(!existsSync(review), 'the review makes it, not init');
  mkdirSync(review);
  for (const name of ['settled', 'held', 'history', 'stray']) writeFileSync(join(review, `${name}.md`), `# ${name}\n`);
  mkdirSync(join(project, '.claude/hecpack/features'));
  writeFileSync(join(project, '.claude/hecpack/features/cart.md'), '# Cart\n');
  const tree = contextTree({ root: project, claudeHome: claudeHome(), pluginRoot: PLUGIN });
  assert.deepEqual(tree.orphans.map((row) => row.p), ['.claude/hecpack/review/stray.md']);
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
  init({ ...args, project: on, level: 'deep' });
  assert.equal(read(on, 'config.json').panes, true, 'a later run keeps the choice');
  assert.deepEqual(drift(on), [], 'panes are no drift');
});

test('a second run refreshes versions and folders, keeps the descriptions and the first run\'s choices; drift names the rest', () => {
  const project = copy('ts-vite');
  mkdirSync(join(project, 'src/hooks'), { recursive: true });
  const base = { project, claudeHome: claudeHome(), rules: [], modules: [], write: true, date: '2026-11-03' };
  init({ ...base, level: 'standard', techs: ['typescript', 'react', 'vite'], fable: true, lang: 'de', live: 'clients' });
  assert.deepEqual(drift(project), [], 'a fresh setup is current');
  const map = join(project, '.claude/hecpack/project-map.md');
  writeFileSync(map, readFileSync(map, 'utf8').replace('- `src/hooks`:', '- `src/hooks`: React hooks'));
  const manifest = join(project, 'package.json');
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  const field = pkg.dependencies?.react ? 'dependencies' : 'devDependencies';
  pkg[field].react = '99.1.0';
  delete pkg.scripts.lint;
  writeFileSync(manifest, JSON.stringify(pkg));
  mkdirSync(join(project, 'src/stores'));
  const found = drift(project);
  assert.ok(found.some((item) => item.kind === 'version' && /^React is 99\.1\.0, stack\.md says/.test(item.text)));
  assert.ok(found.some((item) => item.kind === 'folder' && item.text === 'src/stores is not listed'));
  assert.ok(!found.some((item) => item.kind === 'technology'), 'a technology left out is not new');
  assert.deepEqual(scan({ project, claudeHome: claudeHome() }).drift, found);
  assert.match(summary(init({ ...base, write: false })), /Out of date: .*React is 99\.1\.0/);

  const again = init(base);
  assert.equal(again.level, 'standard');
  assert.deepEqual(again.drift, []);
  assert.deepEqual(again.techs, ['typescript', 'react', 'vite']);
  const config = JSON.parse(readFileSync(join(project, '.claude/hecpack/config.json'), 'utf8'));
  assert.deepEqual([config.fable, config.language, config.answers.live], [true, 'de', 'clients']);
  assert.match(readFileSync(map, 'utf8'), /- `src\/hooks`: React hooks\n[\s\S]*- `src\/stores`:\n/);
  rmSync(join(project, 'src/hooks'), { recursive: true });
  assert.deepEqual(drift(project).map((item) => item.text), ['src/hooks is gone']);
});

test('drift: a generated part whose template changed is named, an edited one and the machine\'s own sources are not', () => {
  const project = copy('ts-vite');
  init({ project, claudeHome: claudeHome(), level: 'standard', rules: [], modules: [], write: true, date: '2026-11-03' });
  const file = (name) => join(project, '.claude/hecpack', name);
  // What an older version of the plugin would have written, with its own marks.
  const older = (text) => markSections(text.replace(/^<!-- hecpack:.*\n\n?/gm, '').replace(/^## E2E\n/m, '## E2E\n\n- An older line.\n'));
  const stack = readFileSync(file('stack.md'), 'utf8');
  writeFileSync(file('stack.md'), older(stack));
  const { $hash, ...map } = JSON.parse(readFileSync(file('context-map.json'), 'utf8'));
  writeFileSync(file('context-map.json'), stampJson({ ...map, limit: 9000 }));
  assert.deepEqual(drift(project).map((item) => [item.kind, item.text]), [['section', 'context-map.json would be written differently now'], ['section', 'stack.md § E2E would be written differently now']]);
  writeFileSync(file('stack.md'), stack.replace(/^## E2E\n/m, '## E2E\n\n- Mine.\n'));
  writeFileSync(file('context-map.json'), JSON.stringify({ ...map, limit: 9000, $hash }));
  assert.deepEqual(drift(project), [], 'edited by hand');
});

test('modules and the budget: written, kept by the next run, refused when unknown', () => {
  const project = copy('ts-vite');
  const base = { project, claudeHome: claudeHome(), rules: [], write: true, date: '2026-11-03' };
  const config = () => JSON.parse(readFileSync(join(project, '.claude/hecpack/config.json'), 'utf8'));
  init({ ...base, level: 'deep', modules: [] });
  assert.deepEqual([config().modules, config().budget], [{ queue: false, claims: false, queueLanes: [] }, 'full']);
  const on = init({ ...base, modules: ['claims'], budget: 'light' });
  assert.deepEqual([on.modules, on.budget], [['claims'], 'light']);
  assert.match(summary(on), /the light budget\. Modules on: claims\./);
  init({ ...base, modules: [] });
  assert.deepEqual([config().modules.claims, config().budget, config().agentModels['hecpack:builder'].model], [true, 'light', 'sonnet']);
  assert.throws(() => init({ ...base, modules: [], fable: true }), /Fable goes with the full budget/);
  assert.throws(() => parseArgs(['--budget', 'tiny']), /--budget must be one of full, balanced, light/);
});

test('drift: a validation command whose script is gone', () => {
  const project = copy('ts-vite');
  mkdirSync(join(project, '.claude/hecpack'), { recursive: true });
  assert.deepEqual(drift(project), [], 'not set up');
  writeFileSync(join(project, '.claude/hecpack/stack.md'), '# Stack\n\n## Validation\n\n- lint: `npm run lint-all`\n- types: `npx tsc --noEmit`\n- own: `node tools/check.mjs`\n');
  assert.deepEqual(drift(project).map((item) => [item.kind, item.text]), [['command', '`npm run lint-all`: script lint-all is gone'], ['command', '`node tools/check.mjs`: tools/check.mjs is gone']]);
});

test('an accepted architecture joins the [S] set too, and the map still counts as generated', () => {
  const project = copy('ts-vite');
  const args = { project, claudeHome: claudeHome(), level: 'standard', rules: [], modules: [], write: true, date: '2026-11-03' };
  init(args);
  writeFileSync(join(project, '.claude/hecpack/architecture.md'), '# Architecture\n');
  runAdopt(project);
  const map = JSON.parse(readFileSync(join(project, '.claude/hecpack/context-map.json'), 'utf8'));
  for (const type of ['code', 'small']) assert.ok(map.types[type].includes('.claude/hecpack/architecture.md'), type);
  const live = init({ ...args, live: 'server' });
  assert.equal(live.files.find((file) => file.id === 'contextMap').result, 'written', 'a later run may refresh it');
});

test('a git repository that does not ignore tmp/ gets that line at the end of its .gitignore, once', () => {
  const project = copy('ts-vite');
  const args = { project, claudeHome: claudeHome(), level: 'lite', rules: [], modules: [], date: '2026-11-03' };
  const row = (result) => result.files.find((file) => file.path === '.gitignore');
  assert.equal(row(init(args)), undefined, 'not a git repository');
  execFileSync('git', ['init', '-q'], { cwd: project });
  writeFileSync(join(project, '.gitignore'), 'dist\n# mine');
  const planned = init(args);
  assert.equal(row(planned).result, 'update');
  assert.match(summary(planned), /- update: \.gitignore \(\+\d\/-\d\); add tmp\/ to \.gitignore/);
  assert.equal(readFileSync(join(project, '.gitignore'), 'utf8'), 'dist\n# mine');
  init({ ...args, write: true });
  assert.equal(readFileSync(join(project, '.gitignore'), 'utf8'), 'dist\n# mine\ntmp/\n');
  assert.equal(row(init({ ...args, write: true })), undefined);
  assert.deepEqual(drift(project), [], 'a fresh setup is not behind');
});

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkingForm } from '../scripts/lib/checking-form.mjs';
import { createSources } from '../scripts/lib/code/source.mjs';
import { readTree } from '../scripts/lib/code/tree.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { findWorkspaces, readJson } from '../scripts/lib/detect.mjs';
import { readLayout } from '../scripts/lib/layout.mjs';
import { failureLines, notStarted, parseStack, planValidation, readChecks, readImporters, relatedForm } from '../scripts/lib/validate.mjs';
import { catalog, PLUGIN } from './helpers.mjs';

const skip = !loadTypeScript(process.cwd()) && 'no TypeScript package to parse with (npm i -g typescript or HECPACK_TYPESCRIPT)';

const repo = (t, files) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'validate-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text));
  }
  return root;
};

// The plan as lines: «check: command (in dir)». graph: false plans as a project without TypeScript does.
const plan = (root, paths, { graph = true, deleted = [] } = {}) => {
  const workspaces = findWorkspaces(root, readJson(join(root, 'package.json')));
  const layout = readLayout(root, workspaces);
  const tree = readTree(root);
  const files = [...paths.map((path) => ({ path, deleted: false })), ...deleted.map((path) => ({ path, deleted: true }))];
  const importers = graph ? readImporters({ layout, tree, source: createSources(root), deleted }) : null;
  const result = planValidation({ root, files, layout, tree, importers, ...readChecks(root, workspaces, catalog()) });
  return { ...result, lines: result.runs.map(({ check, command, cwd }) => `${check}: ${command}${cwd === '.' ? '' : ` (in ${cwd})`}`) };
};

const APP = {
  'package.json': { name: 'app', scripts: { lint: 'eslint .', test: 'vitest run --coverage' }, devDependencies: { typescript: '5', vitest: '3' } },
  'tsconfig.json': {},
  'vitest.config.ts': `export default { test: { setupFiles: ['./src/testing/polyfills.ts'] } };\n`,
  'src/a.ts': 'export const a = 1;\n',
  'src/testing/polyfills.ts': 'export {};\n',
  'go/main.go': 'package main\n',
};

const WORKSPACE = {
  'package.json': { name: 'mono', workspaces: ['apps/*', 'libs/*'], scripts: { typecheck: 'npm run typecheck --workspaces', test: 'npm run test --workspaces' } },
  'libs/core/package.json': { name: 'core', exports: './src/index.ts', scripts: { typecheck: 'tsc --noEmit', test: 'jest' } },
  'libs/core/src/index.ts': `export * from './sum';\n`,
  'libs/core/src/sum.ts': 'export const sum = 1;\n',
  'libs/ui/package.json': { name: 'ui', exports: './dist/index.js', scripts: { typecheck: 'tsc --noEmit' } },
  'libs/ui/src/index.ts': 'export const ui = 1;\n',
  'apps/web/package.json': { name: 'web', dependencies: { core: '*', ui: '*' }, scripts: { typecheck: 'tsc --noEmit', test: 'jest' } },
  'apps/web/src/total.ts': `import { sum } from 'core';\n\nexport const total = sum;\n`,
  'apps/web/src/total.test.ts': `import { total } from './total';\n\ntest('total', () => total);\n`,
  'apps/web/src/page.test.ts': `import { ui } from 'ui';\n\ntest('page', () => ui);\n`,
  'apps/docs/package.json': { name: 'docs', scripts: { typecheck: 'tsc --noEmit' } },
  'apps/docs/src/a.ts': 'export {};\n',
};

test('stack.md § Validation: the commands, a named-projects form, a related form and slow suites', () => {
  const checks = parseStack(`## Validation

- typecheck + lint: `.concat('`nx run-many -t typecheck lint`; one project: `nx run-many -t typecheck lint -p <project>` (from nx.json).\n',
    '- **test**: `make unit`, by files `make unit FILES="<files>"`\n- integration: `npm run test:integration`\n- changed files: `node x/validate.mjs --files`\n\nRun `nothing` else.\n\n## E2E\n\n- `npm run e2e`\n'));
  assert.deepEqual(checks.map(({ check, command, slow }) => [check, command, slow]), [
    ['typecheck + lint', 'nx run-many -t typecheck lint', false],
    ['test', 'make unit', false],
    ['integration', 'npm run test:integration', true],
  ]);
  assert.equal(checks[0].scoped, 'nx run-many -t typecheck lint -p <project>');
  assert.equal(checks[1].related, 'make unit FILES="<files>"');
});

test('the related-tests form of a runner command', () => {
  assert.equal(relatedForm('vitest', 'a.ts'), 'vitest related a.ts --run --passWithNoTests --coverage.enabled=false');
  assert.equal(relatedForm('TZ=UTC vitest run --coverage --config x.ts', 'a.ts'), 'TZ=UTC vitest related a.ts --run --config x.ts --passWithNoTests --coverage.enabled=false');
  assert.equal(relatedForm('jest --watch --ci', 'a.ts'), 'jest --ci --passWithNoTests --coverage=false --findRelatedTests a.ts');
  assert.match(relatedForm('react-scripts test', 'a.ts'), /^react-scripts test --watchAll=false .*--findRelatedTests a\.ts$/);
  for (const body of ['mocha', 'jest && playwright test', 'node --test']) assert.equal(relatedForm(body, 'a.ts'), null);
});

test('one package: its checks and the related tests; other languages and docs stay out', { skip }, (t) => {
  const root = repo(t, APP);
  const result = plan(root, ['src/a.ts', 'README.md', 'go/main.go']);
  assert.deepEqual(result.lines, [
    'typecheck: npx tsc --noEmit',
    'lint: npm run lint',
    'test: vitest related src/a.ts --run --passWithNoTests --coverage.enabled=false',
  ]);
  assert.deepEqual(result.uncovered, ['README.md', 'go/main.go']);
  assert.deepEqual(plan(root, ['README.md']).runs, []);
});

test('the whole suite only for the runner config, what it names, and a manifest', { skip }, (t) => {
  const root = repo(t, APP);
  for (const path of ['vitest.config.ts', 'src/testing/polyfills.ts', 'package.json']) {
    const { runs } = plan(root, [path]);
    assert.equal(runs.at(-1).command, 'npm run test', path);
    assert.match(runs.at(-1).why, /^whole suite: /);
  }
});

test('a manifest whose scripts or version alone changed runs no tests', { skip }, (t) => {
  const root = repo(t, APP);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'ignore' });
  git('init');
  git('add', '.');
  git('commit', '-m', 'x');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ ...APP['package.json'], version: '2.0.0' }));
  assert.ok(!plan(root, ['package.json']).runs.some((run) => run.check === 'test'));
});

test('a solution tsconfig is checked through the configs it references', { skip }, (t) => {
  const root = repo(t, { ...APP, 'tsconfig.json': { files: [], references: [{ path: './tsconfig.app.json' }] }, 'tsconfig.app.json': { include: ['src'] } });
  assert.equal(plan(root, ['src/a.ts']).lines[0], 'typecheck: tsc --noEmit -p tsconfig.app.json');
});

test('a workspace: importers are typechecked and their tests that reach the file run', { skip }, (t) => {
  const root = repo(t, WORKSPACE);
  const related = (path, dir) => `test: jest --passWithNoTests --coverage=false --findRelatedTests ${path} (in ${dir})`;
  assert.deepEqual(plan(root, ['libs/core/src/sum.ts']).lines, [
    'typecheck: npm run typecheck (in apps/web)',
    'typecheck: npm run typecheck (in libs/core)',
    related('src/sum.ts', 'libs/core'),
    related('src/total.test.ts', 'apps/web'),
  ]);
  const built = plan(root, ['libs/ui/src/index.ts']);
  assert.deepEqual(built.lines, ['typecheck: npm run typecheck (in apps/web)', 'typecheck: npm run typecheck (in libs/ui)', related('src/page.test.ts', 'apps/web')], 'an entry in build output is followed by the package name');
  assert.deepEqual(built.notes, ['tests: none found for libs/ui']);
});

test('a deleted file: its importers stand in for it', { skip }, (t) => {
  const root = repo(t, WORKSPACE);
  rmSync(join(root, 'libs/core/src/sum.ts'));
  const { lines } = plan(root, [], { deleted: ['libs/core/src/sum.ts'] });
  assert.ok(lines.includes('typecheck: npm run typecheck (in apps/web)'));
  assert.ok(lines.some((line) => /--findRelatedTests src\/index\.ts \(in libs\/core\)/.test(line)));
});

test('without TypeScript the manifests give the importers, and their tests are named as not run', (t) => {
  const { lines, notes } = plan(repo(t, WORKSPACE), ['libs/core/src/sum.ts'], { graph: false });
  assert.ok(lines.includes('typecheck: npm run typecheck (in apps/web)'));
  assert.ok(!lines.some((line) => line.startsWith('test') && line.endsWith('(in apps/web)')));
  assert.match(notes[0], /depend on the change \(apps\/web\).*needs TypeScript/);
});

test('nx and turbo run the named projects, the tests apart from the rest', { skip }, (t) => {
  const { 'package.json': pkg, ...rest } = WORKSPACE;
  const nx = repo(t, { ...rest, 'package.json': { ...pkg, scripts: {}, devDependencies: { nx: '20' } }, 'nx.json': { targetDefaults: { typecheck: {}, test: {} } } });
  assert.deepEqual(plan(nx, ['apps/web/src/total.ts']).lines, [
    'typecheck: npx nx run-many -t typecheck -p web',
    'test: jest --passWithNoTests --coverage=false --findRelatedTests src/total.ts (in apps/web)',
  ]);
  const turbo = repo(t, { ...rest, 'package.json': { ...pkg, devDependencies: { turbo: '2' } }, 'turbo.json': { tasks: { typecheck: {}, lint: {} } } });
  assert.equal(plan(turbo, ['libs/core/src/sum.ts']).lines[0], 'typecheck + lint: npx turbo run typecheck lint --filter=web --filter=core');
});

test('an e2e run, a build and a slow suite are named, never planned', { skip }, (t) => {
  const stack = '## Validation\n\n- smoke: `npx playwright test`\n- store: `npm run release`\n- integration: `npm run it`\n- test: `npm test`\n';
  const root = repo(t, { ...APP, 'package.json': { scripts: { test: 'playwright test', release: 'x' } }, '.claude/hecpack/stack.md': stack });
  const { runs, notes } = plan(root, ['src/a.ts']);
  assert.deepEqual(runs, []);
  assert.equal(notes.length, 4);
  assert.match(notes.join('\n'), /e2e: only the user starts it[\s\S]*slow suite|slow suite[\s\S]*e2e: only the user starts it/);
});

test('a check that edits files runs in its checking form or is named', (t) => {
  for (const [command, form] of [
    ['eslint . --fix', 'eslint .'], ['eslint . --fix --max-warnings=0 && prettier --write "src/**/*.ts"', 'eslint . --max-warnings=0 && prettier --check "src/**/*.ts"'],
    ['prettier --check --write .', 'prettier --check .'], ['biome check --apply src', 'biome check src'], ['npx biome check --write .', 'npx biome check .'],
    ['ruff check --fix .', 'ruff check .'], ['ruff format .', 'ruff format --check .'], ['cargo fmt', 'cargo fmt --check'], ['cargo fmt -- --check', 'cargo fmt -- --check'],
    ['go fmt ./...', null], ['node tools/style.mjs --write', null], ['eslint .', 'eslint .'], ['eslint . --fix-dry-run', 'eslint . --fix-dry-run'],
  ]) assert.equal(checkingForm(command), form, command);
  const scripts = { lint: 'npm run lint:js && npm run style', 'lint:js': 'eslint . --fix', style: 'stylelint "**/*.css"', gen: 'go fmt ./...' };
  assert.equal(checkingForm('npm run lint', scripts), '(eslint . && npm run style)');
  assert.equal(checkingForm('npm run lint -- --quiet', scripts), null);
  assert.equal(checkingForm('npm run gen', scripts), null);

  const one = repo(t, { 'package.json': { scripts: { lint: 'eslint . --fix' }, devDependencies: { eslint: '9' } }, 'src/a.js': '' });
  const { runs } = plan(one, ['src/a.js'], { graph: false });
  assert.deepEqual([runs[0].command, runs[0].why], ['eslint .', 'the checking form of npm run lint, which edits files']);
  const many = repo(t, { 'package.json': { workspaces: ['libs/*'], devDependencies: { turbo: '2' } }, 'turbo.json': { tasks: { lint: {} } }, 'libs/a/package.json': { name: 'a', scripts: { lint: 'eslint . --fix' } }, 'libs/a/a.js': '' });
  const fanned = plan(many, ['libs/a/a.js'], { graph: false });
  assert.deepEqual(fanned.lines, []);
  assert.match(fanned.notes.join('\n'), /turbo run lint.* \(it edits files\)/);
});

test('docs, translations and deleted files get the architecture check, without TypeScript too', (t) => {
  const root = repo(t, {
    'package.json': { name: 'app' }, 'src/a.ts': '', 'src/old.png': '', 'CLAUDE.md': 'See `src/old.png`.\n', 'notes.md': '', 'locales/en.json': '{"a":"1"}', 'locales/de.json': '{"a":"1"}',
    '.claude/hecpack/architecture.md': '```hecpack-arch\n{ "layers": [] }\n```\n',
  });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'ignore' });
  git('init');
  git('add', '-A');
  git('commit', '-m', 'a');
  const data = mkdtempSync(join(tmpdir(), 'validate-data-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const { HECPACK_TYPESCRIPT: _none, ...env } = process.env;
  const run = (...args) => {
    const { stdout } = spawnSync(process.execPath, [join(PLUGIN, 'scripts/validate.mjs'), '--project', root, ...args], { cwd: root, encoding: 'utf8', env: { ...env, CLAUDE_PLUGIN_DATA: data } });
    const logs = /logs: (\S+)\)/.exec(stdout)?.[1];
    if (logs) rmSync(logs, { recursive: true, force: true });
    return stdout;
  };
  assert.match(run('--files', 'CLAUDE.md'), /^PASS architecture: arch\.mjs --check, 1 files/);
  assert.match(run('--files', 'locales/de.json'), /^PASS architecture/m);
  assert.match(run('--files', 'notes.md'), /nothing to run[\s\S]*no check covers: notes\.md/);
  rmSync(join(root, 'src/old.png'));
  const gone = run('--files', 'src/old.png');
  assert.match(gone, /^FAIL architecture[\s\S]*error doc-paths: CLAUDE\.md:1/);
  assert.match(run('--changed'), /^FAIL architecture[\s\S]*error doc-paths: CLAUDE\.md:1/);
});

test('a failed log gives its failing lines, else its end', () => {
  assert.deepEqual(failureLines('ok\n\x1b[31mFAIL\x1b[0m a.test.ts\n\n  1\n  2\n  3\n  4\n  5\nafter\n'), ['FAIL a.test.ts', '  1', '  2', '  3', '  4', '  5']);
  assert.deepEqual(failureLines('one\ntwo\n'), ['one', 'two']);
});

test('the command: a verdict per check, failing lines only, logs outside the project', (t) => {
  const root = repo(t, {
    'package.json': { name: 'app', scripts: { lint: 'eslint .', test: 'jest' }, devDependencies: { eslint: '9', jest: '30' } },
    'src/a.js': 'export const a = 1;\n',
    'node_modules/.bin/eslint': '#!/bin/sh\necho all clean\n',
    'node_modules/.bin/jest': '#!/bin/sh\necho "args $*"\necho "FAIL src/a.test.js"\nexit 1\n',
  });
  for (const name of ['eslint', 'jest']) chmodSync(join(root, 'node_modules/.bin', name), 0o755);
  const before = readdirSync(root, { recursive: true }).sort();
  const run = (...args) => spawnSync(process.execPath, [join(PLUGIN, 'scripts/validate.mjs'), '--project', root, ...args], { cwd: root, encoding: 'utf8' });

  const failed = run('--files', 'src/a.js');
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stdout, /^PASS lint: npm run lint [\d.]+s\nFAIL test: jest .*--findRelatedTests src\/a\.js [\d.]+s, exit 1, log /);
  assert.match(failed.stdout, /\n {2}FAIL src\/a\.test\.js\nvalidate: 1 of 2 checks failed/);
  assert.ok(!failed.stdout.includes('all clean') && !failed.stdout.includes('args '));
  const log = /log (\S+)/.exec(failed.stdout)[1];
  assert.ok(!log.startsWith(root));
  assert.match(readFileSync(log, 'utf8'), /args .*src\/a\.js/);
  rmSync(dirname(log), { recursive: true, force: true });

  const planned = run('--plan', '--files', 'src/a.js');
  assert.equal(planned.status, 0);
  assert.match(planned.stdout, /^validate: 2 checks for 1 files\nlint: npm run lint\n/);
  assert.equal(run('--files', 'src/typo.js').status, 2);
  assert.equal(run('--files', 'src').status, 2);
  assert.equal(run('--files').status, 2);
  assert.deepEqual(readdirSync(root, { recursive: true }).sort(), before, 'nothing is written into the project');
});

test('--changed takes git\'s uncommitted files; accepted rules add the architecture check', { skip }, (t) => {
  const root = repo(t, {
    'package.json': { name: 'app' },
    'src/a.ts': 'export const a = 1;\n',
    '.claude/hecpack/architecture.md': '```hecpack-arch\n{ "layers": [] }\n```\n',
  });
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
  const { status, stdout } = spawnSync(process.execPath, [join(PLUGIN, 'scripts/validate.mjs'), '--changed', 'src'], { cwd: root, encoding: 'utf8' });
  assert.equal(status, 0, stdout);
  assert.match(stdout, /^PASS architecture: arch\.mjs --check --changed, 1 files/);
  rmSync(/logs: (\S+)\)/.exec(stdout)[1], { recursive: true, force: true });
});

test('tsc through the package manager is still split by the configs a solution references', { skip }, (t) => {
  const root = repo(t, { 'package.json': { devDependencies: { typescript: '5' } }, 'pnpm-lock.yaml': '', 'tsconfig.json': { files: [], references: [{ path: './tsconfig.app.json' }] }, 'tsconfig.app.json': {}, 'src/a.ts': 'export {};\n' });
  assert.deepEqual(plan(root, ['src/a.ts']).lines, ['typecheck: tsc --noEmit -p tsconfig.app.json']);
});

test('a check whose tool is missing or has no config is not a failure of the code', (t) => {
  const root = repo(t, { 'package.json': { name: 'app' } });
  const why = (exit, log, run = {}) => notStarted(root, { cwd: '.', ...run }, exit, log);
  assert.equal(why(127, 'sh: eslint: command not found\n'), 'eslint is not installed (the project has no node_modules)');
  assert.match(why(127, 'sh: 1: jest: not found\n'), /^jest is not installed/);
  assert.match(why(1, 'sh: 1: tsc: not found\n ELIFECYCLE  Command failed with exit code 127.\n'), /^tsc is not installed/);
  assert.match(why(1, "'eslint' is not recognized as an internal or external command,\n"), /^eslint is not installed/);
  assert.equal(why(1, '/usr/bin/python3: No module named pytest\n'), 'pytest is not installed');
  assert.match(why(2, "Oops!\n\nESLint couldn't find an eslint.config.(js|mjs|cjs) file.\n"), /config/);
  assert.match(why(1, "Error: Cannot find package 'globals' imported from /x/eslint.config.js\n"), /needs globals/);
  assert.equal(why(127, ''), 'the command could not start');
  assert.equal(why(2, "src/a.ts(1,1): error TS2307: Cannot find module 'x' or its type declarations.\n"), null);
  assert.equal(why(1, 'FAIL a.test.ts\n  GET /cart: not found\n'), null);
  // One package of many lacks its tool: another one may have failed for real.
  assert.equal(why(127, 'web:lint: sh: eslint: command not found\n', { fansOut: true }), null);
  assert.match(why(127, 'sh: turbo: command not found\n', { fansOut: true }), /^turbo is not installed/);
});

test('the command: NOT RUN is its own verdict and exit code, a failure still wins', (t) => {
  const missing = 'hecpack-no-such-tool';
  const root = repo(t, { 'package.json': { name: 'app', scripts: { typecheck: missing, lint: 'node -e 0' } }, 'src/a.js': 'export const a = 1;\n', '.claude/hecpack/stack.md': '## Validation\n\n- typecheck: `npm run typecheck`\n- lint: `npm run lint`\n' });
  const run = () => {
    const { status, stdout } = spawnSync(process.execPath, [join(PLUGIN, 'scripts/validate.mjs'), '--project', root, '--files', 'src/a.js'], { cwd: root, encoding: 'utf8' });
    const logs = /logs: (\S+)\)/.exec(stdout)?.[1];
    if (logs) rmSync(logs, { recursive: true, force: true });
    return { status, stdout };
  };
  const absent = run();
  assert.equal(absent.status, 3, absent.stdout);
  assert.match(absent.stdout, /^NOT RUN typecheck: npm run typecheck, hecpack-no-such-tool is not installed .*, log \S+\nPASS lint/);
  assert.match(absent.stdout, /validate: 1 checks passed, 1 NOT RUN \(/);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', scripts: { typecheck: missing, lint: 'node -e "process.exit(1)"' } }));
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /validate: 1 of 2 checks failed, 1 NOT RUN \(/);
});

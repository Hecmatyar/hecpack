import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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
import { claim } from '../scripts/lib/claims.mjs';
import { failureText, readFailures } from '../scripts/lib/validate/failures.mjs';
import { createHolders, createTies, outsideText, sortFailures, uncheckedBehind } from '../scripts/lib/validate/outside.mjs';
import { staleBuilds, staleText } from '../scripts/lib/validate/stale.mjs';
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
  // An accepted contract in a feature note is enough for it, a draft is not.
  const note = (mark) => ({ '.claude/hecpack/features/cart.md': `\`\`\`contract\nfeature cart\n${mark}module items\ndoes keeps the rows\n\`\`\`\n` });
  const planned = (files) => {
    const root = repo(t, { 'package.json': { name: 'app' }, 'src/cart/a.ts': 'export const a = 1;\n', ...files });
    return execFileSync(process.execPath, [join(PLUGIN, 'scripts/validate.mjs'), '--files', 'src/cart/a.ts', '--plan', '--project', root], { cwd: root, encoding: 'utf8' });
  };
  assert.match(planned(note('')), /^architecture: arch\.mjs --check, 1 files$/m);
  assert.doesNotMatch(planned(note('draft\n')), /architecture/);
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

test('a picture that is gone runs the tests of what imports it; a version bump runs nothing; a JSON the runner names is shared', { skip }, (t) => {
  const root = repo(t, { ...APP, 'src/logo.ts': `import logo from './logo.png';\n\nexport const url = logo;\n`, 'vitest.config.ts': `import paths from './paths.json';\n\nexport default { resolve: { alias: paths } };\n`, 'paths.json': {} });
  assert.deepEqual(plan(root, [], { deleted: ['src/logo.png'] }).lines.filter((line) => line.startsWith('test')), ['test: vitest related src/logo.ts --run --passWithNoTests --coverage.enabled=false']);
  assert.deepEqual(plan(root, [], { deleted: ['src/unused.png'] }).lines, []);
  assert.match(plan(root, ['paths.json']).runs.find((run) => run.check === 'test').why, /whole suite: the runner config of the root names paths\.json/);
  commit(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ ...APP['package.json'], version: '1.0.1' }));
  assert.deepEqual(plan(root, ['package.json']), { runs: [], notes: [], uncovered: [], lines: [] });
});

// ── What failed ─────────────────────────────────────────────────────────────────────────────────────────────

// The failures of a log as lines, over a project that holds the named files.
const told = (t, files, log, options = {}) => {
  const root = repo(t, Object.fromEntries(files.map((path) => [path, ''])));
  const { failures, ...rest } = readFailures(log.replaceAll('<root>', root), { root, ...options });
  return { ...rest, failures, lines: failureText(failures) };
};

test('type errors: the place, the message and the last line of its explanation, plain or pretty', (t) => {
  const plain = told(t, ['src/a.ts'], "src/a.ts(1,14): error TS2322: Type 'A' is not assignable to type 'B'.\n  Types of property 'x' are incompatible.\n    Type 'string' is not assignable to type 'number'.\nsrc/a.ts(3,10): error TS2305: Module '\"./b\"' has no exported member 'gone'.\n");
  assert.equal(plain.complete, true);
  assert.deepEqual(plain.lines, ["src/a.ts:1:14 TS2322: Type 'A' is not assignable to type 'B'.", "  Type 'string' is not assignable to type 'number'.", "src/a.ts:3:10 TS2305: Module '\"./b\"' has no exported member 'gone'."]);
  const pretty = told(t, ['src/a.ts'], "\x1b[96msrc/a.ts\x1b[0m:\x1b[93m1\x1b[0m:\x1b[93m14\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'string' is not assignable to type 'number'.\n\n\x1b[7m1\x1b[0m export const a: number = 'x';\n\x1b[7m \x1b[0m \x1b[91m             ~\x1b[0m\n\n\nFound 1 error in src/a.ts\x1b[90m:1\x1b[0m\n");
  assert.deepEqual([pretty.complete, pretty.lines], [true, ["src/a.ts:1:14 TS2322: Type 'string' is not assignable to type 'number'."]]);
  // A config error has no place, and a file that is not there cannot be placed: neither is read as understood.
  assert.equal(told(t, ['src/a.ts'], "src/a.ts(1,1): error TS2322: x\nerror TS5083: Cannot read file 'x.json'.\n").complete, false);
  assert.equal(told(t, [], 'src/a.ts(1,1): error TS2322: x\n').complete, false);
});

test('one cause in many places is told once', (t) => {
  const files = ['a', 'b', 'c', 'd', 'e'].map((name) => `src/${name}.ts`);
  const { lines } = told(t, files, files.map((path) => `${path}(1,10): error TS2305: Module '"./x"' has no exported member 'gone'.`).join('\n'));
  assert.deepEqual(lines, [`TS2305: Module '"./x"' has no exported member 'gone'. (5 places)`, `  ${files.map((path) => `${path}:1:10`).join(', ')}`]);
});

test('lint and format: errors with their rule, warnings only when they are the failure', (t) => {
  const log = (tail) => `\n<root>/src/a.js\n  1:7  error    'q' is never used  no-unused-vars\n  2:1  warning  'foo' is not defined  no-undef\n\n✖ 2 problems (1 error, 1 warning)\n${tail}`;
  assert.deepEqual(told(t, ['src/a.js'], log('')).lines, ["src/a.js:1:7 'q' is never used · no-unused-vars"]);
  assert.equal(told(t, ['src/a.js'], log('\nESLint found too many warnings (maximum: 0).\n')).failures.length, 2);
  const prettier = told(t, ['a.ts', 'b.js'], '[warn] a.ts\n[error] b.js: SyntaxError: Unexpected token (1:7)\n[error] > 1 | const = 1;\nError occurred when checking code style in the above file.\n');
  assert.deepEqual([prettier.complete, prettier.lines], [true, ['a.ts not formatted (prettier)', 'b.js:1:7 SyntaxError: Unexpected token']]);
  const biome = told(t, ['src/a.ts'], 'src/a.ts:3:7 lint/style/useConst  FIXABLE  ━━━━━━━\n\n  × This let declares a variable that is only assigned once.\n\nFound 1 error.\n');
  assert.deepEqual([biome.complete, biome.lines], [true, ['src/a.ts:3:7 lint/style/useConst: This let declares a variable that is only assigned once.']]);
});

test('jest: a failed test by its title and values, a suite that did not load by the file that stopped it', (t) => {
  const { complete, lines, failures } = told(t, ['t/a.test.js', 't/b.test.js', 't/c.test.js', 'src/broken.js'], `PASS t/ok.test.js
FAIL t/a.test.js
  ● Console

    console.error
      noise

  ● cart › adds

    expect(received).toBe(expected) // Object.is equality

    Expected: 2
    Received: 1

    > 12 |   expect(add(1)).toBe(2);
         |                  ^

      at Object.toBe (t/a.test.js:12:18)

FAIL t/b.test.js (5.2 s)
  ● Test suite failed to run

    Cannot find module './gone' from 't/b.test.js'

      at Resolver._throwModNotFoundError (node_modules/jest-resolve/build/index.js:1031:11)

FAIL t/c.test.js
  ● Test suite failed to run

    SyntaxError: <root>/src/broken.js: Unexpected token (1:6)

    > 1 | const = 1;

Test Suites: 3 failed, 1 passed, 4 total
Tests:       1 failed, 1 passed, 2 total
`);
  assert.equal(complete, true);
  assert.deepEqual(lines, [
    't/a.test.js:12 cart › adds',
    '  expect(received).toBe(expected) // Object.is equality',
    '  Expected: 2',
    '  Received: 1',
    "t/b.test.js Cannot find module './gone'",
    'src/broken.js:1:6 SyntaxError: Unexpected token',
    '  did not run because of it: t/c.test.js',
  ]);
  assert.deepEqual(failures.map((item) => !!item.failedTest), [true, false, false]);
  assert.equal(told(t, ['t/a.test.js'], 'FAIL t/a.test.js\n  ● x\n\n    boom\n\nTest Suites: 2 failed, 2 total\n').complete, false, 'a suite the reader missed');
});

test('vitest, node --test and pytest give the same shape', (t) => {
  const vitest = told(t, ['src/a.test.ts', 'src/b.test.ts'], ` ❯ src/a.test.ts (2 tests | 1 failed) 5ms

⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/b.test.ts [ src/b.test.ts ]
Error: Failed to resolve import "./gone" from "src/b.test.ts". Does the file exist?
  Plugin: vite:import-analysis

⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/a.test.ts > cart > adds
AssertionError: expected 1 to be 2 // Object.is equality

- Expected
+ Received

- 2
+ 1

 ❯ src/a.test.ts:5:13
      3| test

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯

 Test Files  2 failed (2)
      Tests  1 failed | 1 passed (2)
`);
  assert.equal(vitest.complete, true);
  assert.deepEqual(vitest.lines, ['src/b.test.ts Failed to resolve import "./gone"', 'src/a.test.ts:5:13 cart > adds', '  AssertionError: expected 1 to be 2 // Object.is equality', '  - Expected', '  + Received', '  - 2', '  + 1']);

  const spec = told(t, ['n/a.test.mjs', 'n/b.test.mjs', 'src/x.mjs'], `✖ one (0.8ms)
file://<root>/src/x.mjs:3
export const = 3;
             ^

SyntaxError: Unexpected token '='
    at compileSourceTextModule (node:internal/modules/esm/utils:355:16)
✖ n/b.test.mjs (43ms)
ℹ fail 2

✖ failing tests:

test at n/a.test.mjs:2:1
✖ one (0.8ms)
  AssertionError [ERR_ASSERTION]: 1 == 2
      at TestContext.<anonymous> (file://<root>/n/a.test.mjs:2:26) {
    code: 'ERR_ASSERTION'
  }

test at n/b.test.mjs:1:1
✖ n/b.test.mjs (43ms)
  'test failed'
`);
  assert.deepEqual([spec.complete, spec.lines], [true, ['n/a.test.mjs:2:1 one', '  AssertionError [ERR_ASSERTION]: 1 == 2', "src/x.mjs:3 SyntaxError: Unexpected token '='", '  did not run because of it: n/b.test.mjs']]);

  const tap = told(t, ['a.test.mjs'], `TAP version 13
    not ok 1 - child
      ---
      location: '<root>/a.test.mjs:3:39'
      error: |-
        Expected values to be equal:
      code: 'ERR_ASSERTION'
      stack: |-
        TestContext.<anonymous> (a.test.mjs:3:66)
      ...
not ok 1 - parent
  ---
  location: '<root>/a.test.mjs:3:1'
  error: '1 subtest failed'
  ...
# fail 2
`);
  assert.deepEqual([tap.complete, tap.lines], [true, ['a.test.mjs:3:39 child', '  Expected values to be equal:']]);

  const pytest = told(t, ['tests/test_a.py'], 'FAILED tests/test_a.py::test_x - assert 1 == 2\n========= 1 failed, 3 passed in 0.10s =========\n');
  assert.deepEqual([pytest.complete, pytest.lines], [true, ['tests/test_a.py test_x', '  assert 1 == 2']]);
});

test('any path:line: message is a failure, sure only where the tool counts them', (t) => {
  const mypy = told(t, ['a.py'], 'a.py:3: error: Incompatible types  [assignment]\na.py:3: note: see\nFound 1 error in 1 file (checked 2 source files)\n');
  assert.deepEqual([mypy.complete, mypy.lines], [true, ['a.py:3 error: Incompatible types  [assignment]']]);
  const cargo = told(t, ['src/main.rs'], 'warning: unused\n --> src/main.rs:1:1\nerror[E0308]: mismatched types\n --> src/main.rs:3:5\nerror: could not compile `x` (bin "x") due to 1 previous error; 1 warning emitted\n');
  assert.deepEqual([cargo.complete, cargo.lines], [true, ['src/main.rs:3:5 error[E0308]: mismatched types']]);
  assert.equal(told(t, ['a.go'], './a.go:3:2: undefined: x\n').complete, null);
  assert.equal(told(t, [], 'something broke\n').complete, false);
});

test('a run over many packages: paths from each one\'s folder, and Nx names what it did not run', (t) => {
  const dirOf = (name) => ({ core: 'libs/core', '@x/web': 'apps/web', 'libs/core': 'libs/core' })[name];
  const files = ['libs/core/src/a.ts', 'apps/web/src/a.ts'];
  const error = 'src/a.ts(1,1): error TS2322: x';
  const both = ['libs/core/src/a.ts:1:1 TS2322: x', 'apps/web/src/a.ts:1:1 TS2322: x'];
  const nx = (tail = '') => `\n> nx run core:typecheck\n\n\n> core@1.0.0 typecheck\n> tsc --noEmit\n\n${error}\n\n> nx run @x/web:typecheck\n\n${error}\n\n NX   Running target typecheck for 2 projects failed\n\n${tail}Failed tasks:\n\n- core:typecheck\n- @x/web:typecheck\n`;
  const whole = told(t, files, nx(), { dirOf });
  assert.deepEqual([whole.complete, whole.behind, whole.lines], [true, false, both]);
  assert.equal(told(t, files, nx('Tasks not run because their dependencies failed or --nx-bail=true:\n\n- web:build\n\n'), { dirOf }).behind, true);
  assert.equal(told(t, files, nx().replace(`@x/web:typecheck\n\n${error}`, '@x/web:typecheck\n\nKilled'), { dirOf }).complete, false, 'a failed task nobody explained');
  assert.deepEqual(told(t, files, `libs/core typecheck: ${error}\n@x/web:typecheck: ${error}\n`, { dirOf }).lines, both);
  assert.deepEqual(told(t, files, `\n> core@1.0.0 typecheck\n> tsc\n\n${error}\n\n> @x/web@1.0.0 typecheck\n> tsc\n\n${error}\n`, { dirOf }).lines, both);
});

// ── Whose it is ─────────────────────────────────────────────────────────────────────────────────────────────

const commit = (root) => {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'ignore' });
  git('init');
  git('add', '-A');
  git('commit', '-m', 'first');
};

const SHOP = {
  'package.json': { name: 'shop' },
  '.gitignore': 'tmp/\n',
  'src/price.ts': 'export const price = (sum: number) => sum;\n',
  'src/index.ts': `export * from './price';\n`,
  'src/cart.ts': `import { price } from './price';\n\nexport const cart = price(1);\n`,
  'src/page.ts': `import { price } from '.';\n\nexport const page = price;\n`,
  'src/menu.ts': 'export const menu = 1;\n',
  'src/price.test.ts': 'export {};\n',
};

const sorter = (root, files, { named = true, session = 'mine' } = {}) => {
  const layout = readLayout(root, findWorkspaces(root, readJson(join(root, 'package.json'))));
  const { mine, holderOf } = createHolders({ root, session, files, named });
  const tieOf = createTies({ root, files: mine, layout, tree: readTree(root) });
  const failure = (file, more = {}) => ({ file, at: '1:1', message: 'TS2304: Cannot find name', detail: [], code: 2304, ...more });
  return { mine, sort: (...items) => sortFailures({ failures: items.map((item) => failure(...item)), holderOf, tieOf }) };
};

test('a failure is outside the change only in an uncommitted file it was not given and nothing ties to it', { skip }, (t) => {
  const root = repo(t, SHOP);
  commit(root);
  for (const path of ['src/price.ts', 'src/cart.ts', 'src/page.ts', 'src/menu.ts']) writeFileSync(join(root, path), `${SHOP[path]}const x = 1;\n`);
  const { sort } = sorter(root, ['src/price.ts']);
  const { own, outside } = sort(['src/menu.ts'], ['src/index.ts'], ['src/price.ts'], ['src/cart.ts'], ['src/page.ts'], [null], ['src/menu.ts', { failedTest: true }], ['src/menu.ts', { message: "TS2322: Type 'price' is not", code: 2322 }]);
  assert.deepEqual(outside.map((item) => item.file), ['src/menu.ts']);
  assert.deepEqual(own.map((item) => [item.file, item.why]), [
    ['src/index.ts', undefined],
    ['src/price.ts', undefined],
    ['src/cart.ts', 'it imports your ./price'],
    ['src/page.ts', 'it imports your price'],
    [null, undefined],
    ['src/menu.ts', 'a test that ran and failed'],
    ['src/menu.ts', 'it names your price'],
  ]);
  assert.deepEqual(outsideText(outside), ['src/menu.ts · 1 failure · uncommitted and not named; if it is yours, name it with --files']);
  assert.deepEqual(uncheckedBehind([{ suite: 'src/a.test.ts' }, { code: 1005 }, { code: 2304 }]), ['src/a.test.ts', 'the types (a syntax error stops tsc before them)']);
  // A config is what every file is checked with.
  writeFileSync(join(root, 'tsconfig.json'), '{}');
  assert.match(sorter(root, ['src/price.ts', 'tsconfig.json']).sort(['src/menu.ts']).own[0].why, /tsconfig\.json changed/);
  // With no names given everything uncommitted is the change.
  assert.equal(sorter(root, ['src/price.ts', 'src/menu.ts'], { named: false }).sort(['src/menu.ts']).own.length, 1);
});

test('claims say whose a file is: another session\'s is outside, the session\'s own never', { skip }, (t) => {
  const root = repo(t, { ...SHOP, '.claude/hecpack/config.json': { modules: { claims: true } } });
  commit(root);
  for (const path of ['src/price.ts', 'src/cart.ts', 'src/menu.ts']) writeFileSync(join(root, path), `${SHOP[path]}const x = 1;\n`);
  const at = (path) => [{ path, glob: false, folder: false }];
  claim(root, { session: 'other-session', wanted: at('src/menu.ts'), note: 'the menu' });
  claim(root, { session: 'mine', wanted: at('src/cart.ts'), note: 'the cart' });
  const { outside, own } = sorter(root, ['src/price.ts']).sort(['src/menu.ts'], ['src/cart.ts']);
  assert.deepEqual(outsideText(outside), ['src/menu.ts · 1 failure · session other-se «the menu»']);
  assert.deepEqual(own.map((item) => item.file), ['src/cart.ts']);
  // Git's whole list leaves out what the others claim.
  const all = sorter(root, ['src/price.ts', 'src/cart.ts', 'src/menu.ts'], { named: false });
  assert.deepEqual(all.mine, ['src/price.ts', 'src/cart.ts']);
  assert.equal(all.sort(['src/menu.ts']).outside.length, 1);
});

test('the command: a neighbour\'s failure is OUTSIDE and passes, one with the change\'s own fails', { skip }, (t) => {
  const root = repo(t, { ...SHOP, 'package.json': { name: 'shop', devDependencies: { typescript: '5' } }, 'tsconfig.json': {}, '.gitignore': 'tmp/\nnode_modules/\n', 'node_modules/.bin/tsc': '#!/bin/sh\ncat errors.log\nexit 2\n', 'errors.log': '' });
  chmodSync(join(root, 'node_modules/.bin/tsc'), 0o755);
  commit(root);
  writeFileSync(join(root, 'src/price.ts'), 'export const price = 2;\n');
  writeFileSync(join(root, 'src/menu.ts'), 'export const menu = gone;\n');
  const run = (log) => {
    writeFileSync(join(root, 'errors.log'), log);
    const { status, stdout } = spawnSync(process.execPath, [join(PLUGIN, 'scripts/validate.mjs'), '--project', root, '--files', 'src/price.ts'], { cwd: root, encoding: 'utf8' });
    rmSync(/logs: (\S+)\)/.exec(stdout)[1], { recursive: true, force: true });
    return { status, stdout };
  };
  const theirs = "src/menu.ts(1,21): error TS2304: Cannot find name 'gone'.\n";
  const outside = run(theirs);
  assert.equal(outside.status, 0, outside.stdout);
  assert.match(outside.stdout, /^OUTSIDE typecheck: .* exit 2, log \S+\n {2}not your change, .*\n {4}src\/menu\.ts · 1 failure · uncommitted and not named; .*\n.*\nvalidate: 0 checks passed, 1 failed OUTSIDE your change \(/);
  const both = run(`${theirs}src/cart.ts(3,21): error TS2349: This expression is not callable.\n`);
  assert.equal(both.status, 1);
  assert.match(both.stdout, /^FAIL typecheck: .*\n {2}src\/cart\.ts:3:21 TS2349: This expression is not callable\.\n {2}outside your change:\n {4}src\/menu\.ts/);
  const syntax = run("src/menu.ts(1,21): error TS1005: ';' expected.\n");
  assert.equal(syntax.status, 3, 'tsc checked no types behind it');
  assert.match(syntax.stdout, /not checked because of it: the types/);
});

test('an old build of a changed package is named, a fresh one is not', { skip }, (t) => {
  const root = repo(t, { ...WORKSPACE, 'libs/ui/dist/index.js': '' });
  const layout = readLayout(root, findWorkspaces(root, readJson(join(root, 'package.json'))));
  const importers = readImporters({ layout, tree: readTree(root), source: createSources(root) });
  const stale = (path) => staleBuilds({ root, layout, importers, files: [{ path, deleted: false }] }).map(staleText);
  const at = (path, seconds) => utimesSync(join(root, path), seconds, seconds);
  at('libs/ui/dist/index.js', 1000);
  at('libs/ui/src/index.ts', 2000);
  assert.match(stale('libs/ui/src/index.ts').join(), /^OLD BUILD libs\/ui: apps\/web reads it from libs\/ui\/dist, built before libs\/ui\/src\/index\.ts changed, .*build libs\/ui and run this again$/);
  assert.deepEqual(stale('libs/core/src/index.ts'), [], 'read from its source');
  at('libs/ui/dist/index.js', 3000);
  assert.deepEqual(stale('libs/ui/src/index.ts'), []);
});

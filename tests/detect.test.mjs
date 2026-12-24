import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { askReason, fileReason } from '../scripts/hooks/guard.mjs';
import { detect, parseYaml } from '../scripts/lib/detect.mjs';
import { catalog, FIXTURES, scratch } from './helpers.mjs';

// Detection of a project made of the given files; an object is written as JSON.
const project = (files) => {
  const root = scratch();
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return { root, ...detect(root, catalog()) };
};

const ids = (result) => result.techs.map((tech) => tech.id);

test('a plain TypeScript + Vite app: techs, script-based validation, src folders', () => {
  const result = detect(join(FIXTURES, 'ts-vite'), catalog());
  assert.deepEqual(ids(result).sort(), ['eslint', 'playwright', 'react', 'typescript', 'vite', 'vitest']);
  assert.deepEqual(result.e2e.map((item) => item.command), ['npm run e2e']);
  assert.equal(result.techs.find((tech) => tech.id === 'react').version, '19.0.0');
  assert.deepEqual(result.validation.map((item) => item.command), ['npx tsc --noEmit', 'npm run lint', 'npm run test']);
  assert.deepEqual(result.workspaces, []);
  assert.deepEqual(result.folders[0].children, ['src/components', 'src/pages']);
  assert.equal(result.claude.claudeMd.length, 0);
});

test('an Nx + Expo monorepo: workspaces, app.json evidence, nx validation, existing Claude setup', () => {
  const result = detect(join(FIXTURES, 'nx-expo'), catalog());
  assert.deepEqual(result.workspaces, ['apps/mobile', 'libs/ui']);
  assert.ok(ids(result).includes('expo') && ids(result).includes('nx') && !ids(result).includes('javascript'));
  assert.ok(result.techs.find((tech) => tech.id === 'expo').evidence.includes('"expo" in apps/mobile/app.json'));
  assert.equal(result.validation[0].command, 'npx nx run-many -t typecheck lint test');
  assert.deepEqual(result.e2e, []);
  assert.equal(result.folders[0].description, 'The phone app');
  assert.deepEqual(result.claude.claudeMd, ['.claude/CLAUDE.md']);
  assert.deepEqual(result.claude.agents, ['reviewer']);
  assert.deepEqual(result.claude.hookEvents, ['UserPromptSubmit']);
});

test('YAML: maps, lists of maps, block scalars, inline and multi-line lists, comments', () => {
  const text = [
    'on: [push, "pull_request"] # both', 'jobs:', '  a:', '    steps:', '    - uses: x/y@v1', '    - name: "Run: all"', '      run: |', '        npm ci', '',
    '        npm test # unit', '    - run: >-', '        npm run', '        lint', 'tags:', '  [', '    l1,', '    smoke,', '  ]', 'plain: a', '  b', 'none:',
  ].join('\n');
  assert.deepEqual(parseYaml(text), {
    on: ['push', 'pull_request'],
    jobs: { a: { steps: [{ uses: 'x/y@v1' }, { name: 'Run: all', run: 'npm ci\n\nnpm test # unit' }, { run: 'npm run lint' }] } },
    tags: ['l1', 'smoke'],
    plain: 'a b',
    none: null,
  });
  assert.deepEqual(parseYaml(''), {});
});

test('checks: the one call, CI jobs, git hooks, workspace scripts, related tests and the full suites', () => {
  const { checks } = project({
    'package.json': {
      name: 'app', workspaces: ['packages/*'],
      scripts: { check: 'npm run lint && npm run typecheck', lint: 'eslint .', typecheck: 'tsc --noEmit', test: 'vitest run', 'test:integration': 'vitest run -c integration.ts' },
      'lint-staged': { '*.ts': ['eslint --fix', 'prettier --write'] },
    },
    'packages/ui/package.json': { name: '@x/ui', scripts: { test: 'jest', dev: 'vite' } },
    'packages/ui/project.json': { name: 'ui', targets: { 'arch-check': {} } },
    '.github/workflows/ci.yml': 'jobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: |\n          npm run lint\n          API_KEY=abc123 npm test\n      - run: npm run test\n        working-directory: ./packages/ui\n',
    '.husky/pre-commit': 'npx lint-staged\n',
    '.husky/pre-push': '#!/bin/sh\n. "$(dirname "$0")/_/husky.sh"\nnpm run test:integration\n',
  });
  assert.deepEqual(checks.oneCall, { command: 'npm run check', script: 'check', covers: ['lint', 'typecheck'], source: 'package.json scripts.check' });
  assert.deepEqual(checks.ci.map(({ command, dir, kinds }) => [command, dir, kinds]), [
    ['npm run lint', '', ['lint']],
    ['API_KEY=… npm test', '', ['test']],
    ['npm run test', 'packages/ui', ['test']],
  ]);
  assert.deepEqual(checks.hooks.filter((item) => item.hook === 'lint-staged').map((item) => [item.command, item.files, item.kinds]), [['eslint --fix', '*.ts', ['lint']], ['prettier --write', '*.ts', ['format']]]);
  assert.deepEqual(checks.workspaces, [{ dir: 'packages/ui', name: 'ui', scripts: [{ name: 'test', kinds: ['test'] }], targets: ['arch-check'], source: ['packages/ui/package.json', 'packages/ui/project.json'] }]);
  assert.deepEqual(checks.related.map((item) => [item.dir, item.command]), [['', 'npx vitest related <files> --run'], ['packages/ui', 'npx jest --findRelatedTests <files>']]);
  assert.deepEqual(checks.fullSuites.prePush.map((item) => [item.command, item.slow]), [['npm run test:integration', true]]);
  assert.deepEqual(checks.fullSuites.ci.map((item) => item.slow), [false, false]);
});

test('checks: a check script around one tool is no one call; lefthook, GitLab and a wrapped command are read', () => {
  const { checks } = project({
    'package.json': { name: 'app', scripts: { check: 'biome check .' } },
    'lefthook.yml': 'pre-push:\n  commands:\n    tests:\n      run: node tools/queue.mjs npx nx run-many -t test\n',
    '.gitlab-ci.yml': 'stages: [test]\nunit:\n  script:\n    - npm ci\n    - npx vitest run --changed main\n',
  });
  assert.equal(checks.oneCall, null);
  assert.deepEqual(checks.hooks.map((item) => [item.hook, item.kinds]), [['pre-push', ['test']]]);
  assert.deepEqual(checks.ci.map((item) => [item.file, item.job, item.kinds]), [['.gitlab-ci.yml', 'unit', ['test']]]);
  assert.deepEqual(checks.fullSuites.ci, []);
  assert.equal(checks.fullSuites.prePush.length, 1);
});

test('Python, Go and Rust get their checks, in a subfolder too', () => {
  const commands = (files) => project(files).validation.map((item) => item.command);
  assert.deepEqual(commands({ 'pyproject.toml': '[tool.ruff]\n[tool.mypy]\n[tool.pytest.ini_options]\n', 'uv.lock': '' }), ['uv run ruff check .', 'uv run mypy .', 'uv run pytest']);
  assert.deepEqual(commands({ 'requirements.txt': 'pytest==8.0\n' }), ['pytest']);
  assert.deepEqual(commands({ 'go.mod': 'module x\n', '.golangci.yml': '' }), ['go vet ./...', 'go test ./...', 'golangci-lint run']);
  assert.deepEqual(commands({ 'Cargo.toml': '[package]\n' }), ['cargo check', 'cargo clippy', 'cargo test']);
  assert.deepEqual(commands({ 'server/go.mod': 'module x\n' }), ['go -C server vet ./...', 'go -C server test ./...']);
});

test('e2e: a runner script of the e2e folder beats the bare tool; projects, servers, tags and emulators', () => {
  const { e2e, e2eFacts, guardSeeds, root } = project({
    'package.json': { name: 'app', workspaces: ['apps/*'], devDependencies: { '@playwright/test': '^1.50.0' } },
    'apps/web-e2e/package.json': { name: 'web-e2e' },
    'apps/web-e2e/run.mjs': '',
    'apps/web-e2e/playwright.config.ts': "export default { // webServer: { command: 'no' }\n  projects: [{ name: 'desktop', use: { a: 1 } }, { name: 'phone' }],\n  webServer: { command: 'npm run dev', url: 'http://localhost:3000' } };",
    'apps/web-e2e/a.spec.ts': "test('opens @smoke', () => {}); test('x', { tag: ['@slow', '@cart'] }, () => {});",
    'apps/web-e2e/maestro/ios/flow.yaml': 'appId: x\ntags:\n  - smoke\n---\n- launchApp\n',
    'firebase.json': { emulators: { auth: { port: 9099 }, ui: { enabled: true } } },
  });
  assert.deepEqual(e2e.map((item) => [item.command, item.platforms]), [['node apps/web-e2e/run.mjs', ['web', 'ios']]]);
  assert.deepEqual(e2eFacts.projects.map((item) => item.name), ['desktop', 'phone']);
  assert.deepEqual(e2eFacts.levels.map((item) => [item.tag, item.runner]).sort(), [['slow', 'playwright'], ['smoke', 'maestro'], ['smoke', 'playwright']]);
  assert.deepEqual(e2eFacts.areas.map((item) => item.tag), ['cart']);
  assert.deepEqual(e2eFacts.needs.map(({ kind, name, command, url, port }) => [kind, name ?? command, url ?? port]).sort(), [['emulator', 'auth', 9099], ['server', 'npm run dev', 'http://localhost:3000']]);
  assert.match(askReason('cd apps && node apps/web-e2e/run.mjs --level 1', root, guardSeeds.ask), /starts the e2e suite/);
  assert.equal(askReason('cat apps/web-e2e/run.mjs', root, guardSeeds.ask), undefined);
});

test('e2e: one root script per platform; helpers of the suite are left out', () => {
  const web = project({ 'package.json': { name: 'app', scripts: { 'e2e:web': 'playwright test', 'e2e:ios': 'maestro test .maestro', 'e2e:ui': 'playwright test --ui', 'e2e:web:debug': 'playwright test --debug' } } });
  const { e2e } = web;
  assert.deepEqual(e2e.map((item) => [item.command, item.platforms, item.runner]), [['npm run e2e:web', ['web'], 'playwright'], ['npm run e2e:ios', ['ios'], 'maestro']]);
  const nx = project({ 'package.json': { name: 'app', devDependencies: { nx: '22.0.0' } }, 'nx.json': { plugins: ['@nx/playwright/plugin'] } });
  const folder = project({ 'package.json': { name: 'app', workspaces: ['apps/*'] }, 'apps/shop-e2e/package.json': { name: '@x/shop-e2e', scripts: { test: 'playwright test' } } });
  assert.deepEqual(folder.e2e.map((item) => item.command), ['npm run test -w apps/shop-e2e']);
  for (const [found, line, asks] of [
    [web, 'npm run e2e:web -- --grep x', true], [web, 'npm run e2e:web:report', false],
    [nx, 'npx nx run-many -t e2e', true], [nx, 'npx nx run shop:e2e', true], [nx, 'npx nx run-many -t test', false],
    [folder, 'npm run test -w apps/shop-e2e', true], [folder, 'npm run test', false],
  ]) assert.equal(!!askReason(line, found.root, found.guardSeeds.ask), asks, line);
});

test('localization: libraries, folders with their shape, languages, the source language and its test', () => {
  const { i18n } = project({
    'package.json': { name: 'app', dependencies: { i18next: '^25.0.0' } },
    'src/i18n/index.ts': "init({ fallbackLng: 'en' })",
    'src/i18n/locales/en/common.json': { a: { b: 'c' } },
    'src/i18n/locales/pt-BR/deep/more.json': { a: 'b' },
    'src/i18n/locales.test.ts': '',
    'android/app/src/main/res/values/strings.xml': '',
    'android/app/src/main/res/values-pt-rBR/strings.xml': '',
    'android/app/src/main/res/values-night/colors.xml': '',
    'src/messages/list.ts': '',
  });
  assert.deepEqual(i18n.libraries, [{ name: 'i18next', version: '25.0.0', source: 'package.json' }]);
  assert.deepEqual(i18n.folders.map(({ shape, languages, keys }) => [shape, languages, keys]), [
    ['android/app/src/main/res/values-<lang>/strings.xml', ['pt-BR'], undefined],
    ['src/i18n/locales/<lang>/**/*.json', ['en', 'pt-BR'], 'nested'],
  ]);
  assert.deepEqual(i18n.languages, ['en', 'pt-BR']);
  assert.deepEqual(i18n.sourceLanguage, { language: 'en', source: 'src/i18n/index.ts' });
  assert.deepEqual(i18n.tests, ['src/i18n/locales.test.ts']);
  const unsure = project({ 'messages/en.json': {}, 'messages/de.json': {} }).i18n;
  assert.equal(unsure.sourceLanguage, null);
  assert.equal(project({ 'package.json': { name: 'x' } }).i18n, null);
});

test('design: tokens, icons, Storybook, the shared UI folder and Figma links', () => {
  const vars = Array.from({ length: 9 }, (_, i) => '--c' + i + ': red;').join(' ');
  const { design } = project({
    'package.json': { name: 'app', workspaces: ['packages/*'], dependencies: { 'lucide-react': '^0.500.0', '@mui/material': '7.0.0' } },
    'packages/ui/package.json': { name: 'ui' },
    'packages/ui/src/Button.tsx': '',
    'src/components/A.tsx': '', 'src/components/B.tsx': '',
    'tailwind.config.ts': '', 'src/theme/colors.ts': 'export const colors = {}', 'src/auth/tokens.ts': 'export const refresh = 1',
    'src/global.css': ':root { ' + vars + ' }',
    '.storybook/main.ts': '',
    'docs/design.md': 'See https://www.figma.com/design/AbC123/App?node-id=1-2&t=secret',
  });
  assert.deepEqual(design.tokens.map((item) => [item.kind, item.path]), [['config', 'tailwind.config.ts'], ['theme', 'src/theme'], ['css', 'src/global.css']]);
  assert.deepEqual([design.icons[0].name, design.libraries[0].name], ['lucide-react', '@mui/material']);
  assert.deepEqual(design.storybook, { source: '.storybook/main.ts' });
  assert.deepEqual(design.sharedUi.map((item) => item.path), ['packages/ui', 'src/components']);
  assert.deepEqual(design.figma, [{ url: 'https://www.figma.com/design/AbC123/App', source: 'docs/design.md' }]);
});

test('release: environments and env files by name, deploy jobs, migrations, versioning; the guard seeds match', () => {
  const { release, guardSeeds, root } = project({
    'package.json': { name: 'app', private: false, version: '1.0.0' },
    '.firebaserc': { projects: { prod: 'app-prod' } }, 'firebase.json': {},
    '.env.local': 'SECRET=do-not-read',
    '.changeset/config.json': {},
    'prisma/migrations/1_init/migration.sql': '',
    '.github/workflows/deploy.yml': 'jobs:\n  ship:\n    environment:\n      name: production\n    steps:\n      - run: npx firebase deploy --token abc\n',
  });
  assert.deepEqual(release.environments.map((item) => item.name), ['prod', 'production']);
  assert.deepEqual(release.envFiles, ['.env.local']);
  assert.deepEqual(release.deployJobs, [{ file: '.github/workflows/deploy.yml', job: 'ship', environment: 'production', by: 'npx firebase deploy --token …' }]);
  assert.deepEqual(release.migrations, [{ tool: 'prisma', path: 'prisma/migrations' }]);
  assert.deepEqual(release.versioning.map((item) => item.tool), ['changesets']);
  assert.deepEqual(release.published, [{ name: 'app', source: 'package.json' }]);
  assert.equal(release.live.likely, true);
  assert.doesNotMatch(JSON.stringify(release), /do-not-read|abc/);
  const asks = (line) => !!askReason(line, root, guardSeeds.ask);
  assert.deepEqual(['npx firebase deploy --only hosting', 'npx prisma migrate deploy', 'firebase deploy --dry-run', 'firebase emulators:start'].map(asks), [true, true, false, false]);
  assert.deepEqual(guardSeeds.files, ['.env*', '.github/workflows/**', 'prisma/migrations/**']);
  for (const path of ['.env.local', '.github/workflows/deploy.yml', 'prisma/migrations/2/migration.sql']) assert.ok(fileReason(root, { file_path: join(root, path) }, guardSeeds.files), path);
  assert.equal(project({ 'package.json': { name: 'x', private: true } }).release.live.likely, false);
});

test('pins: overrides, patches of every tool and exact versions, unless exact is the policy', () => {
  const { pins } = project({
    'package.json': { name: 'app', dependencies: { a: '1.2.3', b: '^2.0.0' }, overrides: { c: '1.0.0', d: { '.': '2.0.0', e: '3.0.0' } }, resolutions: { f: 'patch:f@npm%3A1.0.0#x' } },
    'pnpm-workspace.yaml': "overrides:\n  '@s/g': 4.0.0\n",
    'patches/@s+name+1.0.0.patch': '', 'patches/a++b+2.0.0.patch': '', 'patches/@s__pnpm@3.0.0.patch': '', '.yarn/patches/left-pad-npm-1.3.0-ab12.patch': '',
  });
  assert.deepEqual(pins.overrides.map((item) => [item.name, item.version]), [['c', '1.0.0'], ['d', '2.0.0'], ['d > e', '3.0.0'], ['@s/g', '4.0.0']]);
  assert.deepEqual(pins.patches.map((item) => [item.name, item.version]).sort(), [['@s/name', '1.0.0'], ['@s/pnpm', '3.0.0'], ['b', '2.0.0'], ['left-pad', '1.3.0']]);
  assert.deepEqual(pins.exact, [{ name: 'a', version: '1.2.3', source: 'package.json' }]);
  const exact = project({ 'package.json': { name: 'app', dependencies: { a: '1.2.3' } }, '.npmrc': 'save-exact=true\n' }).pins;
  assert.deepEqual([exact.exact, exact.saveExact], [[], true]);
});

test('a workspace with pnpm: its exec form, catalog versions, the e2e script of an app, and what a yarn project runs', () => {
  const result = project({
    'package.json': { name: 'mono', devDependencies: { turbo: '^2.3.0', typescript: '^5.7.0' } }, 'pnpm-lock.yaml': '', 'turbo.json': { tasks: { typecheck: {}, test: {} } },
    'pnpm-workspace.yaml': 'packages:\n  - "apps/*"\ncatalog:\n  react: ^19.1.0\ncatalogs:\n  build:\n    vite: ^6.2.0\nonlyBuiltDependencies:\n  - docs\n', 'docs/package.json': { name: 'docs' },
    'apps/web/package.json': { name: '@acme/web', scripts: { e2e: 'playwright test', start: 'vite' }, dependencies: { react: 'catalog:', vite: 'catalog:build', zustand: 'workspace:*' }, devDependencies: { '@playwright/test': '^1.49.0' } },
    'apps/web/playwright.config.ts': '', 'apps/web/run.mjs': '',
  });
  assert.deepEqual(result.workspaces, ['apps/web']);
  assert.deepEqual(['react', 'vite', 'zustand'].map((id) => result.techs.find((tech) => tech.id === id).version), ['19.1.0', '6.2.0', undefined]);
  assert.equal(result.validation[0].command, 'pnpm exec turbo run typecheck test');
  assert.deepEqual(result.e2e.map((item) => [item.command, item.dir]), [['pnpm --filter @acme/web run e2e', 'apps/web']]);
  assert.ok(askReason('pnpm --filter @acme/web run e2e', result.root, result.guardSeeds.ask));
  const yarn = project({ 'package.json': { devDependencies: { typescript: '~5.6.3', 'vue-tsc': '2', '@playwright/test': '1' }, dependencies: { react: '^18 || ^19' } }, 'yarn.lock': '', 'tsconfig.json': {} });
  assert.deepEqual([yarn.validation[0].command, yarn.e2e[0].command], ['yarn vue-tsc --noEmit', 'yarn playwright test']);
  assert.equal(yarn.techs.find((tech) => tech.id === 'react').version, '18');
  assert.ok(askReason('yarn playwright test', yarn.root, yarn.guardSeeds.ask));
});

test('a unit suite under its own name is the test check, unless a script is just test', () => {
  const tests = (scripts) => project({ 'package.json': { scripts } }).validation.map((item) => item.command);
  assert.deepEqual(tests({ 'test:unit': 'vitest', 'test:e2e': 'playwright test', 'test:integration': 'vitest -c it' }), ['npm run test:unit']);
  assert.deepEqual(tests({ 'test:unit': 'vitest', test: 'vitest run' }), ['npm run test']);
});

test('an e2e project whose targets start the suites: one entry per target, helpers left out', () => {
  const run = (command) => ({ executor: 'nx:run-commands', options: { command } });
  const result = project({
    'package.json': { workspaces: ['apps/*'] }, 'nx.json': {},
    'apps/shop-e2e/package.json': { name: '@acme/e2e', nx: { targets: { web: run('playwright test'), ios: run('node ios/run.mjs'), 'web-server': run('vite'), lint: {} } } },
    'apps/shop-e2e/maestro/a.yaml': 'appId: x\n---\n',
  });
  assert.deepEqual(result.e2e.map((item) => [item.command, item.platforms]), [['npx nx run @acme/e2e:web', ['web']], ['npx nx run @acme/e2e:ios', ['ios']]]);
  const asks = (command) => Boolean(askReason(command, result.root, result.guardSeeds.ask));
  assert.deepEqual(['npx nx run @acme/e2e:web', 'npx nx run @acme/e2e:web-server', 'npx nx run api:test'].map(asks), [true, false, false]);
});

test('a Python service: name, versions, frameworks, its environment, checks as configured, alembic by its ini', () => {
  const result = project({
    'pyproject.toml': '[project]\nname = "billing"\nrequires-python = ">=3.12,<4"\ndependencies = ["fastapi[standard]>=0.115", "SQLAlchemy>=2.0"]\n\n[dependency-groups]\ndev = ["pytest>=8", "ruff", "mypy"]\n\n[tool.mypy]\nfiles = ["src"]\n',
    'uv.lock': '', 'alembic.ini': '[alembic]\nscript_location = %(here)s/migrations\n', 'migrations/env.py': '', 'migrations/versions/0001_a.py': '',
    'src/billing/__init__.py': '', 'src/billing/api/a.py': '', 'src/billing/services/a.py': '', 'tests/test_a.py': '',
    '.github/workflows/ci.yml': 'jobs:\n  test:\n    steps:\n      - run: uv run pytest -q\n',
  });
  assert.equal(result.name, 'billing');
  assert.deepEqual(result.techs.map((tech) => [tech.id, tech.version]), [['python', '3.12'], ['fastapi', '0.115'], ['sqlalchemy', '2.0'], ['pytest', '8']]);
  assert.deepEqual(result.validation.map((item) => item.command), ['uv run ruff check .', 'uv run mypy', 'uv run pytest']);
  assert.deepEqual(result.checks.ci.map((item) => item.kinds), [['test']]);
  assert.deepEqual(result.folders[0].children, ['src/billing/api', 'src/billing/services']);
  assert.deepEqual(result.release.migrations, [{ tool: 'alembic', path: 'migrations/versions' }]);
  assert.deepEqual(['uv run alembic upgrade head', 'alembic downgrade -1', 'alembic history'].map((command) => Boolean(askReason(command, result.root, result.guardSeeds.ask))), [true, true, false]);
  const django = project({ 'requirements.txt': 'Django==5.1.2  # web\n', 'manage.py': '' });
  assert.deepEqual([django.techs.find((tech) => tech.id === 'django').version, django.validation.map((item) => item.command)], ['5.1.2', ['python manage.py test']]);
});

test('a Go service: the module name, versions, its router, the folders inside cmd and internal, tests seen', () => {
  const result = project({ 'go.mod': 'module github.com/acme/ship/v2\n\ngo 1.23\n\nrequire (\n\tgithub.com/go-chi/chi/v5 v5.1.0\n\tgithub.com/gin-gonic/gin v1.0.0 // indirect\n)\n', 'cmd/ship/main.go': '', 'internal/store/store.go': '', 'internal/store/store_test.go': '' });
  assert.equal(result.name, 'ship');
  assert.deepEqual(result.techs.map((tech) => [tech.id, tech.version]), [['go', '1.23'], ['chi', '5.1.0']]);
  assert.deepEqual(result.folders[0].children, ['cmd/ship', 'internal/store']);
  assert.equal(result.hasTests, true);
});

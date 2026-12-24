import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { contextTree } from '../scripts/lib/context-tree.mjs';
import { collapse, composeRecipe, pickRepresentatives, recipeStatus } from '../scripts/lib/patterns.mjs';
import { parseOptions, readDrafts, run } from '../scripts/patterns.mjs';
import { claudeHome, FIXTURES, PLUGIN, scratch } from './helpers.mjs';

const lines = (count) => 'export const x = 1;\n'.repeat(count);

// A fixture copied to a scratch folder with code files added; times sets mtimes (seconds ago) so recency is known.
const project = (fixture, files, times = {}) => {
  const root = scratch();
  cpSync(join(FIXTURES, fixture), root, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const now = Date.now() / 1000;
  for (const [path, ago] of Object.entries(times)) utimesSync(join(root, path), now - ago, now - ago);
  return root;
};

const VITE = {
  'src/components/Button.tsx': lines(30),
  'src/components/Card.tsx': lines(32),
  'src/components/Modal.tsx': lines(200),
  'src/components/index.ts': "export * from './Button';\n",
  'src/components/Button.test.tsx': lines(12),
  'src/pages/Home.tsx': lines(40),
  'src/pages/About.tsx': lines(20),
  'src/pages/Settings.tsx': lines(60),
  'src/hooks/useUser.ts': lines(15),
  'src/hooks/useCart.ts': lines(15),
  'src/api/client.ts': lines(25),
  'src/api/users.ts': lines(25),
  'src/api/orders.ts': lines(25),
  'e2e/home.spec.ts': lines(20),
  'e2e/cart.spec.ts': lines(20),
  'e2e/login.spec.ts': lines(20),
};

test('ts-vite: role folders by name, unit tests by file name, e2e apart, small roles listed in one line', () => {
  const root = project('ts-vite', VITE, { 'src/components/Modal.tsx': 10, 'src/components/Button.tsx': 100, 'src/components/Card.tsx': 1000 });
  const listing = run({ root });
  const byId = Object.fromEntries(listing.roles.map((role) => [role.id, role]));
  assert.deepEqual(Object.keys(byId).sort(), ['api', 'components', 'e2e', 'hooks', 'screens']);
  assert.deepEqual(byId.screens.paths, ['src/pages/**/*']);
  assert.deepEqual(byId.components.paths, ['src/components/**/*']);
  assert.equal(byId.components.files, 4, 'the test file is not a component');
  assert.equal(byId.components.tested, 1);
  assert.deepEqual(byId.e2e.paths, ['e2e/**/*']);
  assert.equal(byId.e2e.files, 3);
  assert.equal(byId.components.rule, '.claude/rules/hecpack/components.md');
  assert.equal(byId.components.status, 'missing');
  // One unit test (the e2e specs are not unit tests): too few for a recipe.
  assert.deepEqual(listing.small.map((role) => [role.id, role.files]), [['tests', 1]]);
  assert.deepEqual(listing.small.find((role) => role.id === 'tests').paths, ['**/*.test.tsx']);
  assert.ok(!existsSync(join(root, '.claude')), 'the listing writes nothing');
});

test('two files of the main type make a recipe; a smaller role is listed in full when named', () => {
  const root = project('ts-vite', { 'src/components/Button.tsx': lines(30), 'src/components/index.ts': "export * from './Button';\n", 'src/hooks/useA.ts': lines(12), 'src/hooks/useB.ts': lines(12) });
  const listing = run({ root });
  assert.deepEqual([listing.roles.map((role) => role.id), listing.small.map((role) => role.id)], [['hooks'], ['components']], 'a barrel does not count');
  const [named] = run({ root, refresh: 'components' }).roles;
  assert.equal(named.representatives[0].path, 'src/components/Button.tsx');
});

test('the drafts come from a file', () => {
  const root = project('ts-vite', VITE);
  const file = join(scratch(), 'drafts.json');
  writeFileSync(file, '{"hooks": "# Hooks"}');
  const options = parseOptions(['--project', root, '--write', '--drafts', file]);
  assert.equal(options.draftsFile, file);
  assert.deepEqual(run({ ...options, drafts: readDrafts(file) }).written.map((item) => item.result), ['written']);
  writeFileSync(file, '{');
  assert.throws(() => readDrafts(file), /drafts\.json are not valid JSON/);
  assert.throws(() => parseOptions(['--drafts', file]), /goes with --write/);
});

test('representatives: typical size first, no barrel or outlier, with their test', () => {
  const root = project('ts-vite', VITE, { 'src/components/Modal.tsx': 10, 'src/components/Button.tsx': 100, 'src/components/Card.tsx': 1000 });
  const components = run({ root }).roles.find((role) => role.id === 'components');
  assert.deepEqual(components.representatives.map((item) => item.path), ['src/components/Card.tsx', 'src/components/Button.tsx']);
  assert.equal(components.representatives[1].test, 'src/components/Button.test.tsx');
  assert.deepEqual(components.lines, { median: 32, max: 200 });

  const items = [
    { path: 'a/One.tsx', lines: 40, updated: 1 },
    { path: 'a/Two.tsx', lines: 41, updated: 5 },
    { path: 'b/Three.tsx', lines: 39, updated: 3 },
    { path: 'c/four.ts', lines: 40, updated: 9 },
    { path: 'd/Huge.tsx', lines: 900, updated: 10 },
    { path: 'e/index.ts', lines: 40, updated: 10 },
  ];
  // The main file type (.tsx) only, near the median, recent; a second folder before a second file of one folder.
  assert.deepEqual(pickRepresentatives(items, 2).map((item) => item.path), ['a/Two.tsx', 'b/Three.tsx']);
});

test('nx-expo: package folders, route folders, one glob for alike folders across packages, yaml flows', () => {
  const root = project('nx-expo', {
    'apps/mobile/package.json': JSON.stringify({ name: '@demo/mobile', dependencies: { 'expo-router': '6.0.0' } }),
    'apps/mobile/src/app/_layout.tsx': lines(20),
    'apps/mobile/src/app/index.tsx': lines(12),
    'apps/mobile/src/app/trips.tsx': lines(12),
    'apps/mobile/src/screens/HomeScreen.tsx': lines(50),
    'apps/mobile/src/screens/TripScreen.tsx': lines(55),
    'apps/mobile/src/screens/ProfileScreen.tsx': lines(45),
    'libs/ui/src/Button.tsx': lines(30),
    'libs/ui/src/Button.ios.tsx': lines(30),
    'libs/ui/src/Text.tsx': lines(20),
    'libs/trips/src/hooks/useTrip.ts': lines(20),
    'libs/people/src/hooks/usePerson.ts': lines(20),
    'libs/people/src/hooks/usePeople.ts': lines(20),
    'apps/mobile-e2e/flows/home.yaml': 'appId: demo\n---\n- launchApp\n',
    'apps/mobile-e2e/flows/trip.yaml': 'appId: demo\n---\n- launchApp\n',
    'apps/mobile-e2e/flows/login.yaml': 'appId: demo\n---\n- launchApp\n',
  });
  const byId = Object.fromEntries(run({ root }).roles.map((role) => [role.id, role]));
  assert.deepEqual(byId.routes.paths, ['apps/mobile/src/app/**/*']);
  assert.deepEqual(byId.screens.paths, ['apps/mobile/src/screens/**/*']);
  assert.deepEqual(byId.components.paths, ['libs/ui/**/*']);
  assert.deepEqual(byId.hooks.paths, ['libs/*/src/hooks/**/*']);
  assert.deepEqual(byId.e2e.paths, ['apps/mobile-e2e/**/*']);
  assert.equal(byId.e2e.files, 3);
  assert.ok(!existsSync(join(root, '.claude/rules')), 'the listing writes nothing');
});

test('globs: alike folders collapse into one, too many become one per name', () => {
  assert.deepEqual(collapse(['libs/a/src/hooks', 'libs/b/src/hooks', 'src/hooks']), ['libs/*/src/hooks', 'src/hooks']);
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name, i) => `${name}${'/x'.repeat(i)}/store`);
  assert.deepEqual(collapse(many), ['**/store']);
  assert.throws(() => run({ root: scratch(), refresh: 'widgets' }), /unknown role/);
});

test('a recipe is written only with --write, marked so an edit shows, and an edited one is kept unless --force', () => {
  const root = project('ts-vite', VITE);
  const drafts = { components: '# Components\n\nExemplars: `src/components/Card.tsx`.\n', screens: { body: '# Screens\n', paths: ['src/pages/*.tsx'] } };
  assert.throws(() => run({ root, write: true, drafts: { ...drafts, widgets: '# W\n' } }), /no widgets role/);
  assert.ok(!existsSync(join(root, '.claude/rules')), 'a bad draft writes nothing at all');

  const first = run({ root, write: true, drafts, date: '2026-12-08' });
  assert.deepEqual(first.written.map((item) => item.result), ['written', 'written']);
  const file = join(root, '.claude/rules/hecpack/components.md');
  const text = readFileSync(file, 'utf8');
  assert.match(text, /^---\npaths:\n {2}- "src\/components\/\*\*\/\*"\nhecpack: "patterns 2026-12-08 sha256:[0-9a-f]{12}"\n---\n# Components\n/);
  assert.match(readFileSync(join(root, '.claude/rules/hecpack/screens.md'), 'utf8'), /- "src\/pages\/\*\.tsx"/);
  assert.equal(recipeStatus(text), 'generated');
  assert.equal(run({ root }).roles.find((role) => role.id === 'components').status, 'generated');

  // Claude Code reads the folder recursively and loads the rule by path: the context page counts it so.
  const tree = contextTree({ root, claudeHome: claudeHome(), pluginRoot: PLUGIN });
  assert.deepEqual(tree.pathRules.find((rule) => rule.p === '.claude/rules/hecpack/components.md').globs, ['src/components/**/*']);

  writeFileSync(file, text.replace('Exemplars', 'Copy'));
  assert.equal(run({ root, refresh: 'components' }).roles[0].status, 'edited');
  const again = run({ root, refresh: 'components', write: true, drafts: { components: '# Components\n\nnew\n' }, date: '2026-12-09' });
  assert.deepEqual(again.written, [{ id: 'components', path: '.claude/rules/hecpack/components.md', result: 'kept' }]);
  assert.match(readFileSync(file, 'utf8'), /Copy/);
  const forced = run({ root, refresh: 'components', write: true, force: true, drafts: { components: '# Components\n\nnew\n' }, date: '2026-12-09' });
  assert.equal(forced.written[0].result, 'written');
  assert.match(readFileSync(file, 'utf8'), /new/);
  const same = run({ root, write: true, drafts: { components: '# Components\n\nnew\n' }, date: '2026-12-10' });
  assert.equal(same.written[0].result, 'same', 'only the date differs');
  assert.equal(recipeStatus(composeRecipe({ paths: ['a/**/*'], body: '# A', date: '2026-12-08' })), 'generated');
  assert.equal(recipeStatus('# Hand-written\n'), 'edited');
});

test('other languages: Python and Go files and tests count, package markers are no representatives', () => {
  const root = project('ts-vite', {
    'svc/services/__init__.py': '', 'svc/services/cart.py': 'x = 1\n', 'svc/services/order.py': 'x = 1\n', 'svc/api/order.py': 'x = 1\n',
    'tests/conftest.py': '', 'tests/test_cart.py': '', 'tests/test_order.py': '', 'store/store.go': '', 'store/store_test.go': '',
  });
  const byId = Object.fromEntries(run({ root }).roles.map((role) => [role.id, role]));
  assert.deepEqual(byId.api.representatives.map((item) => [item.path, item.test]).sort(), [['svc/api/order.py', undefined], ['svc/services/cart.py', 'tests/test_cart.py']]);
  assert.equal(byId.api.tested, 1, 'two files called order: whose test it is cannot be told');
  assert.deepEqual([byId.tests.files, byId.tests.paths], [3, ['**/*_test.go', '**/test_*.py']]);
});

test('a test in a folder of tests is found by name; Vue composables keep their name', () => {
  const root = project('ts-vite', {
    'src/services/cart.ts': lines(12), 'src/services/order.ts': lines(12), 'test/cart.test.ts': lines(3),
    'src/composables/useA.ts': lines(12), 'src/composables/useB.ts': lines(12),
  });
  const byId = Object.fromEntries(run({ root }).roles.map((role) => [role.id, role]));
  assert.equal(byId.api.tested, 1);
  assert.equal(byId.api.representatives.find((item) => item.path.endsWith('cart.ts')).test, 'test/cart.test.ts');
  assert.equal(byId.hooks.label, 'Composables');
});

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { summarize } from '../scripts/lib/map.mjs';
import { parseOptions, run } from '../scripts/map.mjs';

const skip = !loadTypeScript(process.cwd()) && 'no TypeScript package to parse with (npm i -g typescript or HECPACK_TYPESCRIPT)';

const FILES = {
  'package.json': JSON.stringify({ name: 'demo', workspaces: ['libs/*'], dependencies: { 'react-native': '0.81.0' } }),
  'libs/ui/package.json': JSON.stringify({ name: '@demo/ui', main: './src/index.ts' }),
  'libs/ui/src/index.ts': "export * from './card/Card';\nexport type { CardProps } from './card/Card';\nexport { default as Row } from './Row';\nexport * from 'outside';\n",
  'libs/ui/src/card/Card.tsx': "import { x } from 'y';\n\nexport interface CardProps { a: 1 }\n\n// A card with a title. More words.\nexport const Card = () => x;\n\nexport type Size = 's';\n",
  'libs/ui/src/card/Card.ios.tsx': 'export const Card = 2;\n',
  'libs/ui/src/card/Card.test.tsx': 'export const nope = 1;\n',
  'libs/ui/src/Row.tsx': '// A row of a list.\nfunction Row() {}\n\nexport default Row;\n',
};

const repo = (t, files) => {
  const root = mkdtempSync(join(tmpdir(), 'map-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const map = (root, path, options) => run({ root, paths: [path], ...options });

test('a package lists its entry first, then its modules with the first sentence of each comment', { skip }, (t) => {
  const root = repo(t, FILES);
  const expected = [
    'libs/ui/',
    "  entry libs/ui/src/index.ts exports: Card, Size, Row, * from 'outside'",
    '  src/',
    '    index.ts',
    '      re-exports ./card/Card, ./Row, outside',
    '    Row.tsx',
    '      default — A row of a list.',
    '    card/',
    '      Card.tsx (+ ios)',
    '        Card — A card with a title.',
    '        type Size',
    '3 modules, 3 exports, 1 without a comment (--missing lists them)',
  ];
  assert.deepEqual(map(root, 'libs/ui'), { exitCode: 0, lines: expected });
  assert.deepEqual(map(root, '@demo/ui').lines, expected);
});

test('--missing prints only the exports without a comment', { skip }, (t) => {
  assert.deepEqual(map(repo(t, FILES), 'libs/ui', { missing: true }).lines, [
    'libs/ui/src/card/Card.tsx: Size (line 8)',
    '1 export without a comment in 1 module of 3',
  ]);
});

test('a comment belongs to an export only when it sits right above it', { skip }, (t) => {
  const root = repo(t, {
    'src/a.ts': "#!/usr/bin/env node\n// What the file is for.\n\nexport const a = 1;\n\n// Sums.\n// eslint-disable-next-line no-undef\nexport function sum(a: string): string;\nexport function sum(a: number): number;\nexport function sum(a: any) { return a; }\n\n/**\n * Both names.\n * @param x none\n */\nconst both = 1;\nexport { both, both as other };\n",
  });
  assert.deepEqual(map(root, 'src/a.ts').lines, [
    'a.ts — What the file is for.',
    '  a',
    '  sum — Sums.',
    '  both — Both names.',
    '  other — Both names.',
    '1 module, 4 exports, 1 without a comment (--missing lists them)',
  ]);
});

test('JavaScript modules: CommonJS exports, and one declaration under two names is missing once', { skip }, (t) => {
  const root = repo(t, {
    'lib/a.js': '// Adds.\nconst add = 1;\nmodule.exports = { add, two: 2 };\n',
    'lib/b.cjs': '// Reads it.\nexports.read = () => 1;\n',
    'lib/c.jsx': 'export const C = 1;\nexport default C;\n',
  });
  assert.deepEqual(map(root, 'lib').lines, [
    'lib/',
    '  a.js',
    '    add — Adds.',
    '    two',
    '  b.cjs',
    '    read — Reads it.',
    '  c.jsx',
    '    C',
    '    default',
    '3 modules, 5 exports, 2 without a comment (--missing lists them)',
  ]);
});

test('a large folder folds its subfolders, --all opens them', { skip }, (t) => {
  const files = { 'src/top.ts': 'export const top = 1;\n', 'src/index.ts': "export * from './many/m0';\n" };
  for (let i = 0; i < 41; i += 1) files['src/many/m' + i + '.ts'] = '// Number.\nexport const m' + i + ' = 1;\n';
  const root = repo(t, files);
  assert.ok(map(root, '.').lines.some((line) => line.startsWith('    many/ (41): ')));
  const { lines } = map(root, 'src');
  assert.deepEqual(lines.slice(0, 3), ['src/', '  entry src/index.ts exports:', '    m0 — Number.']);
  assert.ok(lines.some((line) => /^ {2}many\/ \(41\): m0, .*, … \+33$/.test(line)), lines.join('\n'));
  assert.ok(map(root, 'src', { all: true }).lines.includes('      m40 — Number.'));
});

test('re-exports that point at each other end', { skip }, (t) => {
  const root = repo(t, { 'src/index.ts': "export * from './b';\nexport const a = 1;\n", 'src/b.ts': "export * from './index';\nexport const b = 1;\n" });
  assert.match(map(root, 'src').lines[1], /exports: a, b$/);
});

test('components in their own file formats are listed by name', { skip }, (t) => {
  const root = repo(t, { 'src/Foo.svelte': '<script>\nexport let title;\n</script>\n', 'src/Bar.vue': '<template/>\n' });
  assert.deepEqual(map(root, 'src').lines, ['src/', '  Bar.vue', '  Foo.svelte', '2 modules, 0 exports']);
});

test('without TypeScript the files are listed and the output says why', (t) => {
  const root = repo(t, FILES);
  const { exitCode, lines } = map(root, 'libs/ui/src/card', { parse: false });
  assert.equal(exitCode, 0);
  assert.deepEqual(lines.slice(0, 3), ['libs/ui/src/card/', '  Card.tsx (+ ios)', '1 module']);
  assert.match(lines[3], /file names only.*TypeScript/);
  assert.equal(map(root, 'libs/ui', { parse: false, missing: true }).exitCode, 2);
});

test('an unknown path is refused, the other paths are still mapped', (t) => {
  const root = repo(t, FILES);
  const { exitCode, lines } = run({ root, paths: ['libs/none', 'libs/ui'], parse: false });
  assert.equal(exitCode, 2);
  assert.match(lines[0], /^map: no folder.*libs\/none$/);
  assert.equal(lines[1], 'libs/ui/');
});

test('paths are read from the working directory, else from the project', (t) => {
  const root = repo(t, FILES);
  const cwd = join(root, 'libs/ui');
  const { paths } = parseOptions(['--project', root, 'src', 'libs/ui', '@demo/ui'], cwd);
  assert.deepEqual(paths, ['libs/ui/src', 'libs/ui', '@demo/ui']);
  assert.throws(() => parseOptions(['--missing'], cwd), /expected a folder/);
});

test('summarize keeps the first sentence and drops markers and tags', () => {
  assert.equal(summarize('/** Picks one, e.g. the first. Then more. */'), 'Picks one, e.g. the first.');
  assert.equal(summarize('// Reads v1.2 files'), 'Reads v1.2 files');
  assert.equal(summarize('/**\n * @param a none\n */'), '');
  assert.equal(summarize('/** @deprecated Use b. */'), 'Deprecated: Use b.');
  assert.equal(summarize('// ' + 'a'.repeat(300)).length, 160);
});

test('Python and Go need no TypeScript: public declarations with their docstring or comment; other languages by name', (t) => {
  const root = repo(t, {
    'src/shop/__init__.py': '',
    'src/shop/cart.py': '"""Cart rules.\n\nMore."""\n\n\nclass Cart:\n    # note\n    """A cart. More."""\n\n    def add(self): ...\n\n\nasync def total(\n    items: dict[str, int],\n) -> int:\n    """Sums the cart."""\n\n\ndef _private(): ...\n\n\ndef bare(): ...\n',
    'tests/test_cart.py': 'def test_it(): ...\n',
    'store/store.go': '// Package store keeps orders.\npackage store\n\n// Open connects. More.\nfunc Open() {}\n\n// Get finds one.\nfunc (s *Store) Get() {}\n\nfunc (s *hidden) Get() {}\n\nfunc private() {}\n\ntype Store struct{}\n',
    'store/store_test.go': 'package store\n',
    'app/cart.rb': 'class Cart\nend\n',
  });
  const files = (path) => map(root, path, { parse: false }).lines;
  assert.deepEqual(files('src/shop'), ['src/shop/', '  __init__.py', '  cart.py — Cart rules.', '    Cart — A cart.', '    total — Sums the cart.', '    bare', '2 modules, 3 exports, 1 without a comment (--missing lists them)']);
  assert.deepEqual(files('store'), ['store/', '  store.go — Package store keeps orders.', '    Open — Open connects.', '    Store.Get — Get finds one.', '    Store', '1 module, 3 exports, 1 without a comment (--missing lists them)']);
  assert.deepEqual(files('app'), ['app/', '  cart.rb', '.rb files are listed by name only', '1 module']);
  assert.deepEqual(map(root, 'src/shop', { parse: false, missing: true }).lines[0], 'src/shop/cart.py: bare (line 22)');
});

test('a folded folder is named by its code, not by its config files', { skip }, (t) => {
  const many = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`libs/a/src/f${i}.ts`, `export const f${i} = 1;\n`]));
  const root = repo(t, { ...many, 'libs/a/jest.config.ts': 'export default {};\n', 'libs/a/eslint.config.mjs': 'export default [];\n' });
  assert.match(map(root, 'libs').lines[1], /^ {2}a\/ \(43\): f0, /);
});

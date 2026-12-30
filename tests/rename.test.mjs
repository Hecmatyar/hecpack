import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { claim } from '../scripts/lib/claims.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { findWorkspaces, readJson } from '../scripts/lib/detect.mjs';
import { readLayout } from '../scripts/lib/layout.mjs';
import { rename } from '../scripts/lib/move/rename.mjs';
import { parseOptions } from '../scripts/move.mjs';
import { PLUGIN } from './helpers.mjs';

const skip = !loadTypeScript(process.cwd()) && 'no TypeScript package to parse with (npm i -g typescript or HECPACK_TYPESCRIPT)';

const CONFIG = JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler', target: 'es2022', lib: ['es2022'], jsx: 'preserve', strict: true, types: [] }, include: ['src'] });
const TOTAL = 'libs/a/src/total/Total';

// Two packages and an app that name each other by package name, with no node_modules; a component with an iOS variant.
const MONOREPO = {
  'package.json': JSON.stringify({ name: 'mono', workspaces: ['apps/*', 'libs/*'], dependencies: { 'react-native': '1' } }),
  'libs/a/package.json': JSON.stringify({ name: '@demo/a', exports: './src/index.ts', dependencies: { 'react-native': '1' } }),
  'libs/a/tsconfig.json': CONFIG,
  'libs/a/tsconfig.build.json': CONFIG,
  'libs/b/package.json': JSON.stringify({ name: '@demo/b', exports: './src/index.ts' }),
  'libs/b/tsconfig.json': CONFIG,
  'apps/app/package.json': JSON.stringify({ name: 'app' }),
  'apps/app/tsconfig.json': CONFIG,
  [`${TOTAL}.tsx`]: 'export const Total = () => <b />;\n\nexport const TotalTax = () => <Total />;\n',
  [`${TOTAL}.ios.tsx`]: 'export const Total = () => <i />;\n\nexport const TotalTax = () => <Total />;\n',
  'libs/a/src/index.ts': `export { Total, TotalTax } from './total/Total';\n`,
  'libs/a/src/Ledger.ts': `import { Total } from './total/Total';

// Total draws the sum.
export class Ledger {
  Total() {
    return 'Total';
  }
}

export const view = [Total, new Ledger().Total()];
`,
  'libs/a/src/Ledger.test.ts': `jest.mock('./total/Total', () => ({ Total: () => null }));\n`,
  'libs/b/src/index.ts': `import { Total, TotalTax } from '@demo/a';\n\nexport const Report = [Total, TotalTax];\n`,
  'apps/app/src/Home.tsx': `import { Total as Sum } from '@demo/a';\n\nexport const Home = () => <Sum />;\n`,
  'docs/notes.md': 'Sums are drawn by Total.\n',
};

const repo = (t, files) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rename-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const run = (root, file, from, to, options = {}) =>
  rename({ root, layout: readLayout(root, findWorkspaces(root, readJson(join(root, 'package.json')))), file, from, to, format: false, ...options });

const read = (root, path) => readFileSync(join(root, path), 'utf8');
const snapshot = (root) => Object.fromEntries(readdirSync(root, { recursive: true }).filter((path) => statSync(join(root, path)).isFile()).sort().map((path) => [path, read(root, path)]));

// One package with a tsconfig.
const single = (t, files) => repo(t, { 'package.json': '{ "name": "one" }', 'tsconfig.json': CONFIG, ...files });

test('an export is renamed in every platform variant and package; a method, a longer name and strings stay', { skip }, (t) => {
  for (const named of [`${TOTAL}.tsx`, `${TOTAL}.ios.tsx`]) {
    const root = repo(t, MONOREPO);
    const before = snapshot(root);
    const dry = run(root, named, 'Total', 'Tally', { dryRun: true });
    assert.equal(dry.exitCode, 0, dry.lines.join('\n'));
    assert.deepEqual(snapshot(root), before, 'a dry run writes nothing');
    const { exitCode, lines } = run(root, named, 'Total', 'Tally');
    assert.equal(exitCode, 0, lines.join('\n'));
    assert.deepEqual(lines.filter((line) => /^(?:declared|edit|\d)/.test(line)).sort(), [
      '10 references in 6 files',
      `declared ${TOTAL}.ios.tsx:1`,
      `declared ${TOTAL}.tsx:1`,
      'edit apps/app/src/Home.tsx (1)',
      'edit libs/a/src/Ledger.ts (2)',
      'edit libs/a/src/index.ts (1)',
      `edit ${TOTAL}.ios.tsx (2)`,
      `edit ${TOTAL}.tsx (2)`,
      'edit libs/b/src/index.ts (2)',
    ]);
    assert.deepEqual(lines.filter((line) => line.startsWith('mention ')), ['mention docs/notes.md:1', 'mention libs/a/src/Ledger.test.ts:1', 'mention libs/a/src/Ledger.ts:3', 'mention libs/a/src/Ledger.ts:6']);
    assert.ok(lines.includes(`next: move ${named} ${named.replace(/Total(?=[^/]*$)/, 'Tally')}`));
    assert.equal(read(root, `${TOTAL}.ios.tsx`), 'export const Tally = () => <i />;\n\nexport const TotalTax = () => <Tally />;\n');
    assert.equal(read(root, 'libs/a/src/index.ts'), `export { Tally, TotalTax } from './total/Total';\n`);
    assert.equal(read(root, 'libs/a/src/Ledger.ts'), MONOREPO['libs/a/src/Ledger.ts'].replace('{ Total }', '{ Tally }').replace('[Total', '[Tally'));
    assert.equal(read(root, 'libs/b/src/index.ts'), `import { Tally, TotalTax } from '@demo/a';\n\nexport const Report = [Tally, TotalTax];\n`);
    assert.equal(read(root, 'apps/app/src/Home.tsx'), `import { Tally as Sum } from '@demo/a';\n\nexport const Home = () => <Sum />;\n`);
  }
});

test('a shorthand property keeps its other side: the key when its value is renamed, the value when its key is', { skip }, (t) => {
  const root = single(t, {
    'src/api.ts': `export const load = () => 1;\n\nexport const useApi = () => ({ load });\n`,
    'src/caller.ts': `import { useApi } from './api';\n\nconst { load } = useApi();\nload();\n`,
    'src/fake.ts': `import type * as Api from './api';\n\nconst load = () => 2;\nexport const fake: Omit<typeof Api, 'useApi'> = { load };\n`,
    'src/spread.ts': `import * as api from './api';\n\nconst { load } = api;\nload();\n`,
  });
  const { exitCode, lines } = run(root, 'src/api.ts', 'load', 'fetchAll');
  assert.equal(exitCode, 0, lines.join('\n'));
  assert.deepEqual(lines.filter((line) => line.startsWith('mention ')), [], 'a kept key is no mention');
  assert.equal(read(root, 'src/api.ts'), `export const fetchAll = () => 1;\n\nexport const useApi = () => ({ load: fetchAll });\n`);
  assert.match(read(root, 'src/caller.ts'), /const \{ load \} = useApi\(\);\nload\(\);/);
  assert.match(read(root, 'src/fake.ts'), /const load = .*\n.*= \{ fetchAll: load \};/);
  assert.match(read(root, 'src/spread.ts'), /const \{ fetchAll \} = api;\nfetchAll\(\);/);
});

test('a variant that re-exports the name from another module is refused, one that takes it from a variant follows', { skip }, (t) => {
  const pair = { ...MONOREPO, 'libs/a/src/total/Plain.tsx': 'export const Total = () => <u />;\n' };
  for (const reexport of ["export { Total } from './Plain';\n", "export * from './Plain';\n"]) {
    const root = repo(t, { ...pair, [`${TOTAL}.ios.tsx`]: reexport });
    assert.deepEqual(run(root, `${TOTAL}.tsx`, 'Total', 'Tally'), { exitCode: 2, lines: [`rename: refused: ${TOTAL}.ios.tsx re-exports Total from './Plain'; rename it there first, this one follows`] });
  }
  const root = repo(t, { ...pair, [`${TOTAL}.ios.tsx`]: "export * from './Total.native';\n", [`${TOTAL}.native.tsx`]: 'export const Total = () => <u />;\nexport const TotalTax = Total;\n' });
  assert.equal(run(root, `${TOTAL}.tsx`, 'Total', 'Tally').exitCode, 0);
  assert.match(read(root, `${TOTAL}.native.tsx`), /const Tally = /);
});

test('what cannot be renamed is refused, nothing written', { skip }, (t) => {
  const root = single(t, {
    'src/a.ts': 'export const total = 1;\nexport const sum = 2;\n',
    'src/b.ts': 'export const other = 3;\n',
    'src/index.ts': `export * from './a';\nexport * from './b';\n`,
    'src/user.ts': `import { total } from './a';\n\nconst taken = 1;\nexport const user = [total, taken];\n`,
    'src/main.ts': 'export default function main() {}\n',
  });
  const before = snapshot(root);
  for (const [file, from, to, reason] of [
    ['src/a.ts', 'total', 'sum', /src\/a\.ts:2 already has sum/],
    ['src/a.ts', 'total', 'taken', /src\/user\.ts:3 already has taken/],
    ['src/a.ts', 'total', 'other', /src\/index\.ts already exports other/],
    ['src/a.ts', 'gone', 'x', /exports no gone/],
    ['src/index.ts', 'total', 'x', /re-exports total from '\.\/a'; give the file that declares it/],
    ['src/main.ts', 'main', 'x', /as its default/],
    ['src/a.ts', 'total', 'class', /reserved word/],
    ['src/a.ts', 'total', 'a-b', /not an identifier/],
    ['src/none.ts', 'total', 'x', /no script of the project/],
  ]) {
    const { exitCode, lines } = run(root, file, from, to);
    assert.equal(exitCode, 2, lines.join('\n'));
    assert.match(lines[0], reason);
  }
  assert.deepEqual(snapshot(root), before);
});

test('a reference the rename would leave behind fails the check, nothing written', { skip }, (t) => {
  // The spec config maps the package to a mock, which the rename does not reach.
  const root = repo(t, {
    ...MONOREPO,
    'apps/app/spec/tsconfig.json': JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler', jsx: 'preserve', types: [], paths: { '@demo/a': ['./mockA.ts'] } }, include: ['../src', '.'] }),
    'apps/app/spec/mockA.ts': 'export const Total = 2;\n',
  });
  const before = snapshot(root);
  const { exitCode, lines } = run(root, `${TOTAL}.tsx`, 'Total', 'Tally');
  assert.equal(exitCode, 1, lines.join('\n'));
  assert.ok(lines.includes('leftover: apps/app/src/Home.tsx:1 Tally resolves to nothing'), lines.join('\n'));
  assert.equal(lines.at(-1), 'the check failed: nothing written');
  assert.deepEqual(snapshot(root), before);
});

test('a config that others extend is their base, no project: its options judge nothing', { skip }, (t) => {
  // Both list every file below them, and neither says how the package's name resolves.
  const files = Object.fromEntries(Object.entries(MONOREPO).map(([path, text]) => [path, path === 'apps/app/tsconfig.json' ? JSON.stringify({ extends: './tsconfig.paths.json', include: ['src'] }) : text]));
  const base = { module: 'commonjs', moduleResolution: 'bundler', jsx: 'preserve', types: [], paths: { '@demo/a': ['./none.ts'] } };
  const root = repo(t, { ...files, 'tsconfig.json': JSON.stringify({ compilerOptions: base }), 'apps/app/tsconfig.paths.json': JSON.stringify({ extends: '../../tsconfig.json', compilerOptions: { module: 'esnext', paths: {} } }), 'tools/sum.ts': `import { Total } from '../libs/a/src/index';\n\nexport const sum = Total;\n` });
  const { exitCode, lines } = run(root, `${TOTAL}.tsx`, 'Total', 'Tally');
  assert.equal(exitCode, 0, lines.join('\n'));
  assert.equal(read(root, 'apps/app/src/Home.tsx'), `import { Tally as Sum } from '@demo/a';\n\nexport const Home = () => <Sum />;\n`);
  assert.match(read(root, 'tools/sum.ts'), /= Tally;/, 'a file only the base lists is read with it');
});

test('files TypeScript does not read are to-dos; scripts without a tsconfig are read together', { skip }, (t) => {
  const files = { 'src/price.js': 'export const price = 1;\n', 'src/cart.js': `import { price } from './price.js';\n\nexport const cart = price;\n` };
  const root = repo(t, { 'package.json': '{ "name": "one" }', ...files });
  assert.equal(run(root, 'src/price.js', 'price', 'cost').exitCode, 0);
  assert.equal(read(root, 'src/cart.js'), `import { cost } from './price.js';\n\nexport const cart = cost;\n`);

  const mixed = single(t, { 'src/price.ts': files['src/price.js'], 'src/Cart.vue': `<script setup>\nimport { price } from './price';\n</script>\n` });
  const { exitCode, lines } = run(mixed, 'src/price.ts', 'price', 'cost');
  assert.equal(exitCode, 1);
  assert.ok(lines.includes('todo: src/Cart.vue:2 price, in a file no tsconfig lists: rename it by hand if it is this one'), lines.join('\n'));
});

test('another session\'s claim refuses the rename', { skip }, (t) => {
  const root = single(t, { '.claude/hecpack/config.json': JSON.stringify({ modules: { claims: true } }), 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': `import { a } from './a';\n\nexport const b = a;\n` });
  claim(root, { session: 'another', wanted: [{ path: 'src/b.ts', glob: false, folder: false }], note: 'the b' });
  const { exitCode, lines } = run(root, 'src/a.ts', 'a', 'c');
  assert.equal(exitCode, 2);
  assert.match(lines[0], /another session claims src\/b\.ts: «the b»/);
  assert.equal(read(root, 'src/a.ts'), 'export const a = 1;\n');
});

test('the command line: --rename <path>#<name> <new name>', { skip }, (t) => {
  const root = single(t, { 'src/a.ts': 'export const a = 1;\n' });
  assert.deepEqual(parseOptions(['--dry-run', '--rename', 'a.ts#a', 'b', '--project', root], join(root, 'src')), { root, dryRun: true, format: true, file: 'src/a.ts', from: 'a', to: 'b' });
  for (const args of [['--rename', 'a.ts', 'b'], ['--rename', 'a.ts#a'], ['--rename', 'a.ts#a', 'b', 'c'], ['--rename', '#a', 'b']]) assert.throws(() => parseOptions(args, root), /--rename takes/);
  const { status, stdout } = spawnSync(process.execPath, [join(PLUGIN, 'scripts/move.mjs'), '--project', root, '--rename', 'src/a.ts#a', 'b'], { cwd: root, encoding: 'utf8' });
  assert.equal(status, 0, stdout);
  assert.equal(read(root, 'src/a.ts'), 'export const b = 1;\n');
});

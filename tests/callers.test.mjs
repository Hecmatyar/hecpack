import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseOptions, run } from '../scripts/callers.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';

const skip = !loadTypeScript(process.cwd()) && 'no TypeScript package to parse with (npm i -g typescript or HECPACK_TYPESCRIPT)';

const put = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    if (text === null) rmSync(join(root, path));
    else writeFileSync(join(root, path), text);
  }
};
const repo = (t, files) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'review-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  put(root, files);
  const call = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  call('init', '-q');
  call('add', '-A');
  call('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  return root;
};

const APP = {
  'package.json': JSON.stringify({ name: 'shop', workspaces: ['packages/*'], dependencies: { react: '19.0.0', 'react-native': '0.80.0' } }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@shop/kit': ['./packages/kit/src/index.ts'], '@/*': ['./src/*'] } } }),
  'packages/kit/package.json': JSON.stringify({ name: '@shop/kit', main: 'src/index.ts' }),
  'packages/kit/src/index.ts': "export * from './price';\nexport { Row as KitRow } from './row';\nexport type { Money } from './price';\n",
  'packages/kit/src/price.ts': 'export interface Money {\n  sum: number;\n}\nconst inner = 1;\nexport const price = (money: Money) => {\n  const round = () => inner;\n  return money.sum + round();\n};\n',
  'packages/kit/src/row/index.ts': "export { Row } from './Row';\n",
  'packages/kit/src/row/Row.tsx': 'export const Row = () => null;\n',
  'packages/kit/src/row/Row.ios.tsx': 'export const Row = () => null;\n',
  'src/total.ts': "import { price, type Money } from '@shop/kit';\n\nexport const total = (all: Money[]) => {\n  return all.map(price);\n};\nexport const first = (all: Money[]) => price(all[0]);\n",
  'src/list.tsx': "import * as kit from '@shop/kit';\nimport { KitRow } from '@shop/kit';\n\nexport default function List() {\n  return <KitRow a={kit.price({ sum: 1 })} />;\n}\n",
  'src/lazy.tsx': "import { lazy } from 'react';\n\nexport const Lazy = lazy(() => import('./list'));\n",
  'src/hand.ts': "export { price } from '@shop/kit';\n",
  'src/price.test.ts': "import { price } from '@shop/kit';\n\nprice({ sum: 1 });\n",
  'src/mock.test.ts': "vi.mock('@shop/kit', () => ({ price: () => 1 }));\n",
  'src/other.ts': 'export const price = 1;\n',
};
const ask = (root, ...argv) => run(parseOptions(argv, root));

test('the users of an export, through barrels, an alias and a namespace, with their lines', { skip }, (t) => {
  const root = repo(t, APP);
  const { exitCode, lines } = ask(root, 'packages/kit/src/price.ts#price');
  assert.equal(exitCode, 0);
  assert.deepEqual(lines, [
    'packages/kit/src/price.ts#price: 2 files',
    '  src/list.tsx:5',
    '  src/total.ts:4, 6',
    '  passed on by packages/kit/src/index.ts (a package entry)',
    '  passed on by src/hand.ts',
    '  +2 test files: --tests lists them',
  ]);
  assert.deepEqual(ask(root, '@shop/kit#price').lines.slice(1), lines.slice(1), 'the package entry asks for the same');
});

test('a type counts and is marked, a default export and a platform pair are found', { skip }, (t) => {
  const root = repo(t, APP);
  assert.match(ask(root, 'packages/kit/src/price.ts#Money').lines.join('\n'), /src\/total\.ts:3, 6 \(type\)/);
  assert.match(ask(root, 'src/list.tsx#default').lines.join('\n'), /#default: 1 file\n {2}src\/lazy\.tsx:3$/);
  for (const file of ['Row.tsx', 'Row.ios.tsx']) assert.match(ask(root, `packages/kit/src/row/${file}#Row`).lines.join('\n'), /1 file\n {2}src\/list\.tsx:5/, file);
});

test('--tests lists the test files instead, those that only write the name apart', { skip }, (t) => {
  const root = repo(t, APP);
  assert.deepEqual(ask(root, '--tests', 'packages/kit/src/price.ts#price').lines, ['packages/kit/src/price.ts#price: 2 test files', '  src/price.test.ts', '  src/mock.test.ts (only writes it)']);
});

test('a name that is no export ends with 2 and says why, the rest is answered', { skip }, (t) => {
  const root = repo(t, APP);
  const { exitCode, lines, errors } = ask(root, 'packages/kit/src/price.ts#pric,inner,round,price', 'src/none.ts#x');
  assert.equal(exitCode, 2);
  assert.match(lines[0], /#price: 2 files/);
  assert.deepEqual(errors, [
    'no pric in packages/kit/src/price.ts; near: price',
    'packages/kit/src/price.ts keeps inner to itself: it exports no such name',
    'round is declared inside price of packages/kit/src/price.ts, which no file imports by itself: ask #price',
    'no file src/none.ts',
  ]);
  assert.throws(() => parseOptions(['src/total.ts'], root), /expected <path>#<name>/);
});

test('another language is answered by the word, and says so', (t) => {
  const root = repo(t, { 'app/cart.py': 'def total(items):\n    return 1\n', 'app/page.py': 'from cart import total\n\nprint(total([]))\n', 'app/note.ts': '// total\n', 'tests/test_cart.py': 'from cart import total\n' });
  const { lines } = ask(root, 'app/cart.py#total');
  assert.deepEqual(lines, ['app/cart.py#total: 1 file, found by the word: the import graph does not read this file', '  app/page.py:1, 3', '  +1 test file: --tests lists them']);
});

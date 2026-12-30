import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseOptions, run } from '../scripts/excerpt.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { entriesOf, nearNames } from '../scripts/lib/review/excerpt.mjs';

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

const CART = `import { create } from 'zustand';

// Prices are in cents.
const RATE = 100;

// The whole cart.
// Two lines of it.
export const useCart = create((set) => ({
  items: [],
  add: (item) => {
    set({ item });
  },
}));

export default function Cart() {
  const total = () => {
    const add = (a, b) => a + b;
    return add(1, RATE);
  };
  return total();
}
`;
const ask = (root, ...argv) => run(parseOptions(argv, root));

test('a name prints its declaration at any depth, with the comment above and its line numbers', { skip }, (t) => {
  const root = repo(t, { 'src/cart.ts': CART });
  const whole = ask(root, 'src/cart.ts#useCart');
  assert.equal(whole.exitCode, 0);
  assert.match(whole.lines[0], /^#### src\/cart\.ts \(lines 6–13 of 21\)\n```ts\n +6 \/\/ The whole cart\.\n/);
  assert.match(ask(root, 'src/cart.ts#total').lines[0], /lines 16–19 of 21/);
  assert.equal(ask(root, 'src/cart.ts#add').lines.length, 2, 'every declaration of the name');
  assert.match(ask(root, 'src/cart.ts#useCart.add').lines.join(), /lines 10–12 of 21/, 'the one inside its owner');
  assert.match(ask(root, 'src/cart.ts#default').lines.join(), /lines 15–21 of 21/);
  assert.equal(ask(root, 'src/cart.ts#RATE,Cart').lines.length, 2);
});

test('an unknown name, a missing file and a seed without a name end with 2, the rest is printed', { skip }, (t) => {
  const root = repo(t, { 'src/cart.ts': CART, 'data.json': '{ "a": 1 }' });
  const { exitCode, lines, errors } = ask(root, 'src/cart.ts#useCrt,RATE', 'src/none.ts#x', 'data.json#a');
  assert.equal(exitCode, 2);
  assert.equal(lines.length, 1);
  assert.deepEqual(errors, ['no file src/none.ts', 'no useCrt in src/cart.ts; near: useCart', 'data.json declares no names: read it by its lines']);
  assert.throws(() => parseOptions(['src/cart.ts'], root), /expected <path>#<name>/);
  assert.throws(() => parseOptions([], root), /expected <path>#<name>/);
  assert.deepEqual(nearNames(['useCart', 'other'], 'cart'), ['useCart']);
});

test('a change against HEAD is marked, a doc is printed as it is', { skip }, (t) => {
  const root = repo(t, { 'src/cart.ts': CART, 'docs/a.md': '# A\n\n## One\ntext\n\n```sh\n# no heading\n```\n\n### Deep\nmore\n\n## One, two\nlast\n' });
  put(root, { 'src/cart.ts': CART.replace('RATE = 100', 'RATE = 1000'), 'docs/a.md': '# A\n\n## One\nnew text\n\n### Deep\nmore\n\n## One, two\nlast\n' });
  const [code] = ask(root, 'src/cart.ts#RATE').lines;
  assert.match(code, /RATE = 1000; ⟨changed⟩|⟨changed⟩/);
  assert.match(code, /RATE = 100;/, 'the lost line is quoted');
  const [section] = ask(root, 'docs/a.md#one').lines;
  assert.match(section, /lines 3–8 of 10/, 'the exact heading, to the next one of its level');
  assert.doesNotMatch(section, /⟨/);
  assert.match(ask(root, 'docs/a.md#One, two').lines.join(), /last/, 'a heading may hold a comma');
  assert.match(ask(root, 'docs/a.md#dee').lines.join(), /### Deep/, 'or start with what is asked');
});

test('a long declaration comes without the functions inside it, which it names', { skip }, (t) => {
  const steps = Array.from({ length: 80 }, (_, i) => `  const step${i} = () => {\n    return ${i};\n  };`).join('\n');
  const root = repo(t, { 'src/long.ts': `export const long = () => {\n${steps}\n  return step1();\n};\n` });
  const [text] = ask(root, 'src/long.ts#long').lines;
  assert.doesNotMatch(text, /return 7;/);
  assert.match(text, /return step1\(\);/);
  assert.match(text, /^cut: long\.step0 2–4, .*; excerpt\.mjs 'src\/long\.ts#<name>' prints one$/m);
  assert.match(ask(root, 'src/long.ts#long.step7').lines.join(), /return 7;/);
});

test('--names lists the names with their lines, what stands inside another indented', { skip }, (t) => {
  const root = repo(t, { 'src/cart.ts': CART });
  const { lines } = ask(root, '--names', 'src/cart.ts');
  assert.match(lines[0], /^src\/cart\.ts ~\d+ tokens, 21 lines$/);
  assert.deepEqual(lines.slice(1).map((line) => line.replace(/ ~\d+$/, '')), ['  RATE 3–4', '  useCart 6–13', '    add 10–12', '  Cart, default 15–21', '    total 16–19', '      add 17–17']);
});

test('another language, a schema and access rules are read by their words and indents', () => {
  const names = (path, text) => entriesOf(path, text).map(({ label, from, to }) => `${label} ${from}-${to}`);
  assert.deepEqual(names('a.py', '# Adds.\nclass Cart(Base):\n    def add(self):\n        return 1\n\n    def drop(self):\n        pass\n\ndef load():\n    pass\n'), ['Cart 1-7', 'add 3-4', 'drop 6-7', 'load 9-10']);
  assert.deepEqual(names('a.go', 'func (c *Cart) Add(n int) int {\n\treturn n\n}\n\ntype Item struct {\n\tID int\n}\n'), ['Add 1-3', 'Item 5-7']);
  assert.deepEqual(names('schema.prisma', 'model Cart {\n  id Int\n}\n\nmodel Item {\n  id Int\n}\n'), ['Cart 1-3', 'Item 5-7']);
  assert.deepEqual(names('db.rules', 'service store {\n  match /orders/{id} {\n    allow read: if true;\n  }\n}\n'), ['store 1-5', '/orders/{id} 2-4']);
  assert.equal(entriesOf('a.json', '{}'), null);
});

test('a path may be relative to the working directory or to the project', { skip }, (t) => {
  const root = repo(t, { 'src/cart.ts': CART });
  const inside = parseOptions(['cart.ts#RATE'], join(root, 'src'));
  assert.deepEqual([inside.root, inside.seeds[0].path], [root, 'src/cart.ts']);
  assert.equal(parseOptions(['src/cart.ts#RATE'], join(root, 'src')).seeds[0].path, 'src/cart.ts');
});

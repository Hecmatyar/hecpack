import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseOptions, run } from '../scripts/bundle.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { aroundLines, cutLines, fileBlock } from '../scripts/lib/review/blocks.mjs';
import { diffMarks, groupChanges } from '../scripts/lib/review/changes.mjs';
import { loadProject } from '../scripts/lib/review/project.mjs';

const skip = !loadTypeScript(process.cwd()) && 'no TypeScript package to parse with (npm i -g typescript or HECPACK_TYPESCRIPT)';

const put = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

const repo = (t, files, { git = false } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  put(root, files);
  if (git) {
    const call = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    call('init', '-q');
    call('add', '-A');
    call('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  }
  return root;
};

const bundle = (root, targets, options = {}) => run({ root, targets: [targets].flat(), ...options });
const read = (root, name) => readFileSync(join(root, 'tmp/handoff', `slice-${name}-bundle.md`), 'utf8');
const section = (text, title) => text.split(/^(?=## )/m).find((part) => part.startsWith(`## ${title}`)) ?? '';
const headings = (text, marks) => [...text.matchAll(new RegExp(`^${marks} (.*)$`, 'gm'))].map((match) => match[1]);
// The line another script reads a bundle's path, size and parts from.
const LINE = /^(\S+-bundle\.md) ~(\d+)k tokens · (\S+) (\d+)\/(\d+) · (module|flow|feature) · (.+) · (\d+) files, (\d+) changed$/;

// A sliced app: the cart in two layers and a shared folder, a page that imports only it, another feature
// that reads its store through its index.
const APP = {
  'package.json': JSON.stringify({ name: 'shop', dependencies: { react: '19.0.0', zustand: '5.0.0' } }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
  'src/app/checkout/page.tsx': `import { Cart } from '@/features/cart';\n\nexport default Cart;\n`,
  'src/features/cart/index.ts': `export { Cart } from './Cart';\nexport { useCartStore } from './store/cartStore';\n`,
  'src/features/cart/Cart.tsx': `import { useEffect } from 'react';\nimport { price } from '@/shared/lib/price';\nimport { useCartStore } from './store/cartStore';\n\ninterface Props {\n  title: string;\n}\n\nexport const Cart = ({\n  title,\n}: Props) => {\n  const items = useCartStore((state) => state.items);\n  const secret = 'body line';\n  useEffect(() => {\n    price(items);\n  }, [items]);\n  return <p>{title}{secret}</p>;\n};\n`,
  'src/features/cart/store/cartStore.ts': `import { create } from 'zustand';\nimport type { Item } from '@/entities/cart/types';\n\nexport const useCartStore = create(() => ({ items: [] as Item[] }));\nexport const load = async () => {\n  const rows = await fetch('/api/cart');\n  useCartStore.setState({ items: await rows.json() });\n};\n`,
  'src/features/cart/store/cartStore.test.ts': `export const testOnly = 1;\n`,
  'src/features/auth/Login.tsx': `import { useCartStore } from '../cart';\n\nexport const unrelated = 'far away';\n\nexport const Login = () => useCartStore();\n`,
  'src/entities/cart/types.ts': `export interface Item {\n  id: string;\n}\n`,
  'src/shared/lib/price.ts': `export const price = (value: unknown) => value;\n`,
  '.claude/hecpack/features/cart.md': '# Cart\n\n**Owner**: `src/features/cart/store/`\n',
};

test('a feature bundle has its modules, links, data, neighbours, code, context and note', { skip }, (t) => {
  const root = repo(t, APP);
  const { exitCode, lines } = bundle(root, 'Cart');
  assert.equal(exitCode, 0);
  assert.equal(lines.length, 1);
  const [, path, tokens, feature, index, count, level, modules, files, changed] = LINE.exec(lines[0]);
  assert.deepEqual([path, feature, index, count, level, files, changed], ['tmp/handoff/slice-cart-bundle.md', 'cart', '1', '1', 'feature', '5', '0']);
  assert.ok(Number(tokens) > 0 && modules.length > 0);
  const text = read(root, 'cart');
  assert.match(text, /^# Slice bundle: cart\n/);
  assert.match(text, /^Level: feature · /m);
  assert.match(text, /^Note: \.claude\/hecpack\/features\/cart\.md$/m);
  assert.match(section(text, 'Contract: none accepted'), /the report gives its block whole/);

  const map = section(text, 'Modules');
  assert.match(map, /- src\/app\/checkout\/page\.tsx → Cart\.tsx\n/);
  assert.match(map, /- src\/entities\/cart\/types\.ts ← cartStore\.ts/);
  assert.match(map, /cartStore\.ts → types\.ts \(type\) ← .*Cart\.tsx/);

  const links = section(text, 'Links');
  assert.match(links, /- @auth: useCartStore src\/features\/auth\/Login\.tsx:1 → src\/features\/cart\/store\/cartStore\.ts/, 'an import through the index names the declaring file');
  assert.match(links, /src\/shared\/lib 1/);
  assert.match(links, /Packages: react, zustand/);

  const data = section(text, 'Data');
  assert.match(data, /- store:src\/features\/cart\/store\/cartStore\.ts#useCartStore.*\n(?: {2}.*\n)* {2}writes: .*cartStore\.ts:7/);
  assert.match(data, /listens: .*@auth src\/features\/auth\/Login\.tsx:5/);
  assert.match(data, /- endpoint:\/api\/cart\n {2}reads: /);

  assert.match(section(text, 'Neighbours'), /- shared · src\/shared\/lib\/price\.ts: price\n/);
  assert.match(section(text, 'Code: logic'), /const rows = await fetch/);
  assert.match(section(text, 'Code: components and texts, whole'), /body line/, 'a component is whole while there is room');
  assert.deepEqual(headings(text, '#{5}'), ['src/features/auth/Login.tsx · takes useCartStore; listens store:src/features/cart/store/cartStore.ts#useCartStore']);
  assert.match(section(text, 'Context'), /export const Login = /);
  assert.doesNotMatch(section(text, 'Context'), /far away/, 'only the declarations around the lines that matter');
  assert.match(section(text, 'Feature note'), /\*\*Owner\*\*/);
  assert.doesNotMatch(text, /testOnly/);
});

test('uncommitted changes are marked, a lost line is quoted, tests and lockfiles stay out', { skip }, (t) => {
  const root = repo(t, APP, { git: true });
  const change = {
    'src/features/cart/Cart.tsx': APP['src/features/cart/Cart.tsx'].replace('body line', 'new line'),
    'src/features/cart/total.ts': 'export const total = 0;\n',
    'src/features/cart/store/cartStore.test.ts': 'export const testOnly = 2;\n',
    'src/shared/lib/price.ts': 'export const price = 1;\n',
    'package-lock.json': '{}',
    'tmp/handoff/note.md': 'a note\n',
  };
  put(root, change);
  rmSync(join(root, 'src/entities/cart/types.ts'));
  const { lines } = bundle(root, 'cart');
  assert.match(lines[0], / · 5 files, 2 changed$/);
  assert.deepEqual(readdirSync(join(root, 'tmp/handoff')).sort(), ['note.md', 'slice-cart-bundle.md']);
  const text = read(root, 'cart');
  assert.match(text, /- src\/entities\/cart\/types\.ts ⟨deleted⟩, `git show HEAD:src\/entities\/cart\/types\.ts`/);
  assert.match(text, /Changed outside the feature and taken by this code.*\n- src\/shared\/lib\/price\.ts\n/);
  assert.match(text, /⟨removed⟩ {3}const secret = 'body line';\n +13 ⟨changed⟩ {3}const secret = 'new line';/);
  assert.match(text, /#### src\/features\/cart\/total\.ts ⟨new⟩/);
  assert.doesNotMatch(text, /testOnly/);

  bundle(root, 'cart', { whole: true });
  assert.match(read(root, 'cart'), /^Scope: whole, named by the user/m);
  assert.doesNotMatch(read(root, 'cart'), /⟨removed⟩ {3}const/);

  const grouped = groupChanges(loadProject(root), [...Object.keys(change), 'src/entities/cart/types.ts']);
  assert.deepEqual(grouped, { features: ['cart'], other: ['src/shared/lib/price.ts'], tests: ['src/features/cart/store/cartStore.test.ts'] });
});

// A feature of three modules: the list takes from the editor, both share a store, a page outside opens the list.
const MODULES = {
  'package.json': JSON.stringify({ name: 'notes', dependencies: { zustand: '5.0.0' } }),
  'src/features/notes/records/useNotes.ts': "import { create } from 'zustand';\n\nexport const useNotes = create(() => ({ rows: [] }));\n",
  'src/features/notes/editor/save.ts': "import { useNotes } from '../records/useNotes';\n\nexport const save = (row: string) => useNotes.setState({ rows: [row] });\n",
  'src/features/notes/list/rows.ts': "import { save } from '../editor/save';\nimport { useNotes } from '../records/useNotes';\n\nexport const rows = () => useNotes.getState().rows;\nexport const add = () => save('x');\n",
  'src/features/home/home.ts': "import { rows } from '../notes/list/rows';\n\nexport const home = () => rows();\n",
};

test('a module is bundled alone, its context by the level; a bare name takes the modules with a change', { skip }, (t) => {
  const root = repo(t, MODULES, { git: true });
  const { lines } = bundle(root, 'notes/editor', { level: 'module' });
  assert.match(lines[0], / · notes 1\/1 · module · editor · 1 files, 0 changed$/);
  assert.match(lines[0], /^tmp\/handoff\/slice-notes-editor-bundle\.md /);
  let text = read(root, 'notes-editor');
  assert.match(text, /^# Slice bundle: notes\/editor\n/);
  assert.match(text, /^Modules opened: editor · 2 more only named$/m);
  assert.deepEqual(headings(text, '#{4}'), ['src/features/notes/editor/save.ts']);
  assert.deepEqual(headings(text, '#{5}'), ['src/features/notes/list/rows.ts · module list · takes save'], 'the callers');
  assert.match(section(text, 'Modules'), /Not opened: list \(1 file\), records \(1 file\)/);
  assert.match(section(text, 'Between modules'), /- editor → records: useNotes src\/features\/notes\/editor\/save\.ts:1\n- list → editor: save src\/features\/notes\/list\/rows\.ts:1/);

  bundle(root, 'notes/editor', { level: 'flow' });
  text = read(root, 'notes-editor');
  assert.deepEqual(
    headings(text, '#{5}').map((line) => line.split(' ')[0]),
    ['src/features/notes/list/rows.ts', 'src/features/notes/records/useNotes.ts'],
    'the path of the data it writes',
  );
  bundle(root, 'notes/list', { level: 'flow' });
  assert.deepEqual(headings(read(root, 'notes-list'), '#{5}').map((line) => line.split(' ')[0]), ['src/features/notes/editor/save.ts', 'src/features/notes/records/useNotes.ts'], 'data it only reads: where it comes from');

  put(root, { 'src/features/notes/list/rows.ts': `${MODULES['src/features/notes/list/rows.ts']}export const more = 1;\n` });
  assert.match(bundle(root, 'notes', { level: 'module' }).lines[0], / · module · list · 1 files, 1 changed$/);
  assert.match(read(root, 'notes'), /^Scope: the modules with a change$/m);
  assert.match(bundle(root, ['notes/list', 'notes/records'], { level: 'module' }).lines[0], / · module · list, records · 2 files, 1 changed$/);
  assert.deepEqual(bundle(root, 'notes/nope').lines, ['bundle: no module or folder nope in notes; modules: editor, list, records; folders: editor, list, records']);
});

test('--without keeps files out of the code and the changes, as context they are marked', { skip }, (t) => {
  const root = repo(t, MODULES, { git: true });
  bundle(root, 'notes', { without: ['src/features/notes/list/**', 'src/features/home'] });
  const text = read(root, 'notes');
  assert.match(text, /^Out of scope, never judged: `src\/features\/notes\/list\/\*\*` `src\/features\/home` \(1 file of the feature\)$/m);
  assert.deepEqual(headings(text, '#{4}'), ['src/features/notes/editor/save.ts', 'src/features/notes/records/useNotes.ts']);
  assert.match(text, /- src\/features\/notes\/list\/rows\.ts ⟨out of scope⟩/);
  assert.deepEqual(bundle(root, 'notes', { without: ['src/gone/**'] }), { exitCode: 2, lines: ['bundle: no file matches --without src/gone/**'] });
});

test('over the budget: a bundle a group of modules, a large module in parts, every file somewhere, every cut said', { skip }, (t) => {
  const long = (name, count) => `export const ${name} = () => {\n${`  go${name}();\n`.repeat(count)}};\n`;
  const files = { 'package.json': '{ "name": "notes" }' };
  for (const name of ['One', 'Two', 'Three', 'Four']) files[`src/features/notes/big/${name}.ts`] = long(name, 300);
  files['src/features/notes/big/huge.ts'] = Array.from({ length: 1200 }, (_, i) => `export const line${i} = ${i};`).join('\n');
  files['src/features/notes/list/List.tsx'] = long('List', 900);
  files['src/features/notes/list/rows.ts'] = 'export const rows = 1;\n';
  const root = repo(t, files);
  put(root, { 'tmp/handoff/slice-notes-9-bundle.md': 'of an earlier run', 'tmp/handoff/slice-notes-list-bundle.md': 'of another target' });
  const budget = 8000;
  const { lines } = bundle(root, 'notes', { budget });
  const found = lines.map((line) => LINE.exec(line));
  assert.ok(found.length > 3 && found.every(Boolean));
  assert.ok(found.every((match) => Number(match[2]) * 1000 <= budget + 1000), lines.join('\n'));
  assert.deepEqual(readdirSync(join(root, 'tmp/handoff')).sort(), [...found.map((match) => match[1].split('/').at(-1)), 'slice-notes-list-bundle.md'].sort());
  assert.match(lines[0], / · big \(part 1 of \d\) · /);
  const texts = found.map((match) => readFileSync(join(root, match[1]), 'utf8'));
  assert.match(texts[0], /^Bundle 1 of \d, each read on its own: 1 big \(part 1\) · 2 big \(part 2\)/m);
  assert.match(texts[0], /^Part 1 of \d of module big, too large for one bundle/m);
  assert.match(texts[0], /- src\/features\/notes\/big\/huge\.ts ⟨part \d lines 1–\d+, /);
  const all = texts.join('\n');
  for (const name of ['One', 'Two', 'Three', 'Four']) assert.equal(all.match(new RegExp(`go${name}\\(\\);`, 'g')).length, 300);
  for (const i of [0, 600, 1199]) assert.ok(all.includes(`export const line${i} = ${i};`));
  const list = texts.at(-1);
  assert.match(list, /^Outlines, not whole: 1 file /m);
  assert.deepEqual(headings(section(list, 'Code: components and texts, outlines'), '#{4}'), ['src/features/notes/list/List.tsx (outline)']);
});

test('without sliced layers a feature is a folder, a package or a file name; a lone component folder is none', { skip }, (t) => {
  const root = repo(t, {
    'package.json': JSON.stringify({ name: 'mono', workspaces: ['packages/*'] }),
    'packages/web/package.json': '{ "name": "web" }',
    'packages/web/src/components/cart/Row.tsx': 'export const Row = 1;\n',
    'packages/web/src/components/Button/Button.tsx': 'export const Button = 1;\n',
    'packages/web/src/hooks/useCart.ts': 'export const useCart = 1;\n',
    'packages/server/package.json': '{ "name": "server" }',
    'packages/server/src/cart/handler.py': 'def handler():\n    pass\n',
    'packages/server/src/cart/test_handler.py': 'def test_it():\n    pass\n',
    'packages/billing/package.json': '{ "name": "billing" }',
    'packages/billing/src/invoice.ts': 'export const invoice = 1;\n',
  });
  assert.match(bundle(root, 'cart').lines[0], / · 3 files, 0 changed$/);
  const text = read(root, 'cart');
  assert.match(text, /The graph covers JavaScript and TypeScript only/);
  assert.match(text, /def handler/);
  const unknown = bundle(root, 'nope');
  assert.equal(unknown.exitCode, 2);
  assert.deepEqual(unknown.lines, ['bundle: no code found for feature nope; there are: billing, cart']);
});

test('a note alone makes a feature of the paths it names; its contract stands at the top with what the code breaks', { skip }, (t) => {
  const contract = `# Notes\n\nThe rows of the user.\n\n\`\`\`contract\nfeature notes\n\nmodule editor\n  does saves a row\n  private src/features/notes/editor/save.ts#save\n\nmodule list\n  does shows the rows\n\nmodule records\n  does keeps the rows\n\`\`\`\n`;
  const root = repo(t, {
    ...MODULES,
    'src/shared/sync/queue.ts': 'export const queue = 1;\n',
    '.claude/hecpack/features/offline.md': '# Offline\n\n**Owner**: `src/shared/sync/queue`\n**Allowed links**: `src/features/home/`\n',
    '.claude/hecpack/features/notes.md': contract,
  });
  assert.match(bundle(root, 'offline').lines[0], / · offline 1\/1 · .* · 1 files, 0 changed$/);
  assert.match(read(root, 'offline'), /#### src\/shared\/sync\/queue\.ts/);
  bundle(root, 'notes');
  const text = read(root, 'notes');
  assert.match(section(text, 'Accepted contract (.claude/hecpack/features/notes.md)'), /module editor\ndoes saves a row\n[^]*The code against it today:\n- src\/features\/notes\/list\/rows\.ts:1 .*save/);
  assert.match(section(text, 'Feature note'), /The rows of the user\./);
  assert.doesNotMatch(section(text, 'Feature note'), /does saves/, 'the block stands once');
});

test('without TypeScript the bundle has the files alone and says so', (t) => {
  const { 'src/app/checkout/page.tsx': _page, ...rest } = APP;
  const root = repo(t, {
    ...rest,
    'src/app/basket/Basket.tsx': "// import { x } from '@/features/cart';\nimport { Cart } from '@/features/cart';\n\nexport const Basket = Cart;\nexport const other = 1;\n",
    'src/shared/ui/Note.tsx': "// import { Cart } from '@/features/cart';\nexport const Note = 1;\n",
    'src/locales/en.json': '{\n  "cartTitle": "Yours"\n}\n',
    'src/locales/de.json': '{ "film": "cartoon" }\n',
    'e2e/basket.spec.ts': "test('the basket opens', () => {});\n",
  });
  // No package in the project, and an npm that finds no global one.
  const env = { ...process.env, PATH: '/nonexistent', NODE_PATH: '', HECPACK_TYPESCRIPT: '' };
  const out = execFileSync(process.execPath, [new URL('../scripts/bundle.mjs', import.meta.url).pathname, 'cart', '--project', root], { cwd: root, env, encoding: 'utf8' });
  assert.match(out, /^bundle: files only, no graph/);
  assert.match(out.trim().split('\n')[1], LINE);
  const text = read(root, 'cart');
  assert.match(text, /No import graph, links or data: the project has no TypeScript/);
  assert.match(text, /no change marks/);
  assert.match(text, /const rows = await fetch/);
  assert.equal(section(text, 'Links'), '');
  const found = section(text, 'Found by text, no graph');
  assert.match(found, /Import cart:\n- src\/app\/basket\/Basket\.tsx:2 → src\/features\/cart\/index\.ts\n- src\/features\/auth\/Login\.tsx:1 → src\/features\/cart\/index\.ts\n\n/, 'an alias and a relative path; a comment is no import');
  assert.match(found, /Locale files that name cart:\n- src\/locales\/en\.json:2\n\n/, 'cartoon is another word');
  assert.doesNotMatch(text, /e2e\/basket/);
});

test('a feature in another language claims no links or data, and says why', { skip }, (t) => {
  const root = repo(t, { 'svc/cart/rules.py': 'from svc.auth import user\n', 'svc/auth/user.py': 'x = 1\n' });
  assert.equal(bundle(root, 'cart').exitCode, 0);
  const text = read(root, 'cart');
  assert.match(text, /No import graph, links or callers: they are read from JavaScript and TypeScript only\./);
  assert.ok(!section(text, 'Links') && !section(text, 'Data') && !section(text, 'Neighbours'));
  assert.match(section(text, 'Code: logic'), /from svc\.auth import user/);
});

test('diff marks and blocks: changed, removed and new lines, a fence longer than the file has, ranges and declarations', () => {
  const marks = diffMarks('diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +0,0 @@\n-x\n-y\n@@ -5 +3 @@\n-old\n+++ b/not-a-file\ndiff --git a/b.ts b/b.ts\nnew file mode 100644\n--- /dev/null\n+++ b/b.ts\n@@ -0,0 +1 @@\n+b\n');
  assert.deepEqual([...marks.keys()], ['a.ts', 'b.ts']);
  assert.deepEqual([...marks.get('a.ts').changed], [3]);
  assert.deepEqual([...marks.get('a.ts').removed], [[1, ['x', 'y']], [3, ['old']]]);
  assert.equal(marks.get('b.ts').added, true);
  const file = { path: 'a.ts', text: 'one\n```\nthree\n', marks: marks.get('a.ts') };
  assert.equal(fileBlock(file), '#### a.ts ⟨has changes⟩\n````ts\n    ⟨removed 2⟩\n   1 one\n   2 ```\n   3 ⟨changed⟩ three\n````\n');
  assert.match(fileBlock({ ...file, quote: true }), /⟨removed⟩ x\n {5}⟨removed⟩ y\n {3}1 one[^]*⟨removed⟩ old\n {3}3 ⟨changed⟩ three/);
  assert.match(fileBlock({ ...file, marks: undefined, range: [2, 3] }), /^#### a\.ts \(lines 2–3 of 3\)\n`{4}ts\n {3}2/);
  assert.deepEqual(cutLines('aaaa\nbbbb\ncccc\n', 50), [[1, 2], [3, 3]]);
  const long = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n');
  assert.deepEqual([...aroundLines(long, [50], [[10, 95]])].sort((a, b) => a - b), [10, 11, 47, 48, 49, 50, 51, 52, 53]);
  assert.deepEqual([...aroundLines(long, [5], [[4, 6]])], [4, 5, 6]);
});

test('the options: a feature, a known level, the folder; a wrong one writes nothing', (t) => {
  const root = repo(t, { 'a.txt': '' });
  assert.throws(() => parseOptions([], root), /expected a feature/);
  assert.throws(() => parseOptions(['a', '--level', 'deep'], root), /--level is one of module, flow, feature/);
  assert.throws(() => parseOptions(['--changed'], root), /changed/);
  const options = parseOptions(['a', 'b/c', '--level', 'flow', '--without', 'x/**', '--without', 'y', '--out', 'tmp/run', '--project', root], root);
  assert.deepEqual([options.targets, options.level, options.whole, options.without], [['a', 'b/c'], 'flow', false, ['x/**', 'y']]);
  assert.ok(options.out.endsWith('/tmp/run'));
  assert.equal(bundle(root, 'a').exitCode, 2);
  assert.ok(!existsSync(join(root, 'tmp')));
});

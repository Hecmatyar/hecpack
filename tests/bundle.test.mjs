import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseOptions, run } from '../scripts/bundle.mjs';
import { diffMarks, fileBlock } from '../scripts/lib/bundle.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';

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

const bundle = (root, feature, options = {}) => run({ root, feature, out: null, maxKb: 250, ...options });
const read = (root, name) => readFileSync(join(root, 'tmp/handoff', `slice-${name}-bundle.md`), 'utf8');
const section = (text, title) => text.split(/^(?=## )/m).find((part) => part.startsWith(`## ${title}`)) ?? '';

// A sliced app: the cart in two layers and a shared folder, a page that imports only it, another feature
// that reads its store through its index.
const APP = {
  'package.json': JSON.stringify({ name: 'shop', dependencies: { react: '19.0.0', zustand: '5.0.0' } }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
  'src/app/checkout/page.tsx': `import { Cart } from '@/features/cart';\n\nexport default Cart;\n`,
  'src/features/cart/index.ts': `export { Cart } from './Cart';\nexport { useCartStore } from './store/cartStore';\n`,
  'src/features/cart/Cart.tsx': `import { useEffect } from 'react';\nimport { price } from '@/shared/lib/price';\nimport { useCartStore } from './store/cartStore';\n\ninterface Props {\n  title: string;\n}\n\nexport const Cart = ({\n  title,\n}: Props) => {\n  const items = useCartStore((state) => state.items);\n  const secret = 'body line';\n  useEffect(() => {\n    price(items);\n  }, [items]);\n  return <p>{title}{secret}</p>;\n};\n`,
  'src/features/cart/store/cartStore.ts': `import { create } from 'zustand';\nimport type { Item } from '@/entities/cart/types';\n\nexport const useCartStore = create(() => ({ items: [] as Item[] }));\nexport const load = async () => {\n  const rows = await fetch('/api/cart');\n  return [rows, useCartStore.getState()];\n};\n`,
  'src/features/cart/store/cartStore.test.ts': `export const testOnly = 1;\n`,
  'src/features/auth/Login.tsx': `import { useCartStore } from '../cart';\n\nexport const Login = () => useCartStore();\n`,
  'src/entities/cart/types.ts': `export interface Item {\n  id: string;\n}\n`,
  'src/shared/lib/price.ts': `export const price = (value: unknown) => value;\n`,
  '.claude/hecpack/features/cart.md': '# Cart\n\n**Owner**: `src/features/cart/store/`\n',
};

test('a feature bundle has its graph, links, reads, code and note', { skip }, (t) => {
  const root = repo(t, APP);
  const { exitCode, lines } = bundle(root, 'Cart');
  assert.equal(exitCode, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^tmp\/handoff\/slice-cart-bundle\.md · \d+ KB \(~\d+k tokens\) · cart: 5 files, 0 changed$/);
  const text = read(root, 'cart');

  const graph = section(text, 'Graph');
  assert.match(graph, /app:\n- src\/app\/checkout\/page\.tsx → Cart\.tsx\nfeatures:\n/);
  assert.match(graph, /entities:\n- src\/entities\/cart\/types\.ts ← cartStore\.ts/);
  assert.match(graph, /cartStore\.ts → types\.ts \(type\) ← .*Cart\.tsx/);

  const links = section(text, 'Links');
  assert.match(links, /- auth: src\/features\/auth\/Login\.tsx:1 → src\/features\/cart\/store\/cartStore\.ts/, 'an import through the index names the declaring file');
  assert.match(links, /src\/shared\/lib 1/);
  assert.match(links, /Packages: react, zustand/);

  const reads = section(text, 'Reads and listeners');
  assert.match(reads, /- useCartStore: 1 read, 1 listener \(Cart\.tsx, cartStore\.ts\); outside the feature 0 reads, 1 listener \(Login\.tsx\)/);
  assert.match(reads, /- fetch '\/api\/cart': 1 read, 0 listeners/);

  assert.match(section(text, 'Logic'), /const rows = await fetch/);
  const ui = section(text, 'UI');
  assert.match(ui, /title: string;/);
  assert.match(ui, /}: Props\) => \{/);
  assert.match(ui, /\}, \[items\]\);/);
  assert.doesNotMatch(ui, /body line/);
  assert.match(section(text, 'Feature note'), /\*\*Owner\*\*/);
  assert.doesNotMatch(text, /testOnly/);
});

test('--changed bundles the touched features with their changes marked and lists what none takes', { skip }, (t) => {
  const root = repo(t, APP, { git: true });
  put(root, {
    'src/features/cart/Cart.tsx': APP['src/features/cart/Cart.tsx'].replace('body line', 'new line'),
    'src/features/cart/total.ts': 'export const total = 0;\n',
    'src/features/cart/store/cartStore.test.ts': 'export const testOnly = 2;\n',
    'src/shared/lib/price.ts': 'export const price = 1;\n',
    'package-lock.json': '{}',
    'tmp/handoff/note.md': 'a note\n',
  });
  rmSync(join(root, 'src/entities/cart/types.ts'));
  const { exitCode, lines } = bundle(root, null);
  assert.equal(exitCode, 0);
  assert.match(lines[0], /cart: 5 files, 3 changed$/);
  assert.deepEqual(lines.slice(1), ['no feature takes (1):', '  src/shared/lib/price.ts', 'tests, left out: 1']);
  assert.deepEqual(readdirSync(join(root, 'tmp/handoff')).sort(), ['note.md', 'slice-cart-bundle.md']);
  const text = read(root, 'cart');
  assert.match(text, /- src\/entities\/cart\/types\.ts ⟨deleted⟩/);
  assert.match(text, /13 ⟨changed⟩ {3}const secret = 'new line';/);
  assert.match(text, /#### src\/features\/cart\/total\.ts ⟨new⟩/);
  assert.doesNotMatch(text, /## UI and data, whole/);
  assert.doesNotMatch(text, /testOnly/);
});

test('over the limit UI goes before logic, unchanged before changed, and every cut is named', { skip }, (t) => {
  const long = (name, count) => `export const ${name} = () => {\n${`  use${name}();\n`.repeat(count)}};\n`;
  const root = repo(
    t,
    {
      'package.json': '{ "name": "shop" }',
      'src/features/cart/Big.tsx': long('Big', 400),
      'src/features/cart/Touched.tsx': long('Touched', 200),
      'src/features/cart/logic.ts': long('logic', 200),
      'src/shared/a.ts': 'export const a = 1;\n',
    },
    { git: true },
  );
  put(root, { 'src/features/cart/Touched.tsx': `${long('Touched', 200)}export const added = 1;\n` });
  const { lines } = bundle(root, 'cart', { maxKb: 12 });
  const text = read(root, 'cart');
  assert.ok(Buffer.byteLength(text) <= 12 * 1024);
  assert.match(lines[0], /, 1 cut to fit$/);
  assert.match(text, /Cut to fit 12 KB.*\n- src\/features\/cart\/Big\.tsx: exports only\n/);
  assert.match(text, /⟨changed⟩ export const added = 1;/);
  assert.equal(text.match(/uselogic\(\)/g).length, 200);

  const tiny = bundle(root, 'cart', { maxKb: 0.5 });
  assert.match(tiny.lines[0], /still over 0\.5 KB$/);
  assert.match(read(root, 'cart'), /Still over 0\.5 KB/);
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
  assert.match(bundle(root, 'cart').lines[0], /cart: 3 files/);
  const text = read(root, 'cart');
  assert.match(text, /The graph covers JavaScript and TypeScript only/);
  assert.match(text, /def handler/);
  const unknown = bundle(root, 'nope');
  assert.equal(unknown.exitCode, 2);
  assert.deepEqual(unknown.lines, ['bundle: no code found for feature nope; there are: billing, cart']);
});

test('a folder narrows a feature; a note alone makes one of the paths it names', { skip }, (t) => {
  const root = repo(t, {
    ...APP,
    'src/shared/sync/queue.ts': 'export const queue = 1;\n',
    '.claude/hecpack/features/offline.md': '# Offline\n\n**Owner**: `src/shared/sync/queue`\n**Allowed links**: `src/features/auth/`\n',
  });
  assert.match(bundle(root, 'cart/store').lines[0], /^tmp\/handoff\/slice-cart-store-bundle\.md .* cart\/store: 1 files, 0 changed$/);
  assert.deepEqual(bundle(root, 'cart/nope').lines, ['bundle: no folder nope in cart; it has: store']);
  assert.match(bundle(root, 'offline').lines[0], /offline: 1 files/);
  assert.match(read(root, 'offline'), /#### src\/shared\/sync\/queue\.ts/);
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
    'e2e/useCart.spec.ts': 'x\n',
    'e2e/login.spec.ts': "test('login', () => {});\n",
  });
  // No package in the project, and an npm that finds no global one.
  const env = { ...process.env, PATH: '/nonexistent', NODE_PATH: '', HECPACK_TYPESCRIPT: '' };
  const out = execFileSync(process.execPath, [new URL('../scripts/bundle.mjs', import.meta.url).pathname, '--project', root, '--feature', 'cart'], { cwd: root, env, encoding: 'utf8' });
  assert.match(out, /^bundle: files only, no graph/);
  const text = read(root, 'cart');
  assert.match(text, /No import graph, links or read counts/);
  assert.match(text, /no change marks/);
  assert.match(text, /const rows = await fetch/);
  assert.equal(section(text, 'Links'), '');
  const found = section(text, 'Found by text, no graph');
  assert.match(found, /Import cart:\n- src\/app\/basket\/Basket\.tsx:2 → src\/features\/cart\/index\.ts\n- src\/features\/auth\/Login\.tsx:1 → src\/features\/cart\/index\.ts\n\n/, 'an alias and a relative path; a comment is no import');
  assert.match(found, /Locale files that name cart:\n- src\/locales\/en\.json:2\n\n/, 'cartoon is another word');
  assert.match(found, /E2E files that name cart or Basket.*:\n- e2e\/basket\.spec\.ts:1\n- e2e\/useCart\.spec\.ts: by its name\n\n/);
});

test('diff marks and blocks: changed, removed and new lines, a fence longer than the file has', () => {
  const marks = diffMarks('diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +0,0 @@\n-x\n-y\n@@ -5 +3 @@\n-old\n+++ b/not-a-file\ndiff --git a/b.ts b/b.ts\nnew file mode 100644\n--- /dev/null\n+++ b/b.ts\n@@ -0,0 +1 @@\n+b\n');
  assert.deepEqual([...marks.keys()], ['a.ts', 'b.ts']);
  assert.deepEqual([...marks.get('a.ts').changed], [3]);
  assert.deepEqual([...marks.get('a.ts').removed], [[1, 2]]);
  assert.equal(marks.get('b.ts').added, true);
  const block = fileBlock({ path: 'a.ts', text: 'one\n```\nthree\n', marks: marks.get('a.ts'), form: 'whole' });
  assert.equal(block, '#### a.ts ⟨has changes⟩\n````ts\n    ⟨removed 2⟩\n   1 one\n   2 ```\n   3 ⟨changed⟩ three\n````\n');
});

test('the options: one of --feature and --changed, --out with --feature only', (t) => {
  const root = repo(t, { 'a.txt': '' });
  assert.throws(() => parseOptions([], root), /expected --feature/);
  assert.throws(() => parseOptions(['--feature', 'a', '--changed'], root), /expected --feature/);
  assert.throws(() => parseOptions(['--changed', '--out', 'x.md'], root), /--out goes with --feature/);
  assert.throws(() => parseOptions(['--changed', '--max-kb', 'x'], root), /--max-kb/);
  assert.equal(parseOptions(['--feature', 'a', '--project', root], root).maxKb, 250);
  assert.deepEqual(run({ root, feature: null, out: null, maxKb: 250 }), { exitCode: 2, lines: ['bundle: --changed needs a git work tree'] });
  assert.ok(!existsSync(join(root, 'tmp')));
});

test('a feature in another language claims no links or reads, and says why', { skip }, (t) => {
  const root = repo(t, { 'svc/cart/rules.py': 'from svc.auth import user\n', 'svc/auth/user.py': 'x = 1\n' });
  assert.equal(bundle(root, 'cart').exitCode, 0);
  const text = read(root, 'cart');
  assert.match(text, /No import graph, links or read counts: they are read from JavaScript and TypeScript only\./);
  assert.ok(!section(text, 'Links') && !section(text, 'Reads and listeners'));
  assert.match(section(text, 'Logic'), /from svc\.auth import user/);
});

test('a screen shown whole is not under the outlines', { skip }, (t) => {
  const root = repo(t, { 'package.json': '{ "name": "shop" }', 'src/features/cart/Cart.tsx': 'export const Cart = 1;\n', 'src/features/cart/Old.tsx': APP['src/features/cart/Cart.tsx'], 'src/features/cart/a.ts': '' }, { git: true });
  put(root, { 'src/features/cart/New.tsx': APP['src/features/cart/Cart.tsx'] });
  bundle(root, 'cart');
  const text = read(root, 'cart');
  assert.deepEqual([...section(text, 'UI and data, whole').matchAll(/^#### (.*)$/gm)].map((match) => match[1]), ['src/features/cart/Cart.tsx', 'src/features/cart/New.tsx ⟨new⟩']);
  assert.deepEqual([...section(text, 'UI and data, outlines').matchAll(/^#### (.*)$/gm)].map((match) => match[1]), ['src/features/cart/Old.tsx (outline)']);
});

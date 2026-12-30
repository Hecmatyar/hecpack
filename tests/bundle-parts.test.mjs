// What a bundle is made of: the modules of a feature, the data table, the module-contract rule in the architecture check.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runCheck } from '../scripts/arch.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { useLines } from '../scripts/lib/review/data.mjs';
import { modulesOf } from '../scripts/lib/review/modules.mjs';
import { featureModules, findFeature, loadProject } from '../scripts/lib/review/project.mjs';
import { scratch } from './helpers.mjs';

// The facts store of these runs, never the user's.
process.env.CLAUDE_PLUGIN_DATA = scratch();

const skip = !loadTypeScript(process.cwd()) && 'no TypeScript package to parse with (npm i -g typescript or HECPACK_TYPESCRIPT)';

const repo = (t, files) => {
  const root = mkdtempSync(join(tmpdir(), 'parts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries({ 'package.json': '{ "name": "shop" }', ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

// Files → { path: [`<op> <data>`] }, what is not resolved as `? <op> <text>`.
const dataOf = (t, files) => {
  const project = loadProject(repo(t, files));
  return Object.fromEntries(Object.keys(files).map((path) => {
    const { uses, unresolved } = project.dataAt(path);
    return [path, [...uses.map(({ op, data }) => `${op} ${data}`), ...unresolved.map(({ op, text }) => `? ${op} ${text}`)].sort()];
  }));
};

test('client state: stores, slices, contexts, browser storage, by who writes, reads and listens', { skip }, (t) => {
  const found = dataOf(t, {
    'src/cart/store.ts': "import { create } from 'zustand';\nimport { persist } from 'zustand/middleware';\nexport const useCart = create<any>()(persist((set) => ({ items: [] }), { name: 'cart' }));\nexport const clear = () => useCart.setState({});\n",
    'src/cart/View.tsx': "import { createContext, useContext } from 'react';\nimport { useCart } from './store';\nexport const Ctx = createContext(null);\nexport const View = () => { useCart((state) => state.items); useCart.getState().add(1); useContext(Ctx); return <Ctx.Provider value={1} />; };\n",
    'src/cart/slice.ts': "import { createSlice } from '@reduxjs/toolkit';\nexport const cartSlice = createSlice({ name: 'cart', reducers: {} });\nexport const { added } = cartSlice.actions;\nexport const selectItems = (state) => state.cart.items;\n",
    'src/cart/redux.ts': "import { useDispatch, useSelector } from 'react-redux';\nimport { added, selectItems } from './slice';\nexport const useRedux = () => { useSelector(selectItems); useSelector(other); useDispatch()(added(1)); };\n",
    'src/cart/keep.ts': "export const keep = () => { localStorage.setItem('cart', '1'); new Map().get('cart'); };\n",
  });
  assert.deepEqual(found['src/cart/store.ts'], ['defines store:src/cart/store.ts#useCart', 'writes store:src/cart/store.ts#useCart']);
  assert.deepEqual(found['src/cart/View.tsx'], [
    'calls store:src/cart/store.ts#useCart',
    'defines store:src/cart/View.tsx#Ctx',
    'listens store:src/cart/View.tsx#Ctx',
    'listens store:src/cart/store.ts#useCart',
    'writes store:src/cart/View.tsx#Ctx',
  ]);
  assert.deepEqual(found['src/cart/redux.ts'], ['? listens useSelector(other)', 'listens store:src/cart/slice.ts#cartSlice', 'writes store:src/cart/slice.ts#cartSlice']);
  assert.deepEqual(found['src/cart/keep.ts'], ['writes storage:cart']);
});

test('server state: query keys, endpoints and who answers them; what is only known at run time is named', { skip }, (t) => {
  const found = dataOf(t, {
    'src/cart/queries.ts': "import { useQuery, useQueryClient } from '@tanstack/react-query';\nconst KEY = 'cart';\nconst keys = { one: (id) => ['cart', id] };\nexport const useItems = (id) => useQuery({ queryKey: [KEY, 'items', id], queryFn: () => fetch(`/api/cart/${id}?x=1`) });\nexport const useOne = () => useQuery({ queryKey: keys.one(1) });\nexport const useStale = () => { const client = useQueryClient(); client.invalidateQueries({ queryKey: [KEY] }); };\nexport const send = () => fetch('/api/cart', { method: 'POST' });\nexport const any = (url) => fetch(url);\n",
    'src/app/api/cart/route.ts': 'export const GET = () => {};\n',
  });
  assert.deepEqual(found['src/cart/queries.ts'], [
    '? reads fetch(url)',
    'listens query:cart/*',
    'listens query:cart/items/*',
    'reads endpoint:/api/cart/*',
    'refreshes query:cart',
    'writes endpoint:/api/cart',
  ]);
  assert.deepEqual(found['src/app/api/cart/route.ts'], ['answers endpoint:/api/cart']);
});

test('the database: ORM models, SQL in code and in files, document collections', { skip }, (t) => {
  const found = dataOf(t, {
    'src/db/orm.ts': "import { pgTable } from 'drizzle-orm/pg-core';\nexport const rows = pgTable('cart_rows', {});\nexport const go = async (db) => { await db.insert(rows).values({}); await prisma.cartItem.findMany(); await supabase.from('users').insert({}); };\n",
    'src/db/sql.ts': "export const orders = (sql) => sql`SELECT * FROM orders o JOIN lines l ON l.id = o.id`;\nexport const hint = 'Select a date from the list';\n",
    'src/db/docs.ts': "import { collection, doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';\nconst cartRef = (uid) => collection(db, 'users', uid, 'cart');\nexport const watch = (uid) => onSnapshot(cartRef(uid), () => {});\nexport const save = (uid) => setDoc(doc(cartRef(uid), 'x'), {});\nexport const load = (ref) => getDoc(ref);\n",
    'src/db/mongo.ts': "export const all = (db) => db.collection('carts').find({}).toArray();\n",
    'db/schema.sql': 'create table if not exists public.orders (id int);\n',
    'svc/cart.py': 'QUERY = "SELECT id FROM carts WHERE x"\n# Select the user from the list\n',
    'prisma/schema.prisma': 'model CartItem {\n  id Int\n}\n',
  });
  assert.deepEqual(found, {
    'src/db/orm.ts': ['defines table:cart_rows', 'reads table:cartItem', 'writes table:cart_rows', 'writes table:users'],
    'src/db/sql.ts': ['reads table:lines', 'reads table:orders'],
    'src/db/docs.ts': ['? reads getDoc(ref)', 'listens collection:users/*/cart', 'writes collection:users/*/cart'],
    'src/db/mongo.ts': ['reads collection:carts'],
    'db/schema.sql': ['defines table:orders'],
    'svc/cart.py': ['reads table:carts'],
    'prisma/schema.prisma': ['defines table:cartItem'],
  });
});

test('the uses of a piece of data by place, the first of each', () => {
  const use = (op, path, line) => ({ op, path, line });
  const lines = useLines([use('reads', 'a.ts', 9), use('writes', 'a.ts', 1), use('writes', 'a.ts', 5), use('writes', 'b.ts', 2)], (path) => path[0]);
  assert.deepEqual(lines, ['writes: a a.ts:1 +1 · b b.ts:2', 'reads: a a.ts:9']);
});

test('modules: a top folder with what carries its name, role files by their users, wiring apart, screens', () => {
  const item = (path, takes = [], extra = {}) => ({ path, flow: path.split('/').slice(1, -1), layer: 'features', app: false, takes, ...extra });
  const modules = modulesOf([
    item('cart/payments/pay.ts'),
    item('cart/payment/card.ts'),
    item('cart/items/rows.ts', ['cart/hooks/useOpen.ts']),
    item('cart/items/ItemPayment.ts'),
    item('cart/hooks/useOpen.ts'),
    item('cart/hooks/useItemDraft.ts'),
    item('cart/lib/round.ts'),
    item('cart/Cart.tsx', ['cart/items/rows.ts', 'cart/payments/pay.ts']),
    item('app/cart/page.tsx', ['cart/Cart.tsx'], { app: true, flow: [] }),
  ]);
  assert.deepEqual(Object.fromEntries(modules.map(({ name, items }) => [name, items.map(({ path }) => path)])), {
    '(app)': ['app/cart/page.tsx'],
    '(features-wiring)': ['cart/Cart.tsx'],
    '(features)': ['cart/lib/round.ts'],
    items: ['cart/items/rows.ts', 'cart/items/ItemPayment.ts', 'cart/hooks/useOpen.ts', 'cart/hooks/useItemDraft.ts'],
    payments: ['cart/payments/pay.ts', 'cart/payment/card.ts'],
  });
});

test('a feature of one folder is one module; holds lines come before any name', { skip }, (t) => {
  const project = loadProject(repo(t, { 'src/cart/a.ts': 'export const a = 1;\n', 'src/cart/b.ts': "import { a } from './a';\nexport const b = a;\n" }));
  const cart = findFeature(project, 'cart');
  assert.equal(featureModules(project, cart).modules.length, 1);
  const { modules } = featureModules(project, cart, { holds: [{ module: 'base', globs: ['src/cart/a.ts'] }] });
  assert.deepEqual(modules.find(({ name }) => name === 'base').items.map(({ path }) => path), ['src/cart/a.ts']);
  assert.equal(modules.length, 2);
});

test('the architecture check holds the code to an accepted contract, on the edit of any file', { skip }, (t) => {
  const files = {
    '.claude/hecpack/architecture.md': '# Architecture\n\n## Check\n\n```hecpack-arch\n{}\n```\n',
    'src/features/cart/items/rows.ts': 'export const rows = 1;\nexport const inner = 2;\n',
    'src/features/cart/pay/pay.ts': "import { inner } from '../items/rows';\n\nexport const pay = inner;\n",
  };
  const note = (mark) => `# Cart\n\n\`\`\`contract\nfeature cart\n${mark}module items\ndoes keeps the rows\nprivate src/features/cart/items/rows.ts#inner\n\`\`\`\n`;
  const found = (root, paths = []) => runCheck(root, paths).lines.some((line) => /^error module-contract: src\/features\/cart\/pay\/pay\.ts:1 \(inner is private to items/.test(line));
  assert.equal(found(repo(t, files)), false);
  assert.equal(found(repo(t, { ...files, '.claude/hecpack/features/cart.md': note('draft\n') })), false);
  const root = repo(t, { ...files, '.claude/hecpack/features/cart.md': note('') });
  assert.equal(found(root), true);
  assert.equal(found(root, ['src/features/cart/pay/pay.ts']), true);
  assert.equal(found(root, ['src/features/cart/items/rows.ts']), false, 'the finding is the taker\'s');

  // With no accepted rules the contract is held all the same, and nothing else; the file tier leaves it to the full check.
  const { '.claude/hecpack/architecture.md': rules, ...code } = files;
  const bare = repo(t, { ...code, 'src/shared/ui/late.ts': "import { rows } from '../../features/cart/items/rows';\n\nexport const late = rows;\n", '.claude/hecpack/features/cart.md': note('') });
  const { exitCode, lines } = runCheck(bare, []);
  assert.equal(exitCode, 1);
  assert.deepEqual(lines.map((line) => line.split(/[:(]/)[0].trim()), ['error module-contract', 'arch', 'arch']);
  assert.match(lines.at(-1), /^arch: no rules yet \(.*\): only the contracts of the feature notes were checked$/);
  for (const [root, options] of [[bare, { fast: true }], [repo(t, code)], [repo(t, { ...code, '.claude/hecpack/features/cart.md': note('draft\n') })]]) {
    assert.deepEqual(runCheck(root, ['src/features/cart/pay/pay.ts'], options).lines, ['arch: no rules yet (.claude/hecpack/architecture.md); /hecpack:arch proposes them']);
  }
  assert.ok(rules);
});

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { parseOptions, runAdopt, runAudit, runCheck } from '../scripts/arch.mjs';
import { proposeLimits } from '../scripts/lib/arch/rules.mjs';
import { scratch } from './helpers.mjs';

// The facts store of these runs, never the user's.
process.env.CLAUDE_PLUGIN_DATA = scratch();

const skip = !loadTypeScript(process.cwd()) && 'no TypeScript package to parse with (npm i -g typescript or HECPACK_TYPESCRIPT)';

// A feature-sliced app with one of each problem the audit looks for (shared/ui/Button importing a store
// is both a layer-up and a dumb-smart break).
const APP = {
  'package.json': JSON.stringify({ name: 'shop', dependencies: { axios: '1.0.0', ky: '1.0.0', react: '19.0.0' } }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
  'src/main.tsx': `import { App } from './app/App';\n\nexport default App;\n`,
  'src/app/App.tsx': `import { Home } from '@/pages/home/Home';\n\nexport const App = Home;\n`,
  'src/pages/home/Home.tsx': `import { Header } from '@/widgets/header/Header';\nimport { Cart } from '@/features/cart/Cart';\n\nexport const Home = [Header, Cart];\n`,
  'src/widgets/header/Header.tsx': `import { Big } from '@/shared/ui/Big';\nimport { Button } from '@/shared/ui/Button';\n\nexport const Header = [Big, Button];\n`,
  'src/features/cart/Cart.tsx': `import axios from 'axios';\nimport { useUser } from '../auth/useUser';\nimport { product } from '@/entities/product/model';\nimport { a } from './a';\n\nexport const Cart = [axios, useUser, product, a];\n`,
  'src/features/cart/a.ts': `import { b } from './b';\n\nexport const a = () => b;\n`,
  'src/features/cart/b.ts': `import { a } from './a';\n\nexport const b = () => a;\n`,
  'src/features/cart/old.ts': `export const old = 1;\n`,
  'src/features/auth/useUser.ts': `import ky from 'ky';\n\nexport const useUser = ky;\n`,
  'src/entities/product/model.ts': `import { Cart } from '@/features/cart/Cart';\n\nexport const product = Cart;\n`,
  'src/entities/product/store/productStore.ts': `export const productStore = 1;\n`,
  'src/shared/ui/Button.tsx': `import { productStore } from '@/entities/product/store/productStore';\n\nexport const Button = productStore;\n`,
  'src/shared/lib/format.ts': `import { Button } from '../ui/Button';\n\nexport const format = Button;\n`,
  'src/shared/ui/Big.tsx': `export const Big = 1;\n${'// line\n'.repeat(220)}`,
};

const repo = (t, files) => {
  const root = mkdtempSync(join(tmpdir(), 'arch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const files = (root) => readdirSync(root, { recursive: true }).sort();

const ARCHITECTURE = (block) => `# Architecture\n\n## Check\n\n\`\`\`hecpack-arch\n${block}\n\`\`\`\n`;

test('the audit infers the layers and finds one of each problem', { skip }, (t) => {
  const root = repo(t, APP);
  const before = files(root);
  const summary = runAudit(root);
  assert.deepEqual(files(root), before, 'the audit writes nothing into the project');
  assert.equal(summary.rules, 'inferred from folder names');
  assert.deepEqual(summary.layers, [
    'app: src/app',
    'pages: src/pages/*',
    'widgets (slices apart): src/widgets/*',
    'features (slices apart): src/features/*',
    'entities: src/entities/*',
    'shared: src/shared/*',
  ]);
  assert.deepEqual(summary.sharedUi, ['src/shared/ui']);
  const counts = Object.fromEntries(Object.entries(summary.breaks).map(([rule, { count }]) => [rule, count]));
  assert.deepEqual(counts, { 'layer-up': 2, sideways: 1, 'dumb-smart': 1, 'leaf-up': 1, 'kit-size': 1 });
  assert.match(summary.breaks['layer-up'].top[0], /^src\/entities\/product\/model\.ts:1 → src\/features\/cart\/Cart\.tsx \(entities imports features/);
  assert.match(summary.breaks['dumb-smart'].top[0], /^src\/shared\/ui\/Button\.tsx:1 → .*\(shared UI imports store code\)/);
  assert.match(summary.breaks.sideways.top[0], /^src\/features\/cart\/Cart\.tsx:2 → src\/features\/auth\/useUser\.ts/);
  assert.match(summary.breaks['leaf-up'].top[0], /lib imports ui: leaves stay leaves/);
  assert.equal(summary.cycles.count, 2);
  assert.ok(summary.cycles.top.some((line) => line.startsWith('2 files: src/features/cart/a.ts → src/features/cart/b.ts → src/features/cart/a.ts')));
  assert.deepEqual(summary.unused.top, ['src/features/cart/old.ts', 'src/shared/lib/format.ts']);
  assert.deepEqual(summary.twoTools, [{ job: 'data fetching', used: ['axios (1 files)', 'ky (1 files)'] }]);
  assert.ok(summary.readFirst.includes('src/entities/product/model.ts'));
  assert.equal(summary.proposedRules.layers.length, 6);
});

test('in a monorepo the layers come from the packages; an e2e package and a slice named core hold none', { skip }, (t) => {
  const pkg = (name) => JSON.stringify({ name });
  const root = repo(t, {
    'package.json': JSON.stringify({ name: 'mono', private: true, workspaces: ['apps/*', 'libs/*'] }),
    'apps/web/package.json': pkg('web'),
    'apps/web/src/app/page.tsx': `import { list } from 'features/list';\n\nexport default list;\n`,
    'apps/web-e2e/package.json': pkg('web-e2e'),
    'apps/web-e2e/src/home.ts': `export const home = 1;\n`,
    'libs/features/package.json': JSON.stringify({ name: 'features', exports: { '.': './src/index.ts' } }),
    'libs/features/src/index.ts': `export * from './list/list';\n`,
    'libs/features/src/list/list.ts': `import { base } from 'core';\nimport { inner } from '../core/inner';\n\nexport const list = [base, inner];\n`,
    'libs/features/src/core/inner.ts': `export const inner = 1;\n`,
    'libs/core/package.json': JSON.stringify({ name: 'core', exports: { '.': './src/index.ts' } }),
    'libs/core/src/index.ts': `export * from './base/base';\n`,
    'libs/core/src/base/base.ts': `export const base = 1;\n`,
  });
  assert.deepEqual(runAudit(root).layers, ['app: apps/web', 'features (slices apart): libs/features/src/*', 'shared: libs/core/src/*']);
});

test('the check holds the touched files to the accepted rules; allow takes an exception with its why', { skip }, (t) => {
  const root = repo(t, APP);
  const block = (allow) =>
    JSON.stringify({ layers: [{ name: 'features', paths: ['src/features/*'], isolated: true }, { name: 'entities', paths: ['src/entities/*'] }], roles: false, allow });
  mkdirSync(join(root, '.claude/hecpack'), { recursive: true });
  writeFileSync(join(root, '.claude/hecpack/architecture.md'), ARCHITECTURE(block([])));
  const before = files(root);
  const touched = runCheck(root, ['src/entities/product/model.ts']);
  assert.deepEqual(files(root), before, 'the check writes nothing into the project');
  assert.equal(touched.exitCode, 1);
  assert.deepEqual(touched.lines, [
    'error layer-up: src/entities/product/model.ts:1 → src/features/cart/Cart.tsx (entities imports features, a layer above it)',
    'error cycle: src/entities/product/model.ts (2 files: src/entities/product/model.ts → src/features/cart/Cart.tsx → src/entities/product/model.ts)',
    'arch: 2 errors, 0 warnings, 1 files checked',
  ]);
  assert.equal(runCheck(root, ['src/app/App.tsx']).exitCode, 0);
  writeFileSync(
    join(root, '.claude/hecpack/architecture.md'),
    ARCHITECTURE(block([{ from: 'src/features/cart/**', to: 'src/features/auth/useUser.ts', why: 'the cart needs the signed-in user' }])),
  );
  assert.ok(!runCheck(root, ['src/features/cart/Cart.tsx']).lines.some((line) => line.includes('sideways')));
});

test('adopting puts architecture.md next to stack.md for code sessions and the builder, once', (t) => {
  const root = repo(t, {
    '.claude/hecpack/architecture.md': ARCHITECTURE('{}'),
    '.claude/hecpack/context-map.json': JSON.stringify({
      types: { q: ['.claude/hecpack/stack.md'], code: ['hecpack:core/code.md', '.claude/hecpack/stack.md', '.claude/hecpack/project-map.md'] },
      agents: { 'hecpack:builder': ['hecpack:core/code.md', '.claude/hecpack/stack.md'], 'hecpack:checker': ['.claude/hecpack/stack.md'] },
    }),
  });
  assert.deepEqual(runAdopt(root).lines, ['arch: .claude/hecpack/architecture.md added to 2 lists of the context map']);
  const map = JSON.parse(readFileSync(join(root, '.claude/hecpack/context-map.json'), 'utf8'));
  assert.deepEqual(map.types.code, ['hecpack:core/code.md', '.claude/hecpack/stack.md', '.claude/hecpack/architecture.md', '.claude/hecpack/project-map.md']);
  assert.deepEqual(map.agents['hecpack:checker'], ['.claude/hecpack/stack.md']);
  assert.deepEqual(map.types.q, ['.claude/hecpack/stack.md']);
  assert.deepEqual(runAdopt(root).lines, ['arch: .claude/hecpack/architecture.md is already in the context map']);
});

const git = (root, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' });

const commit = (root) => {
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'first');
};

const PLAIN = { roles: false };

// A project with accepted rules; the lines of one rule, without the totals.
const accepted = (t, files, block = PLAIN) => repo(t, { 'package.json': '{}', '.claude/hecpack/architecture.md': ARCHITECTURE(JSON.stringify(block)), ...files });
const linesOf = (root, rule, paths = [], options) => runCheck(root, paths, options).lines.filter((line) => line.startsWith(`warn ${rule}: `) || line.startsWith(`error ${rule}: `));

test('--changed and --diff take the files from git; comments are read on changed lines only', { skip }, (t) => {
  const old = '// one\n// two\n// three\nconst kept = 1;\n';
  const root = accepted(t, { 'src/a.ts': old + '\n\n\n\nexport const a = kept;\n', 'src/b.ts': 'export const b = 1;\n' });
  commit(root);
  assert.deepEqual(runCheck(root, [], { range: 'HEAD' }).lines, ['arch: no changed code files']);
  writeFileSync(join(root, 'src/a.ts'), old + '\n\n\n\n// set the user name\nsetUserName(kept);\nexport const a = kept;\n');
  writeFileSync(join(root, 'src/new.ts'), '/**\n * One.\n * Two.\n * Three.\n * @param x y\n */\n// eslint-disable-next-line no-new\nnew Map();\n');
  const changed = runCheck(root, [], { range: 'HEAD' });
  assert.equal(changed.exitCode, 0);
  assert.deepEqual(changed.lines, [
    'warn comments: src/a.ts:9 (says what the next line says)',
    'warn comments: src/new.ts:1 (3 lines of comment (limit 2))',
    'arch: 0 errors, 2 warnings, 2 files checked',
  ]);
  assert.match(runCheck(root, ['src/new.ts'], { range: 'HEAD' }).lines.at(-1), /1 files checked/);
  assert.equal(linesOf(root, 'comments', ['src/a.ts']).length, 1, 'named files are read against HEAD too');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'second');
  assert.match(runCheck(root, [], { range: 'HEAD~1..HEAD' }).lines.at(-1), /2 files checked/);
  assert.throws(() => runCheck(root, [], { range: 'nowhere' }), /cannot read the range/);
  assert.throws(() => runCheck(root, [], { range: '--output=x' }), /not a git range/);
});

test('--changed works before the first commit and is refused without git', { skip }, (t) => {
  const root = accepted(t, { 'src/a.ts': 'export const a = 1;\n' });
  assert.throws(() => runCheck(root, [], { range: 'HEAD' }), /need a git work tree/);
  git(root, 'init', '-q');
  assert.match(runCheck(root, [], { range: 'HEAD' }).lines.at(-1), /2 files checked/, 'architecture.md is a checked doc');
});

test('the options: a range goes with --check, one range at a time', (t) => {
  const root = repo(t, {});
  assert.equal(parseOptions(['--check', '--changed'], root).range, 'HEAD');
  assert.equal(parseOptions(['--check', '--diff', 'main...HEAD'], root).range, 'main...HEAD');
  assert.throws(() => parseOptions(['--changed'], root), /go with --check/);
  assert.throws(() => parseOptions(['--check', '--changed', '--diff', 'main'], root), /either/);
});

test('--fast judges the named files by themselves, reading no other, and says what it left out', { skip }, (t) => {
  const out = scratch();
  const root = repo(t, { ...APP, '.claude/hecpack/architecture.md': ARCHITECTURE(JSON.stringify({ layers: [{ name: 'features', paths: ['src/features/*'], isolated: true }, { name: 'entities', paths: ['src/entities/*'] }, { name: 'shared', paths: ['src/shared/*'] }], sharedUi: ['src/shared/ui'] })) });
  const paths = ['src/features/cart/Cart.tsx', 'src/features/cart/a.ts', 'src/shared/ui/Button.tsx', 'src/shared/ui/Big.tsx'];
  const whole = runCheck(root, paths, { out });
  const fast = runCheck(root, paths, { out, fast: true });
  assert.equal(fast.exitCode, 1);
  const perFile = whole.lines.filter((line) => /^(?:error|warn) /.test(line) && !/^(?:error cycle|warn (?:one-caller|hook-depth|stray-exports)): /.test(line));
  assert.ok(whole.lines.some((line) => line.startsWith('error cycle: ')));
  assert.deepEqual(fast.lines.filter((line) => /^(?:error|warn) /.test(line)), perFile);
  for (const rule of ['sideways', 'layer-up', 'dumb-smart', 'kit-size']) assert.ok(perFile.some((line) => line.includes(` ${rule}: `)), rule);
  assert.equal(fast.parsed, paths.length, 'no other file is parsed');
  assert.match(fast.lines.at(-1), /^arch: --fast left out cycles/);
  // The kept facts of the whole project survive a fast run.
  assert.equal(runCheck(root, [], { out }).parsed, 0);

  assert.equal(parseOptions(['--check', '--fast', 'src/a.ts'], root).fast, true);
  assert.throws(() => parseOptions(['--check', '--fast'], root), /--fast goes with --check and the files/);
  assert.throws(() => parseOptions(['--fast', 'src/a.ts'], root), /--fast goes with --check/);
});

test('a second run reads only the files whose content changed, and keeps the store out of the project', { skip }, (t) => {
  const out = scratch();
  const root = accepted(t, { 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': "import { a } from './a';\n\nexport const b = a;\n" });
  assert.equal(runCheck(root, [], { out }).parsed, 2);
  const again = runCheck(root, [], { out });
  assert.equal(again.parsed, 0);
  assert.deepEqual(again.lines, runCheck(root, [], { out: scratch() }).lines);
  writeFileSync(join(root, 'src/a.ts'), 'export const a = 2;\n');
  assert.equal(runCheck(root, [], { out }).parsed, 1);
  assert.ok(existsSync(join(out, readdirSync(out)[0])));
  assert.deepEqual(files(root).filter((path) => path.endsWith('.json')), ['package.json']);
});

const SIMPLE = {
  'src/app/Screen.tsx': [
    "import { useOne } from '../hooks/useOne';",
    "import { useTwice } from '../hooks/useTwice';",
    "import { Wrap } from '../parts';",
    "import { useCart } from '../hooks/cart';",
    '',
    'export const Screen = () => { useOne(); useTwice(); useCart(); return <Wrap>x</Wrap>; };',
    '',
  ].join('\n'),
  'src/app/Other.tsx': "import { useTwice } from '../hooks/useTwice';\n\nexport const Other = () => useTwice();\n",
  'src/hooks/useOne.ts': 'export const useOne = () => 1;\n',
  'src/hooks/useOne.test.ts': "import { useOne } from './useOne';\n\ntest('one', () => useOne());\n",
  'src/hooks/useTwice.ts': 'export function useTwice() { return 2; }\n',
  'src/hooks/cart.ts': "import { create } from 'zustand';\n\nexport const useCart = create<number>()(() => 1);\n",
  'src/parts/index.ts': "export { default as Wrap } from './Wrap';\n",
  'src/parts/Wrap.tsx': "import { Box } from './Box';\n\nexport default function Wrap(props) {\n  return <Box {...props} />;\n}\n",
  'src/parts/Box.tsx': "import { createContext, useContext } from 'react';\n\nconst Boxed = createContext(null);\nexport const useBoxed = () => useContext(Boxed);\nexport const Box = ({ children }) => <div><Boxed.Provider>{children}</Boxed.Provider></div>;\n",
  'src/index.ts': "export * from './app/Screen';\nexport * from './app/Other';\n",
};

test('one-caller: a hook, a thin wrapper and a store with one caller; a test is no caller, a context reader is spared', { skip }, (t) => {
  const root = accepted(t, SIMPLE);
  assert.deepEqual(
    linesOf(root, 'one-caller').map((line) => /: (\S+) \((\S+) \((\w+)\)/.exec(line).slice(1).join(' ')),
    ['src/hooks/cart.ts:3 useCart store', 'src/hooks/useOne.ts:1 useOne hook', 'src/parts/Wrap.tsx:3 Wrap wrapper'],
  );
  assert.equal(linesOf(root, 'one-caller', ['src/app/Screen.tsx']).length, 0, 'only the blocks of the files checked');
  const off = accepted(t, SIMPLE, { ...PLAIN, rules: { 'one-caller': false } });
  assert.deepEqual(linesOf(off, 'one-caller'), []);
  const spared = accepted(t, SIMPLE, { ...PLAIN, allow: [{ rule: 'one-caller', from: 'src/hooks/**', why: 'kept apart' }] });
  assert.equal(linesOf(spared, 'one-caller').length, 1);
  const tight = accepted(t, SIMPLE, { ...PLAIN, limits: { kitLines: 6 } });
  assert.deepEqual(linesOf(tight, 'one-caller'), [], 'not when the caller would pass the kit limits');
  const slices = accepted(t, SIMPLE, { ...PLAIN, layers: [{ name: 'src', paths: ['src/*'] }] });
  assert.deepEqual(linesOf(slices, 'one-caller'), [], "another slice's caller uses its API");
});

test('hook-depth: the longest chain over the limit, through imports and private hooks', { skip }, (t) => {
  const root = accepted(t, {
    'src/x/useA.ts': "import { useB } from './useB';\n\nexport const useA = () => useB();\n",
    'src/x/useB.ts': "import useC from './useC';\n\nconst useInner = () => useC();\nexport const useB = () => useInner();\n",
    'src/x/useC.ts': 'const useD = () => 1;\nexport default function useC() { return useD(); }\n',
  });
  assert.deepEqual(linesOf(root, 'hook-depth'), ['warn hook-depth: src/x/useA.ts:3 (a chain of 5 hooks, useA → useB → useInner → useC → useD (limit 4))']);
  assert.equal(linesOf(root, 'hook-depth', ['src/x/useC.ts']).length, 1, 'a file inside the chain shows it');
});

test('stray-exports: a runtime name nobody takes; entries, routes, types and tests’ names are left', { skip }, (t) => {
  const root = accepted(t, {
    'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
    'src/app/page.tsx': "import * as all from '../lib/all';\nimport { used } from '../lib/some';\n\nexport const dynamic = [all, used];\n",
    'src/index.ts': "export { open } from './lib/open';\n",
    'src/lib/all.ts': 'export const anything = 1;\n',
    'src/lib/open.ts': 'export const open = 1;\nexport const shut = 2;\n',
    'src/lib/some.ts': 'export const used = 1;\nexport const tested = 2;\nexport const stray = 3;\nexport interface Props {}\n',
    'src/lib/some.test.ts': "import { tested } from './some';\n",
    'src/lib/lazy.ts': 'export const lazy = 1;\n',
    'src/lib/load.ts': "void import('./lazy');\n",
  });
  assert.deepEqual(linesOf(root, 'stray-exports'), [
    'warn stray-exports: src/lib/open.ts:2 (shut: imported by no file)',
    'warn stray-exports: src/lib/some.ts:3 (stray: imported by no file)',
  ]);
});

test('central-helpers: the pattern in code, not in comments, the helper file or an exception', { skip }, (t) => {
  const row = { pattern: '\\.toFixed\\(', use: 'formatMoney from src/lib/money.ts', why: 'one rounding', except: ['src/legacy/**'] };
  const root = accepted(
    t,
    {
      'src/lib/money.ts': 'export const formatMoney = (x) => x.toFixed(2);\n',
      'src/legacy/old.ts': 'export const old = (x) => x.toFixed(2);\n',
      'src/x/a.ts': '// x.toFixed(2)\nexport const a = (x) => x.toFixed(2);\nexport const b = (x) => x.toFixed(1);\n',
    },
    { ...PLAIN, centralHelpers: [row] },
  );
  assert.deepEqual(linesOf(root, 'central-helpers'), ['warn central-helpers: src/x/a.ts:2 (2 places: use formatMoney from src/lib/money.ts, one rounding)']);
  const broken = accepted(t, { 'src/a.ts': '' }, { ...PLAIN, centralHelpers: [{ ...row, pattern: '(' }] });
  assert.throws(() => runCheck(broken, []), /not a regular expression/);
});

test('kit-markup-late, test-shape and test-growth', { skip }, (t) => {
  const mocks = (count) => Array.from({ length: count }, (_, i) => `vi.mock('./m${i}');\n`).join('');
  const root = accepted(t, {
    'src/x/Late.tsx': `export const Late = memo(() => {\n${'  work();\n'.repeat(45)}  return <div />;\n});\n`,
    'src/x/mocks.test.ts': `vi.mock('react');\n${mocks(6)}test('a', () => {});\n`,
    'src/x/few.test.ts': `${mocks(5)}test('a', () => {});\n`,
    'src/x/setup.test.ts': `${'work();\n'.repeat(101)}describe.each([1])('a', () => {});\n`,
  });
  assert.deepEqual(linesOf(root, 'kit-markup-late'), ['warn kit-markup-late: src/x/Late.tsx:1 (Late: markup starts 46 lines in (limit 40))']);
  assert.deepEqual(linesOf(root, 'test-shape'), [
    "warn test-shape: src/x/mocks.test.ts:2 (6 of the project's own modules mocked (flagged from 6))",
    'warn test-shape: src/x/setup.test.ts (101 of 102 lines before the first test (limit 100))',
  ]);
  commit(root);
  writeFileSync(join(root, 'src/x/code.ts'), 'work();\n'.repeat(20));
  writeFileSync(join(root, 'src/x/code.test.ts'), 'work();\n'.repeat(60));
  assert.deepEqual(linesOf(root, 'test-growth', [], { range: 'HEAD' }), [
    'warn test-growth: src/x/code.test.ts (tests +60 lines, source +20 (limit 2×); this file +60 of 1 test files)',
  ]);
  assert.deepEqual(linesOf(root, 'test-growth', ['src/x/code.test.ts']), [], 'named files are no diff');
});

test('the audit proposes kit limits from the components, never under the defaults', { skip }, (t) => {
  const graph = (sizes) => ({ nodes: new Map(sizes.map((lines, i) => [i, { ui: true, lines, imports: [], external: new Set() }])) });
  const defaults = { kitLines: 210, kitImports: 18, folderModules: 15 };
  assert.deepEqual(proposeLimits(graph([900, 900])), defaults, 'too few files to say');
  assert.deepEqual(proposeLimits(graph(Array(40).fill(60))), defaults);
  assert.equal(proposeLimits(graph([...Array(37).fill(100), 301, 400, 900])).kitLines, 310);
  assert.deepEqual(runAudit(accepted(t, SIMPLE)).proposedLimits, defaults);
  assert.equal(runAudit(accepted(t, SIMPLE, { limits: { kitLines: 100 } })).proposedLimits, undefined);
  assert.equal(runAudit(accepted(t, SIMPLE)).signals['one-caller'].count, 3);
});

// ── Checks that switch on by project (lib/arch/project.mjs) ─────────────────────────────────────────────────

const json = (value) => JSON.stringify(value);

test('locale-parity: missing and extra keys, placeholders, plural forms; one touched file checks its whole set', { skip }, (t) => {
  const root = accepted(t, {
    'src/a.ts': 'export const a = 1;\n',
    'locales/en.json': json({ title: 'Hi {{name}}', cart: { empty: 'Empty', items_one: 'One item', items_other: '{{count}} items' }, step_one: 'First' }),
    'locales/de.json': json({ title: 'Hallo {{nome}}', cart: { items_one: 'Ein Artikel', items_other: '{{count}} Artikel' }, step_one: 'Erst', old: 'Alt' }),
    'locales/ru.json': json({ title: '{{name}}', cart: { empty: 'Пусто', items_one: '{{count}}', items_other: '{{count}}' }, step_one: '1' }),
    'locales/ja.json': json({ title: '{{name}}', cart: { empty: '空', items: '{{count}}' }, step_one: '1' }),
    'locales/en-GB.json': json({ title: 'Hello {{name}}' }),
  });
  const expected = [
    'error locale-parity: locales/de.json (1 key not in en: old)',
    'error locale-parity: locales/de.json (1 key missing: cart.empty)',
    'error locale-parity: locales/de.json (placeholders differ: title (without {{name}}; {{nome}} not in en))',
    'error locale-parity: locales/ja.json (1 key not in en: cart.items)',
    'error locale-parity: locales/ru.json (plural forms ru needs are missing: cart.items (plural) (few, many))',
  ];
  assert.deepEqual(linesOf(root, 'locale-parity').sort(), [...expected].sort());
  assert.equal(linesOf(root, 'locale-parity', ['locales/ja.json']).length, expected.length);
  assert.deepEqual(linesOf(root, 'locale-parity', ['src/a.ts']), []);
  const off = accepted(t, { 'locales/en.json': '{"a":"1"}', 'locales/de.json': '{}' }, { ...PLAIN, rules: { 'locale-parity': false } });
  assert.deepEqual(linesOf(off, 'locale-parity'), []);
});

test('locale-parity: namespaces in folders, YAML under its language, ICU plurals and printf marks', { skip }, (t) => {
  const root = accepted(t, {
    'src/i18n/en/common.json': json({ files: '{n, plural, one {# file of {owner}} other {# files of {owner}}}', size: '%s of %s, 100%' }),
    'src/i18n/pl/common.json': json({ files: '{n, plural, one {# plik {owner}} other {# pliku}}', size: '%s, 100%' }),
    'src/i18n/en/home.json': json({ hi: 'Hi' }),
    'config/locales/en.yml': "en:\n  hello: 'Hello %{name}'\n  users:\n    one: 1 user\n    other: '%{count} users'\n",
    'config/locales/fr.yml': "fr:\n  hello: 'Bonjour'\n  users:\n    one: 1\n    other: '%{count}'\n",
    'locales/en.json': '{"a": "1"}',
    'locales/es.json': '{"a": ',
  });
  const lines = linesOf(root, 'locale-parity').sort();
  assert.equal(lines.length, 5, lines.join('\n'));
  assert.equal(lines[0], 'error locale-parity: config/locales/fr.yml (placeholders differ: hello (without {name}))');
  assert.match(lines[1], /^error locale-parity: locales\/es\.json \(not valid JSON: /);
  assert.deepEqual(lines.slice(2), [
    'error locale-parity: src/i18n/en/home.json (no home file in pl)',
    'error locale-parity: src/i18n/pl/common.json (placeholders differ: size (without %s×2))',
    'error locale-parity: src/i18n/pl/common.json (plural forms pl needs are missing: files (few, many))',
  ]);
});

test('doc-paths: stale paths in the agent docs; globs, URLs, packages, placeholders, code blocks and ignored folders pass', { skip }, (t) => {
  const root = accepted(t, {
    'package.json': json({ dependencies: { zod: '4.0.0', 'chart.js': '4.0.0' } }),
    '.gitignore': 'dist/\n',
    'src/cart/Cart.tsx': 'export const Cart = 1;\n',
    'src/cart/parts/Row.tsx': 'export const Row = 1;\n',
    'CLAUDE.md': [
      'See §src/cart/Cart.tsx§, §cart/Cart.tsx:12§, §src/cart/§, §Row.tsx§ and §cart/parts/Row§.',
      'Skip §src/**/*.ts§, §https://x.dev/a.md§, §zod/v4§, §chart.js§, §Node.js§, §src/<name>/index.ts§, §and/or§, §application/json§, §npm run a/b.js§, §.test.ts§.',
      'Build output: §dist/main.js§.',
      '§§§',
      '§src/gone.ts§',
      '§§§',
      'Stale: §src/old/Row.tsx§ and §src/basket/§, §Gone.tsx§.',
    ].join('\n').replaceAll('§', '`'),
    'docs/notes.md': 'Free text on `src/nowhere.ts`.\n',
    'docs/rules.md': 'Listed: `src/nowhere.ts`.\n',
    '.claude/hecpack/context-map.json': json({ types: { code: ['hecpack:core/code.md', 'docs/rules.md#One'] }, agents: {} }),
  });
  git(root, 'init', '-q');
  assert.deepEqual(linesOf(root, 'doc-paths'), [
    "error doc-paths: CLAUDE.md:7 ('src/old/Row.tsx' does not exist, there is src/cart/parts/Row.tsx)",
    "error doc-paths: CLAUDE.md:7 ('src/basket/' does not exist)",
    "error doc-paths: CLAUDE.md:7 ('Gone.tsx' does not exist)",
    "error doc-paths: docs/rules.md:1 ('src/nowhere.ts' does not exist)",
  ]);
  assert.equal(linesOf(root, 'doc-paths', ['docs/rules.md']).length, 1);
  assert.deepEqual(linesOf(root, 'doc-paths', ['src/cart/Cart.tsx']), [], 'an old stale path is no break of a code change');
  commit(root);
  rmSync(join(root, 'src/cart/Cart.tsx'));
  assert.deepEqual(linesOf(root, 'doc-paths', [], { range: 'HEAD' }), [
    "error doc-paths: CLAUDE.md:1 ('src/cart/Cart.tsx' does not exist)",
    "error doc-paths: CLAUDE.md:1 ('cart/Cart.tsx' does not exist)",
  ], 'what this change took away');
  const allowed = accepted(t, { 'CLAUDE.md': '`src/later.ts`\n', 'src/a.ts': '' }, { ...PLAIN, allow: [{ from: 'CLAUDE.md', to: 'src/later.ts', why: 'planned' }] });
  assert.deepEqual(linesOf(allowed, 'doc-paths'), []);
});

const SCREEN = [
  "import { StyleSheet } from 'react-native';",
  '',
  'export const Screen = () => (',
  "  <main className=\"bg-[#ff0000] p-[13px] w-[200px]\" style={{ padding: 12, width: 300, border: '1px solid #ccc' }}>",
  '    <a href="#add">#123</a>',
  '    <svg><path fill="#000" /></svg>',
  '  </main>',
  ');',
  'export const styles = StyleSheet.create({ row: { marginTop: 8, gap: 0 } });',
  '',
].join('\n');

test('token-literals: colours and spacings by hand where the package has tokens; the tokens, stories and drawings are spared', { skip }, (t) => {
  const files = { 'src/ui/Screen.tsx': SCREEN, 'src/ui/Screen.stories.tsx': SCREEN, 'src/ui/Plain.tsx': "export const Plain = () => <p className=\"p-4\">hi</p>;\n" };
  assert.deepEqual(linesOf(accepted(t, files), 'token-literals'), [], 'no token source');
  const colours = accepted(t, { ...files, 'src/theme/colors.ts': "export const colors = { red: '#ff0000' };\n" });
  assert.deepEqual(linesOf(colours, 'token-literals'), ['warn token-literals: src/ui/Screen.tsx:4 (2 literal colours (#ff0000, #ccc): use the tokens of src/theme)']);
  const scale = accepted(t, { ...files, 'src/theme/colors.tsx': "export const colors = { red: '#ff0000' };\nexport const spacing = [0, 4, 8];\n" });
  assert.deepEqual(linesOf(scale, 'token-literals'), [
    'warn token-literals: src/ui/Screen.tsx:4 (2 literal colours (#ff0000, #ccc), 3 literal spacings (13px, 12, 8): use the tokens of src/theme)',
  ]);
  const css = accepted(t, {
    'src/theme.ts': "export const colors = { red: '#ff0000' };\n",
    'src/ui/Box.tsx': "import styled from 'styled-components';\n\nexport const Box = styled.div`\n  color: ${(p) => p.theme.red};\n  background: rgba(0, 0, 0, 0.5);\n`;\n",
    'src/ui/Old.vue': '<template><p /></template>\n<style>\n#add { color: #abc; }\n</style>\n',
  });
  assert.deepEqual(linesOf(css, 'token-literals'), [
    'warn token-literals: src/ui/Box.tsx:5 (1 literal colour (rgba(0, 0, 0, 0.5)): use the tokens of src/theme.ts)',
    'warn token-literals: src/ui/Old.vue:3 (1 literal colour (#abc): use the tokens of src/theme.ts)',
  ]);
});

test('platform-pairs: the variants export the same runtime names and never import themselves', { skip }, (t) => {
  const files = {
    'src/ui/Card.tsx': 'export const Card = 1;\nexport const useCard = 2;\nexport interface Props {}\n',
    'src/ui/Card.ios.tsx': "import type { Props } from './Card';\nimport { useCard } from './Card';\n\nexport const Card = useCard;\n",
    'src/ui/Card.test.tsx': "import { Card } from './Card';\n",
    'src/ui/Map.tsx': "export * from './shared';\n",
    'src/ui/Map.web.tsx': 'export const Map = 1;\nexport const Pin = 2;\n',
    'src/ui/shared.ts': 'export const Map = 1;\nexport const Pin = 2;\n',
    'src/ui/Old.tsx': 'module.exports = { Old: 1 };\n',
    'src/ui/Old.ios.tsx': 'export const Old = 1;\n',
  };
  const native = { ...files, 'package.json': json({ dependencies: { 'react-native': '0.80.0' } }) };
  const expected = [
    'error platform-pairs: src/ui/Card.ios.tsx (does not export useCard, which Card.tsx does)',
    "error platform-pairs: src/ui/Card.ios.tsx:2 ('./Card' is this file itself on its platform: move the shared part to a file of its own)",
  ];
  const root = accepted(t, native);
  assert.deepEqual(linesOf(root, 'platform-pairs'), expected);
  assert.deepEqual(linesOf(root, 'platform-pairs', ['src/ui/Card.tsx']), expected, 'any file of the group checks it');
  assert.deepEqual(linesOf(accepted(t, files), 'platform-pairs'), [], 'no platform suffixes in this layout');
});

test('entry-only-index and deep-import: a package is entered through what it opens', { skip }, (t) => {
  const root = accepted(
    t,
    {
      'package.json': json({ name: 'mono', private: true, workspaces: ['apps/*', 'libs/*'] }),
      'tsconfig.json': json({ compilerOptions: { paths: { '@kit/*': ['./libs/kit/src/*'] } } }),
      'apps/web/package.json': json({ name: 'web' }),
      'apps/web/src/features/cart/index.ts': "export * from './Cart';\n",
      'apps/web/src/features/cart/Cart.ts': "import { a } from 'ui';\nimport { b } from 'ui/src/deep/b';\nimport { c } from '../../../../../libs/ui/src/deep/b';\nimport { k } from '@kit/k';\n\nexport const Cart = [a, b, c, k];\n",
      'apps/web/src/features/cart/parts/index.ts': 'export const part = 1;\n',
      'apps/web/src/main.ts': "import { Cart } from './features/cart';\nimport { part } from './features/cart/parts';\n\nexport default [Cart, part];\n",
      'libs/ui/package.json': json({ name: 'ui', main: './src/index.ts' }),
      'libs/ui/src/index.ts': "export * from './deep/b';\nexport const a = 1;\n",
      'libs/ui/src/deep/b.ts': 'export const b = 1;\nexport const c = 2;\n',
      'libs/kit/package.json': json({ name: 'kit', main: './src/index.ts' }),
      'libs/kit/src/index.ts': "export * from './k';\n",
      'libs/kit/src/k.ts': 'export const k = 1;\n',
    },
    { ...PLAIN, layers: [{ name: 'features', paths: ['apps/web/src/features/*'] }] },
  );
  assert.deepEqual(linesOf(root, 'entry-only-index'), [
    'warn entry-only-index: apps/web/src/features/cart/parts/index.ts (an index inside a package, imported by 1 file: name the module and import it by its path)',
  ]);
  assert.deepEqual(linesOf(root, 'deep-import'), [
    'warn deep-import: apps/web/src/features/cart/Cart.ts:2 → libs/ui/src/deep/b.ts (past the entry of ui)',
    'warn deep-import: apps/web/src/features/cart/Cart.ts:3 → libs/ui/src/deep/b.ts (past the entry of ui)',
  ]);
});

test('the audit lists these checks: errors with the breaks, warnings with the signals', { skip }, (t) => {
  const summary = runAudit(accepted(t, {
    'CLAUDE.md': '`src/gone.ts`\n',
    'src/theme.ts': "export const colors = { red: '#ff0000' };\n",
    'src/ui/A.tsx': "export const A = () => <p style={{ color: '#fff' }} />;\n",
  }));
  assert.equal(summary.breaks['doc-paths'].count, 1);
  assert.equal(summary.signals['token-literals'].count, 1);
});

test('without TypeScript the check still reads the translations and the docs, and says what did not run', (t) => {
  const root = accepted(t, { 'CLAUDE.md': '`src/gone.ts`\n', 'src/a.ts': '', 'locales/en.json': '{"a":"1"}', 'locales/de.json': '{}' });
  const script = new URL('../scripts/arch.mjs', import.meta.url).pathname;
  const run = spawnSync(process.execPath, [script, '--check', '--project', root], { encoding: 'utf8', env: { CLAUDE_PLUGIN_DATA: scratch(), PATH: '' } });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /^error locale-parity: locales\/de\.json/m);
  assert.match(run.stdout, /^error doc-paths: CLAUDE\.md:1/m);
  assert.match(run.stdout, /only locale-parity and doc-paths ran; the other rules: needs the TypeScript/);
});

test('a project without JavaScript or TypeScript gets the rules that apply, and is told so', (t) => {
  const files = { 'go.mod': 'module x\n', 'main.go': 'package main\n', 'CLAUDE.md': '`src/gone.go`\n', 'locales/en.json': '{"a":"1"}', 'locales/de.json': '{}' };
  const summary = runAudit(repo(t, files));
  assert.match(summary.note, /read only JavaScript and TypeScript/);
  assert.deepEqual(Object.keys(summary).sort(), ['breaks', 'docs', 'note'], 'no graph, no proposed rules');
  assert.deepEqual([summary.breaks['doc-paths'].count, summary.breaks['locale-parity'].count], [1, 1]);
  const { exitCode, lines } = runCheck(accepted(t, files), []);
  assert.equal(exitCode, 1);
  assert.match(lines.at(-1), /this project has none/);
  assert.doesNotMatch(lines.join('\n'), /dev dependency/);
});

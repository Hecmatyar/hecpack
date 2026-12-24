// Per-folder recipes (/hecpack:patterns): the role folders of a project worth a recipe of their own (routes,
// screens, components, feature slices, hooks, stores, forms, data access, unit tests, e2e), found by the
// folder names /hecpack:arch reads and the route folders of the layout, each with its path globs, its file
// count and the 2–3 files the model reads to write the recipe. A recipe is a path-scoped rule in
// .claude/rules/hecpack/, which Claude Code loads by itself when a session or a subagent reads or edits a
// matching file. Nothing here writes except writeRecipes, which the skill calls after the user's yes.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { TEST_FILE } from './arch/graph.mjs';
import { LAYER_GROUPS, ROLE_RANK, SHARED_UI } from './arch/rules.mjs';
import { OTHER_CODE, OTHER_TEST, testedName } from './code/other.mjs';
import { CODE_FILE } from './code/source.mjs';
import { readTree } from './code/tree.mjs';
import { fmPaths, frontmatter } from './context-tree.mjs';
import { findWorkspaces, readJson, SKIP_DIRS } from './detect.mjs';
import { readLayout, within } from './layout.mjs';

export const RECIPES_DIR = '.claude/rules/hecpack';
// A role with fewer files of its main type than this gets a recipe only when it is named (--refresh): there is no
// pattern to read off yet.
export const MIN_FILES = 2;
const MAX_GLOBS = 6;
const MAX_DIRS = 10;

const rank = (value) => Object.keys(ROLE_RANK).filter((name) => ROLE_RANK[name] === value);
const layerNames = (...names) => LAYER_GROUPS.filter((group) => group.names.some((name) => names.includes(name))).flatMap((group) => group.names);

// The folder names of each role: the role folders and layers /hecpack:arch knows, plus a few common ones.
// `routes` also takes the route folders of the layout (Next, expo-router, Remix, SvelteKit…), and the screens
// role leaves those out. Unit tests are found by file name, not by folder.
export const ROLES = [
  { id: 'routes', label: 'Routes', names: ['routes'] },
  { id: 'screens', label: 'Screens and pages', names: ['screens', 'pages', 'views'] },
  { id: 'components', label: 'Components', names: [...new Set([...rank(0), ...SHARED_UI])].filter((name) => name !== 'views') },
  { id: 'features', label: 'Feature slices', names: layerNames('widgets', 'features', 'entities') },
  { id: 'hooks', label: 'Hooks', names: [...rank(1), 'composables'] },
  { id: 'stores', label: 'Stores and state', names: [...rank(2), 'slices'] },
  { id: 'forms', label: 'Forms', names: ['forms', 'form'] },
  { id: 'api', label: 'API and data access', names: [...rank(3), 'service', 'data', 'queries', 'repositories', 'clients', 'requests', 'endpoints'] },
  { id: 'tests', label: 'Unit tests', names: [] },
  { id: 'e2e', label: 'E2E tests', names: ['e2e', '.maestro', 'maestro', 'cypress', 'playwright'] },
];

const IGNORED = new Set([...SKIP_DIRS, 'fixtures', '__fixtures__', '__mocks__', '__snapshots__']);
const ignored = (path) => path.split('/').some((part) => IGNORED.has(part) || (part.startsWith('.') && part !== '.maestro'));
const UNIT_TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\//;
const E2E_FILE = /\.(?:[cm]?[jt]sx?|ya?ml)$/;
const BARREL = /(?:^|\/)(?:index\.[cm]?[jt]sx?|__init__\.py)$/;
const isSource = (path) => (CODE_FILE.test(path) || OTHER_CODE.test(path)) && !TEST_FILE.test(path) && !OTHER_TEST.test(path);
// A test by its name; the helpers beside it (conftest.py, setup.ts) are none.
const isUnitTest = (path) => (CODE_FILE.test(path) ? UNIT_TEST.test(path) : OTHER_CODE.test(path) && OTHER_TEST.test(path) && !/(?:^|\/)conftest\.py$/.test(path));

const outermost = (dirs) => [...new Set(dirs)].filter((dir) => !dirs.some((other) => other !== dir && within(dir, other))).sort();

// The folders of one role as few globs: folders that differ in one segment become one `*` glob
// (libs/a/src/hooks and libs/b/src/hooks → libs/*/src/hooks); past MAX_GLOBS, one `**/<name>` per name.
export const collapse = (dirs) => {
  let globs = [...new Set(dirs)];
  for (;;) {
    const groups = new Map();
    let best = null;
    for (const glob of globs) {
      const parts = glob.split('/');
      for (let i = 0; i < parts.length - 1; i += 1) {
        if (parts[i] === '*') continue;
        const key = [...parts.slice(0, i), '*', ...parts.slice(i + 1)].join('/');
        const members = groups.get(key) ?? new Set();
        members.add(glob);
        groups.set(key, members);
        if (members.size >= 2 && (!best || members.size > best.members.size)) best = { key, members };
      }
    }
    if (!best) break;
    globs = [...globs.filter((glob) => !best.members.has(glob)), best.key];
  }
  globs = [...new Set(globs)].sort();
  return globs.length > MAX_GLOBS ? [...new Set(dirs.map((dir) => `**/${dir.split('/').at(-1)}`))].sort() : globs;
};

const roleDirs = (role, tree, layout) => {
  const found = [];
  for (const dir of tree.dirs.keys()) {
    if (dir === '.' || ignored(dir)) continue;
    const name = dir.split('/').at(-1);
    if (!role.names.includes(name) && !(role.id === 'e2e' && /-e2e$/.test(name))) continue;
    if ((role.id === 'routes' || role.id === 'screens') && layout.routes.some((route) => within(dir, route))) continue;
    found.push(dir);
  }
  if (role.id === 'routes') found.push(...layout.routes);
  return outermost(found);
};

const filesOf = (role, dirs, tree, e2eDirs) => {
  const inside = (path) => dirs.some((dir) => within(path, dir));
  if (role.id === 'tests') {
    return tree.files.filter((path) => !ignored(path) && isUnitTest(path) && !/\.e2e\./.test(path) && !e2eDirs.some((dir) => within(path, dir)));
  }
  if (role.id === 'e2e') return tree.files.filter((path) => inside(path) && !ignored(path) && E2E_FILE.test(path));
  return tree.files.filter((path) => inside(path) && !ignored(path) && isSource(path));
};

// Unit test globs from the suffixes the project uses: **/*.test.{ts,tsx}, **/__tests__/**/*.
const testGlobs = (all) => {
  const files = all.filter((path) => CODE_FILE.test(path));
  const others = all.filter((path) => !CODE_FILE.test(path)).map((path) => {
    const name = posix.basename(path);
    return /^test_/.test(name) ? `**/test_*${posix.extname(name)}` : `**/*${/(?:_test|_spec|Tests?)\.\w+$/.exec(name)?.[0] ?? name}`;
  });
  const kinds = new Map();
  let folder = false;
  for (const path of files) {
    const match = /\.(test|spec)\.([cm]?[jt]sx?)$/.exec(path);
    if (match) kinds.set(match[1], (kinds.get(match[1]) ?? new Set()).add(match[2]));
    else folder = true;
  }
  const globs = [...kinds].map(([kind, exts]) => {
    const list = [...exts].sort();
    return `**/*.${kind}.${list.length > 1 ? `{${list.join(',')}}` : list[0]}`;
  });
  if (folder) globs.push('**/__tests__/**/*');
  return [...new Set([...globs, ...others])].sort();
};

// The file a test is for: Button.test.tsx, __tests__/Button.spec.ts and Button.ios.tsx all stem to Button.
const stemOf = (path) =>
  path
    .replace(/\/__tests__\//, '/')
    .replace(/\.(?:test|spec)(?=\.[^./]+$)/, '')
    .replace(/\.(?:ios|android|native|web)(?=\.[^./]+$)/, '')
    .replace(/\.[^./]+$/, '');

// → (path) => its test: the one beside it, else the one of its name in a folder of tests (test/cart.test.ts,
// tests/test_cart.py), when only one source file of the package has that name.
const TEST_DIR = /(?:^|\/)(?:tests?|__tests__|specs?)\//;
const createTestFinder = (tree, layout) => {
  const beside = new Map();
  const apart = new Map();
  const sources = new Map();
  const keyOf = (path, name) => `${layout.projectOf(path)} ${name}`;
  for (const path of tree.files.filter((file) => !ignored(file))) {
    if (isUnitTest(path)) {
      const stem = CODE_FILE.test(path) ? stemOf(path) : posix.join(posix.dirname(path), testedName(path));
      beside.set(stem, path);
      if (TEST_DIR.test(path)) apart.set(keyOf(path, posix.basename(stem)), path);
    } else if (isSource(path)) {
      const key = keyOf(path, posix.basename(stemOf(path)));
      sources.set(key, (sources.get(key) ?? new Set()).add(stemOf(path)));
    }
  }
  return (path) => {
    const key = keyOf(path, posix.basename(stemOf(path)));
    return beside.get(stemOf(path)) ?? (sources.get(key)?.size === 1 ? apart.get(key) : undefined);
  };
};

// Last commit time per file (one git log over recent history), else the file's mtime.
const commitTimes = (root) => {
  const times = new Map();
  try {
    const out = execFileSync('git', ['log', '-n', '2000', '--relative', '--name-only', '--format=%x01%ct'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let time = 0;
    for (const line of out.split('\n')) {
      if (line.startsWith('\u0001')) time = Number(line.slice(1)) * 1000;
      else if (line && !times.has(line)) times.set(line, time);
    }
  } catch {
    // Not a git work tree: mtimes only.
  }
  return times;
};

const updatedAt = (root, times, path) => {
  if (times.has(path)) return times.get(path);
  try {
    return statSync(join(root, path)).mtimeMs;
  } catch {
    return 0;
  }
};

const countLines = (root, path) => {
  try {
    const text = readFileSync(join(root, path), 'utf8');
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  } catch {
    return 0;
  }
};

// Button.test.tsx → .test.tsx, Button.ios.tsx → .tsx
const typeOf = (path) => /(?:\.(?:test|spec))?\.[^./]+$/.exec(path)?.[0] ?? '';

// How many files the most common type has, barrels aside.
const mainTypeCount = (files) => {
  const counts = new Map();
  for (const path of files) if (!BARREL.test(path)) counts.set(typeOf(path), (counts.get(typeOf(path)) ?? 0) + 1);
  return Math.max(0, ...counts.values());
};

// The 2–3 files to read for a role: typical in kind and size (the role's main file type when it holds half
// of them or more; within half to twice the median size, nearest first; no barrel index or stub under 10
// lines while others exist) and recently changed, from different folders first. items: { path, lines, updated }.
export const pickRepresentatives = (items, count) => {
  let pool = items.filter((item) => !BARREL.test(item.path) && item.lines >= 10);
  if (pool.length < count) pool = items.filter((item) => !BARREL.test(item.path));
  if (pool.length < count) pool = items;
  const types = new Map();
  for (const item of pool) types.set(typeOf(item.path), (types.get(typeOf(item.path)) ?? 0) + 1);
  const [main, mainCount] = [...types].sort((a, b) => b[1] - a[1])[0] ?? [];
  if (mainCount * 2 >= pool.length && mainCount >= count) pool = pool.filter((item) => typeOf(item.path) === main);
  const sizes = pool.map((item) => item.lines).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)];
  const typical = pool.filter((item) => item.lines * 2 >= median && item.lines <= median * 2);
  if (typical.length >= count) pool = typical;
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const distance = [...pool].sort((a, b) => Math.abs(a.lines - median) - Math.abs(b.lines - median) || byPath(a, b));
  const recency = [...pool].sort((a, b) => b.updated - a.updated || byPath(a, b));
  const place = (list) => new Map(list.map((item, index) => [item, index]));
  const [near, recent] = [place(distance), place(recency)];
  const score = (item) => 0.6 * near.get(item) + 0.4 * recent.get(item);
  const ranked = [...pool].sort((a, b) => score(a) - score(b) || byPath(a, b));
  const picked = [];
  const folders = new Set();
  for (const item of ranked) {
    const folder = posix.dirname(item.path);
    if (picked.length < count && !folders.has(folder)) {
      picked.push(item);
      folders.add(folder);
    }
  }
  for (const item of ranked) if (picked.length < count && !picked.includes(item)) picked.push(item);
  return picked;
};

// The subfolders and index files most slices of a feature layer share: features/<slice>/{model/, ui/, index}.
const sliceShape = (dirs, files) => {
  const slices = new Map();
  for (const path of files) {
    const dir = dirs.find((item) => within(path, item));
    const rest = path.slice(dir.length + 1).split('/');
    // A layer that is a package (libs/features) keeps its slices under src.
    const base = rest[0] === 'src' && rest.length > 2 ? `${dir}/${rest.shift()}` : dir;
    if (rest.length < 2) continue;
    const slice = `${base}/${rest[0]}`;
    if (!slices.has(slice)) slices.set(slice, new Set());
    if (rest.length > 2) slices.get(slice).add(`${rest[1]}/`);
    else if (BARREL.test(rest[1])) slices.get(slice).add('index');
  }
  const counts = new Map();
  for (const entries of slices.values()) for (const entry of entries) counts.set(entry, (counts.get(entry) ?? 0) + 1);
  const common = [...counts].filter(([, count]) => count >= Math.max(2, slices.size / 2)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return { slices: slices.size, shared: common.map(([entry, count]) => `${entry} in ${count}`) };
};

const readText = (root, path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : undefined);

// A generated recipe carries `hecpack: "patterns <date> sha256:<hash>"` in its frontmatter (a field Claude Code
// ignores and strips before loading the rule): the hash of the file without that line, so an edit shows.
const MARK = /^hecpack: "patterns [^"\n]*sha256:([0-9a-f]{12})"\n/m;
const MARK_LINE = /^hecpack: "patterns [^"\n]*"\n/m;
const hashOf = (text) => createHash('sha256').update(text.replace(MARK_LINE, '')).digest('hex').slice(0, 12);

// missing, generated (as written, so a new run may replace it) or edited (kept unless --force).
export const recipeStatus = (text) => {
  if (text === undefined) return 'missing';
  const mark = MARK.exec(text);
  return mark && mark[1] === hashOf(text) ? 'generated' : 'edited';
};

export const composeRecipe = ({ paths, body, date }) => {
  const head = ['---', 'paths:', ...paths.map((glob) => `  - "${glob}"`), `hecpack: "patterns ${date} sha256:HASH"`, '---', ''].join('\n');
  const text = `${head}${body.trim()}\n`;
  return text.replace('sha256:HASH', `sha256:${hashOf(text)}`);
};

// The project's own rule files that load by path (outside RECIPES_DIR), so a recipe does not repeat them.
const projectRules = (root, tree) =>
  tree.files
    .filter((path) => path.startsWith('.claude/rules/') && path.endsWith('.md') && !within(path, RECIPES_DIR))
    .map((path) => ({ path, paths: fmPaths(frontmatter(readText(root, path) ?? '').head) }));

const loadProject = (root) => ({ layout: readLayout(root, findWorkspaces(root, readJson(join(root, 'package.json')))), tree: readTree(root) });

// The listing the skill reads: roles worth a recipe with their representatives, smaller ones in one line each.
// only: one role id (--refresh), listed in full however small it is.
export const findRoles = (root, { only } = {}) => {
  if (only && !ROLES.some((role) => role.id === only)) throw new Error(`unknown role: ${only} (roles: ${ROLES.map((role) => role.id).join(', ')})`);
  const { layout, tree } = loadProject(root);
  const times = commitTimes(root);
  const e2eDirs = roleDirs(ROLES.find((role) => role.id === 'e2e'), tree, layout);
  const testFor = createTestFinder(tree, layout);
  const roles = [];
  const small = [];
  for (const role of ROLES) {
    if (only && role.id !== only) continue;
    const dirs = role.id === 'tests' ? [] : roleDirs(role, tree, layout);
    const files = filesOf(role, dirs, tree, e2eDirs);
    if (!files.length) continue;
    const rule = `${RECIPES_DIR}/${role.id}.md`;
    const base = {
      id: role.id,
      // Vue's name for hooks, where the folders use it.
      label: role.id === 'hooks' && dirs.every((dir) => dir.endsWith('composables')) ? 'Composables' : role.label,
      rule,
      status: recipeStatus(readText(root, rule)),
      paths: role.id === 'tests' ? testGlobs(files) : collapse(dirs).map((glob) => `${glob}/**/*`),
      files: files.length,
    };
    if (!only && mainTypeCount(files) < MIN_FILES) {
      small.push(base);
      continue;
    }
    const items = files.map((path) => ({ path, lines: countLines(root, path), updated: updatedAt(root, times, path) }));
    const sizes = items.map((item) => item.lines).sort((a, b) => a - b);
    const testable = !['tests', 'e2e'].includes(role.id);
    roles.push({
      ...base,
      dirs: dirs.length > MAX_DIRS ? [...dirs.slice(0, MAX_DIRS), `${dirs.length - MAX_DIRS} more`] : dirs,
      lines: { median: sizes[Math.floor(sizes.length / 2)], max: sizes.at(-1) },
      ...(testable ? { tested: files.filter((path) => testFor(path)).length } : {}),
      ...(role.id === 'features' ? sliceShape(dirs, files) : {}),
      representatives: pickRepresentatives(items, files.length >= 6 ? 3 : 2).map((item) => ({
        path: item.path,
        lines: item.lines,
        ...(item.updated ? { updated: new Date(item.updated).toISOString().slice(0, 10) } : {}),
        ...(testable && testFor(item.path) ? { test: testFor(item.path) } : {}),
      })),
    });
  }
  return { root, recipesDir: RECIPES_DIR, minFiles: MIN_FILES, roles, small, projectRules: projectRules(root, tree) };
};

// drafts: { <role id>: <markdown body> | { body, paths } }. Every draft is checked before any file is written;
// a recipe edited since it was generated is kept unless force. → [{ id, path, result: written | kept | same }]
export const writeRecipes = ({ root, listing, drafts, force = false, date }) => {
  const known = [...listing.roles, ...listing.small];
  const planned = Object.entries(drafts ?? {}).map(([id, draft]) => {
    const role = known.find((item) => item.id === id);
    if (!role) throw new Error(`no ${id} role in this project's listing (found: ${known.map((item) => item.id).join(', ') || 'none'})`);
    const body = typeof draft === 'string' ? draft : draft?.body;
    if (typeof body !== 'string' || !body.trim()) throw new Error(`the ${id} draft has no text`);
    const paths = Array.isArray(draft?.paths) && draft.paths.length ? draft.paths : role.paths;
    if (!paths.every((glob) => typeof glob === 'string' && glob && !/["\n]/.test(glob))) throw new Error(`the ${id} draft has a bad path glob`);
    const text = composeRecipe({ paths, body, date });
    const before = readText(root, role.rule);
    const result = before !== undefined && hashOf(before) === hashOf(text) ? 'same' : recipeStatus(before) === 'edited' && !force ? 'kept' : 'written';
    return { id, path: role.rule, result, text };
  });
  for (const item of planned) {
    if (item.result !== 'written') continue;
    mkdirSync(dirname(join(root, item.path)), { recursive: true });
    writeFileSync(join(root, item.path), item.text);
  }
  return planned.map(({ text, ...rest }) => rest);
};

// The review bundle of a feature: one markdown file with what a reviewer needs to judge the feature whole.
// A feature is a name, the same in every layer and package: a slice of the layers /hecpack:arch reads (the
// accepted rules, else the inferred ones), a folder or a file named after it elsewhere, a screen that imports
// only it, the paths its note names. Without sliced layers the names come from the folders themselves.
// `<feature>/<folder>` narrows a feature to a folder of it. The graph and the read counts need the project's TypeScript; without it the bundle says so and has the
// files with what a plain text scan finds: who imports the feature, the locale and e2e files that name it. Files in other languages are shown, never graphed. Nothing here writes.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { buildGraph, placeOf, TEST_FILE } from './arch/graph.mjs';
import { compileRules, inferRules, LAYER_GROUPS, readRules, ROLE_RANK, roleOf, SHARED_UI } from './arch/rules.mjs';
import { OTHER_CODE, OTHER_TEST } from './code/other.mjs';
import { CODE_FILE, createSources, exportedNames, importsOf, resolveFile, resolveImport } from './code/source.mjs';
import { readTree } from './code/tree.mjs';
import { loadTypeScript, ts } from './code/typescript.mjs';
import { findWorkspaces, readJson, SKIP_DIRS } from './detect.mjs';
import { readLayout, within } from './layout.mjs';

export const NOTES = '.claude/hecpack/features';
export const HANDOFF = 'tmp/handoff';
export const DEFAULT_MAX_KB = 250;

const DATA_CODE = /\.(?:sql|prisma|graphql|gql|proto)$/;
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock|go\.sum|Podfile\.lock|pubspec\.lock)$/;
const UI_FILE = /\.(?:tsx|jsx|vue|svelte|astro)$/;
// Texts and samples: only their changed lines matter.
const DATA_DIR = /(?:^|\/)(?:locales?|i18n|translations|messages|fixtures|mocks?|seeds?|generated|__generated__)\//;
const HOOK_FILE = /(?:^|\/)use(?:[A-Z]|-)[^/]*$/;
const SCREEN_DIR = /(?:^|\/)(?:pages|screens|routes|views)\//;
// Where a feature is named outside its code, for the text scan.
const LOCALE_FILE = /(?:^|\/)(?:locales?|i18n|l10n|translations|messages|lang)\/.*\.(?:json[c5]?|ya?ml|[cm]?[jt]s|po|arb|ftl|toml|properties|php)$|\.(?:arb|strings|xcstrings)$|(?:^|\/)strings\.xml$/i;
const E2E_FILE = /(?:^|\/)(?:e2e|playwright|cypress|\.?maestro)\/.*\.(?:[cm]?[jt]sx?|ya?ml|py|feature)$|\.e2e\.[cm]?[jt]sx?$|\.cy\.[cm]?[jt]sx?$/;
// Screen files whose name says nothing.
const PLAIN_NAMES = new Set('index page layout app main root route default'.split(' '));
const PAGE_LAYERS = new Set(LAYER_GROUPS[1].names);
// Folder names that say what the code is, not which feature it serves.
const TECHNICAL = new Set([...LAYER_GROUPS.flatMap((group) => group.names), ...Object.keys(ROLE_RANK), ...SHARED_UI]);
// Packages and top folders that hold many features or none.
const CONTAINERS = new Set(
  'src source lib libs packages modules internal cmd pkg server client web api backend frontend mobile native desktop functions admin website docs scripts tools tooling config public assets styles test tests e2e types generated data queries repositories controllers handlers schemas migrations layouts slices contexts providers composables forms'.split(' '),
);
// Layers of shared code: a folder there joins a feature of its name but makes none.
const SHARED_LAYERS = new Set([...LAYER_GROUPS[0].names, ...LAYER_GROUPS.at(-1).names, ...SHARED_UI, ...Object.keys(ROLE_RANK)].filter((name) => !PAGE_LAYERS.has(name)));

const isTest = (path) => TEST_FILE.test(path) || OTHER_TEST.test(path);
const skipped = (path) => path.split('/').some((part) => SKIP_DIRS.has(part));
const isCode = (path) => (CODE_FILE.test(path) || OTHER_CODE.test(path) || DATA_CODE.test(path)) && !isTest(path) && !skipped(path) && !/(?:^|\/)\./.test(path);

// cart-items, CartItems and (cartItems) are one name.
export const normalize = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// The feature a file outside any feature folder is named after: useCart.ts, cartStore.ts, cart.service.ts → cart.
const stemOf = (path) =>
  normalize(
    path
      .split('/')
      .at(-1)
      .replace(/\..*$/, '')
      .replace(/^use(?=[A-Z-])/, '')
      .replace(/(?<=.)[-_]?(?:store|slice|service|api|page|screen|view|model|types|queries|context|provider|controller|router|routes|repository)$/i, ''),
  );

export class UnknownFeature extends Error {}

const read = (root, path) => readFileSync(join(root, path), 'utf8');

// The code paths a note names in backticks; Allowed links name other features' code.
const notedPaths = (text) =>
  text
    .split('\n')
    .filter((line) => !/Allowed links/i.test(line))
    .flatMap((line) => [...line.matchAll(/`([^`\s*]+\/[^`\s*]*)`/g)].map((match) => match[1].replace(/^\.\//, '').replace(/\/$/, '')));

// A path is the one named, inside the folder named, or the module named without its extension.
const covers = (named, path) => within(path, named) || path.startsWith(`${named}.`);

const readNotes = (root) => {
  const dir = join(root, NOTES);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .sort()
    .map((file) => {
      const text = readFileSync(join(dir, file), 'utf8');
      const name = file.slice(0, -3);
      return { file: `${NOTES}/${file}`, name, key: normalize(name), text, paths: notedPaths(text) };
    });
};

const parentOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.');

// The feature names of a project with no sliced layers: a package or a folder that is not technical. One
// found only inside a role folder (components/Button) is a feature when a second place has it too.
const folderNames = (nodes) => {
  const found = new Map();
  for (const { path, project } of nodes) {
    const below = project === '.' ? path : path.slice(project.length + 1);
    const dirs = below.split('/').slice(0, -1);
    const usable = (name) => /^[\p{L}\p{N}]/u.test(name) && !TECHNICAL.has(name) && !CONTAINERS.has(name);
    const pkg = project === '.' || project.startsWith('apps/') ? null : project.split('/').at(-1);
    const at = dirs.findIndex(usable);
    const name = pkg && usable(pkg) ? pkg : dirs[at];
    if (!name) continue;
    const own = name === pkg || !dirs.slice(0, at).some((dir) => dir in ROLE_RANK || SHARED_UI.has(dir));
    const entry = found.get(normalize(name)) ?? { name, own: false, places: new Set() };
    entry.own ||= own;
    entry.places.add(name === pkg ? project : `${project}/${dirs.slice(0, at).join('/')}`);
    found.set(normalize(name), entry);
  }
  return new Map([...found].filter(([, { own, places }]) => own || places.size > 1).map(([key, { name }]) => [key, name]));
};

// An import through a file that re-exports (a package entry, an index) becomes an import of the file that
// declares the name: else every link between packages ends at the entry. → the files that only re-export.
const seeThroughBarrels = ({ layout, tree, nodes, source }) => {
  const exists = (path) => !!resolveFile(tree.fileSet, path, layout.platforms) || tree.dirs.has(path);
  const resolve = (from, specifier) => {
    const alias = specifier.startsWith('.') ? null : layout.resolveAlias(from, specifier, exists);
    const target = specifier.startsWith('.') ? resolveImport(tree.fileSet, from, specifier, layout.platforms) : alias && resolveFile(tree.fileSet, alias.target, layout.platforms);
    return target && nodes.has(target) ? target : null;
  };
  const barrels = new Map();
  const only = new Set();
  for (const path of nodes.keys()) {
    if (!CODE_FILE.test(path)) continue;
    const { statements } = source(path);
    const through = statements.filter((item) => ts.isExportDeclaration(item) && item.moduleSpecifier);
    if (!through.length) continue;
    const barrel = { names: new Map(), stars: [] };
    for (const item of through) {
      const target = resolve(path, item.moduleSpecifier.text);
      if (!target) continue;
      if (!item.exportClause) barrel.stars.push(target);
      else if (ts.isNamedExports(item.exportClause)) for (const element of item.exportClause.elements) barrel.names.set(element.name.text, { target, name: (element.propertyName ?? element.name).text });
    }
    barrels.set(path, barrel);
    if (through.length === statements.length) only.add(path);
  }
  const declaring = (path, name, seen = new Set()) => {
    if (seen.has(path)) return null;
    seen.add(path);
    const barrel = barrels.get(path);
    const named = barrel?.names.get(name);
    if (named) return declaring(named.target, named.name, seen) ?? named.target;
    if (exportedNames(source(path)).has(name)) return path;
    for (const star of name === 'default' ? [] : (barrel?.stars ?? [])) {
      const found = declaring(star, name, seen);
      if (found) return found;
    }
    return null;
  };
  for (const node of nodes.values()) {
    if (!node.imports.some((item) => barrels.has(item.target))) continue;
    const imports = new Map();
    const add = (target, line, typeOnly) => {
      const key = `${target}:${typeOnly}`;
      if (target !== node.path && !imports.has(key)) imports.set(key, { target, line, typeOnly });
    };
    for (const entry of importsOf(source(node.path))) {
      const target = resolve(node.path, entry.specifier);
      if (!target) continue;
      const clause = barrels.has(target) && ts.isImportDeclaration(entry.node) ? entry.node.importClause : null;
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : [];
      if (clause?.name) add(declaring(target, 'default') ?? target, entry.line, entry.typeOnly);
      for (const element of named) add(declaring(target, (element.propertyName ?? element.name).text) ?? target, entry.line, entry.typeOnly || element.isTypeOnly);
      if (!clause?.name && !named.length) add(target, entry.line, entry.typeOnly);
    }
    node.imports = [...imports.values()];
  }
  for (const node of nodes.values()) node.dependents = new Set();
  for (const node of nodes.values()) for (const { target } of node.imports) nodes.get(target).dependents.add(node.path);
  return only;
};

// Everything the bundles of one run share: the graph, the layers, the names and who owns a path.
export const loadProject = (root) => {
  const layout = readLayout(root, findWorkspaces(root, readJson(join(root, 'package.json'))));
  const tree = readTree(root);
  const parsed = !!loadTypeScript(root);
  const source = createSources(root);
  const nodes = parsed ? buildGraph({ root, layout, tree, source }).nodes : new Map();
  for (const path of tree.files) {
    if (isCode(path) && !nodes.has(path)) nodes.set(path, { path, ...placeOf(layout, path), imports: [], external: new Set(), dependents: new Set() });
  }
  for (const path of [...nodes.keys()]) if (!isCode(path)) nodes.delete(path);
  for (const node of nodes.values()) node.imports = node.imports.filter((item) => nodes.has(item.target));
  const barrels = parsed ? seeThroughBarrels({ layout, tree, nodes, source }) : new Set();

  const rules = compileRules(readRules(root) ?? inferRules(layout, tree, { nodes }));
  const notes = readNotes(root);
  const sharedLayers = new Set(
    rules.layers
      .filter(({ name, paths = [] }) => [name, ...paths.map((path) => path.split('/').filter((part) => part !== '*' && part !== 'src').at(-1))].some((part) => SHARED_LAYERS.has(part)))
      .map((layer) => layer.index),
  );
  const sliceOf = (path) => {
    const layer = rules.layerOf(path);
    return layer?.slice && !sharedLayers.has(layer.index) && !TECHNICAL.has(layer.slice) && /^[\p{L}\p{N}]/u.test(layer.slice) ? layer.slice : null;
  };

  const slices = new Map();
  for (const path of nodes.keys()) {
    const slice = sliceOf(path);
    if (slice && !slices.has(normalize(slice))) slices.set(normalize(slice), slice);
  }
  const names = slices.size ? slices : folderNames(nodes.values());
  const noted = notes.filter((note) => !names.has(note.key));

  const byPlace = (path) => {
    const slice = sliceOf(path);
    if (slice) return [normalize(slice)];
    const folder = path.split('/').slice(0, -1).map(normalize).find((name) => names.has(name));
    if (folder) return [folder];
    const named = notes.filter((note) => note.paths.some((item) => covers(item, path))).map((note) => note.key);
    if (named.length) return [...new Set(named)];
    return names.has(stemOf(path)) ? [stemOf(path)] : [];
  };
  const isScreen = (path) => {
    const layer = rules.layerOf(path);
    return LAYER_GROUPS[0].names.includes(layer?.name) || layout.routes.some((dir) => within(path, dir)) || SCREEN_DIR.test(path);
  };
  const cache = new Map();
  // The features a path belongs to, by name key; empty for code no feature takes.
  const ownersOf = (path) => {
    if (cache.has(path)) return cache.get(path);
    let owners = byPlace(path);
    if (!owners.length && nodes.has(path) && isScreen(path)) {
      const imported = new Set(nodes.get(path).imports.filter((item) => !item.typeOnly).flatMap((item) => byPlace(item.target)));
      if (imported.size === 1) owners = [...imported];
    }
    cache.set(path, owners);
    return owners;
  };
  const labels = new Map([...names, ...noted.map((note) => [note.key, note.name])]);
  return { root, layout, tree, nodes, source, parsed, barrels, rules, notes, names, labels, ownersOf, isScreen };
};

// The folders right below the feature's own folder, the ones with most files first.
const foldersOf = ({ nodes }, feature) => {
  const counts = new Map();
  for (const path of nodes.keys()) {
    if (!feature.owns(path)) continue;
    const dirs = path.split('/').slice(0, -1);
    const at = dirs.findIndex((dir) => normalize(dir) === feature.key);
    if (at >= 0 && dirs[at + 1]) counts.set(dirs[at + 1], (counts.get(dirs[at + 1]) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([name]) => name);
};

// One feature by the name the user gave → { key, name, note, owns }. A name that is no slice may still be a
// folder inside one, a file name or a note.
export const findFeature = (project, asked) => {
  const [first, ...folder] = asked.split('/').filter(Boolean);
  if (folder.length) {
    const whole = findFeature(project, first);
    const wanted = folder.map(normalize);
    // The folders in order, below the feature's own when the path has it.
    const inside = (path) => {
      const dirs = path.split('/').slice(0, -1).map(normalize);
      let at = dirs.indexOf(whole.key);
      return wanted.every((name) => (at = dirs.indexOf(name, at + 1)) >= 0);
    };
    const owns = (path) => whole.owns(path) && inside(path);
    if (![...project.nodes.keys()].some(owns)) throw new UnknownFeature(`no folder ${folder.join('/')} in ${whole.name}; it has: ${foldersOf(project, whole).join(', ') || 'none'}`);
    return { ...whole, name: `${whole.name}/${folder.join('/')}`, owns };
  }
  const key = normalize(first ?? '');
  const { names, labels, notes, nodes, ownersOf } = project;
  const note = notes.find((item) => item.key === key) ?? null;
  const owns = names.has(key)
    ? (path) => ownersOf(path).includes(key)
    : (path) => path.split('/').slice(0, -1).some((dir) => normalize(dir) === key) || stemOf(path) === key || !!note?.paths.some((item) => covers(item, path));
  if (!key || ![...nodes.keys()].some(owns)) {
    const known = [...labels.values()].sort();
    throw new UnknownFeature(`no code found for feature ${asked}; there are: ${known.slice(0, 40).join(', ') || 'none'}${known.length > 40 ? ` and ${known.length - 40} more` : ''}`);
  }
  return { key, name: labels.get(key) ?? asked, note, owns };
};

const git = (root, args) =>
  execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const tryGit = (root, args) => {
  try {
    return git(root, args).trim();
  } catch {
    return null;
  }
};

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

// git diff -U0 → per path its changed lines and its deletions (the line they stood before → how many).
export const diffMarks = (diff) => {
  const files = new Map();
  let added = false;
  let file = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      added = false;
      file = null;
    } else if (!file && line.startsWith('new file mode')) {
      added = true;
    } else if (!file && line.startsWith('+++ b/')) {
      file = { added, changed: new Set(), removed: new Map() };
      files.set(line.slice(6).replace(/\t$/, ''), file);
    } else if (file && HUNK.test(line)) {
      const [, removed = '1', start, count = '1'] = HUNK.exec(line);
      if (Number(count) === 0) file.removed.set(Number(start) + 1, Number(removed));
      for (let i = 0; i < Number(count); i += 1) file.changed.add(Number(start) + i);
    }
  }
  return files;
};

// The uncommitted changes against HEAD → { base, paths, marks }, or null outside git.
export const readChanges = (root) => {
  if (tryGit(root, ['rev-parse', '--is-inside-work-tree']) !== 'true') return null;
  const base = tryGit(root, ['rev-parse', '--short', '--verify', 'HEAD']);
  const list = (args) => git(root, args).split('\0').filter(Boolean);
  // Before the first commit every file is new.
  const fresh = list(['ls-files', '-z', '--others', '--exclude-standard', ...(base ? [] : ['--cached'])]);
  const diff = ['diff', '--no-color', '--no-ext-diff', '--no-renames', '--relative'];
  const marks = base ? diffMarks(git(root, [...diff, '-U0', '--src-prefix=a/', '--dst-prefix=b/', 'HEAD'])) : new Map();
  for (const path of fresh) marks.set(path, { added: true, changed: new Set(), removed: new Map() });
  const paths = [...new Set([...fresh, ...(base ? list([...diff, '--name-only', '-z', 'HEAD']) : [])])].sort();
  return { base: base ?? 'no commit yet', paths, marks };
};

// The changed paths by feature → { features: [key], other, tests }; lockfiles, tmp/ and build output are dropped.
export const groupChanges = (project, paths) => {
  const features = new Set();
  const other = [];
  const tests = [];
  for (const path of paths) {
    if (path.startsWith('tmp/') || LOCKFILE.test(path) || skipped(path)) continue;
    if (isTest(path)) {
      tests.push(path);
      continue;
    }
    const note = project.notes.find((item) => item.file === path);
    const owners = note ? [note.key] : project.ownersOf(path);
    for (const key of owners) features.add(key);
    if (!owners.length) other.push(path);
  }
  return { features: [...features].sort(), other, tests };
};

// ---- What a file reads -------------------------------------------------------------------------------

const QUERY_HOOK = /^use\w*(?:Query|Queries|SWR\w*|Subscription)$/;
const HOLDER_HOOK = /^use(?:Store\w*|\w*Selector|Context|Atom|AtomValue|RecoilValue|RecoilState|Snapshot|SyncExternalStore)$/;
const STORE_HOOK = /^use[A-Z]\w*Store$/;
const FIND_METHOD = /^find(?:Many|Unique|First|One|All|ById)\w*$/;

const short = (text) => {
  const line = text.replace(/\s+/g, ' ');
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};

// The reads of stores and data sources a file's calls show: [{ key, names, kind }]. listen: keeps following
// the source (a store, query or context hook, a subscription); read: takes it once.
export const readsOf = (file) => {
  const found = [];
  const add = (kind, key, ...names) => found.push({ kind, key, names });
  const textOf = (node) => short(node.getText(file));
  const plain = (node) => !!node && (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node));
  const literal = (node) => !!node && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || ts.isArrayLiteralExpression(node) || plain(node));
  // What a query asks for: its queryKey, else a literal first argument.
  const subject = (arg) => {
    const key = arg && ts.isObjectLiteralExpression(arg) && arg.properties.find((item) => ts.isPropertyAssignment(item) && item.name.getText(file) === 'queryKey');
    if (key) return ` ${textOf(key.initializer)}`;
    return literal(arg) ? ` ${textOf(arg)}` : '';
  };
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const [arg] = node.arguments;
      const callee = node.expression;
      if (ts.isIdentifier(callee)) {
        const name = callee.text;
        if (HOLDER_HOOK.test(name) || (name === 'use' && arg && /Context$/.test(arg.getText(file)))) add('listen', plain(arg) ? textOf(arg) : name, plain(arg) ? textOf(arg) : name);
        else if (STORE_HOOK.test(name)) add('listen', name, name);
        else if (QUERY_HOOK.test(name)) add('listen', name + subject(arg), name);
        else if (/^(?:subscribe\w*|onSnapshot|onValue)$/.test(name)) add('listen', name + subject(arg), name);
        else if (name === 'fetch') add('read', name + subject(arg), name);
        else if (/^(?:fetch[A-Z]\w*|getDocs?)$/.test(name)) add('read', name, name);
      } else if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const holder = textOf(callee.expression);
        const name = holder.split('.')[0];
        if (method === 'getState') add('read', holder, name);
        else if (method === 'subscribe' || QUERY_HOOK.test(method)) add('listen', holder, name);
        else if (method === 'addEventListener' || method === 'addListener') add('listen', holder + subject(arg), name);
        else if (method === 'getItem' && /storage$/i.test(holder)) add('read', holder + subject(arg), name);
        else if (method === 'get' && /(?:axios|ky|api|client|http)$/i.test(holder)) add('read', `${holder}.get${subject(arg)}`, name);
        else if (FIND_METHOD.test(method)) add('read', holder, name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

// ---- Files as blocks ---------------------------------------------------------------------------------

const DECLARATION = /^(?:export\b|module\.exports|(?:default\s+)?(?:async\s+)?function\b|(?:const|let|class|interface|type|enum)\s)|^\s*export let\s/;
const EXPORT = /^(?:export\b|module\.exports)|^\s*export let\s|\bdefine(?:Props|Emits)\b|\$props\(/;
const TYPE = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:interface|type)\s/;
const CALL = /(?<![\w$])(?:use(?:[A-Z]\w*)?|getState|subscribe\w*|onSnapshot|addEventListener|addListener|defineProps|defineEmits|watch(?:Effect)?|\$(?:props|state|derived|effect))\s*(?:<[^()]*>)?\s*\(/;
const CALL_LINES = 6;

// The line (index) where the bracket opened from `at` closes; `from` when it does not within `limit` lines.
const closes = (lines, from, at, [open, close], limit) => {
  let depth = 0;
  for (let i = from; i < Math.min(lines.length, from + limit); i += 1) {
    for (const char of i === from ? lines[i].slice(at) : lines[i]) {
      if (char === open) depth += 1;
      else if (char === close && depth > 0) {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
  }
  return from;
};

// The line numbers an outline keeps: the declarations with their props and parameters, the hooks and
// subscriptions with their arguments (a long call: its first and last line), the changed lines. `exports`
// keeps the export lines and the changes only.
const outline = (lines, marks, form) => {
  const shown = new Set([...(marks?.changed ?? []), ...(marks?.removed.keys() ?? [])]);
  const keep = (from, to) => {
    for (let i = from; i <= to; i += 1) shown.add(i + 1);
  };
  lines.forEach((line, i) => {
    if (form === 'exports') {
      if (EXPORT.test(line)) shown.add(i + 1);
      return;
    }
    if (DECLARATION.test(line)) keep(i, TYPE.test(line) ? closes(lines, i, 0, '{}', 60) : line.includes('=>') || !line.includes('(') ? i : closes(lines, i, 0, '()', 40));
    const call = CALL.exec(line);
    if (!call) return;
    const end = closes(lines, i, call.index, '()', 80);
    if (end - i < CALL_LINES) keep(i, end);
    else shown.add(i + 1).add(end + 1);
  });
  return shown;
};

// The lines a file's form keeps; null when that is all of them.
const shownLines = ({ text, marks, form }) => {
  if (form === 'whole' || text.includes('\0')) return null;
  const lines = text.replace(/\n$/, '').split('\n');
  const shown = outline(lines, marks, form);
  return lines.every((_, i) => shown.has(i + 1)) ? null : shown;
};

// A file as a block with its line numbers and change marks. form: whole, outline, exports or stub (left out,
// named in the list of cuts only).
export const fileBlock = ({ path, text, marks, form }) => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const flags = `${marks?.added ? ' ⟨new⟩' : marks ? ' ⟨has changes⟩' : ''}`;
  if (text.includes('\0')) return `#### ${path} ⟨binary⟩${flags}\n`;
  if (form === 'stub') return '';
  const shown = shownLines({ text, marks, form });
  const body = [];
  let gap = false;
  lines.forEach((line, i) => {
    const number = i + 1;
    if (shown && !shown.has(number)) {
      gap = true;
      return;
    }
    if (gap) body.push('    …');
    gap = false;
    const removed = marks?.removed.get(number);
    if (removed) body.push(`    ⟨removed ${removed}⟩`);
    body.push(`${String(number).padStart(4)}${!marks?.added && marks?.changed.has(number) ? ' ⟨changed⟩' : ''} ${line}`);
  });
  if (gap) body.push('    …');
  const last = marks?.removed.get(lines.length + 1);
  if (last) body.push(`    ⟨removed ${last}⟩`);
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`{3,}/g)].map((match) => match[0].length + 1)));
  return [`#### ${path}${shown ? ` (${form})` : ''}${flags}`, `${fence}${extname(path).slice(1)}`, ...body, fence, ''].join('\n');
};

const bytes = (text) => Buffer.byteLength(text);

// The cuts in order: UI first, unchanged code before changed code, the biggest saving first within a step.
const CUTS = [
  { ui: true, changed: false, form: 'outline' },
  { ui: true, changed: false, form: 'exports' },
  { ui: true, changed: false, form: 'stub' },
  { ui: true, changed: true, form: 'outline' },
  { ui: true, changed: true, form: 'exports' },
  { ui: false, changed: false, form: 'outline' },
  { ui: false, changed: false, form: 'stub' },
  { ui: true, changed: true, form: 'stub' },
  { ui: false, changed: true, form: 'outline' },
  { ui: false, changed: true, form: 'stub' },
];
const cutLine = (file) => `- ${file.path}: ${file.form === 'stub' ? 'left out' : `${file.form} only`}`;

// Shortens the files until they fit `room` bytes, the list of cuts included. Each file: { path, text, marks, ui, form, block }.
const fit = (files, room) => {
  let size = files.reduce((sum, file) => sum + bytes(file.block) + 1, 0);
  for (const step of CUTS) {
    if (size <= room) break;
    const options = files
      .filter((file) => file.ui === step.ui && !!file.marks === step.changed && file.form !== step.form)
      .map((file) => {
        const block = fileBlock({ ...file, form: step.form });
        const line = bytes(cutLine({ ...file, form: step.form })) + 1;
        return { file, block, saved: bytes(file.block) - bytes(block) - (file.cut ? 0 : line) };
      })
      .filter((option) => option.saved > 0)
      .sort((a, b) => b.saved - a.saved);
    for (const { file, block, saved } of options) {
      if (size <= room) break;
      Object.assign(file, { block, form: step.form, cut: true });
      size -= saved;
    }
  }
  return files.filter((file) => file.cut);
};

// ---- The bundle --------------------------------------------------------------------------------------

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const uniq = (items) => [...new Set(items)];

// Short names for the graph's edges: the file name, with as many folders as tell it from the others.
const shortNames = (paths) => {
  const labels = new Map();
  for (const path of paths) {
    const parts = path.split('/');
    let take = 1;
    const tail = () => parts.slice(-take).join('/');
    while (take < parts.length && paths.some((other) => other !== path && `/${other}`.endsWith(`/${tail()}`))) take += 1;
    labels.set(path, tail());
  }
  return labels;
};

const graphSection = ({ rules, nodes, parsed }, code) => {
  const names = shortNames(code);
  const inside = new Set(code);
  const layers = new Map();
  for (const path of code) {
    const layer = rules.layerOf(path);
    const name = layer?.name ?? nodes.get(path).unit;
    if (!layers.has(name)) layers.set(name, { index: layer?.index ?? Infinity, paths: [] });
    layers.get(name).paths.push(path);
  }
  const lines = ['## Graph', '', parsed && graphed(code) ? 'Modules by layer, top first; → imports, ← imported by, inside the feature (type: a type-only import).' : 'Modules by layer; no imports (see the head).', ''];
  for (const [name, { paths }] of [...layers].sort((a, b) => a[1].index - b[1].index || a[0].localeCompare(b[0]))) {
    lines.push(`${name}:`);
    for (const path of paths) {
      const node = nodes.get(path);
      const runtime = new Set(node.imports.filter((item) => !item.typeOnly).map((item) => item.target));
      const to = uniq(node.imports.map((item) => item.target)).filter((target) => inside.has(target)).map((target) => `${names.get(target)}${runtime.has(target) ? '' : ' (type)'}`);
      const from = [...node.dependents].filter((other) => inside.has(other)).map((other) => names.get(other));
      lines.push(`- ${path}${to.length ? ` → ${to.join(', ')}` : ''}${from.length ? ` ← ${from.join(', ')}` : ''}`);
    }
  }
  return [...lines, ''];
};

// Whether the feature has code the import graph reads.
const graphed = (code) => code.some((path) => CODE_FILE.test(path));

const linksSection = ({ nodes, ownersOf, labels, parsed, barrels }, feature, code) => {
  if (!parsed || !graphed(code)) return [];
  const inside = new Set(code);
  const out = [];
  const shared = new Map();
  const incoming = [];
  const packages = new Set();
  const nameOf = (path) => ownersOf(path).map((key) => labels.get(key) ?? key).join(', ');
  for (const path of code) {
    const node = nodes.get(path);
    for (const name of node.external) packages.add(name);
    for (const { target, line, typeOnly } of node.imports) {
      if (inside.has(target)) continue;
      if (nameOf(target)) out.push(`- ${nameOf(target)}: ${path}:${line} → ${target}${typeOnly ? ' (type)' : ''}`);
      else shared.set(parentOf(target), (shared.get(parentOf(target)) ?? new Set()).add(target));
    }
    for (const from of node.dependents) {
      if (inside.has(from) || barrels.has(from)) continue;
      for (const item of nodes.get(from)?.imports.filter(({ target }) => target === path) ?? []) {
        incoming.push(`- ${nameOf(from) || 'no feature'}: ${from}:${item.line} → ${path}${item.typeOnly ? ' (type)' : ''}`);
      }
    }
  }
  const list = (items) => (items.length ? items.sort() : ['- none']);
  return [
    '## Links',
    '',
    `${feature.name} imports from other features (an import through an index or package entry is shown at the file that declares the name):`,
    ...list(out),
    '',
    `Others import ${feature.name}:`,
    ...list(incoming),
    '',
    `Shared code it uses (files per folder): ${[...shared].sort((a, b) => a[0].localeCompare(b[0])).map(([dir, files]) => `${dir} ${files.size}`).join(', ') || 'none'}`,
    `Packages: ${[...packages].sort().join(', ') || 'none'}`,
    '',
  ];
};

const readsSection = ({ nodes, source, parsed }, code) => {
  if (!parsed || !graphed(code)) return [];
  const inside = new Set(code);
  const parsable = code.filter((path) => CODE_FILE.test(path));
  const exported = new Set(parsable.flatMap((path) => [...exportedNames(source(path)).keys()]));
  const outside = uniq(parsable.flatMap((path) => [...nodes.get(path).dependents])).filter((path) => !inside.has(path));
  const names = shortNames([...parsable, ...outside]);
  const sources = new Map();
  const count = (path, side) => {
    for (const { key, names: used, kind } of readsOf(source(path))) {
      if (side === 'outside' && !used.some((name) => exported.has(name))) continue;
      const entry = sources.get(key) ?? { inside: { read: 0, listen: 0, files: new Map() }, outside: { read: 0, listen: 0, files: new Map() } };
      entry[side][kind] += 1;
      entry[side].files.set(path, (entry[side].files.get(path) ?? 0) + 1);
      sources.set(key, entry);
    }
  };
  for (const path of parsable) count(path, 'inside');
  for (const path of outside) count(path, 'outside');
  const say = ({ read: reads, listen, files }) =>
    `${plural(reads, 'read')}, ${plural(listen, 'listener')} (${[...files].map(([path, times]) => `${names.get(path)}${times > 1 ? ` ×${times}` : ''}`).join(', ')})`;
  const lines = [...sources]
    .sort((a, b) => b[1].inside.listen + b[1].inside.read - a[1].inside.listen - a[1].inside.read || a[0].localeCompare(b[0]))
    .map(([key, entry]) => `- ${key}: ${[entry.inside.files.size && say(entry.inside), entry.outside.files.size && `outside the feature ${say(entry.outside)}`].filter(Boolean).join('; ')}`);
  return [
    '## Reads and listeners',
    '',
    'Call sites by name, not runs: a listener follows its source (store, query or context hook, subscription), a read takes it once. A source behind a hook of another name is not counted.',
    '',
    ...(lines.length ? lines : ['- none found']),
    '',
  ];
};

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire(?:\.resolve)?\s*\(\s*)(['"`])([^'"`\n]+)\1/g;
const FOUND_FILES = 30;
const FOUND_LINES = 5;

// A name as text writes it: cart-items, cartItems, "Cart item". Lines are split at their camel humps first.
const nameInText = (name) => {
  const words = splitHumps(name).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const last = words.pop();
  const singular = last.length > 4 && /[^s]s$/i.test(last) ? `${last}?` : `${last}s?`;
  return new RegExp(`(?<![\\p{L}\\p{N}])${[...words, singular].join('[^\\p{L}\\p{N}]?')}(?![\\p{L}\\p{N}])`, 'iu');
};
const splitHumps = (text) => text.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2');

// Without a graph: the imports of the feature's files and the locale and e2e files that name it, by plain text.
// An e2e file is also found by the name of a screen that imports the feature.
const textSection = (project, feature, code) => {
  const { root, layout, tree, nodes, parsed, isScreen } = project;
  const js = graphed(code);
  if (!code.length || (parsed && js)) return [];
  const inside = new Set(code);
  const exists = (path) => !!resolveFile(tree.fileSet, path, layout.platforms) || tree.dirs.has(path);
  const importers = [];
  const screens = new Set();
  for (const path of js ? nodes.keys() : []) {
    if (inside.has(path) || !CODE_FILE.test(path)) continue;
    const text = read(root, path);
    for (const match of text.matchAll(SPECIFIER)) {
      const before = text.slice(0, match.index);
      if (/^\s*(?:\/\/|\*|\/\*)/.test(before.slice(before.lastIndexOf('\n') + 1) + match[0])) continue;
      const alias = match[2].startsWith('.') ? null : layout.resolveAlias(path, match[2], exists);
      const target = match[2].startsWith('.') ? resolveImport(tree.fileSet, path, match[2], layout.platforms) : alias && resolveFile(tree.fileSet, alias.target, layout.platforms);
      if (!inside.has(target)) continue;
      importers.push(`- ${path}:${before.split('\n').length} → ${target}`);
      if (isScreen(path) && !PLAIN_NAMES.has(stemOf(path))) screens.add(path.split('/').at(-1).replace(/\..*$/, ''));
    }
  }
  const naming = (pattern, names) => {
    const wanted = names.map(nameInText);
    const named = (text) => wanted.some((name) => name.test(splitHumps(text)));
    return tree.files.filter((path) => pattern.test(path) && !inside.has(path) && !skipped(path)).flatMap((path) => {
      const lines = read(root, path).split('\n').flatMap((line, i) => (named(line) ? [i + 1] : []));
      if (!lines.length) return named(path.split('/').at(-1)) ? [`- ${path}: by its name`] : [];
      return [`- ${path}:${lines.slice(0, FOUND_LINES).join(', ')}${lines.length > FOUND_LINES ? ` and ${plural(lines.length - FOUND_LINES, 'line')} more` : ''}`];
    });
  };
  const list = (title, items) => [title, ...(items.length ? items.slice(0, FOUND_FILES) : ['- none']), ...(items.length > FOUND_FILES ? [`- and ${items.length - FOUND_FILES} more`] : []), ''];
  const name = feature.name.split('/')[0];
  return [
    '## Found by text, no graph',
    '',
    'A plain text scan: it misses what is built at run time and may name a file that only shares the word.',
    '',
    ...(js ? list(`Import ${feature.name}:`, importers) : []),
    ...list(`Locale files that name ${name}:`, naming(LOCALE_FILE, [name])),
    ...list(`E2E files that name ${[name, ...screens].join(' or ')} (which flows cover it, not for review):`, naming(E2E_FILE, [name, ...screens])),
  ];
};

// What is shown as an outline: components, and texts, samples and styles, where only the changed lines matter.
const isUi = (path, node) => {
  if (!node || DATA_DIR.test(path)) return true;
  return UI_FILE.test(path) && !HOOK_FILE.test(path) && !(ROLE_RANK[roleOf(node)] > 0);
};

// → { text, files, changed, cut: [path], over }. changes: readChanges of the project, null outside git.
export const buildBundle = (project, feature, { changes, maxKb = DEFAULT_MAX_KB } = {}) => {
  const { root, nodes, parsed } = project;
  const { name, note, owns } = feature;
  const code = [...nodes.keys()].filter(owns).sort();
  const known = new Set(code);
  const changed = (changes?.paths ?? []).filter((path) => (owns(path) || path === note?.file) && !isTest(path) && !LOCKFILE.test(path) && !path.startsWith('tmp/'));
  const extra = changed.filter((path) => !known.has(path) && path !== note?.file && project.tree.fileSet.has(path));
  const files = [...code, ...extra].map((path) => {
    const marks = changes?.marks.get(path);
    const ui = isUi(path, nodes.get(path));
    const file = { path, text: read(root, path), marks, ui, form: ui && !marks?.added ? 'outline' : 'whole' };
    return { ...file, block: fileBlock(file) };
  });

  const middle = [
    ...graphSection(project, code),
    ...linksSection(project, feature, code),
    ...readsSection(project, code),
    ...textSection(project, feature, code),
    ...(note ? ['## Feature note (claims to check against the code)', '', note.text.trimEnd(), ''] : []),
  ];
  const limit = maxKb * 1024;
  const head = (cut, over) => [
    `# Review bundle: ${name}`,
    '',
    `Base: ${changes?.base ?? 'none, not a git work tree: no change marks'} · ${plural(files.length, 'file')} · note: ${note?.file ?? 'none'}`,
    ...(!code.length || graphed(code) ? [] : ['No import graph, links or read counts: they are read from JavaScript and TypeScript only. The locale and e2e files that name it are found by text; trace the imports and callers by text search.']),
    ...(parsed || !graphed(code) ? [] : ['No import graph, links or read counts: the project has no TypeScript package to parse with. Its importers and the locale and e2e files that name it are found by text; trace the rest by text search.']),
    ...(parsed && graphed(code) && code.some((path) => !CODE_FILE.test(path)) ? ['The graph covers JavaScript and TypeScript only; the other files are shown, their links are not.'] : []),
    changed.length ? 'Changed paths:' : 'Changed paths: none',
    ...changed.map((path) => `- ${path}${existsSync(join(root, path)) ? '' : ' ⟨deleted⟩'}`),
    ...(cut.length ? [`Cut to fit ${maxKb} KB (read these files yourself when a finding needs them):`, ...cut.map(cutLine)] : []),
    ...(over ? [`Still over ${maxKb} KB with every file cut: take the feature by its folders (--feature ${name}/<folder>: ${foldersOf(project, feature).join(', ') || 'none'}), or raise --max-kb.`] : []),
    '',
  ];
  const sections = () => {
    const of = (title, take) => {
      const blocks = files.filter((file) => file.block && take(file)).map((file) => file.block);
      return blocks.length ? [title, '', ...blocks] : [];
    };
    return [
      ...of('## Logic', (file) => !file.ui),
      ...of('## UI and data, whole', (file) => file.ui && !shownLines(file)),
      ...of('## UI and data, outlines (exports, props, hooks, changed lines)', (file) => file.ui && shownLines(file)),
    ];
  };
  // The titles, the cut line and the over line take under half a kilobyte.
  const cut = fit(files, limit - bytes([...head([], false), ...middle].join('\n')) - 512);
  const render = (over) => [...head(cut, over), ...middle, ...sections()].join('\n');
  let text = render(false);
  const over = bytes(text) > limit;
  if (over) text = render(true);
  return { text, files: files.length, changed: changed.length, cut: cut.map((file) => file.path), over };
};

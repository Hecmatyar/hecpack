// Rules on what a module hands out: the platform variants of one file stay interchangeable (platform-pairs), an index
// sits only where something is entered from outside (entry-only-index), and a package is imported through its
// entry (deep-import).

import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { readJson } from '../detect.mjs';
import { SCRIPT_FILE, within } from '../layout.mjs';
import { createResolver, INDEX, platformOf } from './graph.mjs';

const SHOWN = 5;

const listed = (names) => `${names.slice(0, SHOWN).join(', ')}${names.length > SHOWN ? ` and ${names.length - SHOWN} more` : ''}`;

// ── Platform pairs ──────────────────────────────────────────────────────────────────────────────────────────

const withoutExtension = (path) => path.replace(/\.[cm]?[jt]sx?$/, '');

export const platformPairs = ({ root, graph, layout, tree, facts, covered }) => {
  if (!layout.platforms.length) return [];
  const resolveModule = createResolver({ layout, tree });
  const baseOf = (path) => {
    const platform = platformOf(layout, path);
    const stem = withoutExtension(path);
    return platform ? stem.slice(0, -platform.length - 1) : stem;
  };
  const groups = new Map();
  for (const path of graph.nodes.keys()) {
    if (!SCRIPT_FILE.test(path)) continue;
    const base = baseOf(path);
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(path);
  }

  // The runtime names a file exports, export * followed; null when they cannot be read (a star from an outside
  // package, a CommonJS file).
  const namesOf = (path, seen = new Set()) => {
    if (seen.has(path)) return [];
    seen.add(path);
    const { exports, stars } = facts(path);
    if (!exports.length && !stars.length && /\bexports\b\s*[.=[]/.test(readFileSync(join(root, path), 'utf8'))) return null;
    const names = exports.filter((item) => !item.type).map((item) => item.name);
    for (const specifier of stars) {
      const { target } = resolveModule(path, specifier);
      const inner = target && graph.nodes.has(target) ? namesOf(target, seen) : null;
      if (!inner) return null;
      names.push(...inner.filter((name) => name !== 'default'));
    }
    return names;
  };

  const found = [];
  for (const [base, paths] of groups) {
    if (!paths.some((path) => platformOf(layout, path)) || !paths.some(covered)) continue;
    const own = paths.map((path) => [path, namesOf(path)]).filter(([, names]) => names);
    for (const [path, names] of own) {
      const lacks = own.flatMap(([other, theirs]) => (other === path ? [] : theirs.filter((name) => !names.includes(name)).map((name) => [name, other])));
      const missing = [...new Map(lacks)];
      if (missing.length) {
        const from = [...new Set(missing.map(([, other]) => posix.basename(other)))].join(', ');
        found.push({ rule: 'platform-pairs', file: path, note: `does not export ${listed(missing.map(([name]) => name))}, which ${from} does` });
      }
    }
    for (const path of paths) {
      if (!platformOf(layout, path)) continue;
      for (const { specifier, line, typeOnly } of facts(path).imports) {
        if (typeOnly) continue;
        const named = specifier.startsWith('.') ? posix.join(posix.dirname(path), specifier).replace(/\/$/, '') : layout.resolveAlias(path, specifier, (item) => item === base)?.target;
        if (named === base || `${named}/index` === base) found.push({ rule: 'platform-pairs', file: path, line, note: `'${specifier}' is this file itself on its platform: move the shared part to a file of its own` });
      }
    }
  }
  return found;
};

// ── Entries ─────────────────────────────────────────────────────────────────────────────────────────────────

// Folders of tools and notes, not of the product, and what only tests use.
const TOOLS = /(?:^|\/)\.[^/]+\//;
const TEST_SUPPORT = /(?:^|\/)(?:testing|test-utils)\/|(?:^|\/)[\w.-]*(?:test|jest|vitest)[.-]?setup\./i;

const stringsIn = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(stringsIn) : []);

// What a manifest opens, as tests of a path without its extension: its exports map by target, and by key for one
// that points at build output (./button is src/button or button).
const openedBy = (manifest, dir) => {
  const map = manifest?.exports;
  if (!map || typeof map !== 'object') return [];
  const base = dir === '.' ? '' : `${dir}/`;
  return Object.entries(map)
    .filter(([key]) => key.startsWith('./') && key !== './package.json')
    .flatMap(([key, value]) => [key, key.replace('./', './src/'), ...stringsIn(value)])
    .map((path) => withoutExtension(path.replace(/^\.\//, '')).replace(/\/index$/, ''))
    .map((path) => new RegExp(`^${`${base}${path}`.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.+')}(?:/index)?$`));
};

const createEntries = ({ root, layout, graph }) => {
  const kept = new Map();
  const packageOf = (dir) => {
    if (!kept.has(dir)) {
      const manifest = readJson(join(root, dir, 'package.json')) ?? {};
      const item = layout.packages.find((one) => one.dir === dir);
      const index = [...graph.nodes.values()].find((node) => node.project === dir && !node.inner && INDEX.test(node.path));
      const alias = layout.libs.get(dir)?.alias;
      const entered = !!(alias || index || item?.entry || ['exports', 'main', 'module', 'types', 'source'].some((field) => manifest[field]));
      kept.set(dir, { name: alias ?? item?.name ?? dir, entered, index: index?.path, opened: openedBy(manifest, dir) });
    }
    return kept.get(dir);
  };
  const isEntry = (path, dir) => layout.entries.has(path) || packageOf(dir).index === path || packageOf(dir).opened.some((test) => test.test(withoutExtension(path)));
  return { packageOf, isEntry };
};

// Allowed: a package's top and what its manifest opens, a route, the public file of an accepted layer or of its
// slice, and an index no file imports (a server's or a script's start).
export const entryOnlyIndex = (project) => {
  const { graph, layout, covered, rules } = project;
  const { isEntry } = createEntries(project);
  return [...graph.nodes.values()]
    .filter((node) => INDEX.test(node.path) && covered(node.path) && !TOOLS.test(node.path) && node.inner && node.dependents.size)
    .filter((node) => !isEntry(node.path, node.project) && !layout.routes.some((dir) => within(node.path, dir)))
    .filter((node) => {
      const layer = rules.layerOf(node.path);
      return !layer || node.path.slice(layer.length).includes('/');
    })
    .map((node) => ({ rule: 'entry-only-index', file: node.path, note: `an index inside a package, imported by ${node.dependents.size} file${node.dependents.size > 1 ? 's' : ''}: name the module and import it by its path` }));
};

// Allowed too: an alias of the project's own config that opens the package's folders (@ui/* → libs/ui/src/*).
export const deepImport = (project) => {
  const { graph, layout, tree, facts, covered, rules } = project;
  const { packageOf, isEntry } = createEntries(project);
  const resolveModule = createResolver({ layout, tree });
  const foreign = (node, target) => {
    const other = graph.nodes.get(target)?.project;
    return !!other && other !== '.' && other !== node.project;
  };
  const opens = (path, specifier, dir) => {
    if (specifier.startsWith('.')) return false;
    const alias = layout.resolveAlias(path, specifier, () => true)?.alias;
    return !!alias?.wildcard && !alias.implicit && alias.targets.some((target) => within(target.split('*')[0].replace(/\/$/, ''), dir));
  };
  const found = [];
  for (const node of graph.nodes.values()) {
    if (!covered(node.path) || TOOLS.test(node.path) || TEST_SUPPORT.test(node.path) || !node.imports.some((item) => foreign(node, item.target))) continue;
    for (const { specifier, line } of facts(node.path).imports) {
      const { target } = resolveModule(node.path, specifier);
      if (!target || !foreign(node, target) || rules.allowed(node.path, target)) continue;
      const dir = graph.nodes.get(target).project;
      const { name, entered } = packageOf(dir);
      if (!entered || isEntry(target, dir) || opens(node.path, specifier, dir)) continue;
      found.push({ rule: 'deep-import', file: node.path, line, target, note: `past the entry of ${name}` });
    }
  }
  return found;
};

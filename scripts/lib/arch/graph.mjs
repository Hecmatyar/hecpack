// The import graph of a project's own code, from the project's TypeScript parsing each file once: which
// file imports which (relative paths, aliases, workspace package names), which packages from outside,
// and where each file sits (package, unit, layer and role names). Tests, stories and declaration files
// are left out: the architecture is what the shipped code depends on.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODE_FILE, importsOf, resolveFile, resolveImport } from '../code/source.mjs';
import { within } from '../layout.mjs';

export const TEST_FILE = /(?:\.(?:test|spec|integration|stories|story|e2e)\.[cm]?[jt]sx?$|(?:^|\/)(?:__tests__|__mocks__|[\w.-]*-e2e|e2e|test|tests)\/|\.d\.ts$)/;
export const INDEX = /(?:^|\/)index\.[cm]?[jt]sx?$/;
// A test, not the stories, mocks and declaration files TEST_FILE also leaves out of the graph.
export const isTest = (path) => CODE_FILE.test(path) && TEST_FILE.test(path) && !/\.(?:stories|story)\.|\.d\.ts$|(?:^|\/)__mocks__\//.test(path);
const RELATIVE = /^\.\.?(\/|$)/;
const BUILTIN = /^(?:node:|bun:)/;

// The npm package a bare specifier names: react-native/Libraries/x → react-native, @a/b/c → @a/b.
const packageName = (specifier) => {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
};

// Where a path sits: its package, the unit (the first folder under the package's src, or under the
// package when it has none), and the rest below the unit.
export const placeOf = (layout, path) => {
  const project = layout.projectOf(path);
  const base = project === '.' ? '' : `${project}/`;
  let rest = path.slice(base.length);
  let src = base;
  if (rest.startsWith('src/')) {
    src = `${base}src/`;
    rest = rest.slice(4);
  }
  const slash = rest.indexOf('/');
  return { project, unit: slash < 0 ? src.replace(/\/$/, '') || '.' : `${src}${rest.slice(0, slash)}`, inner: slash < 0 ? '' : rest.slice(slash + 1) };
};

// (from, specifier) → { target }: the project file it names, or { target: null, external } for a package from outside.
export const createResolver = ({ layout, tree }) => {
  const exists = (path) => !!resolveFile(tree.fileSet, path, layout.platforms) || tree.dirs.has(path);
  return (from, specifier) => {
    if (RELATIVE.test(specifier)) return { target: resolveImport(tree.fileSet, from, specifier, layout.platforms) };
    if (BUILTIN.test(specifier)) return { target: null };
    const alias = layout.resolveAlias(from, specifier, exists);
    return alias ? { target: resolveFile(tree.fileSet, alias.target, layout.platforms) } : { target: null, external: packageName(specifier) };
  };
};

export const platformOf = (layout, path) => layout.platforms.find((platform) => new RegExp(`\\.${platform}\\.[cm]?[jt]sx?$`).test(path)) ?? null;

// Only an import can bring the file in: it sits inside a src folder (scripts and tools outside src are entry
// points), below its top, and is no entry, route, index, config or platform file (the bundler picks those).
export const reachedByImport = (node, layout) =>
  !!node.inner &&
  /(?:^|\/)src\//.test(node.path) &&
  !INDEX.test(node.path) &&
  !/\.config\.[cm]?[jt]s$/.test(node.path) &&
  !platformOf(layout, node.path) &&
  !layout.entries.has(node.path) &&
  !layout.routes.some((dir) => within(node.path, dir));

// → { nodes: Map path → { path, project, unit, lines, ui, imports: [{ target, line, typeOnly }],
// external: Set, dependents: Set }, files }. imports: a file's imports when the caller keeps them (cache.mjs).
// only: a Set of the files to read; the others get their place and nothing of their text (the file tier).
export const buildGraph = ({ root, layout, tree, source, imports = (path) => importsOf(source(path)), only = null }) => {
  const files = tree.files.filter((path) => CODE_FILE.test(path) && !TEST_FILE.test(path));
  const nodes = new Map();
  for (const path of files) {
    const text = only && !only.has(path) ? '' : readFileSync(join(root, path), 'utf8');
    nodes.set(path, {
      path,
      ...placeOf(layout, path),
      lines: text.split('\n').length - (text.endsWith('\n') ? 1 : 0),
      ui: /\.(?:tsx|jsx|vue|svelte)$/.test(path),
      imports: [],
      external: new Set(),
      dependents: new Set(),
    });
  }
  const resolveModule = createResolver({ layout, tree });
  for (const node of nodes.values()) {
    if (only && !only.has(node.path)) continue;
    const seen = new Set();
    for (const entry of imports(node.path)) {
      const { target, external } = resolveModule(node.path, entry.specifier);
      if (external) node.external.add(external);
      if (!target || !nodes.has(target) || target === node.path) continue;
      const key = `${target}:${entry.typeOnly}`;
      if (seen.has(key)) continue;
      seen.add(key);
      node.imports.push({ target, line: entry.line, typeOnly: entry.typeOnly });
      nodes.get(target).dependents.add(node.path);
    }
  }
  return { nodes, files };
};

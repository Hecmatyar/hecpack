// How names travel between the files: which export a name taken from a module stands for, through re-exports and
// barrels, who takes each one, and which are the project's public surface.

import { EMBEDDED_FILE } from '../code/source.mjs';
import { within } from '../layout.mjs';
import { createResolver, INDEX, isTest, reachedByImport } from './graph.mjs';

const keyOf = (path, name) => `${path}#${name}`;

// files: every code file, tests and stories included.
export const createNames = ({ graph, layout, tree, facts, files }) => {
  const resolveModule = createResolver({ layout, tree });
  const known = new Set(files);
  const targets = new Map();
  const at = (path, specifier) => {
    const key = `${path}\0${specifier}`;
    if (!targets.has(key)) {
      const { target } = resolveModule(path, specifier);
      targets.set(key, target && target !== path && known.has(target) ? target : null);
    }
    return targets.get(key);
  };
  const tables = new Map();
  const exportOf = (path, name) => {
    if (!tables.has(path)) tables.set(path, new Map(facts(path).exports.map((item) => [item.name, item])));
    return tables.get(path).get(name);
  };

  // The declaration behind an exported name → { path, name (as its file exports it), local }, or null.
  const resolve = (path, name, seen = new Set()) => {
    const key = keyOf(path, name);
    if (seen.has(key)) return null;
    seen.add(key);
    const found = exportOf(path, name);
    if (found) {
      const target = found.from && found.imported !== '*' && at(path, found.from);
      return (target && resolve(target, found.imported, seen)) || { path, name, local: found.local };
    }
    if (name === 'default') return null;
    for (const specifier of facts(path).stars) {
      const target = at(path, specifier);
      const inner = target && resolve(target, name, seen);
      if (inner) return inner;
    }
    return null;
  };

  // Every declaration a module hands out, export * followed.
  const allOf = (path, seen = new Set()) => {
    if (seen.has(path)) return [];
    seen.add(path);
    return [
      ...facts(path).exports.flatMap(({ name, from, imported }) => {
        const whole = imported === '*' && at(path, from);
        return [resolve(path, name) ?? { path, name }, ...(whole ? allOf(whole, seen) : [])];
      }),
      ...facts(path).stars.flatMap((specifier) => {
        const target = at(path, specifier);
        return target ? allOf(target, seen) : [];
      }),
    ];
  };

  const used = new Set();
  const touched = new Set();
  const callers = new Map();
  for (const path of files) {
    for (const { specifier, names, typeOnly } of facts(path).uses) {
      const target = at(path, specifier);
      if (!target) continue;
      touched.add(target);
      for (const item of names ? names.map((name) => resolve(target, name)).filter(Boolean) : allOf(target)) {
        const key = keyOf(item.path, item.name);
        used.add(key);
        if (typeOnly || isTest(path) || !graph.nodes.has(path)) continue;
        if (!callers.has(key)) callers.set(key, new Set());
        callers.get(key).add(path);
      }
    }
  }

  // Entries, routes, configs and whatever else is loaded without an import.
  const isRoot = (node) =>
    layout.entries.has(node.path) ||
    layout.routes.some((dir) => within(node.path, dir)) ||
    /\.config\.[cm]?[jt]s$/.test(node.path) ||
    (INDEX.test(node.path) && !node.inner) ||
    (!node.dependents.size && !reachedByImport(node, layout));
  const roots = new Set([...graph.nodes.values()].filter(isRoot).map((node) => node.path));
  const open = new Set([...roots].filter((path) => !EMBEDDED_FILE.test(path)).flatMap((path) => allOf(path).map((item) => keyOf(item.path, item.name))));

  // A name inside a file → the declaration it stands for: its own, or the one it imports.
  const local = (path, name) => {
    const { bindings } = facts(path);
    if (!Object.hasOwn(bindings, name)) return { path, local: name };
    const bound = bindings[name];
    const target = bound[1] !== '*' && at(path, bound[0]);
    return target ? resolve(target, bound[1]) : null;
  };

  return {
    at,
    local,
    resolve: (path, name) => resolve(path, name),
    isRoot: (path) => roots.has(path),
    isTouched: (path) => touched.has(path),
    isUsed: (path, name) => used.has(keyOf(path, name)),
    isPublic: (path, name) => open.has(keyOf(path, name)),
    callersOf: (path, name) => callers.get(keyOf(path, name)) ?? new Set(),
  };
};

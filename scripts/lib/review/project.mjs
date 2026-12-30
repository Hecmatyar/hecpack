// The project as a slice review sees it: the code files with their imports led to the file that declares each name, the
// names a file takes, the data it touches, the layers, the feature notes, and which feature owns a path. bundle, contract and the
// module-contract rule of the architecture check all start from it. Nothing here writes.
//
// A feature is a name, the same in every layer and package: a slice of the layers /hecpack:arch reads (the accepted
// rules, else the inferred ones), a folder or a file named after it elsewhere, a screen that imports only it, the paths
// its note names. Without sliced layers the names come from the folders themselves. Without the project's TypeScript
// (parsed: false) and in other languages the files are known, their imports are not.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFacts } from '../arch/cache.mjs';
import { buildGraph, placeOf, TEST_FILE } from '../arch/graph.mjs';
import { createNames } from '../arch/names.mjs';
import { compileRules, globRegExp, inferRules, LAYER_GROUPS, readRules, ROLE_RANK, SHARED_UI } from '../arch/rules.mjs';
import { OTHER_CODE, OTHER_TEST } from '../code/other.mjs';
import { CODE_FILE, createSources } from '../code/source.mjs';
import { readTree } from '../code/tree.mjs';
import { loadTypeScript } from '../code/typescript.mjs';
import { findWorkspaces, readJson, SKIP_DIRS } from '../detect.mjs';
import { readLayout, within } from '../layout.mjs';
import { createDataReader } from './data.mjs';
import { modulesOf } from './modules.mjs';

export const NOTES = '.claude/hecpack/features';
export const HANDOFF = 'tmp/handoff';

const DATA_CODE = /\.(?:sql|prisma|graphql|gql|proto)$/;
const SCREEN_DIR = /(?:^|\/)(?:pages|screens|routes|views)\//;
const PAGE_LAYERS = new Set(LAYER_GROUPS[1].names);
// Folder names that say what the code is, not which feature it serves.
const TECHNICAL = new Set([...LAYER_GROUPS.flatMap((group) => group.names), ...Object.keys(ROLE_RANK), ...SHARED_UI]);
// Packages and top folders that hold many features or none.
const CONTAINERS = new Set(
  'src source lib libs packages modules internal cmd pkg server client web api backend frontend mobile native desktop functions admin website docs scripts tools tooling config public assets styles test tests e2e types generated data queries repositories controllers handlers schemas migrations layouts slices contexts providers composables forms'.split(' '),
);
// Layers of shared code: a folder there joins a feature of its name but makes none.
const SHARED_LAYERS = new Set([...LAYER_GROUPS[0].names, ...LAYER_GROUPS.at(-1).names, ...SHARED_UI, ...Object.keys(ROLE_RANK)].filter((name) => !PAGE_LAYERS.has(name)));

export const isTest = (path) => TEST_FILE.test(path) || OTHER_TEST.test(path);
export const skipped = (path) => path.split('/').some((part) => SKIP_DIRS.has(part));
const isCode = (path) => (CODE_FILE.test(path) || OTHER_CODE.test(path) || DATA_CODE.test(path)) && !isTest(path) && !skipped(path) && !/(?:^|\/)\./.test(path);

// cart-items, CartItems and (cartItems) are one name.
export const normalize = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// The feature a file outside any feature folder is named after: useCart.ts, cartStore.ts, cart.service.ts → cart.
// Map.groupBy is Node 21's.
export const groupBy = (items, keyOf) => {
  const groups = new Map();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
};
export const stemOf = (path) =>
  normalize(
    path
      .split('/')
      .at(-1)
      .replace(/\..*$/, '')
      .replace(/^use(?=[A-Z-])/, '')
      .replace(/(?<=.)[-_]?(?:store|slice|service|api|page|screen|view|model|types|queries|context|provider|controller|router|routes|repository)$/i, ''),
  );

// The name of a feature, module or folder the project does not have; the message lists the names there are.
export class UnknownFeature extends Error {}

export const read = (root, path) => readFileSync(join(root, path), 'utf8');

// Path → whether one of the globs takes it: * stays inside a folder, ** is any depth, a folder takes all under it.
export const matcherOf = (globs) => {
  const tests = globs.map((glob) => globRegExp(glob.replace(/^\.\//, '').replace(/\/$/, '')));
  return (path) => tests.some((test) => test.test(path));
};

// ---- Feature notes -----------------------------------------------------------------------------------

// The code paths a note names in backticks; Allowed links name other features' code.
const notedPaths = (text) =>
  text
    .split('\n')
    .filter((line) => !/Allowed links/i.test(line))
    .flatMap((line) => [...line.matchAll(/`([^`\s*]+\/[^`\s*]*)`/g)].map((match) => match[1].replace(/^\.\//, '').replace(/\/$/, '')));

// A path is the one named, inside the folder named, or the module named without its extension.
const covers = (named, path) => within(path, named) || path.startsWith(`${named}.`);

export const readNotes = (root) => {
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

// ---- What a file takes -------------------------------------------------------------------------------

// path → [{ name, path, local, line, type, lazy, forwards }]: each name an import brings in at the file that declares
// it, through indexes and package entries; name '*' for a whole module. type: gone at run time; lazy: import() or
// require(); forwards: the file only hands the name on.
const takesReader = (names, facts) => {
  const isType = ({ path, name }) => !!facts(path).exports.find((item) => item.name === name)?.type;
  return (path) => {
    const { imports, bindings, uses, exports, stars } = facts(path);
    const bound = new Set();
    const named = Object.entries(bindings).flatMap(([local, [specifier, name]]) => {
      bound.add(specifier);
      const target = names.at(path, specifier);
      if (!target) return [];
      const entry = imports.find((item) => item.specifier === specifier);
      const declared = (name !== '*' && names.local(path, local)) || { path: target, name };
      return [{ name: declared.name, path: declared.path, local, line: entry?.line, type: !!entry?.typeOnly || isType(declared), lazy: false, forwards: false }];
    });
    const whole = imports.flatMap(({ specifier, line, typeOnly }) => {
      const target = bound.has(specifier) ? null : names.at(path, specifier);
      if (!target) return [];
      const forwards = stars.includes(specifier) || exports.some((item) => item.from === specifier);
      const lazy = !forwards && uses.some((item) => item.specifier === specifier && !item.names);
      return [{ name: '*', path: target, local: null, line, type: typeOnly, lazy, forwards }];
    });
    return [...named, ...whole].filter((item) => item.path !== path);
  };
};

const cached = (make) => {
  const known = new Map();
  return (key) => {
    if (!known.has(key)) known.set(key, make(key));
    return known.get(key);
  };
};

// ---- The project -------------------------------------------------------------------------------------

export const loadProject = (root) => {
  const layout = readLayout(root, findWorkspaces(root, readJson(join(root, 'package.json'))));
  const tree = readTree(root);
  if (!loadTypeScript(root)) return projectOf({ root, layout, tree });
  const source = createSources(root);
  // Kept facts are read, never saved: only the architecture check writes them.
  const { facts } = createFacts({ root, source });
  return projectOf({ root, layout, tree, source, facts, graph: buildGraph({ root, layout, tree, source, imports: (path) => facts(path).imports }) });
};

// graph and facts: those of the architecture check; without them the files alone. rules: compiled ones.
export const projectOf = ({ root, layout, tree, graph = null, facts = null, source = graph && createSources(root), rules: given = null }) => {
  const parsed = !!graph;
  const nodes = new Map();
  for (const node of graph?.nodes.values() ?? []) if (isCode(node.path)) nodes.set(node.path, { ...node, imports: [], dependents: new Set() });
  for (const path of tree.files) {
    if (isCode(path) && !nodes.has(path)) nodes.set(path, { path, ...placeOf(layout, path), imports: [], external: new Set(), dependents: new Set() });
  }
  const names = parsed ? createNames({ graph, layout, tree, facts, files: graph.files }) : null;
  const takesOfCode = parsed && takesReader(names, facts);
  const takesOf = cached((path) => (parsed && graph.nodes.has(path) ? takesOfCode(path).filter((item) => nodes.has(item.path)) : []));
  const barrels = new Set();
  for (const node of nodes.values()) {
    const seen = new Set();
    for (const { path: target, line, type: typeOnly } of takesOf(node.path)) {
      const key = `${target}:${typeOnly}`;
      if (seen.has(key)) continue;
      seen.add(key);
      node.imports.push({ target, line, typeOnly });
      nodes.get(target).dependents.add(node.path);
    }
    if (!parsed || !graph.nodes.has(node.path)) continue;
    const { exports, stars, blocks } = facts(node.path);
    if (exports.length + stars.length && !blocks.length && exports.every((item) => item.from)) barrels.add(node.path);
  }

  const rules = given ?? compileRules(readRules(root) ?? inferRules(layout, tree, { nodes }));
  const notes = readNotes(root);
  const base = { root, layout, tree, nodes, source, facts, names, parsed, barrels, takesOf, rules, notes };
  return { ...base, ...ownersIn(base), dataAt: createDataReader(base) };
};

// Which feature a path belongs to → { featureNames: Map key → name, labels, ownersOf, isScreen }.
const ownersIn = ({ layout, nodes, rules, notes }) => {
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
    const dirs = path.split('/').slice(0, -1).map(normalize);
    const folder = dirs.find((name) => names.has(name));
    if (folder) return [folder];
    // A note's feature that is no slice: the paths it names, and what carries its name, as findFeature takes it.
    const byName = (key) => !names.has(key) && (dirs.includes(key) || stemOf(path) === key);
    const named = notes.filter((note) => byName(note.key) || note.paths.some((item) => covers(item, path))).map((note) => note.key);
    if (named.length) return [...new Set(named)];
    return names.has(stemOf(path)) ? [stemOf(path)] : [];
  };
  const isScreen = (path) => {
    const layer = rules.layerOf(path);
    return LAYER_GROUPS[0].names.includes(layer?.name) || layout.routes.some((dir) => within(path, dir)) || SCREEN_DIR.test(path);
  };
  // The features a path belongs to, by name key; empty for code no feature takes.
  const ownersOf = cached((path) => {
    const owners = byPlace(path);
    if (owners.length || !nodes.has(path) || !isScreen(path)) return owners;
    const imported = new Set(nodes.get(path).imports.filter((item) => !item.typeOnly).flatMap((item) => byPlace(item.target)));
    return imported.size === 1 ? [...imported] : owners;
  });
  const labels = new Map([...names, ...noted.map((note) => [note.key, note.name])]);
  return { featureNames: names, labels, ownersOf, isScreen };
};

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

// ---- One feature -------------------------------------------------------------------------------------

// The folders right below the feature's own folder, the ones with most files first.
export const foldersOf = ({ nodes }, feature) => {
  const counts = new Map();
  for (const path of nodes.keys()) {
    if (!feature.owns(path)) continue;
    const [folder] = flowOf(path, feature.key) ?? [];
    if (folder) counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([name]) => name);
};

// The folders of a path below the one named after the feature; null when none is.
const flowOf = (path, key) => {
  const dirs = path.split('/').slice(0, -1);
  const at = dirs.findIndex((dir) => normalize(dir) === key);
  return at < 0 ? null : dirs.slice(at + 1);
};

// One feature by the name the user gave → { key, name, note, folder, owns }. A name that is no slice may still be a
// folder inside one, a file name or a note; <feature>/<folder> narrows it.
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
    return { ...whole, name: `${whole.name}/${folder.join('/')}`, folder, owns };
  }
  const key = normalize(first ?? '');
  const { featureNames, labels, notes, nodes, ownersOf } = project;
  const note = notes.find((item) => item.key === key) ?? null;
  const owns = featureNames.has(key)
    ? (path) => ownersOf(path).includes(key)
    : (path) => path.split('/').slice(0, -1).some((dir) => normalize(dir) === key) || stemOf(path) === key || !!note?.paths.some((item) => covers(item, path));
  if (!key || ![...nodes.keys()].some(owns)) {
    const known = [...labels.values()].sort();
    throw new UnknownFeature(`no code found for feature ${asked}; there are: ${known.slice(0, 40).join(', ') || 'none'}${known.length > 40 ? ` and ${known.length - 40} more` : ''}`);
  }
  return { key, name: labels.get(key) ?? asked, note, folder: [], owns };
};

// The layer a path sits in: its name in the rules, else its package and top folder, the feature's own left out.
export const layerName = ({ rules, nodes, layout }, path, key) => {
  const layer = rules.layerOf(path);
  if (layer) return layer.name;
  const { project, unit } = nodes.get(path) ?? placeOf(layout, path);
  const last = (dir) => dir.split('/').at(-1);
  const parts = [project === '.' ? '' : last(project), unit === '.' || unit === project || last(unit) === 'src' ? '' : last(unit)];
  return parts.filter((part) => part && normalize(part) !== key).join('/') || 'root';
};

// The modules of a feature, its zones of responsibility → { modules: [{ name, items: [{ path, … }] }], moduleOf: Map }.
// holds: [{ module, globs }], the regrouping its contract gives. paths: more files of it (changed ones that are no code).
export const featureModules = (project, feature, { holds = [], paths = [] } = {}) => {
  const { nodes, isScreen } = project;
  const own = [...new Set([...[...nodes.keys()].filter(feature.owns), ...paths])].sort();
  const items = own.map((path) => {
    const flow = flowOf(path, feature.key);
    return { path, flow: flow ?? [], app: !flow && isScreen(path), layer: layerName(project, path, feature.key), takes: (nodes.get(path)?.imports ?? []).map((item) => item.target) };
  });
  const modules = modulesOf(items, { depth: feature.folder.length, holderOf: holderOf(holds) });
  return { modules, moduleOf: new Map(modules.flatMap(({ name, items: files }) => files.map(({ path }) => [path, name]))) };
};

// Path → the module whose holds globs take it, or null.
export const holderOf = (holds) => {
  const zones = holds.map(({ module, globs }) => ({ module, takes: matcherOf(globs) }));
  return (path) => zones.find(({ takes }) => takes(path))?.module ?? null;
};

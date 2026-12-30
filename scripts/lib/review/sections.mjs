// The tables of a bundle, each a list of markdown lines: the contract, the modules, the names between them, the links to
// the rest of the project, the data, what plain text finds without a graph, the declarations of what the code takes.
//
// view (viewOf in ../bundle.mjs): { project, feature, modules, moduleOf, note, block, contract, changed: Set, isOut, uses(),
// loops(),
// broken(), shortNames(): counted once }. here: the names of the modules a bundle opens; the tables are theirs, another module stands only where a name
// or a piece of data links the two.

import { contractFindings, contractsIn } from '../arch/moduleContract.mjs';
import { cyclesOf, loopOf } from '../arch/rules.mjs';
import { CODE_FILE, lineOf, resolveFile, resolveImport } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';
import { useLines } from './data.mjs';
import { groupBy, layerName, read, skipped } from './project.mjs';

export const OUT_MARK = ' ⟨out of scope⟩';
const uniq = (items) => [...new Set(items)];
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const orNone = (lines) => (lines.length ? lines : ['- none']);
const parentOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.');

export const graphed = (paths) => paths.some((path) => CODE_FILE.test(path));
export const pathsOf = (view, here) => view.modules.filter(({ name }) => here.has(name)).flatMap(({ items }) => items.map(({ path }) => path));
// What a path outside the feature is called: its features, else that it has none.
const placeName = ({ project, moduleOf }, path) => moduleOf.get(path) ?? (project.ownersOf(path).map((key) => `@${project.labels.get(key) ?? key}`).join(', ') || 'no feature');

// Short names for the graph's edges: the file name, with as many folders as tell it from the others.
export const shortNames = (paths) => {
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

// ---- Contract ----------------------------------------------------------------------------------------

// Where the code goes against the note's contract, a draft's too.
export const brokenBy = ({ project, block, note }) => (block ? contractFindings(project, contractsIn(note.file, note.text).find((item) => item.feature === block.feature && item.draft === block.draft)) : []);

export const contractSection = (view) => {
  const { feature, block, note } = view;
  if (!block) {
    return ['## Contract: none accepted', '', `No contract of ${feature.name.split('/')[0]} yet: at the level \`feature\` the report gives its block whole, below it none. \`private?\` and \`owns?\` below mark what the code shows, a start and no verdict.`, ''];
  }
  const broken = view.broken().map(({ file, line, note: said }) => `- ${file}:${line} ${said}`);
  return [
    `## ${block.draft ? 'Contract draft' : 'Accepted contract'} (${note.file})`,
    '',
    '```contract',
    block.text,
    '```',
    '',
    ...(broken.length ? ['The code against it today:', ...broken, ''] : []),
  ];
};

// ---- Modules -----------------------------------------------------------------------------------------

// Names other files of the module take and nothing outside it does: [path, names].
const privateNames = ({ project, moduleOf }, module) => {
  const users = new Map();
  for (const { path } of module.items) for (const user of project.nodes.get(path)?.dependents ?? []) for (const item of project.takesOf(user)) if (moduleOf.get(item.path) === module.name && !item.forwards) users.set(`${item.path}#${item.name}`, (users.get(`${item.path}#${item.name}`) ?? new Set()).add(moduleOf.get(user) ?? ''));
  const own = new Map();
  for (const [key, places] of users) {
    const [path, name] = key.split('#');
    if (places.size === 1 && places.has(module.name) && name !== '*') own.set(path, [...(own.get(path) ?? []), name]);
  }
  return [...own];
};

// markOf: what to say after a file, the part of a cut module it stands in.
export const moduleSection = (view, here, whereOf, markOf = () => '') => {
  const { project, feature, modules, changed, isOut } = view;
  const { nodes, parsed } = project;
  const all = modules.flatMap(({ items }) => items.map(({ path }) => path));
  const names = view.shortNames();
  const inside = new Set(all);
  const edges = parsed && graphed(all);
  const sizeOf = ({ items }) => {
    const count = items.filter(({ path }) => changed.has(path)).length;
    return `${plural(items.length, 'file')}${count ? `, ${count} changed` : ''}`;
  };
  const closed = groupBy(modules.filter(({ name }) => !here.has(name)), ({ name }) => whereOf(name));
  const lines = ['## Modules', '', edges ? '→ what a file takes inside the feature, ← who takes from it there (type: gone at run time).' : 'Files by module; no imports (see the head).', ''];
  for (const module of modules) {
    if (!here.has(module.name)) continue;
    lines.push(`### ${module.name}: ${sizeOf(module)} (${uniq(module.items.map(({ path }) => layerName(project, path, feature.key))).join(', ')})`);
    for (const { path } of module.items) {
      const node = nodes.get(path) ?? { imports: [], dependents: [] };
      const runtime = new Set(node.imports.filter((item) => !item.typeOnly).map((item) => item.target));
      const to = uniq(node.imports.map((item) => item.target)).filter((target) => inside.has(target)).map((target) => `${names.get(target)}${runtime.has(target) ? '' : ' (type)'}`);
      const from = [...node.dependents].filter((other) => inside.has(other)).map((other) => names.get(other));
      lines.push(`- ${path}${changed.has(path) ? ' ⟨changed⟩' : ''}${isOut(path) ? OUT_MARK : ''}${markOf(path)}${to.length ? ` → ${to.join(', ')}` : ''}${from.length ? ` ← ${from.join(', ')}` : ''}`);
    }
    if (edges && !view.block) for (const [path, own] of privateNames(view, module)) lines.push(`  private? ${names.get(path)}: ${own.join(', ')}`);
    lines.push('');
  }
  for (const [where, others] of closed) lines.push(`${where}: ${others.map((module) => `${module.name} (${sizeOf(module)})`).join(', ')}`, '');
  return lines;
};

// The names the modules take from each other, both ways inside one layer said as a cycle, import loops.
export const betweenSection = (view, here) => {
  const { project, feature, modules, moduleOf } = view;
  if (!project.parsed || modules.length < 2 || !graphed([...moduleOf.keys()])) return [];
  const edges = new Map();
  for (const [path, from] of moduleOf) {
    for (const item of project.takesOf(path)) {
      const to = moduleOf.get(item.path);
      if (!to || to === from || item.forwards || !(here.has(from) || here.has(to))) continue;
      const key = `${from} → ${to}`;
      const edge = edges.get(key) ?? edges.set(key, { from, to, names: new Map(), layers: new Set() }).get(key);
      const said = item.name === '*' ? `all of ${item.path}` : `${item.name}${item.type ? ' (type)' : ''}`;
      edge.names.set(said, [...(edge.names.get(said) ?? []), `${path}:${item.line}`]);
      if (!item.type && !item.lazy && layerName(project, path, feature.key) === layerName(project, item.path, feature.key)) edge.layers.add(layerName(project, path, feature.key));
    }
  }
  const lines = [...edges].sort(([a], [b]) => a.localeCompare(b)).map(([key, { names }]) => `- ${key}: ${[...names].map(([name, places]) => `${name} ${places[0]}${places.length > 1 ? ` +${places.length - 1}` : ''}`).join(', ')}`);
  const both = [...edges.values()].filter(({ from, to }) => from < to).flatMap(({ from, to, layers }) => {
    const back = edges.get(`${to} → ${from}`);
    return [...layers].filter((layer) => back?.layers.has(layer)).map((layer) => `- a cycle inside ${layer}: ${from} ⇄ ${to}`);
  });
  const own = new Set(pathsOf(view, here));
  const loops = view.loops().filter((group) => group.some((path) => own.has(path))).map((group) => `- an import loop: ${loopOf(project, group).join(' → ')}`);
  return ['## Between modules', '', 'The names a module takes from another, with the first place of each (+n: more places).', '', ...orNone([...lines, ...both, ...loops]), ''];
};

// ---- Links -------------------------------------------------------------------------------------------

export const linksSection = (view, here) => {
  const { project, feature, moduleOf, isOut } = view;
  const { nodes, barrels, parsed, takesOf } = project;
  const own = pathsOf(view, here);
  if (!parsed || !graphed(own)) return [];
  const mine = new Set(own);
  const out = new Set();
  const incoming = new Set();
  const shared = new Map();
  const packages = new Set();
  const nameOf = (item) => `${item.name === '*' ? 'all' : item.name}${item.type ? ' (type)' : ''}`;
  const mark = (path) => (isOut(path) ? OUT_MARK : '');
  for (const path of own) {
    for (const name of nodes.get(path)?.external ?? []) packages.add(name);
    for (const item of takesOf(path)) {
      if (moduleOf.has(item.path)) continue;
      if (project.ownersOf(item.path).length) out.add(`- ${placeName(view, item.path)}: ${nameOf(item)} ${path}:${item.line} → ${item.path}${mark(item.path)}`);
      else shared.set(parentOf(item.path), (shared.get(parentOf(item.path)) ?? new Set()).add(item.path));
    }
    for (const user of nodes.get(path)?.dependents ?? []) {
      if (moduleOf.has(user) || barrels.has(user)) continue;
      for (const item of takesOf(user)) if (item.path === path) incoming.add(`- ${placeName(view, user)}: ${nameOf(item)} ${user}:${item.line} → ${path}${mark(user)}`);
    }
  }
  return [
    '## Links',
    '',
    `Taken from other features (an import through an index or package entry is shown at the file that declares the name):`,
    ...orNone([...out].sort()),
    '',
    `Others take from ${feature.name}${mine.size < moduleOf.size ? ', the modules here' : ''}:`,
    ...orNone([...incoming].sort()),
    '',
    `Shared code (files per folder): ${[...shared].sort((a, b) => a[0].localeCompare(b[0])).map(([dir, files]) => `${dir} ${files.size}`).join(', ') || 'none'}`,
    `Packages: ${[...packages].sort().join(', ') || 'none'}`,
    '',
  ];
};

// ---- Data --------------------------------------------------------------------------------------------

// Every use of every piece of data in the project's code: Map data → [{ op, path, line }].
export const allUses = ({ nodes, dataAt }) => {
  const found = new Map();
  for (const path of nodes.keys()) for (const { data, op, line } of dataAt(path).uses) found.set(data, [...(found.get(data) ?? []), { op, path, line }]);
  return found;
};
export const dataOf = ({ project }, paths) => uniq(paths.filter((path) => project.nodes.has(path)).flatMap((path) => project.dataAt(path).uses.map(({ data }) => data))).sort();

export const dataSection = (view, here) => {
  const { project, moduleOf } = view;
  const own = pathsOf(view, here).filter((path) => project.nodes.has(path));
  const uses = view.uses();
  const owners = new Map((view.contract?.modules ?? []).flatMap((module) => module.owns.map((data) => [data, module.name])));
  const lines = dataOf(view, own).flatMap((data) => {
    const all = uses.get(data);
    const keepers = uniq(all.filter(({ op }) => op === 'writes' || op === 'listens').map(({ path }) => moduleOf.get(path) ?? ''));
    const owner = owners.has(data) ? ` · owned by ${owners.get(data)}` : !view.block && keepers.length === 1 && keepers[0] ? ` · owns? ${keepers[0]}` : '';
    return [`- ${data}${owner}`, ...useLines(all, (path) => placeName(view, path)).map((line) => `  ${line}`)];
  });
  const lost = own.flatMap((path) => project.dataAt(path).unresolved.map(({ line, op, text }) => `- ${path}:${line} ${op} ${text}`));
  if (!lines.length && !lost.length && !own.some((path) => project.parsed && CODE_FILE.test(path))) return [];
  return [
    '## Data',
    '',
    'Every piece of data this code touches and who else does, by module (@name: another feature), the first place of each (+n: more there). A piece reached through a hook or helper stands at that helper. Look at the line before you call a link wrong.',
    '',
    ...orNone(lines),
    '',
    ...(lost.length ? ['Not resolved, the name is passed in or made at run time; read each at its line:', ...lost, ''] : []),
  ];
};

// ---- Without a graph ---------------------------------------------------------------------------------

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire(?:\.resolve)?\s*\(\s*)(['"`])([^'"`\n]+)\1/g;
const LOCALE_FILE = /(?:^|\/)(?:locales?|i18n|l10n|translations|messages|lang)\/.*\.(?:json[c5]?|ya?ml|[cm]?[jt]s|po|arb|ftl|toml|properties|php)$|\.(?:arb|strings|xcstrings)$|(?:^|\/)strings\.xml$/i;
const FOUND_LINES = 5;

const splitHumps = (text) => text.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2');
// A name as text writes it: cart-items, cartItems, "Cart item". Lines are split at their camel humps first.
const nameInText = (name) => {
  const words = splitHumps(name).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const last = words.pop();
  const singular = last.length > 4 && /[^s]s$/i.test(last) ? `${last}?` : `${last}s?`;
  return new RegExp(`(?<![\\p{L}\\p{N}])${[...words, singular].join('[^\\p{L}\\p{N}]?')}(?![\\p{L}\\p{N}])`, 'iu');
};

// The imports of the feature's files and the locale files that name it, by plain text.
export const textSection = (view, here) => {
  const { project, feature } = view;
  const { root, layout, tree, nodes, parsed } = project;
  const own = pathsOf(view, here);
  const js = graphed(own);
  if (!own.length || (parsed && js)) return [];
  const inside = new Set(own);
  const exists = (path) => !!resolveFile(tree.fileSet, path, layout.platforms) || tree.dirs.has(path);
  const importers = [];
  for (const path of js ? nodes.keys() : []) {
    if (inside.has(path) || !CODE_FILE.test(path)) continue;
    const text = read(root, path);
    for (const match of text.matchAll(SPECIFIER)) {
      const before = text.slice(0, match.index);
      if (/^\s*(?:\/\/|\*|\/\*)/.test(before.slice(before.lastIndexOf('\n') + 1) + match[0])) continue;
      const alias = match[2].startsWith('.') ? null : layout.resolveAlias(path, match[2], exists);
      const target = match[2].startsWith('.') ? resolveImport(tree.fileSet, path, match[2], layout.platforms) : alias && resolveFile(tree.fileSet, alias.target, layout.platforms);
      if (inside.has(target)) importers.push(`- ${path}:${before.split('\n').length} → ${target}`);
    }
  }
  const name = feature.name.split('/')[0];
  const wanted = nameInText(name);
  const naming = tree.files.filter((path) => LOCALE_FILE.test(path) && !inside.has(path) && !skipped(path)).flatMap((path) => {
    const lines = read(root, path).split('\n').flatMap((line, i) => (wanted.test(splitHumps(line)) ? [i + 1] : []));
    if (!lines.length) return wanted.test(splitHumps(path.split('/').at(-1))) ? [`- ${path}: by its name`] : [];
    return [`- ${path}:${lines.slice(0, FOUND_LINES).join(', ')}${lines.length > FOUND_LINES ? ` and ${plural(lines.length - FOUND_LINES, 'line')} more` : ''}`];
  });
  return [
    '## Found by text, no graph',
    '',
    'A plain text scan: it misses what is built at run time and may name a file that only shares the word.',
    '',
    ...(js ? [`Import ${feature.name}:`, ...orNone(importers), ''] : []),
    `Locale files that name ${name}:`,
    ...orNone(naming),
    '',
  ];
};

// ---- Neighbours --------------------------------------------------------------------------------------

const HEAD_CHARS = 200;

// The first words of a declaration, up to its body: its parameters, its type.
const headOf = (project, path, name) => {
  if (!CODE_FILE.test(path)) return '';
  const file = project.source(path);
  const local = project.facts(path).exports.find((item) => item.name === name)?.local ?? name;
  for (const statement of file.statements) {
    const node = ts.isVariableStatement(statement) ? statement.declarationList.declarations.find((item) => item.name.getText(file) === local) : statement.name?.text === local ? statement : null;
    if (!node) continue;
    const text = node.getText(file).replace(/\s+/g, ' ');
    return `:${lineOf(file, node)} ${text.length > HEAD_CHARS ? `${text.slice(0, HEAD_CHARS)}…` : text}`;
  }
  return '';
};

const SHARED = 2;
const rankOf = ({ project, moduleOf }, path) => (moduleOf.has(path) ? 0 : project.ownersOf(path).length ? 1 : SHARED);
const taken = ({ project }, path) => (project.parsed && project.nodes.has(path) ? project.takesOf(path) : []).filter(({ name, forwards }) => name !== '*' && !forwards);
const neighbourLine = (view, { path, name }) => `- ${placeName(view, path)}${view.isOut(path) ? OUT_MARK : ''} · ${name} · ${path}${headOf(view.project, path, name)}`;

// What a file adds to the section below: [key, text], a key two files share is one line there.
export const neighbourParts = (view, path) =>
  taken(view, path).flatMap((item) => (rankOf(view, item.path) === SHARED ? [[item.path, `- shared · ${item.path}: `], [`${item.path}#${item.name}`, `${item.name}, `]] : [[`${item.path}#${item.name}`, neighbourLine(view, item)]]));

// What the files shown take from the rest: a declaration a line, other modules first, then other features; shared code by
// its names alone.
export const neighboursSection = (view, paths) => {
  const shown = new Set(paths);
  const items = new Map(paths.flatMap((path) => taken(view, path)).filter(({ path }) => !shown.has(path)).map((item) => [`${item.path}#${item.name}`, item]));
  if (!items.size) return [];
  const rows = [...items.values()].sort((a, b) => rankOf(view, a.path) - rankOf(view, b.path) || a.path.localeCompare(b.path) || a.name.localeCompare(b.name));
  const shared = groupBy(rows.filter(({ path }) => rankOf(view, path) === SHARED), ({ path }) => path);
  return [
    '## Neighbours',
    '',
    'What this code takes from outside it, by its declaration; a line that ends with `…` is cut, the whole is at its path and line. Shared code by name only.',
    '',
    ...rows.filter(({ path }) => rankOf(view, path) !== SHARED).map((item) => neighbourLine(view, item)),
    ...[...shared].map(([path, own]) => `- shared · ${path}: ${own.map(({ name }) => name).join(', ')}`),
    '',
  ];
};

export const importLoops = (project) => (project.parsed ? cyclesOf(project) : []);

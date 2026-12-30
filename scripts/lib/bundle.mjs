// The review bundles of a feature: markdown files with what a reader needs to judge its modules without tracing the code.
// One bundle, or over BUDGET tokens several, by module; a module over it is cut into parts by file, then by lines. Each
// stands alone, top down:
//
//   head      base, level, the modules opened and only named, what is out of scope or cut, the changed paths
//   tables    the contract; the modules with their files; the names between them; the links to other features; every
//             piece of data with who writes, reads and listens; without a graph what plain text finds; the feature note
//   neighbours  what the code here takes from outside it, by its declaration
//   code      logic whole; components whole while the budget lasts, else as outlines, and the head says so
//   context   by the level: the callers, or the rest of the path of the data; what has no room is named
//
// The budget only says where the work is split: nothing is left out in silence, a cut is said with the way to the whole.
// Tests and e2e files are never in a bundle. Nothing here writes.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROLE_RANK, roleOf } from './arch/rules.mjs';
import { CODE_FILE, lineOf } from './code/source.mjs';
import { aroundLines, cutLines, fileBlock, linesOf, shownLines } from './review/blocks.mjs';
import { isReviewed } from './review/changes.mjs';
import { contractBlocks, holdsOf, latestBlock, parseContract, withoutContract } from './review/contract.mjs';
import { featureModules, findFeature, foldersOf, matcherOf, normalize, read, UnknownFeature } from './review/project.mjs';
import {
  allUses,
  betweenSection,
  brokenBy,
  contractSection,
  dataOf,
  dataSection,
  graphed,
  importLoops,
  linksSection,
  moduleSection,
  neighbourParts,
  neighboursSection,
  OUT_MARK,
  pathsOf,
  shortNames,
  textSection,
} from './review/sections.mjs';
import { CHARS_PER_TOKEN, tokensOf } from './review/tokens.mjs';

// A reading then ends well under the point where its context is compacted: the rules, the bundle, its look-ups, the report.
export const BUDGET = 80_000;
// The share a bundle keeps for code however much its tables take.
const CODE_SHARE = 0.25;
// What the head takes, its changed paths aside.
const HEAD_ROOM = 900;
export const LEVELS = ['module', 'flow', 'feature'];
const LEVEL_SAYS = {
  module: 'judge the modules opened here; under Context stand their callers, each judged by what it takes',
  flow: 'judge the modules opened here and the whole path of their data; under Context stands the rest of that path, each place judged for that data alone',
  feature: 'judge every module opened; under Context stand the callers and the other places of the data',
};

const UI_FILE = /\.(?:tsx|jsx|vue|svelte|astro)$/;
// Texts and samples: only their changed lines matter.
const DATA_DIR = /(?:^|\/)(?:locales?|i18n|translations|messages|fixtures|mocks?|seeds?|generated|__generated__)\//;
const HOOK_FILE = /(?:^|\/)use(?:[A-Z]|-)[^/]*$/;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// ---- What is asked -----------------------------------------------------------------------------------

// The targets as given, <feature>[/<module or folder>] → [{ feature, modules: [name] | null }], one entry a feature:
// a second name is a module of its map first, then a folder, which narrows the feature.
export const targetsOf = (project, asked) => {
  const found = new Map();
  for (const target of asked) {
    const [first, ...rest] = target.split('/').filter(Boolean);
    let feature = findFeature(project, first ?? '');
    let module = null;
    if (rest.length) {
      const { modules } = viewOf(project, feature, {});
      const wanted = rest.join('/');
      module = modules.find(({ name }) => name === wanted) ?? modules.find(({ name }) => normalize(name) === normalize(wanted));
      if (!module) {
        try {
          feature = findFeature(project, target);
        } catch (error) {
          if (!(error instanceof UnknownFeature)) throw error;
          throw new UnknownFeature(`no module or folder ${wanted} in ${feature.name}; modules: ${modules.map(({ name }) => name).join(', ')}; folders: ${foldersOf(project, feature).join(', ') || 'none'}`);
        }
      }
    }
    const known = found.get(feature.name) ?? { feature, modules: module ? [] : null };
    // The feature by its bare name takes every module.
    known.modules = known.modules && module ? [...new Set([...known.modules, module.name])] : null;
    found.set(feature.name, known);
  }
  return [...found.values()];
};

// A feature with its modules, contract and changes, the ground every table stands on.
export const viewOf = (project, feature, { changes = null, without = [] }) => {
  const isOut = without.length ? matcherOf(without) : () => false;
  const paths = (changes?.paths ?? []).filter((path) => isReviewed(path) && path !== feature.note?.file && feature.owns(path));
  const block = feature.note && latestBlock(feature.note.text, blockName(feature));
  const contract = block && parseContract(block.text);
  const { modules, moduleOf } = featureModules(project, feature, { holds: contract ? holdsOf(contract) : [], paths });
  const once = (make) => {
    let made;
    return () => (made ??= make());
  };
  const view = {
    project,
    feature,
    modules,
    moduleOf,
    note: feature.note,
    block,
    contract,
    changes,
    changed: new Set(paths.filter((path) => !isOut(path))),
    isOut,
    uses: once(() => allUses(project)),
    loops: once(() => importLoops(project)),
    shortNames: once(() => shortNames([...moduleOf.keys()])),
  };
  return { ...view, broken: once(() => brokenBy(view)) };
};
const blockName = ({ note, key }) => contractBlocks(note.text).find(({ feature }) => feature && normalize(feature) === key)?.feature;

// ---- Code --------------------------------------------------------------------------------------------

// What is shown as an outline while the budget is short: components, and texts and samples always.
const isUi = (path, node) => !node || DATA_DIR.test(path) || (UI_FILE.test(path) && !HOOK_FILE.test(path) && !(ROLE_RANK[roleOf(node)] > 0));

// The code of a module as blocks: [{ path, module, text, marks, ui, form, block }].
const codeOf = ({ project, changes, isOut }, module, { quote }) =>
  module.items
    .filter(({ path }) => !isOut(path) && project.tree.fileSet.has(path))
    .map(({ path }) => {
      const marks = changes?.marks.get(path);
      const node = project.nodes.get(path);
      const ui = isUi(path, node);
      const file = { path, module: module.name, text: read(project.root, path), marks, quote, ui, sample: !node || DATA_DIR.test(path), form: ui && !marks?.added ? 'outline' : 'whole' };
      return { ...file, block: fileBlock(file) };
    });

// The files of one module in parts that each weigh under `room` tokens, in the order of their paths; a file over it by lines.
const partsOf = (files, room, weigh) => {
  const pieces = files.flatMap((file) => {
    if (tokensOf(file.block) <= room) return [file];
    return cutLines(file.text, room * CHARS_PER_TOKEN).map((range) => {
      const piece = { ...file, form: 'whole', range };
      return { ...piece, block: fileBlock(piece) };
    });
  });
  const parts = [];
  for (const piece of pieces) {
    if (parts.length && weigh([...parts.at(-1), piece]) <= room) parts.at(-1).push(piece);
    else parts.push([piece]);
  }
  return parts;
};

// Modules into bundles: the largest first, then the one most linked to those already in, while `fits` holds.
const pack = (modules, { fits, links, size }) => {
  const left = [...modules].sort((a, b) => size(b) - size(a) || a.name.localeCompare(b.name));
  const bundles = [];
  while (left.length) {
    const bundle = left.splice(0, 1);
    for (;;) {
      const next = left
        .map((module) => ({ module, weight: bundle.reduce((sum, item) => sum + links(item.name, module.name), 0) }))
        .sort((a, b) => b.weight - a.weight || a.module.name.localeCompare(b.module.name))
        .find(({ module }) => fits([...bundle, module]));
      if (!next) break;
      bundle.push(...left.splice(left.indexOf(next.module), 1));
    }
    bundles.push(bundle);
  }
  return bundles;
};

// How many names two modules take from each other.
const linkCounts = ({ project, moduleOf }) => {
  const counts = new Map();
  for (const [path, from] of moduleOf) for (const item of project.takesOf(path)) if (moduleOf.has(item.path)) {
    const key = [from, moduleOf.get(item.path)].sort().join('\0');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return (one, two) => counts.get([one, two].sort().join('\0')) ?? 0;
};

// ---- Context -----------------------------------------------------------------------------------------

const GIVES = new Set(['defines', 'answers', 'writes', 'refreshes']);

// The files outside the opened modules a reader needs by the level, each by the declarations around the lines that matter:
// [{ path, lines, block }], the writers and the callers of most names first.
const contextOf = (view, opened, here, level) => {
  const { project, moduleOf, isOut } = view;
  const rows = new Map();
  const row = (path) => rows.get(path) ?? rows.set(path, { path, lines: new Set(), takes: new Set(), data: new Set(), writes: 0 }).get(path);
  const mine = pathsOf(view, here);
  const own = new Set(pathsOf(view, opened));
  if (level !== 'flow') {
    for (const path of mine) {
      for (const user of project.nodes.get(path)?.dependents ?? []) {
        if (own.has(user) || project.barrels.has(user)) continue;
        for (const item of project.takesOf(user)) {
          if (item.path !== path || item.forwards) continue;
          row(user).takes.add(item.name === '*' ? `all of ${path}` : item.name);
          for (const line of useLinesIn(project, user, item)) row(user).lines.add(line);
        }
      }
    }
  }
  if (level !== 'module') {
    const inside = new Set(mine);
    for (const data of dataOf(view, mine)) {
      const uses = view.uses().get(data);
      // Data this code gives goes to every place that has it; data it only reads comes from the places that give it.
      const isGiven = uses.some(({ op, path }) => GIVES.has(op) && inside.has(path));
      for (const { op, path, line } of uses) {
        if (own.has(path) || !(isGiven || GIVES.has(op))) continue;
        row(path).data.add(`${op} ${data}`);
        row(path).lines.add(line);
        if (op === 'writes') row(path).writes += 1;
      }
    }
  }
  return [...rows.values()]
    .sort((a, b) => b.writes - a.writes || b.takes.size - a.takes.size || a.path.localeCompare(b.path))
    .map(({ path, lines, takes, data }) => {
      const text = read(project.root, path);
      const place = moduleOf.has(path) ? ` · module ${moduleOf.get(path)}` : '';
      const why = [takes.size && `takes ${[...takes].sort().join(', ')}`, ...[...data].sort()].filter(Boolean).join('; ');
      const mark = `${place} · ${why}${isOut(path) ? OUT_MARK : ''}`;
      return { named: `- ${path}:${[...lines].sort((a, b) => a - b).join(',')}${mark}`, block: fileBlock({ path, text, keep: aroundLines(text, lines, statementsOf(project, path)), level: 5, mark }) };
    });
};

const statementsOf = (project, path) => {
  if (!project.parsed || !CODE_FILE.test(path)) return [];
  const file = project.source(path);
  return file.statements.map((node) => [lineOf(file, node), file.getLineAndCharacterOfPosition(node.end).line + 1]);
};

// The lines of a file that use a name it takes, its import aside unless nothing else names it.
const useLinesIn = (project, path, { local, line }) => {
  if (!local) return [line];
  const word = new RegExp(`(?<![\\w$])${local.replace(/\$/g, '\\$')}(?![\\w$])`);
  const imports = statementsOf(project, path).slice(0, project.source(path).statements.findLastIndex((node) => project.facts(path).imports.some((item) => item.line === lineOf(project.source(path), node))) + 1);
  const found = linesOf(project.source(path).text).flatMap((text, i) => (word.test(text) && !imports.some(([from, to]) => from <= i + 1 && i + 1 <= to) ? [i + 1] : []));
  return found.length ? found : [line];
};

// ---- The bundles -------------------------------------------------------------------------------------

// One target → { bundles: [{ text, tokens, modules, part, files, changed }], view }. level: LEVELS. whole: the feature or
// its modules as they are, the change no subject. asked: module names, null for every one (at module and flow: those with
// a change). budget: for the tests.
export const buildBundles = (project, { feature, modules: asked = null }, { changes = null, level = 'feature', whole = false, without = [], budget = BUDGET } = {}) => {
  const view = viewOf(project, feature, { changes, without });
  const quote = !whole;
  const touched = new Set([...view.changed].map((path) => view.moduleOf.get(path)));
  const byChange = !asked && level !== 'feature' && !whole && touched.size > 0;
  const names = new Set(asked ?? view.modules.map(({ name }) => name).filter((name) => !byChange || touched.has(name)));
  const opened = view.modules.filter(({ name }) => names.has(name));
  const code = new Map(opened.map((module) => [module.name, codeOf(view, module, { quote })]));
  const filesOf = (modules) => modules.flatMap(({ name }) => code.get(name));

  // What files weigh: their blocks and the neighbours they name, one both name counted once.
  const costs = new Map();
  const costOf = (path) => costs.get(path) ?? costs.set(path, neighbourParts(view, path).map(([key, text]) => [key, tokensOf(text)])).get(path);
  const weigh = (files) => {
    const seen = new Set();
    let sum = 0;
    for (const { path, block } of files) {
      sum += tokensOf(block) + 1;
      for (const [key, tokens] of costOf(path)) {
        if (!seen.has(key)) sum += tokens;
        seen.add(key);
      }
    }
    return sum;
  };

  // The tables of some modules, and what they weigh; for several together at most the sum of what each adds.
  const note = view.note && withoutContract(view.note.text).trim();
  const tablesOf = (modules, markOf) => {
    const here = new Set(modules.map(({ name }) => name));
    return [
      ...contractSection(view),
      ...moduleSection(view, here, (name) => (names.has(name) ? 'Opened in another bundle' : 'Not opened'), markOf),
      ...betweenSection(view, here),
      ...linksSection(view, here),
      ...dataSection(view, here),
      ...textSection(view, here),
      ...(note ? [`## Feature note (${view.note.file}; claims to check against the code)`, '', note, ''] : []),
    ].join('\n');
  };
  const base = HEAD_ROOM + tokensOf([...view.changed].join('\n        ')) + tokensOf(tablesOf([]));
  const adds = new Map(opened.map((module) => [module.name, Math.max(0, tokensOf(tablesOf([module])) - tokensOf(tablesOf([])))]));
  const tableRoom = (modules) => base + modules.reduce((sum, { name }) => sum + adds.get(name), 0);
  const fits = (modules) => tableRoom(modules) + weigh(filesOf(modules)) <= budget;

  const packed = opened.length && !fits(opened) ? pack(opened, { fits, links: linkCounts(view), size: ({ name }) => weigh(code.get(name)) }) : [opened];
  const plans = packed.flatMap((modules) => {
    if (modules.length !== 1 || fits(modules)) return [{ modules, files: filesOf(modules), part: null }];
    const parts = partsOf(code.get(modules[0].name), Math.floor(Math.max(budget - tableRoom(modules), budget * CODE_SHARE)), weigh);
    return parts.map((files, index) => ({ modules, files, part: parts.length > 1 ? { index: index + 1, count: parts.length, parts } : null }));
  });

  const bundles = plans.map((plan, index) => {
    const here = new Set(plan.modules.map(({ name }) => name));
    const partIn = new Map();
    plan.part?.parts.forEach((files, i) => files.forEach(({ path, range }) => partIn.set(path, [...(partIn.get(path) ?? []), `${i + 1}${range ? ` lines ${range.join('–')}` : ''}`])));
    const tables = tablesOf(plan.modules, (path) => (partIn.has(path) ? ` ⟨part ${partIn.get(path).join(', ')}⟩` : ''));
    const files = [...plan.files];
    const neighbours = neighboursSection(view, [...new Set(files.map(({ path }) => path))]).join('\n');
    // A part of a module leaves its module's context to the last part.
    const context = plan.part && plan.part.index < plan.part.count ? [] : contextOf(view, names, here, level);
    let left = budget - base + tokensOf(tablesOf([])) - tokensOf(tables) - tokensOf(neighbours) - files.reduce((sum, file) => sum + tokensOf(file.block) + 1, 0) - context.reduce((sum, item) => sum + tokensOf(item.named), 0);
    // Components whole while there is room, the small ones first.
    const outlined = () => files.filter((file) => !file.range && !file.sample && shownLines(file));
    for (const file of outlined().sort((a, b) => a.text.length - b.text.length)) {
      const grown = { ...file, form: 'whole' };
      grown.block = fileBlock(grown);
      const more = tokensOf(grown.block) - tokensOf(file.block);
      if (more > left) break;
      files[files.indexOf(file)] = grown;
      left -= more;
    }
    const shown = [];
    const named = [];
    for (const item of context) {
      const more = tokensOf(item.block) - tokensOf(item.named);
      if (more <= left) {
        shown.push(item);
        left -= more;
      } else named.push(item);
    }
    const said = headLines(view, { level, whole, byChange, asked, opened: names, plan, plans, index, outlined: files.filter((file) => !file.range && shownLines(file)).length, named: named.length, without });
    const text = [...said, tables, neighbours, ...codeSections(files), ...contextSection(shown, named)].join('\n');
    return { text, tokens: tokensOf(text), modules: [...here], part: plan.part && { index: plan.part.index, count: plan.part.count }, files: new Set(files.map(({ path }) => path)).size, changed: new Set(files.filter(({ marks }) => marks).map(({ path }) => path)).size };
  });
  return { bundles, view };
};

const codeSections = (files) => {
  const of = (title, take) => {
    const blocks = files.filter(take).map((file) => file.block);
    return blocks.length ? [title, '', ...blocks] : [];
  };
  return [
    ...of('## Code: logic', (file) => !file.ui),
    ...of('## Code: components and texts, whole', (file) => file.ui && (file.range || !shownLines(file))),
    ...of('## Code: components and texts, outlines', (file) => file.ui && !file.range && !!shownLines(file)),
  ];
};

const contextSection = (shown, named) =>
  shown.length + named.length
    ? [
        '## Context',
        '',
        'Outside the modules opened here, not judged as theirs: the declarations around the lines named, `…` for what is left out.',
        '',
        ...shown.map((item) => item.block),
        ...(named.length ? [`No room for ${plural(named.length, 'place')}; open each, \`sed -n '<from>,<to>p' <path>\`:`, ...named.map((item) => item.named), ''] : []),
      ]
    : [];

const headLines = (view, { level, whole, byChange, asked, opened, plan, plans, index, outlined, named, without }) => {
  const { project, feature, modules, moduleOf, changes, changed, note, isOut } = view;
  const code = [...moduleOf.keys()].filter((path) => project.nodes.has(path));
  const closed = modules.length - opened.size;
  const here = plan.modules.map(({ name }) => name);
  const out = [...moduleOf.keys()].filter(isOut);
  const mine = [...changed].filter((path) => here.includes(moduleOf.get(path)));
  const elsewhere = [...changed].filter((path) => !here.includes(moduleOf.get(path)));
  const own = new Set(pathsOf(view, new Set(here)));
  // Changed files of other features and shared code this code takes from.
  const taken = whole ? [] : [...new Set([...own].flatMap((path) => project.takesOf(path).map((item) => item.path)))].filter((path) => changes?.marks.has(path) && !moduleOf.has(path)).sort();
  const pathLine = (path) => {
    if (!existsSync(join(project.root, path))) return `- ${path} ⟨deleted⟩, \`git show HEAD:${path}\``;
    return `- ${path}${changes.marks.get(path)?.added ? ' ⟨new⟩' : ''}`;
  };
  return [
    `# Slice bundle: ${asked || byChange || plans.length > 1 ? here.map((name) => `${feature.name}/${name}`).join(', ') : feature.name}`,
    '',
    `Base: ${changes?.base ?? 'none, not a git work tree: no change marks'} · ${plural(code.length, 'code file')} in the feature`,
    `Level: ${level} · ${LEVEL_SAYS[level]}`,
    ...(whole ? ['Scope: whole, named by the user; change marks are only a hint'] : []),
    ...(byChange ? ['Scope: the modules with a change'] : []),
    `Note: ${note?.file ?? 'none'}`,
    `Modules opened: ${closed ? `${[...opened].join(', ') || 'none'} · ${closed} more only named` : `all ${modules.length}`}`,
    ...(plans.length > 1 ? [`Bundle ${index + 1} of ${plans.length}, each read on its own: ${plans.map((item, i) => `${i + 1} ${item.modules.map(({ name }) => name).join(', ')}${item.part ? ` (part ${item.part.index})` : ''}`).join(' · ')}`] : []),
    ...(plan.part ? [`Part ${plan.part.index} of ${plan.part.count} of module ${here[0]}, too large for one bundle: \`⟨part n⟩\` in \`## Modules\` says where each file stands${plan.part.index < plan.part.count ? '; the context is in the last part' : ''}.`] : []),
    ...(without.length ? [`Out of scope, never judged: ${without.map((glob) => `\`${glob}\``).join(' ')} (${plural(out.length, 'file')} of the feature)`] : []),
    ...blindLines(project, code),
    ...(outlined ? [`Outlines, not whole: ${plural(outlined, 'file')} (components with no room, texts and samples), under \`## Code: components and texts, outlines\`: declarations, hook and store calls and changed lines, \`…\` for the rest; \`cat <path>\` for a lead there.`] : []),
    ...(named ? [`No room for ${plural(named, 'place')} of the context, named at the end of the bundle; open each.`] : []),
    ...(mine.length ? ['Changed paths:', ...mine.map(pathLine)] : ['Changed paths: none here']),
    ...(elsewhere.length ? [`Changed in the feature's other modules: ${elsewhere.join(', ')}`] : []),
    ...(taken.length ? ['Changed outside the feature and taken by this code, `git diff HEAD -- <path>` (a new file: at its path):', ...taken.map(pathLine)] : []),
    ...(whole || !mine.length ? [] : ['Marks in the code: ⟨changed⟩ a line changed or added, ⟨removed⟩ the line that stood there before, ⟨new⟩ a new file.']),
    '',
  ];
};

const blindLines = (project, code) => {
  if (!code.length) return [];
  if (!graphed(code)) return ['No import graph, links or callers: they are read from JavaScript and TypeScript only. SQL and the locale files that name it are found by text; trace the imports and callers by text search.'];
  if (!project.parsed) return ['No import graph, links or data: the project has no TypeScript package to parse with. Its importers and the locale files that name it are found by text; trace the rest by text search.'];
  return code.some((path) => !CODE_FILE.test(path)) ? ['The graph covers JavaScript and TypeScript only; the other files are shown, their links are not.'] : [];
};

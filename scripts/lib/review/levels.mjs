// The uncommitted change as a review's levels: each touched feature with its changed modules, the hint of the level each is
// read at, what decided it and what the script doubts; then what no feature takes and what is not read at all.
//
// 2 flow: a dependency between modules, who writes or reads data, the shape of stored data, merging, sync or access;
// 1 module: what the module takes or returns, or when it fires; 0 simple: the rest. 3, a whole feature, is the user's word.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { viewOf } from '../bundle.mjs';
import { CODE_FILE } from '../code/source.mjs';
import { groupChanges, isReviewed } from './changes.mjs';
import { fileLines, findingsOf, shownList, SHOWN } from './levels-findings.mjs';
import { headTexts, sidesOf } from './levels-sides.mjs';
import { SCHEMA_FILE, schemaChanges, shapeChanges } from './levels-shapes.mjs';
import { findFeature, groupBy, isTest, matcherOf, normalize, skipped } from './project.mjs';
import { allUses } from './sections.mjs';
import { CHARS_PER_TOKEN, tokensText } from './tokens.mjs';

export const LEVEL_NUMBERS = { simple: 0, module: 1, flow: 2 };
const ORDER = ['flow', 'module', 'simple'];
// No code of the app: agent docs and settings, texts about the code.
const isDoc = (path) => path.startsWith('.claude/') || /\.mdx?$/.test(path);

const sum = (items, sizeOf) => items.reduce((total, item) => total + sizeOf(item), 0);
const areaOf = (path) => path.split('/').slice(0, -1).slice(0, 2).join('/') || '.';

// ---- The table ---------------------------------------------------------------------------------------

// changes: readChanges. asked: null, or the targets of --doubts, <feature>[/<module>], whose doubts come with their lines.
// → { files, tokens, base, features: [{ name, kind, contract, tokens, whole, paths, modules: [{ name, level, tokens,
// evidence: [{ level, place, what }], doubts: [{ doubt, items: [{ place, what, lines }] }], paths }] }], other: Map area →
// paths, loose: [line], tests, dropped, out: { without, docs }, unknown: [targets with no change] }.
export const levelsOf = (now, changes, { without = [], asked = null } = {}) => {
  const { root } = now;
  const isOut = without.length ? matcherOf(without) : () => false;
  const out = { without: changes.paths.filter(isOut), docs: changes.paths.filter((path) => !isOut(path) && isDoc(path)) };
  const inScope = changes.paths.filter((path) => !isOut(path) && !isDoc(path));
  const before = headTexts(root, inScope.filter((path) => isReviewed(path)));
  const texts = textsOf(root, before);
  const sizeOf = sizesOf(changes.marks, texts);
  const sides = now.parsed ? sidesOf(now, before) : null;
  // A deleted file may have been its feature's by what it took: the side at HEAD knows.
  const ownersOf = (path) => {
    const owners = now.ownersOf(path);
    return owners.length || now.tree.fileSet.has(path) || !sides ? owners : sides[0].ownersOf(path);
  };
  const { features: keys, other, tests } = groupChanges({ ...now, ownersOf }, inScope);
  const reviewed = inScope.filter(isReviewed);
  const shapes = sides ? shapeChanges(sides, reviewed.filter((path) => CODE_FILE.test(path))) : [];

  const features = keys.flatMap((key) => {
    const { project, feature } = featureAt(now, sides, key);
    const view = viewOf(project, { ...feature, owns: (path) => feature.owns(path) || ownersOf(path).includes(key) }, { changes, without });
    // A note's own text is a doc; what is left of the change is the feature's.
    const paths = [...view.changed].filter((path) => !isDoc(path)).sort();
    if (!paths.length) return [];
    const isAsked = (module) => !!asked?.some((target) => target.key === key && (!target.module || normalize(target.module) === normalize(module)));
    const modules = modulesTable({ feature, moduleOf: view.moduleOf, paths, sides, shapes, texts, sizeOf, isAsked });
    const kind = now.featureNames.has(key) ? (now.rules.layerOf(paths[0])?.slice ? 'slice' : 'folder') : 'note';
    const contract = view.block ? (view.block.draft ? 'contract draft' : 'contract accepted') : 'no contract';
    const whole = Math.ceil(sum([...project.nodes.keys()].filter(feature.owns), (path) => sizeAt(root, path)));
    return [{ key, name: feature.name, kind, contract, tokens: sum(paths, sizeOf), whole, paths, modules }];
  });
  const taken = new Set(features.flatMap(({ paths }) => paths));
  const free = reviewed.filter((path) => !taken.has(path) && !now.notes.some(({ file }) => file === path));
  return {
    base: changes.base,
    files: taken.size + free.length,
    tokens: sum([...taken, ...free], sizeOf),
    features,
    other: groupBy(free.filter((path) => other.includes(path)), areaOf),
    loose: looseLines(now, { free, shapes, texts, sides }),
    tests,
    dropped: inScope.filter((path) => !isReviewed(path) && !(isTest(path) && !skipped(path))),
    out,
    unknown: (asked ?? []).filter((target) => !features.some((feature) => feature.key === target.key && (!target.module || feature.modules.some(({ name }) => normalize(name) === normalize(target.module))))).map(({ text }) => text),
  };
};

// A feature that went whole with the change is read from HEAD.
const featureAt = (now, sides, key) => {
  try {
    return { project: now, feature: findFeature(now, key) };
  } catch (error) {
    if (!sides) throw error;
    return { project: sides[0], feature: findFeature(sides[0], key) };
  }
};

// path → [its text at HEAD, its text now], null where it is not there; a picture has none.
const textsOf = (root, before) => (path) => {
  const full = join(root, path);
  const now = existsSync(full) && statSync(full).isFile() ? readFileSync(full, 'utf8') : null;
  return [before.get(path) ?? null, now].map((text) => (text?.includes('\0') ? '' : text));
};
const sizeAt = (root, path) => (existsSync(join(root, path)) ? statSync(join(root, path)).size / CHARS_PER_TOKEN : 0);

// path → ~tokens of its changed and lost lines; a new or a deleted file whole.
const sizesOf = (marks, texts) => {
  const known = new Map();
  const count = (path) => {
    const [was, is] = texts(path);
    if (was === null || is === null) return (was ?? is ?? '').length;
    const { changed, removed } = marks.get(path) ?? { changed: [], removed: new Map() };
    const lines = is.split('\n');
    return sum([...[...changed].map((line) => lines[line - 1] ?? ''), ...[...removed.values()].flat()], (line) => line.length + 1);
  };
  return (path) => {
    if (!known.has(path)) known.set(path, Math.ceil(count(path) / CHARS_PER_TOKEN));
    return known.get(path);
  };
};

const modulesTable = ({ feature, moduleOf, paths, sides, shapes, texts, sizeOf, isAsked }) => {
  const nameOf = (path) => moduleOf.get(path);
  const isParsed = (path) => !!sides && sides.some((side) => side.isRead(path));
  const code = paths.filter(isParsed);
  // Another language, or no TypeScript to read with; a style, a text and a picture decide nothing.
  const unread = paths.filter((path) => !isParsed(path) && !SCHEMA_FILE.test(path) && (CODE_FILE.test(path) || sides?.some((side) => side.nodes.has(path)) || /\.(?:py|rb|go|rs|java|kt|kts|swift|cs|php|dart|ex|exs|scala|cpp|cc|c|h|hpp|m|mm|sh)$/.test(path)));
  const found = [
    ...(code.length ? findingsOf({ feature, moduleOf, paths: code, sides, texts, shapes }) : []),
    ...paths.filter((path) => SCHEMA_FILE.test(path)).flatMap((path) => schemaChanges(path, ...texts(path)).map(({ line, what }) => ({ module: nameOf(path), level: 'flow', place: line ? `${path}:${line}` : path, what }))),
    ...unread.map((path) => ({ module: nameOf(path), doubt: 'not read by the script', place: path, what: path, lines: () => fileLines(...texts(path)) })),
  ];
  return [...groupBy(paths, nameOf)]
    .map(([name, own]) => {
      const mine = found.filter(({ module }) => module === name);
      // The files of a platform pair say the same thing.
      const evidence = ORDER.flatMap((level) => [...new Map(mine.filter((each) => each.level === level).map(({ place, what }) => [what, { level, place, what }])).values()]);
      const shown = new Map();
      const shownItem = ({ place, what, lines }) => ({ place, what, ...(isAsked(name) && { lines: lines(shown) }) });
      const doubts = [...groupBy(mine.filter(({ doubt }) => doubt), ({ doubt }) => doubt)].map(([doubt, items]) => ({ doubt, items: items.map(shownItem) }));
      const level = evidence[0]?.level ?? (own.some((path) => unread.includes(path)) ? null : 'simple');
      return { name, level, tokens: sum(own, sizeOf), evidence, doubts, paths: own, isAsked: isAsked(name) };
    })
    .sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level) || b.tokens - a.tokens);
};

// What decides level flow in files no feature takes: a schema, access rules, a shared type of stored data; with the features
// that use the data.
const looseLines = (now, { free, shapes, texts, sides }) => {
  const labelOf = (path) => now.ownersOf(path).map((key) => now.labels.get(key) ?? key);
  const schemas = free.filter((path) => SCHEMA_FILE.test(path)).flatMap((path) => schemaChanges(path, ...texts(path)).map((change) => ({ path, ...change })));
  const uses = schemas.length ? allUses(now) : new Map();
  const usedBy = (names) => {
    const found = [...new Set(names)].sort();
    return found.length ? ` · used by ${shownList(found)}` : '';
  };
  return [
    ...schemas.map(({ path, line, what, data }) => `${path}${line ? `:${line}` : ''} ${what}${usedBy(data.flatMap((id) => uses.get(id) ?? []).flatMap((use) => labelOf(use.path)))}`),
    ...shapes
      .filter(({ path }) => free.includes(path))
      .map(({ name, path, line, what }) => `${path}:${line} shape of ${what}${usedBy([...(sides[1].nodes.get(path)?.dependents ?? [])].filter((user) => sides[1].takesOf(user).some((item) => item.path === path && item.name === name)).flatMap(labelOf))}`),
  ];
};

// ---- Printing ----------------------------------------------------------------------------------------

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
export const levelText = (level) => (level ? `${LEVEL_NUMBERS[level]} ${level}` : 'judge by the diff');

const ASSET = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp[34]|webm|mov|wav|pdf|lottie|riv)$/i;
// src/a/{x.ts, y.ts}, src/b/z.ts, public/{16 *.webp}
export const pathsText = (paths) =>
  [...groupBy(paths, (path) => path.split('/').slice(0, -1).join('/'))]
    .map(([dir, own]) => {
      // Pictures and other assets by their count.
      const kinds = groupBy(own.filter((path) => ASSET.test(path)), (path) => path.split('.').at(-1));
      const isCounted = (path) => (ASSET.test(path) ? kinds.get(path.split('.').at(-1)).length > SHOWN : false);
      const names = [...own.filter((path) => !isCounted(path)).map((path) => path.split('/').at(-1)), ...[...kinds].filter(([, many]) => many.length > SHOWN).map(([kind, many]) => `${many.length} *.${kind}`)];
      return `${dir ? `${dir}/` : ''}${names.length > 1 && dir ? `{${names.join(', ')}}` : names.join(', ')}`;
    })
    .join(', ');

const moduleLines = (feature, { name, level, tokens, evidence, doubts, paths }) => [
  `  ${name} · ${levelText(level)} · ${plural(paths.length, 'file')} · ~${tokensText(tokens)}`,
  ...evidence.slice(0, SHOWN).map(({ place, what }) => `    ${place} ${what}`),
  ...(evidence.length > SHOWN ? [`    +${evidence.length - SHOWN} more: levels.mjs --doubts '${feature}/${name}'`] : []),
  ...doubts.map(({ doubt, items }) => `    in doubt: ${doubt}: ${shownList(items.map(({ what }) => what), '; ')}`),
  `    paths: ${pathsText(paths)}`,
];

const outLines = ({ without, docs }) => {
  const said = [without.length && `--without ${without.length}`, docs.length && `.claude and docs ${docs.length}`].filter(Boolean);
  return said.length ? [`out of scope: ${plural(without.length + docs.length, 'path')} (${said.join(', ')})`] : [];
};

export const tableLines = ({ base, files, tokens, features, other, loose, tests, dropped, out }) => [
  `the change: ${plural(files, 'file')}, ~${tokensText(tokens)} tokens · ${plural(features.length, 'feature')} · base ${base}`,
  ...features.flatMap(({ name, kind, contract, tokens: own, whole, paths, modules }) => [
    [name, kind, `change ~${tokensText(own)} in ${plural(paths.length, 'file')}`, `whole code ~${tokensText(whole)}`, contract].join(' · '),
    ...modules.flatMap((module) => moduleLines(name, module)),
  ]),
  ...(other.size ? [`other, no feature takes them (${plural([...other.values()].flat().length, 'file')}):`, ...[...other].map(([area, paths]) => `  ${area}: ${pathsText(paths)}`)] : []),
  ...(loose.length ? ['flow by itself, no feature takes it:', ...loose.map((line) => `  ${line}`)] : []),
  ...(tests.length ? [`tests, not reviewed: ${tests.length} (${[...groupBy(tests, areaOf)].map(([area, own]) => `${area} ${own.length}`).join(', ')})`] : []),
  ...(dropped.length ? [`dropped: ${shownList(dropped)}`] : []),
  ...outLines(out),
  ...(features.some(({ modules }) => modules.some(({ doubts }) => doubts.length)) ? ['the lines a doubt stands on: levels.mjs --doubts <feature>[/<module>]…, with the same --without'] : []),
];

// The asked modules: the evidence whole, and under each doubt its lines.
export const doubtLines = ({ features }) =>
  features.flatMap(({ name: feature, modules }) =>
    modules
      .filter(({ isAsked }) => isAsked)
      .flatMap(({ name, level, evidence, doubts }) => [
        `${feature}/${name} · ${levelText(level)}${doubts.length ? '' : ' · no doubt'}`,
        ...evidence.map(({ place, what }) => `  ${place} ${what}`),
        ...doubts.flatMap(({ doubt, items }) => items.flatMap(({ place, what, lines }) => [`  ${place} in doubt: ${doubt}${what === place ? '' : `: ${what}`}`, ...lines])),
      ]),
  );

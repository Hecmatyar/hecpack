// What the change of a feature did, by module: the evidence that lifts a module to level flow or module, and what the
// script doubts, which lifts nothing. Every finding: { module, level | doubt, place, what, lines(shown): what a doubt
// stands on }. The two sides are levels-sides.mjs'; whatever only moved inside the feature is no finding.

import { EMBEDDED_FILE } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';
import { firesOf, signaturesOf } from './levels-exports.mjs';
import { changedLines, declarationLines } from './levels-lines.mjs';
import { MOVES } from './levels-sides.mjs';
import { groupBy, layerName } from './project.mjs';

export const SHOWN = 3;
export const shownList = (items, mark = ', ') => (items.length > SHOWN ? `${items.slice(0, SHOWN).join(mark)} +${items.length - SHOWN}` : items.join(mark));
const placeOf = (path, line) => (line ? `${path}:${line}` : path);
const uniq = (items) => [...new Set(items)];

// given: { feature, moduleOf: path → module, paths: its changed code, sides: [HEAD, now], texts: path → [then, now], shapes }.
export const findingsOf = (given) => {
  const { moduleOf, sides } = given;
  const nameOf = (path) => moduleOf.get(path) ?? null;
  // A place outside the feature: another feature as @name, else its layer or folder.
  const areaOf = (path, side = sides[1]) => {
    const own = nameOf(path);
    if (own) return own;
    const owners = side.ownersOf(path);
    return owners.length ? owners.map((key) => `@${side.labels.get(key) ?? key}`).join(' ') : layerName(side, path, given.feature.key);
  };
  const all = { ...given, nameOf, areaOf };
  return [...linkFindings(all), ...dataFindings(all), ...ruleFindings(all), ...shapeFindings(all), ...exportFindings(all), ...markupFindings(all)];
};

// ---- Links -------------------------------------------------------------------------------------------

// The pairs (a module → another one, or another feature) that one side has and the other does not, by the names taken. A
// name that another module now takes from the same owner, or the same module from another owner, only moved. Shared code no
// feature takes links nothing, unless its name reaches data.
const linkFindings = ({ moduleOf, sides, areaOf }) => {
  const edges = sides.map((side) => edgesOf(side, { moduleOf, areaOf }));
  return [
    ['gone', 0, 1],
    ['new', 1, 0],
  ].flatMap(([word, at, other]) =>
    [...edges[at].pairs].flatMap(([key, { taker, owner, isShared, names }]) => {
      if (edges[other].pairs.has(key)) return [];
      const hasMoved = ({ name }) => [...(edges[other].byOwner.get(`${owner}\0${name}`) ?? [])].some((each) => !edges[at].byOwner.get(`${owner}\0${name}`).has(each)) || edges[other].byTaker.has(`${taker}\0${name}`);
      const left = [...names.values()].filter((each) => !hasMoved(each)).map((each) => ({ ...each, reach: sides[at].reach(each.declared, each.whole ? '*' : each.name) }));
      const data = left.filter(({ reach }) => reach === 'data');
      const state = left.filter(({ reach }) => reach === 'state');
      const told = data.length ? data : state.length ? state : isShared ? [] : left;
      if (!told.length) return [];
      const [{ takes }] = told;
      const what = `link to ${owner} ${word} (${shownList(told.map(({ name }) => name))})`;
      const place = placeOf(takes[0].path, at && takes[0].line);
      return data.length ? { module: taker, level: 'flow', place, what } : { module: taker, doubt: state.length ? 'shared state in the names' : 'no data in the names', place, what, lines: () => takeLines(sides[at], told, at) };
    }),
  );
};

// The names a side's modules take from each other: { pairs, byOwner: an owner's name → who takes it, byTaker }.
const edgesOf = (side, { moduleOf, areaOf }) => {
  const pairs = new Map();
  const byOwner = new Map();
  const byTaker = new Set();
  for (const [path, taker] of moduleOf) {
    if (!side.isRead(path)) continue;
    for (const { name: given, path: declared, line, type, forwards } of side.takesOf(path)) {
      if (type || forwards || side.isLookFile(declared)) continue;
      const owner = areaOf(declared, side);
      if (owner === taker) continue;
      const whole = given === '*';
      const name = whole ? declared.split('/').at(-1) : given;
      const key = `${taker}\0${owner}`;
      if (!pairs.has(key)) pairs.set(key, { taker, owner, isShared: !moduleOf.has(declared) && !side.ownersOf(declared).length, names: new Map() });
      const { names } = pairs.get(key);
      if (!names.has(name)) names.set(name, { name, whole, declared, takes: [] });
      names.get(name).takes.push({ path, line });
      const own = `${owner}\0${name}`;
      byOwner.set(own, (byOwner.get(own) ?? new Set()).add(taker));
      byTaker.add(`${taker}\0${name}`);
    }
  }
  return { pairs, byOwner, byTaker };
};

// The import lines that take the names.
const takeLines = ({ source }, names, isNow) =>
  [...groupBy(names.flatMap(({ takes }) => takes), ({ path }) => path)].flatMap(([path, takes]) => {
    const lines = source(path).text.split(/\r?\n/);
    return [`    in ${path}:`, ...uniq(takes.map(({ line }) => line)).sort((a, b) => a - b).map((line) => `    ${String(line).padStart(5)} ${isNow ? '+' : '-'}  ${lines[line - 1]}`)];
  });

// ---- Data --------------------------------------------------------------------------------------------

const calledName = (text) => text.split('(')[0].slice(-40);
const subjectOf = ({ op, data, via, text }) => (via ? `call of ${via} (${data})` : `${op} ${data ?? `data the script cannot name, ${calledName(text)}`}`);

// The calls that touch data, compared over the whole feature: who does what to which data by module, and a call that moves
// data by its text too. A read that only asks in another way is a doubt.
const dataFindings = ({ paths, sides, nameOf }) => {
  const [was, is] = sides.map((side) => paths.filter(side.isRead).flatMap(side.callsOf).map((use) => ({ ...use, module: nameOf(use.path), subject: subjectOf(use) })));
  const isMove = ({ op, via }) => !!via || MOVES.has(op);
  const wordOf = (isNew, isGone) => (isNew ? (isGone ? 'changed' : 'new') : 'gone');
  const found = [];
  for (const [subject, uses] of groupBy([...is.map((use) => ({ ...use, isNow: true })), ...was.map((use) => ({ ...use, isNow: false }))], (use) => use.subject)) {
    const sidesOf = (isNow) => uses.filter((use) => use.isNow === isNow);
    const [old, now] = [sidesOf(false), sidesOf(true)];
    const modulesOf = (own) => new Set(own.map(({ module }) => module));
    // A module that starts while another stops: the data's place moved, what it does did not.
    const starts = [...modulesOf(now)].filter((module) => !modulesOf(old).has(module));
    const stops = [...modulesOf(old)].filter((module) => !modulesOf(now).has(module));
    const isMoved = starts.length && stops.length;
    const texts = [old, now].map((own) => new Set(own.map(({ text }) => text)));
    const changed = [...now.filter(({ text }) => !texts[0].has(text)), ...old.filter(({ text }) => !texts[1].has(text))];
    const told = new Set();
    const tell = (module, own, word, more) => {
      const [{ path, line, isNow }] = own;
      told.add(module);
      found.push({ module, place: placeOf(path, isNow && line), what: `${subject} ${word}`, ...more });
    };
    if (!isMoved) {
      for (const module of starts) tell(module, now.filter((use) => use.module === module), 'new', { level: 'flow' });
      for (const module of stops) tell(module, old.filter((use) => use.module === module), 'gone', { level: 'flow' });
    }
    for (const [module, own] of groupBy(changed, (use) => use.module)) {
      if (told.has(module)) continue;
      if (isMove(own[0])) tell(module, own, wordOf(own.some(({ isNow }) => isNow), own.some(({ isNow }) => !isNow)), { level: 'flow' });
      else if (own[0].op === 'reads' || own[0].op === 'listens') tell(module, own, 'changed', { doubt: 'a read changed', lines: () => own.flatMap((use) => callLines(sides[use.isNow ? 1 : 0], use)) });
    }
  }
  // A table a call defines changes with the code around it.
  const [before, after] = sides.map((side) => new Map(paths.filter(side.isRead).flatMap((path) => side.usesOf(path).filter(({ op, data }) => op === 'defines' && data?.startsWith('table:')).map((use) => [use.data, { ...use, own: declarationAt(side, use) }]))));
  for (const [data, { path, line, own }] of after) {
    const old = before.get(data)?.own;
    if (own && old && sides[0].logicAt(old.path).textOf(old.name) !== sides[1].logicAt(path).textOf(own.name)) found.push({ module: nameOf(path), level: 'flow', place: placeOf(path, line), what: `shape of ${data} changed` });
  }
  return found;
};

const declarationAt = (side, { path, line }) => side.declarationsOf(path).find(({ from, to }) => from <= line && line <= to);

const callLines = (side, { path, line, at, isNow }) => {
  const file = side.source(path);
  let node = file;
  for (let inner = file; inner; ) {
    node = inner;
    inner = ts.forEachChild(node, (child) => (child.getStart(file) <= at && at < child.getEnd() ? child : undefined));
    if (node.getStart(file) === at && ts.isCallExpression(node)) break;
  }
  const end = file.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
  return file.text.split(/\r?\n/).slice(line - 1, end).map((text, index) => `    ${String(isNow ? line + index : '').padStart(5)} ${isNow ? '+' : '-'}  ${text}`);
};

// ---- Merging, sync and access by their names ---------------------------------------------------------

const MERGE_WORD = /^(?:merge\w*|reconcile\w*|conflicts?|sync|resync|synchroni[sz]e|migrat\w+)$/;
const ACCESS_WORD = /^(?:permissions?|authori[sz]\w+|acl|rbac|abac|polic(?:y|ies))$/;
const wordsIn = (name) => name.split(/(?=[A-Z][a-z])|(?<=[a-z\d])(?=[A-Z])|[-_\d]/).filter(Boolean).map((word) => word.toLowerCase());

// How two versions of the data become one, and who may do what: known by the words of a name, compared by what it does.
const ruleFindings = ({ paths, sides, nameOf }) => {
  const holdsFunction = (node) => ts.isFunctionLike(node) || ts.isClassDeclaration(node) || !!ts.forEachChild(node, (child) => holdsFunction(child) || undefined);
  const isRule = ({ name, node, isType }) => {
    if (isType) return false;
    const words = wordsIn(name);
    if (words.some((word) => ACCESS_WORD.test(word))) return true;
    // SyncBadge is a component that shows it, SyncQueue a class that does it.
    return words.some((word) => MERGE_WORD.test(word)) && (ts.isClassDeclaration(node) || !/^[A-Z][a-z]/.test(name)) && holdsFunction(node);
  };
  const [was, is] = sides.map((side) => new Map(paths.filter(side.isRead).flatMap((path) => side.declarationsOf(path).filter(isRule).map((each) => [each.name, { ...each, logic: side.logicAt(path).textOf(each.name) }]))));
  return uniq([...is.keys(), ...was.keys()]).flatMap((name) => {
    const [old, now] = [was.get(name), is.get(name)];
    if (old && now && old.logic === now.logic) return [];
    const { path, line } = now ?? old;
    return { module: nameOf(path), level: 'flow', place: placeOf(path, now && line), what: `${name} ${now ? (old ? 'changed' : 'new') : 'gone'}` };
  });
};

// ---- The shape of stored data ------------------------------------------------------------------------

// A changed shape is a finding where it is declared and in every changed file of the feature that names it.
const shapeFindings = ({ paths, sides, nameOf, shapes }) =>
  shapes.flatMap(({ name, path: declared, line, what }) =>
    paths.flatMap((path) => {
      const module = nameOf(path);
      if (path === declared) return { module, level: 'flow', place: placeOf(path, line), what: `shape of ${what}` };
      if (module === nameOf(declared)) return [];
      const [old, now] = sides.map((side) => side.isRead(path) && side.takesOf(path).find((item) => item.path === declared && item.name === name));
      return old || now ? { module, level: 'flow', place: placeOf(path, now && now.line), what: `names ${what}` } : [];
    }),
  );

// ---- What an export takes and returns ----------------------------------------------------------------

const EXPORT_DOUBTS = { write: 'the code around a write changed', body: 'only the body changed', new: 'new export', gone: 'export gone' };
const keyOf = ({ path, name }) => `${path}#${name}`;

// The declarations of the changed files: what the export takes or returns, or when it fires, is evidence for the module; a
// changed body, a new or a gone export is a doubt when something outside the module takes it; the code around a write is one
// whoever takes it.
const exportFindings = ({ paths, sides, nameOf, areaOf }) => {
  const texts = sides.map((side) => new Set(paths.filter(side.isRead).flatMap(side.callsOf).filter(({ op, via }) => via || MOVES.has(op)).map(({ text }) => text)));
  const [was, is] = sides.map((side, at) => {
    const signature = signaturesOf(side, nameOf);
    return new Map(
      paths.filter(side.isRead).flatMap((path) =>
        side
          .declarationsOf(path)
          .filter(({ isType, name }) => !isType && name !== side.ON_LOAD)
          .map((each) => {
            const moves = side.callsOf(path).filter(({ op, via, line }) => (via || MOVES.has(op)) && each.from <= line && line <= each.to);
            return [keyOf(each), { ...each, at, moves, isTold: moves.some(({ text }) => !texts[1 - at].has(text)), logic: side.logicAt(path).textOf(each.name), signature: each.exported.length ? signature(each) : null, fires: each.exported.length ? firesOf(side, each) : [] }];
          }),
      ),
    );
  });
  // One of the same name that only the other side has elsewhere in the feature is the one that moved.
  const partOf = (own, others, mine) => others.get(keyOf(own)) ?? [...others.values()].find((each) => each.name === own.name && !mine.has(keyOf(each)));
  const takersOf = ({ path, exported, at }) => uniq(exported.flatMap((name) => sides[at].users(path, name).users.map((user) => areaOf(user.path, sides[at])))).filter((area) => area !== nameOf(path)).sort();
  const found = [];
  const byType = new Map();
  const doubt = (word, own, pair, takers, named = own.name) =>
    found.push({
      module: nameOf(own.path),
      doubt: EXPORT_DOUBTS[word],
      place: placeOf(own.path, word !== 'gone' && own.line),
      what: [named, ...(takers.length ? [shownList(takers)] : [])].join(' → '),
      lines: (shown) => [...(takers.length > SHOWN ? [`    all it goes to: ${takers.join(', ')}`] : []), ...declarationLines(sides, pair, shown)],
    });
  for (const now of is.values()) {
    const old = partOf(now, was, is);
    if (!old) {
      const takers = takersOf(now);
      if (takers.length) doubt('new', now, { is: now }, takers);
      continue;
    }
    const pair = { was: old, is: now };
    const takers = memoTakers(() => takersOf(now));
    const evidence = (what) => found.push({ module: nameOf(now.path), level: 'module', place: placeOf(now.path, now.line), what: `${what} → ${shownList(takers())}` });
    let isTold = false;
    if (now.signature && old.signature && old.signature.text !== now.signature.text && takers().length) {
      evidence(`signature of ${now.name}`);
      isTold = true;
    } else if (now.signature && old.signature) {
      const types = [...now.signature.types.values()].filter(({ name, text }) => old.signature.types.get(name)?.text !== text);
      for (const type of types.length && takers().length ? types : []) {
        const key = `${nameOf(now.path)}\0${type.name}`;
        const { names, by } = byType.get(key) ?? { names: [], by: [] };
        byType.set(key, { module: nameOf(now.path), type, names: uniq([...names, now.name]), by: uniq([...by, ...takers()]).sort() });
        isTold = true;
      }
    }
    if (old.fires.join('\n') !== now.fires.join('\n') && now.exported.length && takers().length) {
      const other = now.fires.filter((each) => !old.fires.includes(each));
      evidence(`when ${now.name} fires (${shownList(other.length ? other : [`no more ${old.fires.find((each) => !now.fires.includes(each)) ?? 'twice'}`])})`);
      isTold = true;
    }
    if (old.logic === now.logic) continue;
    if ((now.moves.length || old.moves.length) && !now.isTold && !old.isTold) doubt('write', now, pair, takers(), `${now.name} (${shownList(uniq([...now.moves, ...old.moves].map(({ via, op, data }) => via ?? `${op} ${data ?? '?'}`)))})`);
    else if (!isTold && takers().length) doubt('body', now, pair, takers());
  }
  for (const old of was.values()) {
    if (partOf(old, is, was) || old.isTold) continue;
    const takers = takersOf(old);
    if (takers.length) doubt('gone', old, { was: old }, takers);
  }
  return [...found, ...[...byType.values()].map(({ module, type, names, by }) => ({ module, level: 'module', place: placeOf(type.path, type.line), what: `${type.name} in the signature of ${shownList(names)} → ${shownList(by)}` }))];
};
const memoTakers = (make) => {
  let made;
  return () => (made ??= make());
};

// ---- Markup the parser does not read -----------------------------------------------------------------

const markupOf = (text) => (text ?? '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '').replace(/^---\r?\n[\s\S]*?\r?\n---/, '').replace(/<!--[\s\S]*?-->/g, '');
const markupFindings = ({ paths, texts, nameOf }) =>
  paths
    .filter((path) => EMBEDDED_FILE.test(path))
    .flatMap((path) => {
      const [was, is] = texts(path);
      if (markupOf(was).replace(/\s+/g, '') === markupOf(is).replace(/\s+/g, '')) return [];
      return { module: nameOf(path), doubt: 'markup the script does not read', place: path, what: path, lines: () => fileLines(was, is) };
    });

// Every changed line of a file.
export const fileLines = (was, is) => changedLines((was ?? '').split(/\r?\n/), (is ?? '').split(/\r?\n/));

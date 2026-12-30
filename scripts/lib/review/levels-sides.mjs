// The change read twice by the same readers: the project as HEAD had it, and as it is now. A side is the project
// (project.mjs) with what levels compares in it: the declarations of a file, its logic, the calls that touch data, who
// takes an export, and whether a name reaches data.

import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { factsOf } from '../arch/facts.mjs';
import { placeOf, TEST_FILE } from '../arch/graph.mjs';
import { SHARED_UI } from '../arch/rules.mjs';
import { bindingNames, CODE_FILE, lineOf, parseText } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';
import { createUsers } from './callers.mjs';
import { createDataReader } from './data.mjs';
import { logicOf, memo, ON_LOAD, printed, statementNames } from './levels-logic.mjs';
import { projectOf } from './project.mjs';

// Folders and files of the look and the texts, whoever owns them.
const LOOK_DIR = /^(?:themes?|styles?|tokens|design-?tokens|icons|assets|i18n|locales?|translations)$/i;
const LOOK_FILE = /^(?:use)?(?:themes?|styles?|tokens|colou?rs|icons?|i18n|translations?)(?:[A-Z.-]|$)/i;
const PART_TAG = /(?:Provider|Boundary|Suspense)$/;
// Data that outlives the app's memory, and the ops that move it.
export const isKept = (data) => !!data && !data.startsWith('store:');
export const MOVES = new Set(['writes', 'refreshes', 'calls']);

// ---- What HEAD had -----------------------------------------------------------------------------------

// Each path's text at HEAD, null for one HEAD does not have.
export const headTexts = (root, paths) => {
  const texts = new Map(paths.map((path) => [path, null]));
  if (!paths.length) return texts;
  let out;
  try {
    out = execFileSync('git', ['cat-file', '--batch'], { cwd: root, input: paths.map((path) => `HEAD:./${path}\n`).join(''), maxBuffer: 1 << 29, stdio: ['pipe', 'pipe', 'ignore'] });
  } catch {
    return texts;
  }
  let at = 0;
  for (const path of paths) {
    const end = out.indexOf('\n', at);
    const [, size] = / blob (\d+)$/.exec(out.toString('utf8', at, end)) ?? [];
    if (size) texts.set(path, out.toString('utf8', end + 1, end + 1 + Number(size)));
    at = size ? end + 2 + Number(size) : end + 1;
  }
  return texts;
};

const oldProject = (now, before) => {
  const { root, layout, rules } = now;
  const had = (path) => before.get(path) !== null;
  const gone = [...before.keys()].filter((path) => had(path) && !now.tree.fileSet.has(path));
  const files = [...now.tree.files.filter(had), ...gone].sort();
  const dirs = new Map([...gone.map((path) => [posix.dirname(path), { files: [], dirs: [] }]), ...now.tree.dirs]);
  const isOld = (path) => typeof before.get(path) === 'string';
  const source = memo((path) => (isOld(path) ? parseText(path, before.get(path)) : now.source(path)));
  const facts = memo((path) => (isOld(path) ? factsOf(source(path)) : now.facts(path)));
  const graphed = files.filter((path) => CODE_FILE.test(path) && !TEST_FILE.test(path));
  const nodes = new Map(graphed.map((path) => [path, { path, ...placeOf(layout, path), imports: [], external: new Set(), dependents: new Set() }]));
  return projectOf({ root, layout, tree: { files, fileSet: new Set(files), dirs }, graph: { nodes, files: graphed }, facts, source, rules });
};

// before: headTexts of every changed path. → [the side at HEAD, the side now].
export const sidesOf = (now, before) => {
  const is = sideOf(now);
  return [sideOf(oldProject(now, before), (path) => (before.has(path) ? null : is)), is];
};

// ---- One side ----------------------------------------------------------------------------------------

// The whole call a node is part of: from('cart').insert(row), the promise's own methods left out.
const wholeCall = (node) => {
  let whole = node;
  for (;;) {
    const { parent } = whole;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === whole && !/^(?:then|catch|finally)$/.test(parent.name.text)) whole = parent;
    else if (ts.isCallExpression(parent) && parent.expression === whole) whole = parent;
    else return whole;
  }
};
const rootOf = (node) => {
  let root = node;
  while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root) || ts.isNonNullExpression(root)) root = root.expression;
  return ts.isIdentifier(root) ? root.text : null;
};

// sameAs(path): the other side, for a file that did not change.
const sideOf = (project, sameAs = () => null) => {
  const { nodes, facts, source, takesOf, ownersOf } = project;
  const isRead = (path) => nodes.has(path) && CODE_FILE.test(path);
  const kept = (make, name) => memo((path) => (sameAs(path) ? sameAs(path)[name](path) : make(path)));

  // A shared style, text or part of the interface: taking it links nothing.
  const isLookFile = memo((path) => {
    const dirs = path.split('/').slice(0, -1);
    return dirs.some((dir) => LOOK_DIR.test(dir)) || LOOK_FILE.test(posix.basename(path)) || (dirs.some((dir) => SHARED_UI.has(dir)) && !ownersOf(path).length);
  });

  // The top-level declarations: [{ name, node, file, path, line, from, to, isType, exported: the names it goes out by }].
  const declarationsOf = kept((path) => {
    if (!isRead(path)) return [];
    const file = source(path);
    const { exports } = facts(path);
    return file.statements.flatMap((statement) => {
      const named = ts.isVariableStatement(statement) ? statement.declarationList.declarations.flatMap((node) => bindingNames(node.name).map((name) => [name, node])) : statementNames(statement).map((name) => [name, statement]);
      return named.map(([name, node]) => ({
        name,
        node,
        file,
        path,
        line: lineOf(file, node),
        from: lineOf(file, statement),
        to: file.getLineAndCharacterOfPosition(statement.getEnd()).line + 1,
        isType: ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node),
        exported: exports.filter((item) => !item.from && (item.local ?? item.name) === name).map((item) => item.name),
      }));
    });
  }, 'declarationsOf');

  const logicAt = kept((path) => {
    const locals = new Map(takesOf(path).filter((item) => item.local).map((item) => [item.local, item.path]));
    const own = new Set(declarationsOf(path).map(({ name }) => name));
    return logicOf(path, source(path).text, (tag) => PART_TAG.test(tag) || (locals.has(tag) ? !isLookFile(locals.get(tag)) : own.has(tag)));
  }, 'logicAt');

  const found = new Map();
  const readData = createDataReader({ ...project, onUse: ({ path, ...use }) => found.set(path, [...(found.get(path) ?? []), use]) });
  // What a file does with data itself: [{ op, data, path, line, at, text: the whole call }]; data null: its name is not read.
  const usesOf = kept((path) => {
    if (!isRead(path)) return [];
    const { uses } = readData(path);
    const file = source(path);
    const calls = (found.get(path) ?? []).map(({ node, op, data }) => ({ op, data, path, line: lineOf(file, node), at: node.getStart(file), text: printed(wholeCall(node), file) }));
    // Stores and route files are read without a call.
    const bare = uses.filter(({ op, data }) => !calls.some((call) => call.op === op && call.data === data)).map(({ op, data, line }) => ({ op, data, path, line, at: file.getPositionOfLineAndCharacter(line - 1, 0), text: '' }));
    return [...calls, ...bare].filter(({ data }) => !data?.startsWith('store:') || !isLookFile(data.slice('store:'.length).split('#')[0]));
  }, 'usesOf');

  // The declarations a name of a file stands on, itself first; every one for '*'.
  const partsOf = (path, name) => {
    const { exports } = facts(path);
    const local = exports.find((item) => item.name === name && !item.from)?.local ?? name;
    const names = new Set(name === '*' ? logicAt(path).names : logicAt(path).namesOf(local));
    return { names, words: new Set([...names].flatMap((each) => [...logicAt(path).wordsOf(each)])), declarations: declarationsOf(path).filter((item) => names.has(item.name)) };
  };
  const usesBy = (path, name) => {
    const { declarations } = partsOf(path, name);
    return usesOf(path).filter(({ line }) => declarations.some(({ from, to }) => from <= line && line <= to));
  };
  // The kept data an imported name writes by itself: saveCart of an api file.
  const writtenBy = memo((key) => {
    const [path, name] = key.split('\0');
    return isRead(path) && !isLookFile(path) ? [...new Set(usesBy(path, name).filter(({ op, data }) => MOVES.has(op) && data !== undefined && (data === null || isKept(data))).map(({ data }) => data ?? 'unnamed data'))] : [];
  });

  // usesOf, and the calls of imported names that write kept data: { via: the name called }.
  const callsOf = memo((path) => {
    if (!isRead(path)) return [];
    const file = source(path);
    const taken = new Map(takesOf(path).filter((item) => item.local && !item.type).map((item) => [item.local, item]));
    const calls = [];
    const visit = (node) => {
      const item = ts.isCallExpression(node) && taken.get(rootOf(node.expression));
      // Of save()() and save().then() the call itself.
      if (item && !ts.isCallExpression(node.expression) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
        const member = item.name === '*' && ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : item.name;
        const target = item.name === '*' ? (project.names.resolve(item.path, member) ?? item) : item;
        const data = writtenBy(`${target.path}\0${target.name}`);
        const via = ts.isPropertyAccessExpression(node.expression) ? node.expression.getText(file).replace(/\s+/g, '') : item.local;
        if (data.length) calls.push({ op: 'calls', data: data.join(', '), via, path, line: lineOf(file, node), at: node.getStart(file), text: printed(node, file) });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    const own = usesOf(path);
    return [...own, ...calls.filter((call) => !own.some((use) => use.at === call.at))];
  });

  // What a name reaches through the code below it: 'data', 'state' for a store no feature owns, or null.
  const reach = memo((key) => {
    const asked = new Set([key]);
    let state = null;
    for (const each of asked) {
      const [path, name] = each.split('\0');
      if (!isRead(path) || isLookFile(path)) continue;
      for (const { data } of usesBy(path, name)) {
        if (data === null || isKept(data) || ownersOf(data.slice('store:'.length).split('#')[0]).length) return 'data';
        state = 'state';
      }
      const { words } = partsOf(path, name);
      for (const item of takesOf(path)) if (!item.type && !item.forwards && (name === '*' || words.has(item.local))) asked.add(`${item.path}\0${item.name}`);
    }
    return state;
  });

  const isPersisted = (data) => {
    const [path, name] = (data ?? '').replace(/^store:/, '').split('#');
    return isRead(path) && facts(path).blocks.some((block) => block.name === name && block.persisted);
  };

  return { ...project, isRead, isLookFile, isPersisted, declarationsOf, logicAt, usesOf, callsOf, reach: (path, name) => reach(`${path}\0${name}`), users: createUsers(project), ON_LOAD };
};

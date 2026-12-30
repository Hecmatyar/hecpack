// Who uses an export: the files that take it, through barrels and package entries as the import graph resolves them, and the
// tests beside them. levels asks it for the modules a changed export goes to; callers.mjs prints it.

import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { platformOf } from '../arch/graph.mjs';
import { OTHER_TEST } from '../code/other.mjs';
import { CODE_FILE, lineOf, resolveFile } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';
import { SCRIPT_FILE, within } from '../layout.mjs';
import { entriesOf, findEntries, unknownName } from './excerpt.mjs';
import { isTest, skipped } from './project.mjs';

const SHOWN_LINES = 5;
// Texts an e2e flow or a snapshot is written in.
const TEST_TEXT = /\.(?:ya?ml|feature|snap)$/;

const keyOf = (path, name) => `${path}#${name}`;
const wordOf = (name) => new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`);

// A module's platform files (Row.tsx, Row.ios.tsx) are one to whoever imports it: all of them, the given one first.
export const variantsOf = ({ layout, tree }, path) => {
  const baseOf = (file) => {
    const platform = platformOf(layout, file);
    const stem = file.replace(SCRIPT_FILE, '');
    return platform ? stem.slice(0, -platform.length - 1) : stem;
  };
  if (!layout.platforms.length || !SCRIPT_FILE.test(path)) return [path];
  const dir = posix.dirname(path);
  const others = (tree.dirs.get(dir)?.files ?? []).map((name) => posix.join(dir, name)).filter((file) => file !== path && SCRIPT_FILE.test(file) && !isTest(file) && baseOf(file) === baseOf(path));
  return [path, ...others];
};

// project (project.mjs, parsed) → (path, name as the file exports it) → { path, name: the declaration's, users: [{ path,
// type, line: of its import, words: what the file calls it }], passes: [the files that only hand it on] }.
export const createUsers = (project) => {
  const { nodes, takesOf, facts, names } = project;
  const known = new Map();
  // The files that take a module whole, and those that hand names on.
  let gathered;
  const gather = () => {
    if (gathered) return gathered;
    gathered = { wholes: [], handed: new Map(), stars: [] };
    for (const path of nodes.keys()) {
      if (!CODE_FILE.test(path)) continue;
      for (const item of takesOf(path)) if (item.name === '*' && !item.forwards) gathered.wholes.push({ path, item });
      const { exports, stars } = facts(path);
      if (stars.length) gathered.stars.push(path);
      for (const { name, from } of exports) {
        const target = from && names.resolve(path, name);
        if (target && target.path !== path) gathered.handed.set(keyOf(target.path, target.name), [...(gathered.handed.get(keyOf(target.path, target.name)) ?? []), { path, name }]);
      }
    }
    return gathered;
  };
  const isIt = (target, keys) => !!target && keys.has(keyOf(target.path, target.name));

  return (path, name) => {
    const asked = keyOf(path, name);
    if (known.has(asked)) return known.get(asked);
    const declared = names.resolve(path, name) ?? { path, name };
    const files = variantsOf(project, declared.path);
    const keys = new Set(files.map((file) => keyOf(file, declared.name)));
    const { wholes, handed, stars } = gather();
    const passed = [...keys].flatMap((key) => handed.get(key) ?? []);
    const aliases = new Set([declared.name, name, ...passed.map((item) => item.name)]);
    const users = new Map();
    const add = (user, { type, line }, word) => {
      if (user === path || user === declared.path) return;
      const own = users.get(user) ?? { path: user, type: true, line, words: new Set() };
      own.type &&= type;
      own.words.add(word);
      users.set(user, own);
    };
    for (const file of files) {
      for (const user of nodes.get(file)?.dependents ?? []) {
        for (const item of takesOf(user)) if (item.path === file && item.name === declared.name && !item.forwards) add(user, item, item.local);
      }
    }
    for (const { path: user, item } of wholes) {
      // import('./Page') asks for the default export without a word of it.
      const isWritten = (alias) => (alias === 'default' ? item.lazy : wordOf(alias).test(project.source(user).text));
      for (const alias of aliases) if (isWritten(alias) && isIt(names.resolve(item.path, alias), keys)) add(user, item, alias);
    }
    const passes = new Set([...passed.map((item) => item.path), ...stars.filter((file) => [...aliases].some((alias) => isIt(names.resolve(file, alias), keys)))]);
    for (const file of files) passes.delete(file);
    const answer = { ...declared, users: [...users.values()].sort((a, b) => a.path.localeCompare(b.path)), passes: [...passes].sort() };
    known.set(asked, answer);
    return answer;
  };
};

// The lines a file writes one of the words on, its import and export lines apart.
const linesIn = ({ source }, path, words) => {
  const file = source(path);
  const found = new Set();
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier) || (ts.isExportSpecifier(node))) return;
    if (ts.isIdentifier(node) && words.has(node.text)) found.add(lineOf(file, node));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...found].sort((a, b) => a - b);
};

// The module a seed names → its path: a file, one without its extension, or a package or alias as an import writes it.
const moduleOf = ({ tree, layout, names }, path) => (tree.fileSet.has(path) ? path : (resolveFile(tree.fileSet, path, layout.platforms) ?? names?.at('package.json', path) ?? null));

// Why a name cannot be answered, with the way on; the name its file exports it by when it can.
const exportedAs = (project, path, name) => {
  if (project.names.resolve(path, name)) return { name };
  const { exports } = project.facts(path);
  const own = exports.find((item) => item.local === name);
  if (own) return { name: own.name };
  const entries = entriesOf(path, readFileSync(join(project.root, path), 'utf8')) ?? [];
  const [inner] = findEntries(entries, name);
  if (inner?.isTop) return { error: `${path} keeps ${name} to itself: it exports no such name` };
  if (inner?.owners.length) return { error: `${name} is declared inside ${inner.owners[0]} of ${path}, which no file imports by itself: ask #${inner.owners[0]}` };
  return { error: unknownName(path, name, handedOut(project, path)) };
};
// The names a module gives, `export *` followed.
const handedOut = (project, path, seen = new Set()) => {
  if (seen.has(path)) return [];
  seen.add(path);
  const { exports, stars } = project.facts(path);
  return [...exports.map((item) => item.name), ...stars.flatMap((specifier) => (project.names.at(path, specifier) ? handedOut(project, project.names.at(path, specifier), seen) : []))];
};

// seed: { path, name } → { path, name, error } or { path, name, users: [{ path, type, lines }], passes, byText, imports,
// mentions }: imports and mentions are the test files that take the name and those that only write it.
export const callersOf = (project, seed, users = project.parsed ? createUsers(project) : null) => {
  const path = moduleOf(project, seed.path);
  if (!path) return { ...seed, error: `no file ${seed.path}` };
  const read = (file) => readFileSync(join(project.root, file), 'utf8');
  const tests = project.tree.files.filter((file) => isTest(file) && !skipped(file) && (CODE_FILE.test(file) || OTHER_TEST.test(file) || TEST_TEXT.test(file)));
  // No graph for this file: whoever writes the name, in the same language.
  if (!users || !project.nodes.has(path) || !CODE_FILE.test(path)) {
    const word = wordOf(seed.name);
    const isKin = CODE_FILE.test(path) ? (file) => CODE_FILE.test(file) : (file) => posix.extname(file) === posix.extname(path);
    if (!word.test(read(path))) return { path, name: seed.name, error: `no ${seed.name} in ${path}` };
    const found = [...project.nodes.keys()].filter((file) => file !== path && isKin(file) && word.test(read(file))).sort();
    return { path, name: seed.name, byText: true, users: found.map((file) => ({ path: file, type: false, lines: read(file).split('\n').flatMap((line, at) => (word.test(line) ? [at + 1] : [])) })), passes: [], imports: [], mentions: tests.filter((file) => word.test(read(file))) };
  }
  const { name, error } = exportedAs(project, path, seed.name);
  if (error) return { path, name: seed.name, error };
  const answer = users(path, name);
  const rows = answer.users.map(({ path: file, type, line, words }) => {
    const lines = linesIn(project, file, words);
    return { path: file, type, lines: lines.length || !line ? lines : [line] };
  });
  const { imports, mentions } = testsOf(project, { ...answer, asked: seed.name }, { tests, read });
  return { path, name: seed.name, users: rows, passes: answer.passes, imports, mentions };
};

// A default export is taken under any name, so every test is read for it; any other name must be written.
const testsOf = (project, { path, name, asked }, { tests, read }) => {
  const files = new Set(variantsOf(project, path));
  const word = asked === 'default' ? (project.facts(path).exports.find((item) => item.name === 'default')?.local ?? null) : asked;
  const writes = (file) => !!word && wordOf(word).test(read(file));
  const takes = (file) =>
    CODE_FILE.test(file) &&
    project.facts(file).uses.some(({ specifier, names }) => {
      const target = project.names.at(file, specifier);
      const isIt = (own) => {
        const found = target && project.names.resolve(target, own);
        return !!found && files.has(found.path) && found.name === name;
      };
      return names ? names.some(isIt) : isIt(asked) && writes(file);
    });
  const imports = tests.filter((file) => (name === 'default' || writes(file) || wordOf(name).test(read(file))) && takes(file));
  return { imports, mentions: tests.filter((file) => !imports.includes(file) && writes(file)) };
};

const shownLines = (lines) => (lines.length ? `:${lines.slice(0, SHOWN_LINES).join(', ')}${lines.length > SHOWN_LINES ? ` +${lines.length - SHOWN_LINES}` : ''}` : '');
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// One answer as printed: who uses the name, or with tests: true the tests instead.
export const callersLines = ({ layout }, answer, { tests = false } = {}) => {
  const { path, name, users, passes, byText, imports, mentions } = answer;
  const count = imports.length + mentions.length;
  if (tests) {
    const said = byText || !imports.length ? mentions : [...imports, ...mentions.map((file) => `${file} (only writes it)`)];
    return [`${path}#${name}: ${plural(count, 'test file')}${count && (byText || !imports.length) ? ', found by the word' : ''}`, ...said.map((line) => `  ${line}`)];
  }
  const kindOf = (file) => (layout.entries.has(file) ? ' (a package entry)' : layout.routes.some((dir) => within(file, dir)) ? ' (a route)' : '');
  return [
    `${path}#${name}: ${plural(users.length, 'file')}${byText ? ', found by the word: the import graph does not read this file' : ''}`,
    ...users.map(({ path: file, type, lines }) => `  ${file}${shownLines(lines)}${type ? ' (type)' : ''}`),
    ...passes.map((file) => `  passed on by ${file}${kindOf(file)}`),
    ...(count ? [`  +${plural(count, 'test file')}: --tests lists them`] : []),
  ];
};

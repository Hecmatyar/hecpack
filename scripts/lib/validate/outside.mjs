// Whose a failure is. One that stands in a file outside the change, which another live session claims (the claims
// module) or git shows as uncommitted, is not the change's own as long as nothing ties the two: a run need not fail,
// repeat or wait for a neighbour's half-made edit. In any doubt it is the change's own.
//
// Tied: a config, a shared test file or an ambient type changed; the failure names an export or a module of the
// change, or a word that came to it or left it; its file is the platform variant or the test of a changed one, or
// imports something of it. Not seen: a changed type that reaches the file through an unchanged one, unnamed.

import { posix } from 'node:path';
import { createResolver } from '../arch/graph.mjs';
import { CODE_FILE, exportedNames, importsOf, parseText } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';
import { listClaims, meets, moduleOn } from '../claims.mjs';
import { gitChanged, manifestShared, SHARED, textAt } from '../validate.mjs';

const CONFIG =
  /(?:^|\/)(?:project\.json|nx\.json|turbo\.json|[jt]sconfig[^/]*\.json|biome\.jsonc?|\.?(?:eslint|prettier|stylelint|babel)rc[^/]*|[^/]+\.config\.[^/]+|(?:package-lock|npm-shrinkwrap)\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$|\.d\.[cm]?ts$/;
const AMBIENT = /^\s*declare (?:module|global)\b/m;
const PRIMITIVE = new Set('any bigint boolean false never null number object string symbol true undefined unknown void'.split(' '));

// ── Who holds a file ────────────────────────────────────────────────────────────────────────────────────────

// files: the change. named: the caller gave them or a folder of them, so an uncommitted file beside them is not in
// the change. → { mine: the change without what others claim, holderOf(path): { session, note }, { uncommitted: true }
// or null }
export const createHolders = ({ root, session, files, named }) => {
  const claims = session && moduleOn(root, 'claims') ? listClaims(root) : [];
  const held = (path, own) => claims.find((item) => (item.session === session) === own && meets(item, { path, glob: false, folder: false }));
  // Named files are the change, whoever claims them; git's whole list also holds the others' edits.
  const mine = named ? files : files.filter((path) => !held(path, false));
  const changed = new Set(mine);
  let uncommitted;
  const holderOf = (path) => {
    if (changed.has(path)) return null;
    const other = held(path, false);
    if (other) return { session: other.session, note: other.note };
    if (!named || held(path, true)) return null;
    uncommitted ??= new Set(gitChanged(root) ?? []);
    return uncommitted.has(path) ? { uncommitted: true } : null;
  };
  return { mine, holderOf };
};

// ── What ties a failure to the change ───────────────────────────────────────────────────────────────────────

const wordsOf = (text) => text.match(/[A-Za-z_$][\w$]+/g) ?? [];

// The items not in every version.
const movedIn = (versions) => {
  const sets = versions.map((items) => new Set(items));
  return versions.flat().filter((item) => !sets.every((set) => set.has(item)));
};

// A module of re-exports alone.
const isBarrel = (file) =>
  file.statements.some(ts.isExportDeclaration) && file.statements.every((node) => ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier));

const takenBy = (node) => {
  const list = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : ts.isExportDeclaration(node) ? node.exportClause : null;
  return (list?.elements ?? []).map((item) => (item.propertyName ?? item.name).text);
};
// A whole module taken: import * as x, export *, require, import().
const takesAll = (node) => {
  if (ts.isImportDeclaration(node)) return !!node.importClause?.namedBindings && ts.isNamespaceImport(node.importClause.namedBindings);
  return !(ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause));
};

// → tieOf(failure): why it belongs to the change, null when nothing says so.
export const createTies = ({ root, files, layout, tree }) => {
  const shared = files.find((path) => (posix.basename(path) === 'package.json' ? manifestShared(root, path) : CONFIG.test(path) || SHARED.test(path)));
  const code = files.filter((path) => CODE_FILE.test(path));
  const moduleOf = (path) => {
    const stem = path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '').replace(/\.(?:test|spec|integration)$/, '');
    return stem.replace(new RegExp(`\\.(?:${layout.platforms.join('|') || '(?!)'})$`), '').replace(/\/index$/, '');
  };
  const modules = new Set(files.map(moduleOf));
  const packages = new Set(code.map((path) => layout.projectOf(path)));
  const barrels = new Set();
  const names = new Set();
  const moved = new Set();
  let ambient;
  let prepared = false;
  const prepare = () => {
    prepared = true;
    for (const path of code) {
      const texts = [textAt(root, path), textAt(root, path, ':'), textAt(root, path, 'HEAD:')].filter((text) => text !== null);
      if (texts.some((text) => AMBIENT.test(text))) ambient ??= path;
      const parsed = texts.map((text) => parseText(path, text));
      const exported = parsed.map((file) => [...exportedNames(file).keys()]);
      const barrel = parsed.length > 0 && parsed.every(isBarrel);
      if (barrel) barrels.add(moduleOf(path));
      // A list of re-exports changes only the names that came or left.
      for (const name of barrel ? movedIn(exported) : exported.flat()) names.add(name);
      for (const word of movedIn(texts.map(wordsOf))) moved.add(word);
    }
    names.delete('default');
    for (const word of PRIMITIVE) moved.delete(word);
  };

  const resolveModule = createResolver({ layout, tree });
  // The module a specifier or a path in an error's words points to.
  const targetOf = (file, text) => {
    if (text.startsWith(`${root}/`)) return moduleOf(text.slice(root.length + 1));
    const target = resolveModule(file, text).target;
    if (target) return moduleOf(target);
    return /^\.\.?(?:\/|$)/.test(text) ? moduleOf(posix.join(posix.dirname(file), text)) : null;
  };

  const importTie = (file) => {
    const text = textAt(root, file);
    if (text === null) return 'the file is gone, so it was not compared';
    const parsed = parseText(file, text);
    // An index re-exports a whole package: only the failure's own words tie it.
    if (isBarrel(parsed)) return null;
    for (const { specifier, node } of importsOf(parsed)) {
      const module = targetOf(file, specifier);
      if (modules.has(module) && !barrels.has(module)) return `it imports your ${specifier}`;
      const name = takenBy(node).find((item) => names.has(item));
      if (name) return `it imports your ${name}`;
      const target = module && resolveModule(file, specifier).target;
      if (target && takesAll(node) && packages.has(layout.projectOf(target)) && layout.projectOf(target) !== layout.projectOf(file)) return `it takes all of ${specifier}, which you changed`;
    }
    return null;
  };

  return ({ file, message, detail, alone }) => {
    if (shared) return `${shared} changed, which every file is checked with`;
    if (alone) return null;
    if (!ts || !CODE_FILE.test(file) || files.some((path) => /\.(?:graphql|gql|proto|prisma)$/.test(path))) return 'what ties it to your change cannot be read';
    if (!prepared) prepare();
    if (ambient) return `${ambient} changed, which declares types for every file`;
    if (modules.has(moduleOf(file))) return 'a variant or the test of your file';
    const said = [message, ...detail].join('\n');
    const named = wordsOf(said).find((word) => names.has(word));
    if (named) return `it names your ${named}`;
    const quoted = [...said.matchAll(/(?<!\w)'"?([^'"\n]*)"?'|"([^"\n]*)"|`([^`\n]*)`/g)].map((match) => match.slice(1).find((text) => text !== undefined));
    const module = quoted.find((text) => text && modules.has(targetOf(file, text)));
    if (module) return `it names your module ${module}`;
    const path = code.find((own) => said.includes(own));
    if (path) return `it names your ${path}`;
    const word = quoted.find((text) => moved.has(text));
    if (word) return `you added or removed ${word}`;
    return importTie(file);
  };
};

// ── The verdict ─────────────────────────────────────────────────────────────────────────────────────────────

// → { own: the change's failures, each with why when it stands in another's file, outside: the rest with their
// holder }. A failed test is the change's own wherever it stands: what it tests is not told by its file.
export const sortFailures = ({ failures, holderOf, tieOf }) => {
  const own = [];
  const outside = [];
  for (const failure of failures) {
    const holder = failure.file ? holderOf(failure.file) : null;
    const why = holder && (failure.failedTest ? 'a test that ran and failed' : tieOf(failure));
    if (!holder) own.push(failure);
    else if (why) own.push({ ...failure, why });
    else outside.push({ ...failure, holder });
  }
  return { own, outside };
};

// What a neighbour's failure kept from being checked: a test file that did not load, and the types behind a syntax
// error, at which tsc stops.
export const uncheckedBehind = (outside) => [
  ...new Set(outside.flatMap(({ suite, code }) => (suite ? [suite] : code >= 1000 && code < 2000 ? ['the types (a syntax error stops tsc before them)'] : []))),
];

export const outsideText = (outside) => {
  const files = new Map();
  for (const failure of outside) files.set(failure.file, [...(files.get(failure.file) ?? []), failure]);
  return [...files].map(([file, found]) => {
    const count = new Set(found.map(({ at, message }) => `${at} ${message}`)).size;
    const { session, note } = found[0].holder;
    return `${file} · ${count} failure${count > 1 ? 's' : ''} · ${session ? `session ${session.slice(0, 8)} «${note}»` : 'uncommitted and not named; if it is yours, name it with --files'}`;
  });
};

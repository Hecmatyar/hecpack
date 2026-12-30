// A place of the code asked for by name, <path>#<name>[,<name>] or <doc>.md#<heading>: the entries of a file, the ones a
// name asks for, the names near an unknown one, and an entry as a block with its line numbers.
//
// An entry: { label, names, owners: the names it stands inside, from: its line with the comment above it, to, depth, isTop,
// isListed, folds: the functions in it a long block leaves out }. JavaScript and TypeScript are read by the parser; another
// language, and a script without the project's TypeScript, by its declaring words and its indents; a doc by its headings.

import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { bindingNames, CODE_FILE, hasModifier, parseText } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';
import { fileBlock, linesOf } from './blocks.mjs';
import { tokensOf, tokensText } from './tokens.mjs';

// A declaration longer than this comes with the functions inside it cut out.
const LONG = 150;
const NEAR = 0.45;
const SHOWN_NEAR = 6;

// ---- What is asked -----------------------------------------------------------------------------------

const workTree = (cwd) => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};

// The project a command works in: the one given, else the git work tree of the working directory.
export const rootOf = (cwd, given) => realpathSync(resolve(cwd, given ?? workTree(realpathSync(cwd)) ?? cwd));

// A path of the working directory as the project names it; one that is not there stays as given, a path of the project.
export const repoPath = (root, cwd, path) => {
  const full = resolve(realpathSync(cwd), path);
  const inside = relative(root, full).split('\\').join('/');
  return existsSync(full) && !inside.startsWith('..') ? inside : path.replace(/^\.\//, '');
};

// '<path>#<names>' → { path, wanted }; a seed with no name is an error.
export const seedOf = (seed, { root, cwd }) => {
  const at = seed.indexOf('#');
  const wanted = seed.slice(at + 1).trim();
  if (at < 1 || !wanted) throw new Error(`expected <path>#<name>, not ${seed}`);
  return { path: repoPath(root, cwd, seed.slice(0, at)), wanted };
};
export const namesIn = (wanted) => wanted.split(',').map((name) => name.trim()).filter(Boolean);

// ---- The entries of a file ---------------------------------------------------------------------------

// Null for a file with no names to ask for (JSON, YAML, CSS).
export const entriesOf = (path, text) => {
  if (/\.mdx?$/.test(path)) return docEntries(text);
  if (CODE_FILE.test(path) && ts) return codeEntries(path, text);
  const entries = textEntries(text);
  return entries.length || CODE_FILE.test(path) || !/\.(?:json5?|jsonc|ya?ml|toml|css|scss|less|html|xml|svg|txt)$/.test(path) ? entries : null;
};

const isStatement = (node) =>
  [ts.isFunctionDeclaration, ts.isClassDeclaration, ts.isInterfaceDeclaration, ts.isTypeAliasDeclaration, ts.isEnumDeclaration, ts.isModuleDeclaration].some((is) => is(node));

const holdsFunction = (node) => {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isAccessor(node)) return true;
  if (!ts.isVariableDeclaration(node) && !ts.isPropertyAssignment(node) && !ts.isPropertyDeclaration(node)) return false;
  let value = node.initializer;
  while (value && (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression?.(value))) value = value.expression;
  return !!value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
};

// The names a node declares: a statement's, a variable's, a method's or a property's that holds a function; `default`
// beside the name of a default export.
const declaredNames = (node) => {
  if (ts.isVariableDeclaration(node)) return ts.isVariableStatement(node.parent.parent) ? bindingNames(node.name) : [];
  if (ts.isExportAssignment(node)) return ['default'];
  if (ts.isConstructorDeclaration(node)) return ['constructor'];
  if (!isStatement(node) && !holdsFunction(node)) return [];
  const name = node.name?.text;
  return [...(name ? [name] : []), ...(isStatement(node) && hasModifier(node, ts.SyntaxKind.DefaultKeyword) ? ['default'] : [])];
};

// Where the comments right above a node start, those with no blank line between.
const commentStart = (file, node) => {
  let start = node.getStart(file);
  for (const comment of [...(ts.getLeadingCommentRanges(file.text, node.getFullStart()) ?? [])].reverse()) {
    if (/\n[ \t]*\r?\n/.test(file.text.slice(comment.end, start))) break;
    start = comment.pos;
  }
  return start;
};

const codeEntries = (path, text) => {
  const file = parseText(path, text);
  const lines = text.split('\n');
  const lineAt = (position) => file.getLineAndCharacterOfPosition(position).line + 1;
  // Whether nothing else stands on the first and the last line of a node, so both can go.
  const ownsLines = (node) => {
    const [start, end] = [node.getStart(file), node.getEnd()].map((position) => file.getLineAndCharacterOfPosition(position));
    return !lines[start.line].slice(0, start.character).trim() && /^[,;]?\s*$/.test(lines[end.line].slice(end.character));
  };
  const entries = [];
  const visit = (node, owner) => {
    const names = declaredNames(node);
    let inside = owner;
    if (names.length) {
      const whole = ts.isVariableDeclaration(node) ? node.parent.parent : node;
      const isTop = whole.parent === file;
      const isFunction = holdsFunction(node);
      inside = {
        label: names.join(', '),
        names,
        owners: owner ? [...owner.owners, ...owner.names] : [],
        from: lineAt(commentStart(file, whole)),
        to: lineAt(whole.getEnd()),
        depth: owner ? owner.depth + (owner.isListed ? 1 : 0) : 0,
        isTop,
        isListed: isTop || isFunction,
        isCut: isFunction && ownsLines(whole),
        inner: [],
        folds: [],
      };
      owner?.inner.push(inside);
      entries.push(inside);
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(file, null);
  for (const entry of entries) if (entry.to - entry.from >= LONG) entry.folds = innerFunctions(entry);
  return entries;
};
// The outermost functions of more than a line inside an entry.
const innerFunctions = ({ inner }) => inner.flatMap((entry) => (entry.isCut ? (entry.to > entry.from ? [entry] : []) : innerFunctions(entry)));

// The declaring words of the languages with no parser here, the schemas and the access rules.
const MODIFIERS = String.raw`(?:(?:export|default|declare|public|private|protected|internal|static|final|abstract|async|open|override|suspend|data|sealed|unsafe|mutating|inline|partial|virtual|readonly|pub(?:\([^)]*\))?)\s+)*`;
const DECLARED = [
  new RegExp(String.raw`^\s*${MODIFIERS}(?:func|fun|fn|def|class|struct|interface|enum|trait|impl|type|module|protocol|extension|object|record|message|model|service|rpc|input|union|function\*?|const|let|var)\s+(?:\([^)]*\)\s*)?(?:self\.)?([\p{L}_$][\w$]*[?!]?)`, 'u'),
  /^\s*match\s+(\/\S+)/,
  /^\s*(?:create|alter|drop)\s+(?:or\s+replace\s+)?(?:unique\s+)?(?:table|view|materialized\s+view|policy|function|procedure|index|trigger|type)\s+(?:if\s+(?:not\s+)?exists\s+)?["\`[]?([\w.$]+(?: [\w ]+(?="))?)/i,
  // Java, C#, Dart: a type, the name, its parameters.
  new RegExp(String.raw`^\s+${MODIFIERS}(?!(?:return|new|throw|else|await|yield|case|if|for|while|switch|catch|using)\b)[\w<>\[\],.?]+\s+(\w+)\s*\([^;]*$`),
];
const COMMENT = /^\s*(?:\/\/|#|--|\/?\*|@\w)/;
const indentOf = (line) => line.length - line.trimStart().length;

// Where a block that starts at a line (index) ends: the last deeper line, and the one that closes it at its own indent.
const blockEnd = (lines, start) => {
  const indent = indentOf(lines[start]);
  let last = start;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue;
    if (indentOf(lines[i]) > indent) {
      last = i;
      continue;
    }
    if (indentOf(lines[i]) < indent || !/^\s*(?:[)\]}{]|end\b)/.test(lines[i])) break;
    last = i;
    if (!/[({[:]\s*$/.test(lines[i])) break;
  }
  return last;
};

export const textEntries = (text) => {
  const lines = linesOf(text);
  const entries = [];
  lines.forEach((line, index) => {
    if (COMMENT.test(line)) return;
    const name = DECLARED.map((pattern) => pattern.exec(line)?.[1]).find(Boolean);
    if (!name) return;
    let from = index;
    while (from > 0 && COMMENT.test(lines[from - 1])) from -= 1;
    const around = entries.filter((entry) => entry.to > index);
    // A path is asked for by its fixed parts too: /orders/{id} is orders.
    const names = [name, ...(name.startsWith('/') ? name.split('/').filter((part) => part && !part.startsWith('{')).reverse() : [])];
    const isListed = !around.length || !/^\s*(?:const|let|var)\s/.test(line);
    entries.push({ label: name, names, owners: around.flatMap((entry) => entry.names), from: from + 1, to: blockEnd(lines, index) + 1, depth: around.length, isTop: !around.length, isListed, folds: [] });
  });
  for (const entry of entries) {
    if (entry.to - entry.from >= LONG) entry.folds = entries.filter((item) => item.depth === entry.depth + 1 && item.isListed && item.to > item.from && entry.from < item.from && item.to <= entry.to);
  }
  return entries;
};

// The sections of a doc: each heading to the next one of its level or higher.
const docEntries = (text) => {
  const lines = linesOf(text);
  const entries = [];
  let fenced = false;
  lines.forEach((line, index) => {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    const [, marks, heading] = (!fenced && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)) || [];
    if (!heading) return;
    const depth = marks.length - 1;
    for (const entry of entries) if (entry.to === null && entry.depth >= depth) entry.to = index;
    entries.push({ label: heading, names: [heading], owners: [], from: index + 1, to: null, depth, isTop: true, isListed: true, isSection: true, folds: [] });
  });
  for (const entry of entries) entry.to ??= lines.length;
  return entries;
};

// ---- Asking by name ----------------------------------------------------------------------------------

const plain = (heading) => heading.replace(/[`*]/g, '').trim().toLowerCase();

const matcherOf = (entries, wanted) => {
  if (entries[0]?.isSection) {
    const asked = plain(wanted.replace(/^#+\s*/, ''));
    const isExact = ({ label }) => plain(label) === asked;
    return entries.some(isExact) ? isExact : ({ label }) => !!asked && plain(label).startsWith(asked);
  }
  if (entries.some(({ names }) => names.includes(wanted))) return ({ names }) => names.includes(wanted);
  const chain = wanted.split('.');
  const last = chain.pop();
  return ({ names, owners }) => names.includes(last) && chain.every((owner) => owners.includes(owner));
};

// The entries of a name, the top-level ones first, without one that another of them already shows.
export const findEntries = (entries, wanted) => {
  const found = entries.filter(matcherOf(entries, wanted)).sort((a, b) => b.isTop - a.isTop || a.from - b.from);
  return found.filter((entry, index) => !found.some((other, at) => other !== entry && !other.folds.length && other.from <= entry.from && other.to >= entry.to && (other.to - other.from > entry.to - entry.from || at < index)));
};

const pairsOf = (text) => new Set(Array.from({ length: Math.max(text.length - 1, 0) }, (_, at) => text.slice(at, at + 2)));

// The names most like the wanted one: by the letter pairs they share, or one that holds the other.
export const nearNames = (names, wanted) => {
  const asked = wanted.split('.').at(-1).toLowerCase();
  const likeness = (name) => {
    const own = name.toLowerCase();
    if (asked.length > 2 && own.length > 2 && (own.includes(asked) || asked.includes(own))) return 1;
    const [a, b] = [pairsOf(own), pairsOf(asked)];
    return (2 * [...a].filter((pair) => b.has(pair)).length) / Math.max(a.size + b.size, 1);
  };
  return [...new Set(names)]
    .map((name) => ({ name, like: likeness(name) }))
    .filter(({ like }) => like >= NEAR)
    .sort((a, b) => b.like - a.like || a.name.localeCompare(b.name))
    .slice(0, SHOWN_NEAR)
    .map(({ name }) => name);
};

// What is said of a name a file does not have.
export const unknownName = (path, name, names) => {
  const near = nearNames(names, name);
  return `no ${name} in ${path}; ${near.length ? `near: ${near.join(', ')}` : `excerpt.mjs --names ${path} lists its names`}`;
};

// The names asked of one file → { blocks: [entry], unknown: [what is said of each] }. A heading may hold a comma itself.
export const excerptsOf = ({ path, text, wanted }) => {
  const entries = entriesOf(path, text);
  if (!entries) return { blocks: [], unknown: [`${path} declares no names: read it by its lines`] };
  const asked = entries[0]?.isSection && findEntries(entries, wanted).length ? [wanted] : namesIn(wanted);
  const blocks = new Map();
  const unknown = [];
  for (const name of asked) {
    const found = findEntries(entries, name);
    if (!found.length) unknown.push(unknownName(path, name, entries.filter(({ isListed }) => isListed).flatMap(({ names }) => names)));
    for (const entry of found) blocks.set(`${entry.from}-${entry.to}`, entry);
  }
  return { blocks: [...blocks.values()], unknown };
};

// ---- Printing ----------------------------------------------------------------------------------------

// One entry as a block; under a long one the functions left out of it, each with its lines and the name that prints it.
export const entryBlock = ({ path, text, entry, marks }) => {
  const { from, to, folds } = entry;
  const isCut = (line) => folds.some((fold) => fold.from <= line && line <= fold.to);
  const keep = folds.length ? new Set(Array.from({ length: to - from + 1 }, (_, at) => from + at).filter((line) => !isCut(line))) : undefined;
  const block = fileBlock({ path, text, marks, quote: true, range: [from, to], keep });
  if (!folds.length) return block;
  const isChanged = (fold) => !marks?.added && [...(marks?.changed ?? []), ...(marks?.removed.keys() ?? [])].some((line) => fold.from <= line && line <= fold.to);
  const said = folds.map((fold) => `${[...fold.owners, fold.names[0]].join('.')} ${fold.from}–${fold.to}${isChanged(fold) ? ' ⟨changed⟩' : ''}`);
  return `${block}cut: ${said.join(', ')}; excerpt.mjs '${path}#<name>' prints one\n`;
};

// The names a file can be asked for, one a line with its lines and ~tokens, what stands inside another indented under it.
export const namesLines = (path, text) => {
  const listed = entriesOf(path, text)?.filter(({ isListed }) => isListed);
  const lines = linesOf(text);
  const sizeOf = ({ from, to }) => tokensText(tokensOf(lines.slice(from - 1, to).join('\n')));
  return [
    `${path} ~${tokensText(tokensOf(text))} tokens, ${lines.length} lines`,
    ...(listed ?? []).map((entry) => `${'  '.repeat(entry.depth + 1)}${entry.label} ${entry.from}–${entry.to} ~${sizeOf(entry)}`),
    ...(listed?.length ? [] : [`  ${listed ? 'declares no name' : 'no names in a file of this kind'}: read it by its lines`]),
  ];
};

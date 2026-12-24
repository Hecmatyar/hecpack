// The code map read from the code: a folder's modules, their exports and the first sentence of each
// export's leading comment, so an existing part is found before a new one is written. Tests, stories
// and declaration files are left out; a .vue, .svelte or .astro component is listed by its file name.
// Python and Go files are listed with their public declarations and docstrings or comments, other languages by
// file name.

import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { TEST_FILE } from './arch/graph.mjs';
import { DECLARED, declarationsOf, OTHER_CODE, OTHER_TEST } from './code/other.mjs';
import { CODE_FILE, createSources, EMBEDDED_FILE, hasModifier, lineOf, resolveFile, resolveImport } from './code/source.mjs';
import { ts } from './code/typescript.mjs';
import { splitName } from './move/paths.mjs';

// Above this many modules (or entry exports) a folder prints its subfolders as one line each.
const LIMIT = 40;
const SUMMARY_LENGTH = 160;
const NAMES_SHOWN = 8;
// A tool's config says nothing about what a folder holds.
const CONFIG_FILE = /^\.|\.(?:config|preset|setup)\.\w+$|^__init__\.py$/;

// A module of the map, and one whose exports need TypeScript to read.
const isModule = (path) => CODE_FILE.test(path) || OTHER_CODE.test(path);
export const needsParser = (path) => CODE_FILE.test(path) && !EMBEDDED_FILE.test(path);

export class UnknownPathError extends Error {}

// → the lines for one repo path (a folder, a module file or a workspace package name). parse: false
// lists file names only, for a project without TypeScript.
export const mapLines = ({ root, layout, tree, path, all = false, missing = false, parse = !!ts }) => {
  const target = resolveTarget(tree, layout, path);
  const reader = createReader({ root, layout, tree, parse });
  const isFile = tree.fileSet.has(target);
  const groups = isFile ? [groupOf(tree, layout, target)] : allGroups(tree, layout, target);
  if (!groups.length) return [target + '/: no code modules (tests, stories and declaration files are left out)'];
  if (missing) return missingLines(reader, groups, all);

  const lines = [];
  if (isFile) {
    lines.push(...moduleLines(reader, groups[0], ''));
  } else {
    const full = all || groups.length <= LIMIT;
    const entry = parse ? entryOf(tree, layout, target) : null;
    lines.push(target + '/');
    if (entry) lines.push(...entryLines(reader, entry, { full, all }));
    lines.push(...(full ? folderLines(reader, tree, layout, target, '  ') : foldedLines(reader, tree, layout, target)));
    if (!full) lines.push('subfolders are cut to one line: narrow the path or pass --all');
  }
  const nameOnly = [...new Set(groups.filter(({ path }) => !CODE_FILE.test(path) && !DECLARED.test(path)).map(({ path }) => posix.extname(path)))].sort();
  if (nameOnly.length) lines.push(nameOnly.join(', ') + ' files are listed by name only');
  if (!parse && !groups.some(({ path }) => DECLARED.test(path))) return [...lines, count(groups.length, 'module')];
  const declared = groups.flatMap((group) => reader.exportsOf(group.path).items);
  const without = uncommented(declared).length;
  lines.push(
    count(groups.length, 'module') + ', ' + count(declared.length, 'export') + (without ? ', ' + without + ' without a comment (--missing lists them)' : ''),
  );
  return lines;
};

const count = (number, word) => number + ' ' + word + (number === 1 ? '' : 's');

const resolveTarget = (tree, layout, path) => {
  const clean = posix.normalize(path || '.').replace(/(.)\/$/, '$1');
  if (tree.dirs.has(clean) || (tree.fileSet.has(clean) && isModule(clean))) return clean;
  const named = layout.packages.find((item) => item.name === clean);
  if (named && tree.dirs.has(named.dir)) return named.dir;
  const file = resolveFile(tree.fileSet, clean, layout.platforms);
  if (file && CODE_FILE.test(file)) return file;
  throw new UnknownPathError('no folder, code file or package here (git-ignored files are not read): ' + path);
};

// The entry file of a package's folder (or of its src): the one its manifest or alias names, else its index.
const entryOf = (tree, layout, dir) => {
  const item = layout.packages.find((candidate) => candidate.dir === dir || posix.join(candidate.dir, 'src') === dir);
  if (!item) return null;
  const named = item.entry ?? layout.libs.get(item.dir)?.index;
  if (named && tree.fileSet.has(named)) return named;
  for (const index of ['src/index', 'index']) {
    const file = resolveFile(tree.fileSet, posix.join(item.dir, index), layout.platforms);
    if (file && CODE_FILE.test(file)) return file;
  }
  return null;
};

// A folder's own modules with their platform files: [{ path, name, platforms }], sorted by name.
const groupsIn = (tree, layout, dir) => {
  const groups = [];
  const variants = [];
  for (const name of tree.dirs.get(dir)?.files ?? []) {
    const path = posix.join(dir, name);
    if (!isModule(path) || TEST_FILE.test(path) || OTHER_TEST.test(path)) continue;
    const stem = name.slice(0, -posix.extname(name).length);
    const { base } = splitName(name, EMBEDDED_FILE.test(name), layout.platforms);
    const platform = !EMBEDDED_FILE.test(name) && base !== stem ? stem.slice(base.length + 1) : null;
    const group = { path, name, base, platforms: [], files: [path] };
    if (platform) variants.push({ ...group, platform });
    else groups.push(group);
  }
  for (const { platform, ...variant } of variants) {
    const group = groups.find((item) => item.base === variant.base);
    if (group) {
      group.platforms.push(platform);
      group.files.push(variant.path);
    } else {
      groups.push(variant);
    }
  }
  return groups.sort((a, b) => a.name.localeCompare(b.name));
};

const groupOf = (tree, layout, path) =>
  groupsIn(tree, layout, posix.dirname(path)).find((group) => group.files.includes(path)) ?? {
    path,
    name: posix.basename(path),
    platforms: [],
    files: [path],
  };

const childDirs = (tree, dir) => [...(tree.dirs.get(dir)?.dirs ?? [])].sort();

const allGroups = (tree, layout, dir) => [
  ...groupsIn(tree, layout, dir),
  ...childDirs(tree, dir).flatMap((child) => allGroups(tree, layout, posix.join(dir, child))),
];

const folderLines = (reader, tree, layout, dir, indent) => [
  ...groupsIn(tree, layout, dir).flatMap((group) => moduleLines(reader, group, indent)),
  ...childDirs(tree, dir)
    .filter((child) => allGroups(tree, layout, posix.join(dir, child)).length)
    .flatMap((child) => [indent + child + '/', ...folderLines(reader, tree, layout, posix.join(dir, child), indent + '  ')]),
];

// The folder's own modules in full, each subfolder as one line with its first value exports; src is
// opened, or a package would be one line.
const foldedLines = (reader, tree, layout, dir, indent = '  ') => [
  ...groupsIn(tree, layout, dir).flatMap((group) => moduleLines(reader, group, indent)),
  ...childDirs(tree, dir).flatMap((child) => {
    const groups = allGroups(tree, layout, posix.join(dir, child));
    if (!groups.length) return [];
    if (child === 'src') return [indent + 'src/', ...foldedLines(reader, tree, layout, posix.join(dir, child), indent + '  ')];
    const names = groups.filter((group) => !CONFIG_FILE.test(group.name)).flatMap((group) => {
      const values = reader.exportsOf(group.path).items.filter((item) => !item.type);
      return values.length ? values.map((item) => (item.name === 'default' ? group.base : item.name)) : EMBEDDED_FILE.test(group.path) || !CODE_FILE.test(group.path) ? [group.name] : [];
    });
    return [indent + child + '/ (' + groups.length + ')' + (names.length ? ': ' + firstNames(names) : '')];
  }),
];

const firstNames = (names) => names.slice(0, NAMES_SHOWN).join(', ') + (names.length > NAMES_SHOWN ? ', … +' + (names.length - NAMES_SHOWN) : '');

const label = ({ name, type, summary }) => (type ? 'type ' : '') + name + (summary ? ' — ' + summary : '');

const moduleLines = (reader, group, indent) => {
  const { header, items, links } = reader.exportsOf(group.path);
  const platforms = group.platforms.length ? ' (+ ' + [...group.platforms].sort().join(', ') + ')' : '';
  const from = [...new Set(links.map((link) => link.specifier))];
  return [
    indent + group.name + platforms + (header ? ' — ' + header : ''),
    ...items.map((item) => indent + '  ' + label(item)),
    ...(from.length ? [indent + '  re-exports ' + firstNames(from)] : []),
  ];
};

// What importers of the package get. The sentences are left to the module list when it follows in full.
const entryLines = (reader, entry, { full, all }) => {
  const items = reader.publicExports(entry);
  if (!items.length) return [];
  const title = '  entry ' + entry + ' exports';
  if (full) return [title + ': ' + items.map((item) => item.name).join(', ')];
  const shown = all ? items : items.slice(0, LIMIT);
  return [
    title + ':',
    ...shown.map((item) => '    ' + label(item)),
    ...(items.length > shown.length ? ['    … +' + (items.length - shown.length) + ' (--all)'] : []),
  ];
};

// One declaration exported under two names (its own and default) counts once.
const uncommented = (items) => {
  const seen = new Set();
  return items.filter((item) => !item.summary && !seen.has(item.node) && seen.add(item.node));
};

const missingLines = (reader, groups, all) => {
  const found = groups.map((group) => ({ path: group.path, items: uncommented(reader.exportsOf(group.path).items) })).filter(({ items }) => items.length);
  const shown = all ? found : found.slice(0, LIMIT);
  const total = found.reduce((sum, { items }) => sum + items.length, 0);
  return [
    ...shown.map(({ path, items }) => path + ': ' + items.map((item) => item.name + ' (line ' + item.line + ')').join(', ')),
    ...(found.length > shown.length ? ['… and ' + (found.length - shown.length) + ' more files (--all)'] : []),
    count(total, 'export') + ' without a comment in ' + count(found.length, 'module') + ' of ' + groups.length,
  ];
};

const NOTHING = { header: '', items: [], links: [] };

const createReader = ({ root, layout, tree, parse }) => {
  const source = parse ? createSources(root) : null;
  const cache = new Map();
  const exportsOf = (path) => {
    if (DECLARED.test(path)) {
      if (!cache.has(path)) cache.set(path, readDeclarations(root, path));
      return cache.get(path);
    }
    if (!parse || !needsParser(path)) return NOTHING;
    if (!cache.has(path)) cache.set(path, readExports(source(path)));
    return cache.get(path);
  };

  const resolve = (from, specifier) => {
    if (/^\.\.?(\/|$)/.test(specifier)) {
      const file = resolveImport(tree.fileSet, from, specifier, layout.platforms);
      return tree.fileSet.has(file) ? file : null;
    }
    const alias = layout.resolveAlias(from, specifier, (path) => !!resolveFile(tree.fileSet, path, layout.platforms));
    return alias && resolveFile(tree.fileSet, alias.target, layout.platforms);
  };

  // The module's exports with its re-exports followed to their declarations, inside the project.
  const publicExports = (path, open = new Set()) => {
    if (open.has(path)) return [];
    const inside = new Set(open).add(path);
    const { items, links } = exportsOf(path);
    const found = new Map(items.map((item) => [item.name, item]));
    const add = (item) => found.has(item.name) || found.set(item.name, item);
    for (const link of links) {
      const file = resolve(path, link.specifier);
      const theirs = file && link.imported !== NAMESPACE ? publicExports(file, inside) : [];
      if (link.name) {
        const target = theirs.find((item) => item.name === link.imported);
        // A props type the module's own list left out.
        if (!target && file && link.name.endsWith('Props')) continue;
        add({ type: link.type, summary: '', ...target, name: link.name });
      } else if (file) {
        for (const item of theirs) if (item.name !== 'default') add(item);
      } else {
        add({ name: "* from '" + link.specifier + "'", type: false, summary: '' });
      }
    }
    return [...found.values()];
  };

  return { exportsOf, publicExports };
};

// The declarations of a Python or Go file in the shape of readExports.
const readDeclarations = (root, path) => {
  const { header, items } = declarationsOf(path, readFileSync(join(root, path), 'utf8'));
  return { header: summarize(header), items: items.map((item) => ({ name: item.name, type: false, summary: summarize(item.comment), line: item.line, node: item })), links: [] };
};

const NAMESPACE = '*';

// → { header, items: [{ name, type, summary, line, node }], links: [{ name, imported, specifier, type }] }:
// what the module declares and exports, and what it passes on from other modules (a link without a name
// is an export * line). A component's props type is left out: the component's line stands for it.
const readExports = (file) => {
  const items = new Map();
  const links = [];
  const { locals, imports } = topLevelNames(file);
  const add = (name, statement, { type = false, node = statement } = {}) => {
    if (type && name.endsWith('Props')) return;
    const summary = summarize(leadingComment(file, statement));
    const known = items.get(name);
    // Overloads and a type beside a value of the same name are one export.
    if (known) {
      known.summary ||= summary;
      known.type &&= type;
    } else {
      items.set(name, { name, type, summary, line: lineOf(file, node), node });
    }
  };
  // A local name exported apart from its declaration; the statement's own comment is the fallback.
  const addLocal = (name, local, statement, type = false) => {
    const imported = imports.get(local);
    const declared = locals.get(local);
    if (imported) links.push({ name, ...imported, type: type || imported.type });
    else if (declared) {
      add(name, declared.statement, { type: type || declared.type, node: declared.node });
      const item = items.get(name);
      if (item) item.summary ||= summarize(leadingComment(file, statement));
    } else add(name, statement, { type });
  };

  for (const statement of file.statements) {
    if (ts.isExportAssignment(statement)) {
      if (ts.isIdentifier(statement.expression)) addLocal('default', statement.expression.text, statement);
      else add('default', statement);
    } else if (ts.isExportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier?.text;
      const clause = statement.exportClause;
      if (!clause) links.push({ name: null, imported: null, specifier, type: statement.isTypeOnly });
      else if (ts.isNamespaceExport(clause)) links.push({ name: clause.name.text, imported: NAMESPACE, specifier, type: statement.isTypeOnly });
      else {
        for (const element of clause.elements) {
          const type = statement.isTypeOnly || element.isTypeOnly;
          const local = (element.propertyName ?? element.name).text;
          if (specifier) links.push({ name: element.name.text, imported: local, specifier, type });
          else addLocal(element.name.text, local, statement, type);
        }
      }
    } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) add('default', statement);
      else for (const { name, node, type } of declaredNames(statement)) add(name, statement, { type, node });
    } else {
      readCommonJs(statement, add, addLocal);
    }
  }
  return { header: headerSummary(file), items: [...items.values()], links };
};

// module.exports = …, module.exports.name = … and exports.name = …
const readCommonJs = (statement, add, addLocal) => {
  if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) return;
  const { left, right, operatorToken } = statement.expression;
  if (operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(left)) return;
  const isModuleExports = (node) =>
    ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'module' && node.name.text === 'exports';
  const addValue = (name, value, node) => (ts.isIdentifier(value) ? addLocal(name, value.text, node) : add(name, node));
  if (isModuleExports(left)) {
    if (!ts.isObjectLiteralExpression(right)) return addValue('default', right, statement);
    for (const property of right.properties) {
      if (!property.name || ts.isComputedPropertyName(property.name)) continue;
      if (ts.isShorthandPropertyAssignment(property)) addLocal(property.name.text, property.name.text, property);
      else if (ts.isPropertyAssignment(property)) addValue(property.name.text, property.initializer, property);
      else add(property.name.text, property);
    }
  } else if (isModuleExports(left.expression) || (ts.isIdentifier(left.expression) && left.expression.text === 'exports')) {
    addValue(left.name.text, right, statement);
  }
};

const declaredNames = (statement) => {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((node) => bindingNames(node.name).map((name) => ({ name, node, type: false })));
  }
  const type = ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement);
  return statement.name?.text ? [{ name: statement.name.text, node: statement, type }] : [];
};

const bindingNames = (name) =>
  ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : bindingNames(element.name)));

// locals: name → its declaration; imports: name → the module it comes from.
const topLevelNames = (file) => {
  const locals = new Map();
  const imports = new Map();
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && statement.importClause) {
      const { name, namedBindings } = statement.importClause;
      const specifier = statement.moduleSpecifier.text;
      if (name) imports.set(name.text, { imported: 'default', specifier, type: false });
      if (namedBindings && ts.isNamespaceImport(namedBindings)) imports.set(namedBindings.name.text, { imported: NAMESPACE, specifier, type: false });
      else if (namedBindings) {
        for (const element of namedBindings.elements) {
          imports.set(element.name.text, { imported: (element.propertyName ?? element.name).text, specifier, type: element.isTypeOnly });
        }
      }
    } else {
      for (const { name, node, type } of declaredNames(statement)) if (!locals.has(name)) locals.set(name, { statement, node, type });
    }
  }
  return { locals, imports };
};

// Comments that speak to a tool, not to a reader.
const DIRECTIVE = /^(?:\/\/|\/\*+)\s*(?:\/\s*<|eslint|prettier-|biome-|oxlint-|tslint:|stylelint|@ts-|@jsx|@vitest-|@jest-|#(?:end)?region|#__|istanbul|c8 |v8 |webpack|@vite|@license|copyright)|@license|\bcopyright\b/i;

const commentsBefore = (file, position) =>
  (ts.getLeadingCommentRanges(file.text, position) ?? []).map(({ pos, end }) => ({ pos, end, text: file.text.slice(pos, end) }));

const blankLine = (text) => /\n[^\S\n]*\r?\n/.test(text);

// The comment block right above a node, no blank line between.
const leadingComment = (file, node) => {
  const block = [];
  let below = node.getStart(file);
  for (const comment of commentsBefore(file, node.getFullStart()).reverse()) {
    if (blankLine(file.text.slice(comment.end, below))) break;
    // A JSDoc or block comment is whole; line comments above it are another comment.
    if (block.length && (comment.text.startsWith('/*') || block[0].startsWith('/*'))) break;
    below = comment.pos;
    if (!DIRECTIVE.test(comment.text)) block.unshift(comment.text);
  }
  return block.join('\n');
};

// What the file says about itself at its top: a comment that belongs to no export.
const headerSummary = (file) => {
  const first = file.statements[0];
  const block = [];
  const comments = commentsBefore(file, 0);
  for (const [i, comment] of comments.entries()) {
    const next = comments[i + 1]?.pos ?? first?.getStart(file) ?? file.text.length;
    const ends = blankLine(file.text.slice(comment.end, next));
    if (!DIRECTIVE.test(comment.text)) block.push(comment.text);
    if (block.length && ends) return summarize(block.join('\n'));
  }
  return first && (ts.isImportDeclaration(first) || (ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression)))
    ? summarize(block.join('\n'))
    : '';
};

// The first sentence of a comment, without its markers and tags, cut at SUMMARY_LENGTH.
export const summarize = (comment) => {
  const text = comment
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^\/\*+|\*+\/$/g, '')
        .replace(/^\/\/+|^\*(?!\*)/, '')
        .trim()
        .replace(/^@(?:description|summary|deprecated)\b\s*/, (tag) => (tag.startsWith('@deprecated') ? 'Deprecated: ' : '')),
    )
    .filter(Boolean);
  const tag = text.findIndex((line) => line.startsWith('@'));
  const joined = (tag < 0 ? text : text.slice(0, tag)).join(' ');
  // A dot that closes a one-letter word or an abbreviation («e.g. the») does not end the sentence.
  const sentence = joined.match(/^.+?(?<!(?:^|[^\p{L}])(?:\p{L}|etc|vs)\.?)[.!?](?=\s|$)/u)?.[0] ?? joined;
  return sentence.length > SUMMARY_LENGTH ? sentence.slice(0, SUMMARY_LENGTH - 1) + '…' : sentence;
};

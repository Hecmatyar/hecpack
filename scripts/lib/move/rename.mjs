// Renames an exported name everywhere TypeScript sees it, the platform variants of its file included: each variant is
// renamed from its own declaration, since TypeScript follows ./Foo to one of them only. The new texts are checked in
// memory before anything is written: as many references as before in every file, and no name that stopped resolving.
// What no type reaches (strings, comments, docs, a mock factory's key) is listed; a file TypeScript does not read (a
// .vue file, a script outside every tsconfig) or a package read from its build output is a to-do.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { heldByOthers, moduleOn, describe as describeClaim } from '../claims.mjs';
import { platformOf } from '../arch/graph.mjs';
import { CODE_FILE, lineOf } from '../code/source.mjs';
import { readTree } from '../code/tree.mjs';
import { loadTypeScript, ts, TYPESCRIPT_MISSING } from '../code/typescript.mjs';
import { SCRIPT_FILE } from '../layout.mjs';
import { formatFiles } from './apply.mjs';
import { exportNodes, identifierAt, identifiersNamed, isObjectKey, isScopeName, keptAround, reexportedFrom, symbolOf, targetOf } from './identifiers.mjs';
import { TEXT_FILE } from './mentions.mjs';
import { capped, nextStep } from './move.mjs';
import { Refusal } from './paths.mjs';
import { createServices } from './services.mjs';

const MENTIONS = 30;

// file: the project path of the file that declares the export. → { exitCode: 0 clean | 1 to-dos left or the check
// failed | 2 refused, lines }.
export const rename = (options) => {
  if (!loadTypeScript(options.root)) return { exitCode: 2, lines: [`rename: refused: ${TYPESCRIPT_MISSING}`] };
  try {
    return renameOrRefuse(options);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { exitCode: 2, lines: [`rename: refused: ${error.message}`] };
  }
};

const renameOrRefuse = ({ root, layout, file, from, to, dryRun = false, format = true, validation = [] }) => {
  checkNames(from, to);
  const tree = readTree(root);
  const code = createServices({ root, layout, tree });
  const word = wordRegExp(from);
  const group = groupOf(tree, layout, file).map((path) => join(root, path));
  const projects = code.projects.filter(({ files }) => group.some((path) => files.has(path)) || [...files].some((path) => word.test(code.textOf(path) ?? '')));
  const declarations = findDeclarations(code, projects, group, from);
  const before = findLocations(code, projects, declarations, from);
  const touched = [...new Set([...before.values()].map((item) => item.file))].sort();
  checkConflicts(code, projects, touched, declarations, from, to);
  const names = [from, to];
  const usedBefore = readUses(code, projects, names);

  const texts = editedTexts(code, before, to);
  code.setTexts(texts);
  const moved = declarations.map((item) => ({ ...item, start: shifted(before, item.file, item.start, to) }));
  const after = findLocations(code, projects, moved, to);
  const usedAfter = readUses(code, projects, names);
  const problems = [...mismatches(code, before, after), ...lost(code, usedBefore, usedAfter)];

  const paths = touched.map(code.repoPath);
  const { mentions, todos } = leftSpelled({ code, tree, uses: usedAfter, from, kept: keptKeys(before, to) });
  const counts = countByFile(before);
  const lines = [
    `rename ${from} → ${to}`,
    ...declarations.map((item) => `declared ${code.repoPath(item.file)}:${item.line}`),
    ...touched.map((path) => `edit ${code.repoPath(path)} (${counts.get(path)})`),
    `${before.size} references in ${touched.length} files`,
    ...capped(mentions.map((mention) => `mention ${mention}`), MENTIONS, 'mentions'),
  ];
  if (problems.length) return { exitCode: 1, lines: [...lines, ...problems, 'the check failed: nothing written'] };
  const listed = todos.map((todo) => `todo: ${todo}`);
  if (dryRun) return { exitCode: todos.length ? 1 : 0, lines: [...lines, ...listed, 'dry run: nothing written'] };

  const held = moduleOn(root, 'claims') ? heldByOthers(root, process.env.CLAUDE_CODE_SESSION_ID, paths.map((path) => ({ path, glob: false, folder: false }))) : [];
  if (held.length) throw new Refusal(`another session claims ${held.map((item) => describeClaim(item)).join('; ')}`);
  for (const [path, text] of texts) writeFileSync(path, text);
  if (format) {
    const formatted = formatFiles(root, paths);
    listed.push(...formatted.todos.map((todo) => `todo: ${todo}`));
    if (formatted.ran.length) lines.push(`formatted with ${formatted.ran.join(', ')}`);
  }
  // The file's own name is a move's to change.
  const name = posix.basename(file);
  if (new RegExp(`^${escape(from)}\\.`).test(name)) lines.push(`next: move ${file} ${posix.join(posix.dirname(file), to + name.slice(from.length))}`);
  return { exitCode: listed.length ? 1 : 0, lines: [...lines, ...listed, nextStep(layout, [], paths, validation)] };
};

// ── What is renamed ─────────────────────────────────────────────────────────────────────────────────────────

const escape = (text) => text.replaceAll('$', '\\$');
const wordRegExp = (name) => new RegExp(`(?<![\\w$])${escape(name)}(?![\\w$])`);
// Not in a path: ./price is a file, which a move renames.
const mentionRegExp = (name) => new RegExp(`(?<!/)${wordRegExp(name).source}`, 'g');

const checkNames = (from, to) => {
  for (const name of [from, to]) if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new Refusal(`${name} is not an identifier`);
  if (from === to) throw new Refusal(`${from} → ${to} renames nothing`);
  const token = ts.stringToToken(to);
  if (token >= ts.SyntaxKind.FirstReservedWord && token <= ts.SyntaxKind.LastFutureReservedWord) throw new Refusal(`${to} is a reserved word`);
};

// The named file first, then the other platform variants beside it.
const groupOf = (tree, layout, file) => {
  if (!tree.fileSet.has(file) || !SCRIPT_FILE.test(file) || file.endsWith('.d.ts')) throw new Refusal(`${file} is no script of the project`);
  const baseOf = (path) => {
    const stem = path.replace(SCRIPT_FILE, '');
    const platform = platformOf(layout, path);
    return platform ? stem.slice(0, -platform.length - 1) : stem;
  };
  const dir = posix.dirname(file);
  const others = tree.files.filter((path) => path !== file && posix.dirname(path) === dir && SCRIPT_FILE.test(path) && !path.endsWith('.d.ts') && baseOf(path) === baseOf(file));
  return [file, ...others.sort()];
};

// → [{ file, start, line }]: the nodes that export the name from the group's files.
const findDeclarations = (code, projects, group, name) =>
  group.flatMap((path, i) => {
    const project = projects.find(({ files }) => files.has(path));
    const shown = code.repoPath(path);
    if (!project) {
      if (i) return [];
      throw new Refusal(`no tsconfig lists ${shown}`);
    }
    const program = code.program(project);
    const file = program.getSourceFile(path);
    const { nodes, byDefault } = exportNodes(file, name);
    if (nodes.length) return nodes.map((node) => ({ file: path, start: node.getStart(file), line: lineOf(file, node) }));
    const other = reexportedFrom(program.getTypeChecker(), file, name);
    // A variant that takes it from another variant follows; left alone with another module's, the pair would part.
    if (other && !(i && group.includes(other.path))) throw new Refusal(`${shown} re-exports ${name} from '${other.specifier}'; ${i ? 'rename it there first, this one follows' : 'give the file that declares it'}`);
    if (i) return [];
    throw new Refusal(byDefault ? `${shown} exports ${name} as its default, which has no name to rename` : `${shown} exports no ${name}`);
  });

// Every place the name stands for one of the declarations, in every project that reaches one. → Map 'file:start' →
// { file, start, length, prefix, suffix }
const findLocations = (code, projects, declarations, name) => {
  const found = new Map();
  // Before TypeScript 5.1 the last argument was the flag itself.
  const [major, minor] = ts.versionMajorMinor.split('.').map(Number);
  const preferences = major > 5 || (major === 5 && minor >= 1) ? { providePrefixAndSuffixTextForRename: false } : false;
  for (const project of projects) {
    const service = code.service(project);
    const program = service.getProgram();
    const checker = program.getTypeChecker();
    const held = declarations.filter((item) => program.getSourceFile(item.file));
    const renamed = new Set(held.map((item) => symbolOf(checker, identifierAt(program.getSourceFile(item.file), item.start))).filter(Boolean));
    for (const { file, start, line } of held) {
      const info = service.getRenameInfo(file, start, {});
      if (!info.canRename) throw new Refusal(`${code.repoPath(file)}:${line}: ${info.localizedErrorMessage}`);
      for (const { fileName, textSpan } of service.findRenameLocations(file, start, false, false, preferences) ?? []) {
        const path = code.repoPath(fileName);
        if (path.startsWith('../') || path.includes('node_modules/')) throw new Refusal(`a reference lies outside the project's code: ${path}`);
        const said = code.textOf(fileName).slice(textSpan.start, textSpan.start + textSpan.length);
        if (said !== name) throw new Refusal(`${path}: '${said}' stands where ${name} was expected`);
        const [prefix, suffix] = keptAround(checker, identifierAt(program.getSourceFile(fileName), textSpan.start), renamed);
        found.set(`${fileName}:${textSpan.start}`, { file: fileName, ...textSpan, prefix, suffix });
      }
    }
  }
  return found;
};

// The new name must be free in every file it comes to and in every module that hands the renamed one on.
const checkConflicts = (code, projects, touched, declarations, from, to) => {
  const found = new Set();
  for (const path of touched) {
    const project = projects.find(({ files }) => files.has(path)) ?? projects.find((item) => code.program(item).getSourceFile(path));
    const file = code.program(project).getSourceFile(path);
    for (const node of identifiersNamed(file, to).filter(isScopeName)) found.add(`${code.repoPath(path)}:${lineOf(file, node)} already has ${to}`);
  }
  for (const project of projects) {
    const program = code.program(project);
    const checker = program.getTypeChecker();
    const renamed = new Set(declarations.flatMap(({ file, start }) => symbolOf(checker, program.getSourceFile(file) && identifierAt(program.getSourceFile(file), start)) ?? []));
    for (const file of program.getSourceFiles()) {
      const path = code.repoPath(file.fileName);
      if (path.startsWith('../') || path.includes('node_modules/') || !(file.text.includes(from) || /export\s*\*/.test(file.text))) continue;
      const module = checker.getSymbolAtLocation(file);
      const exported = module ? checker.getExportsOfModule(module) : [];
      if (exported.some((symbol) => symbol.name === to) && exported.some((symbol) => symbol.name === from && renamed.has(targetOf(checker, symbol)))) found.add(`${path} already exports ${to}`);
    }
  }
  if (found.size) throw new Refusal([...found].join('; '));
};

// ── The new texts ───────────────────────────────────────────────────────────────────────────────────────────

const replacement = ({ prefix, suffix }, to) => prefix + to + suffix;

const editedTexts = (code, locations, to) => {
  const texts = new Map();
  for (const item of [...locations.values()].sort((a, b) => b.start - a.start)) {
    const text = texts.get(item.file) ?? code.textOf(item.file);
    texts.set(item.file, text.slice(0, item.start) + replacement(item, to) + text.slice(item.start + item.length));
  }
  return texts;
};

// Where a position lies once the renames before it in its file are made.
const shifted = (locations, file, position, to) =>
  [...locations.values()].filter((item) => item.file === file && item.start < position).reduce((at, item) => at + replacement(item, to).length - item.length, position);

// The keys kept before a shorthand's new value ({ old: new }) spell the old name on purpose.
const keptKeys = (locations, to) => new Set([...locations.values()].filter((item) => item.prefix).map(({ file, start }) => `${file}:${shifted(locations, file, start, to)}`));

// ── The check ───────────────────────────────────────────────────────────────────────────────────────────────

const countByFile = (locations) => {
  const counts = new Map();
  for (const { file } of locations.values()) counts.set(file, (counts.get(file) ?? 0) + 1);
  return counts;
};

const mismatches = (code, before, after) => {
  const [old, now] = [countByFile(before), countByFile(after)];
  return [...new Set([...old.keys(), ...now.keys()])].filter((file) => old.get(file) !== now.get(file)).map((file) => `mismatch: ${code.repoPath(file)} has ${now.get(file) ?? 0} references of ${old.get(file) ?? 0}`);
};

// The identifiers spelled so in each project's files, with what they stand for. → Map 'config file' → { path, file,
// ids: [{ name, start, symbol }] }
const readUses = (code, projects, names) => {
  const words = names.map((name) => wordRegExp(name));
  const found = new Map();
  for (const project of projects) {
    const program = code.program(project);
    const checker = program.getTypeChecker();
    for (const path of project.files) {
      const text = code.textOf(path) ?? '';
      const file = words.some((word) => word.test(text)) && program.getSourceFile(path);
      if (!file) continue;
      const ids = names.flatMap((name) => identifiersNamed(file, name).map((node) => ({ name, start: node.getStart(file), symbol: symbolOf(checker, node) })));
      found.set(`${project.config} ${path}`, { path, file, ids });
    }
  }
  return found;
};

// Names that resolved before and resolve to nothing now.
const lost = (code, before, after) =>
  [...after].flatMap(([key, { path, file, ids }]) =>
    [...new Set(ids.map((id) => id.name))].flatMap((name) => {
      const unresolved = (list) => list.filter((id) => id.name === name && !id.symbol);
      const now = unresolved(ids);
      if (now.length <= unresolved(before.get(key)?.ids ?? []).length) return [];
      return now.map(({ start }) => `leftover: ${code.repoPath(path)}:${file.getLineAndCharacterOfPosition(start).line + 1} ${name} resolves to nothing`);
    }),
  );

// ── What is left spelled the old way ────────────────────────────────────────────────────────────────────────

// → { mentions: 'path:line' of words no type ties to the export, todos }. A name that stands for something else (a
// method, another module's export) is neither.
const leftSpelled = ({ code, tree, uses, from, kept }) => {
  const read = new Set(code.projects.flatMap(({ files }) => [...files].map(code.repoPath)));
  const others = new Map();
  const built = new Set();
  for (const { path, file, ids } of uses.values()) {
    const starts = others.get(path) ?? new Set();
    others.set(path, starts);
    for (const { name, start, symbol } of ids) {
      if (name !== from || !symbol) continue;
      const isKept = symbol.declarations.some((node) => kept.has(`${node.getSourceFile().fileName}:${node.name?.getStart()}`));
      if (!isObjectKey(symbol) || isKept) starts.add(start);
      const output = symbol.declarations.map((node) => code.repoPath(node.getSourceFile().fileName)).find((other) => other.endsWith('.d.ts') && !other.startsWith('../') && !other.includes('node_modules/') && !tree.fileSet.has(other));
      if (output) built.add(`${code.repoPath(path)}:${file.getLineAndCharacterOfPosition(start).line + 1} takes ${from} from the build output ${output}`);
    }
  }
  const mentions = [];
  const todos = [...built];
  for (const path of tree.files.filter((item) => TEXT_FILE.test(item))) {
    const full = join(code.root, path);
    const text = code.textOf(full) ?? readFileSync(full, 'utf8');
    const lines = new Set([...text.matchAll(mentionRegExp(from))].filter((match) => !others.get(full)?.has(match.index)).map((match) => text.slice(0, match.index).split('\n').length));
    if (!lines.size) continue;
    if (CODE_FILE.test(path) && !read.has(path)) todos.push(`${path}:${[...lines].join(', ')} ${from}, in a file no tsconfig lists: rename it by hand if it is this one`);
    else mentions.push(...[...lines].map((line) => `${path}:${line}`));
  }
  return { mentions, todos };
};

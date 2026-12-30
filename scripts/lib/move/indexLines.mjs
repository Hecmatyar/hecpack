// Entry file lines in a move between packages: a moved module's export line leaves the old package's
// entry for the new one's, a moved module that importers left behind now take through the new package's
// alias gets a line there that exports by name what they take (`export *` would make the module's other
// names public), and the new lines go to the end of the file.
// context: see resolveCrossings in crossProject.mjs.

import { removal } from './declarations.mjs';
import { runtimeNames } from './libExports.mjs';
import { relativeSpecifier } from './plan.mjs';
import { resolveImport } from '../code/source.mjs';
import { SCRIPT_FILE } from '../layout.mjs';

// The old package's export line of a moved module leaves its entry; the new package's entry gets it
// with the new path, and its names are kept for the importers of the old alias.
export const moveIndexLine = (context, link) => {
  const { entry } = link;
  const { layout } = context;
  const file = context.source(link.path);
  context.edits.push(removal(link.path, file, entry.node));

  const oldAlias = layout.libs.get(layout.projectOf(link.path)).alias;
  const line = context.libExports(layout.projectOf(link.path)).find(({ node }) => node === entry.node);
  const moved = context.movedNames.get(oldAlias) ?? new Map();
  for (const [name, original] of line.names) moved.set(name, { target: link.newTarget, original });
  context.movedNames.set(oldAlias, moved);

  const project = layout.projectOf(link.newTarget);
  const lib = layout.libs.get(project);
  if (!lib) {
    context.todos.push(`${link.newTarget}: ${oldAlias} exported it, and ${project} has no entry file with an alias`);
    return;
  }
  const specifier = relativeSpecifier(lib.index, link.newTarget, entry.specifier);
  addIndexLine(context, lib, {
    file: line.file,
    names: entry.node.exportClause ? line.names : null,
    text: withSpecifier(file, entry, specifier),
  });
};

// Whether the importer can take these names from the package's alias. A module that stayed in its package (moved
// inside it or not) needs a line of the entry as it is; for one that moved into the package the names its moved
// line does not cover join a line by name.
export const exportsModule = (context, lib, link, names) => {
  const { layout } = context;
  const file = resolveImport(context.tree.fileSet, link.path, link.entry.specifier, layout.platforms);
  if (layout.projectOf(link.newTarget) === layout.projectOf(link.target)) {
    return context.libExports(layout.projectOf(link.target)).some((line) => line.file === file && covers(line, names));
  }
  const lines = (context.added.get(lib.index) ?? []).filter((line) => line.file === file);
  const missing = names.filter((name) => !lines.some((line) => !line.byName && covers(line, [name])));
  if (!missing.length) return true;
  // A default export has no name to go through an entry by.
  if (missing.includes('default')) return false;
  let named = lines.find((line) => line.byName);
  if (!named) {
    named = { file, names: new Set(), specifier: relativeSpecifier(lib.index, link.newTarget, link.entry.specifier), byName: true };
    addIndexLine(context, lib, named);
  }
  for (const name of missing) named.names.add(name);
  return true;
};

// New export lines go to the end of each entry file; the project's linter sorts them in.
export const indexAdditions = (context) =>
  [...context.added].flatMap(([index, lines]) => {
    if (!context.tree.fileSet.has(index)) {
      context.todos.push(`${index}: missing; add ${lines.map((line) => lineText(context, line)).join(' ')}`);
      return [];
    }
    const file = context.source(index);
    const { text } = file;
    const gap = text && !text.endsWith('\n') ? '\n' : '';
    const lineCount = file.getLineStarts().length;
    return lines.map((line, i) => {
      const after = lineText(context, line);
      return { path: index, start: text.length, end: text.length, text: `${i ? '' : gap}${after}\n`, line: lineCount + i + (gap ? 1 : 0), before: null, after };
    });
  });

// A line's names cover these when it exports each under its own name (`export *`: every name but default).
const covers = (line, names) => names.every((name) => (line.names ? line.names.get(name) === name : name !== 'default'));

// `export { A, type IB } from './x';`: isolatedModules wants a type marked.
const lineText = (context, { text, byName, file, names, specifier }) => {
  if (!byName) return text;
  const runtime = runtimeNames(context.tree, context.source, context.layout, file);
  const isRuntime = (name) => !SCRIPT_FILE.test(file) || runtime.has(name);
  if (![...names].some(isRuntime)) return `export type { ${[...names].join(', ')} } from '${specifier}';`;
  return `export { ${[...names].map((name) => (isRuntime(name) ? name : `type ${name}`)).join(', ')} } from '${specifier}';`;
};

const addIndexLine = (context, lib, line) => context.added.set(lib.index, [...(context.added.get(lib.index) ?? []), line]);

// The statement's text with another specifier between its quotes.
const withSpecifier = (file, entry, specifier) =>
  file.text.slice(entry.node.getStart(file), entry.start + 1) + specifier + file.text.slice(entry.end - 1, entry.node.end);

// What the architecture check reads of one file, as plain data a run can keep: its imports, what it takes
// from them and exports, its hooks, thin wrappers and stores, its comments, and the shape of a test file.
// Nothing here knows about other files: names.mjs and signals.mjs put the files together.

import { EMBEDDED_FILE, exportedNames, hasModifier, importsOf, isTypeOnlyDeclaration, lineOf } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';
import { literalsOf } from './literals.mjs';

const HOOK = /^use[A-Z0-9]/;
const COMPONENT = /^[A-Z]/;
// Libraries whose calls make a store that lives outside the component.
const STORE_LIBRARY = /^(?:zustand|jotai|valtio|pinia|nanostores|@xstate\/store)(?:\/|$)/;

export const factsOf = (file) => {
  const imports = importsOf(file);
  const bindings = bindingsOf(file);
  const exports = EMBEDDED_FILE.test(file.fileName) ? [] : exportsOf(file, bindings);
  return {
    lines: file.text.split('\n').length - (file.text.endsWith('\n') ? 1 : 0),
    importLines: file.statements.filter(ts.isImportDeclaration).reduce((sum, node) => sum + lineAt(file, node.end) - lineOf(file, node) + 1, 0),
    imports: imports.map(({ specifier, line, typeOnly }) => ({ specifier, line, typeOnly })),
    uses: usesOf(file, imports),
    bindings,
    exports,
    stars: file.statements.filter((node) => ts.isExportDeclaration(node) && !node.exportClause && node.moduleSpecifier).map((node) => node.moduleSpecifier.text),
    blocks: blocksOf(file, exports, bindings),
    markup: markupOf(file, exports),
    comments: commentsOf(file),
    mocks: imports.filter(({ node }) => ts.isCallExpression(node) && MOCK_CALL.test(node.expression.getText(file))).map(({ specifier, line }) => ({ specifier, line })),
    setup: setupOf(file),
    literals: literalsOf(file),
  };
};

const lineAt = (file, pos) => file.getLineAndCharacterOfPosition(pos).line + 1;

// ── Names ───────────────────────────────────────────────────────────────────────────────────────────────────

// Local name → [specifier, imported name]; '*' for a whole module.
const bindingsOf = (file) => {
  const found = Object.create(null);
  for (const node of file.statements) {
    if (!ts.isImportDeclaration(node) || !node.importClause) continue;
    const { name, namedBindings } = node.importClause;
    const specifier = node.moduleSpecifier.text;
    if (name) found[name.text] = [specifier, 'default'];
    if (namedBindings && ts.isNamespaceImport(namedBindings)) found[namedBindings.name.text] = [specifier, '*'];
    else for (const item of namedBindings?.elements ?? []) found[item.name.text] = [specifier, (item.propertyName ?? item.name).text];
  }
  return found;
};

// [{ specifier, names, typeOnly }]: the names a file takes from a module, null for the whole of it. A re-export
// takes nothing by itself, and a mock replaces what the code imports anyway.
const usesOf = (file, imports) => {
  const uses = imports.flatMap(({ specifier, node, typeOnly }) => {
    if (ts.isExportDeclaration(node)) return [];
    if (ts.isCallExpression(node) && /\.(?:mock|doMock|unmock)$/.test(node.expression.getText(file))) return [];
    if (!ts.isImportDeclaration(node)) return [{ specifier, names: null, typeOnly }];
    const named = node.importClause?.namedBindings;
    if (named && ts.isNamespaceImport(named)) return [{ specifier, names: null, typeOnly }];
    const names = (named?.elements ?? []).map((item) => (item.propertyName ?? item.name).text);
    if (node.importClause?.name) names.push('default');
    return names.length ? [{ specifier, names, typeOnly }] : [];
  });
  for (const node of file.statements) {
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
      uses.push({ specifier: node.moduleReference.expression.text, names: null, typeOnly: false });
    }
  }
  return uses;
};

// [{ name, line, type, local } or { …, from, imported }]: local is the name inside the file, from the module a
// re-export takes it from. export * lines are in stars.
const exportsOf = (file, bindings) => {
  const types = new Set(file.statements.filter((node) => ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)).map((node) => node.name.text));
  const typeBindings = new Set(file.statements.filter((node) => ts.isImportDeclaration(node) && isTypeOnlyDeclaration(node)).flatMap(importedLocals));
  // A const and a type under one name (a schema and its inferred type) is a value.
  const values = new Set(
    file.statements.flatMap((node) => {
      if (ts.isVariableStatement(node)) return node.declarationList.declarations.map((item) => item.name.text);
      return ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node) ? [node.name?.text] : [];
    }),
  );
  const isType = (name) => !values.has(name) && (types.has(name) || typeBindings.has(name));
  const special = new Map();
  for (const node of file.statements) {
    if (ts.isExportAssignment(node)) {
      special.set(node.isExportEquals ? 'export =' : 'default', { local: ts.isIdentifier(node.expression) ? node.expression.text : null });
    } else if (hasModifier(node, ts.SyntaxKind.DefaultKeyword)) {
      special.set('default', { local: node.name?.text ?? null });
    } else if (ts.isExportDeclaration(node) && node.exportClause) {
      const from = node.moduleSpecifier?.text;
      if (ts.isNamespaceExport(node.exportClause)) {
        special.set(node.exportClause.name.text, { from, imported: '*' });
        continue;
      }
      for (const item of node.exportClause.elements) {
        const inner = (item.propertyName ?? item.name).text;
        const type = node.isTypeOnly || item.isTypeOnly;
        const source = from ? [from, inner] : bindings[inner];
        special.set(item.name.text, { type, ...(source ? { from: source[0], imported: source[1] } : { local: inner }) });
      }
    }
  }
  return [...exportedNames(file)].map(([name, line]) => {
    const found = special.get(name) ?? { local: name };
    return { name, line, ...found, type: !!found.type || (!!found.local && isType(found.local)) };
  });
};

const importedLocals = ({ importClause }) =>
  [importClause?.name, importClause?.namedBindings?.name, ...(importClause?.namedBindings?.elements ?? []).map((item) => item.name)].filter(Boolean).map((name) => name.text);

// ── Hooks, wrappers, stores ─────────────────────────────────────────────────────────────────────────────────

// [{ name, line, kind, calls, exported, usedInFile, ownContext, persisted }] for the top-level hooks, thin
// wrappers and stores.
const blocksOf = (file, exports, bindings) => {
  const exported = new Set(exports.map((item) => item.local).filter(Boolean));
  const block = (name, node, kind, more) => ({
    name,
    line: lineOf(file, node),
    kind,
    calls: [],
    exported: exported.has(name),
    usedInFile: exported.has(name) && usedInFile(file, name),
    ...more,
  });
  const functions = topLevelFunctions(file).flatMap(({ name, node, fn }) => {
    if (HOOK.test(name)) return [block(name, node, 'hook', { calls: hookCalls(fn), ownContext: readsOwnContext(file, fn) })];
    return COMPONENT.test(name) && isThinWrapper(fn) ? [block(name, node, 'wrapper')] : [];
  });
  const stores = declarationsOf(file).flatMap((node) => {
    let value = node.initializer;
    while (value && ts.isCallExpression(value)) value = value.expression;
    const from = value && value !== node.initializer && ts.isIdentifier(value) && bindings[value.text]?.[0];
    if (!from || !STORE_LIBRARY.test(from) || !ts.isIdentifier(node.name)) return [];
    return [block(node.name.text, node, 'store', { persisted: /\bpersist|[sS]torage\b/.test(node.initializer.getText(file)) })];
  });
  return [...functions, ...stores];
};

const declarationsOf = (file) => file.statements.filter(ts.isVariableStatement).flatMap((node) => [...node.declarationList.declarations]);

const isFunction = (node) => !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

// → [{ name, node, fn }]: function declarations, and constants holding a function.
const topLevelFunctions = (file) => [
  ...file.statements.filter((node) => ts.isFunctionDeclaration(node) && node.name && node.body).map((node) => ({ name: node.name.text, node, fn: node })),
  ...declarationsOf(file)
    .filter((node) => ts.isIdentifier(node.name) && isFunction(node.initializer))
    .map((node) => ({ name: node.name.text, node, fn: node.initializer })),
];

const hookCalls = (fn) => {
  const found = new Set();
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOK.test(node.expression.text)) found.add(node.expression.text);
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return [...found];
};

// What a function gives back when that is all it does: the arrow's expression or the only return.
const onlyResult = (fn) => {
  let result = fn.body;
  if (ts.isBlock(result)) result = result.statements.length === 1 && ts.isReturnStatement(result.statements[0]) ? result.statements[0].expression : undefined;
  while (result && ts.isParenthesizedExpression(result)) result = result.expression;
  return result;
};

const isJsx = (node) => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);

// A component that is one other component with its own props or children handed through.
const isThinWrapper = (fn) => {
  const result = onlyResult(fn);
  if (!result || (!ts.isJsxElement(result) && !ts.isJsxSelfClosingElement(result))) return false;
  const opening = ts.isJsxElement(result) ? result.openingElement : result;
  if (!COMPONENT.test(opening.tagName.getText())) return false;
  let nested = false;
  let passes = false;
  const visit = (node) => {
    if (isJsx(node)) nested = true;
    if (ts.isJsxSpreadAttribute(node) || (ts.isJsxExpression(node) && /^(?:props\.)?children$/.test(node.expression?.getText() ?? ''))) passes = true;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(result, visit);
  return passes && !nested;
};

const isCallOf = (node, name) => {
  const callee = node && ts.isCallExpression(node) ? node.expression : null;
  return !!callee && (ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText()) === name;
};

// The hook only reads a context created in the same file: it is that context's API.
const readsOwnContext = (file, fn) => {
  const calls = [];
  const visit = (node) => {
    if (isCallOf(node, 'useContext') || isCallOf(node, 'use')) calls.push(node.arguments[0]?.getText());
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return declarationsOf(file).some((node) => isCallOf(node.initializer, 'createContext') && calls.includes(node.name.getText()));
};

// The file names it besides declaring and exporting it.
const usedInFile = (file, name) => {
  const visit = (node) => (ts.isIdentifier(node) && node.text === name && !isNameSlot(node)) || (ts.forEachChild(node, visit) ?? false);
  return visit(file);
};

const isNameSlot = (node) => {
  const { parent } = node;
  if (ts.isExportSpecifier(parent) || ts.isExportAssignment(parent)) return true;
  const named = ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent);
  return named && parent.name === node;
};

// The first exported component → { name, line, gap }: the lines between its start and its first markup.
const markupOf = (file, exports) => {
  const exported = new Set(exports.map((item) => item.local).filter(Boolean));
  const components = [
    ...topLevelFunctions(file),
    // memo(…), forwardRef(…) around the function itself.
    ...declarationsOf(file)
      .filter((node) => ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer) && isFunction(node.initializer.arguments[0]))
      .map((node) => ({ name: node.name.text, node, fn: node.initializer.arguments[0] })),
  ].filter(({ name }) => COMPONENT.test(name) && exported.has(name));
  for (const { name, node, fn } of components.sort((a, b) => a.node.pos - b.node.pos)) {
    const visit = (child) => (isJsx(child) ? child : ts.forEachChild(child, visit));
    const jsx = visit(fn.body);
    if (jsx) return { name, line: lineOf(file, node), gap: lineOf(file, jsx) - lineOf(file, node) };
  }
  return null;
};

// ── Tests ───────────────────────────────────────────────────────────────────────────────────────────────────

const MOCK_CALL = /^(?:jest|vi)\.(?:mock|doMock)$/;
const TEST_BLOCKS = new Set(['describe', 'it', 'test', 'suite']);

// The lines before the first top-level test block; null when the file has none.
const setupOf = (file) => {
  const first = file.statements.find((statement) => {
    if (!ts.isExpressionStatement(statement)) return false;
    let node = statement.expression;
    while (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node) || ts.isPropertyAccessExpression(node)) {
      node = ts.isTaggedTemplateExpression(node) ? node.tag : node.expression;
    }
    return ts.isIdentifier(node) && TEST_BLOCKS.has(node.text);
  });
  return first ? lineOf(file, first) - 1 : null;
};

// ── Comments ────────────────────────────────────────────────────────────────────────────────────────────────

const DIRECTIVE = /^(?:eslint|@ts-|prettier-ignore|biome-ignore|oxlint|istanbul |c8 |v8 |@jest-environment|@vitest-environment|\/ ?<|#(?:end)?region|webpack|@vite|[@#]__)/;
const LICENCE = /copyright|licen[cs]e|SPDX/i;
const STOP_WORDS = new Set('a an and are as at be by for from if in into is it its of on or our that the then this to we when with'.split(' '));

// [{ start, end, pos, stop, count, restates }]: comment blocks with their lines of text (tool directives, a
// licence and JSDoc tags apart). // lines of their own that follow each other are one block.
const commentsOf = (file) => {
  const blocks = [];
  for (const { pos, end, single } of commentRanges(file)) {
    const start = lineAt(file, pos);
    const own = !file.text.slice(file.getPositionOfLineAndCharacter(start - 1, 0), pos).replace('{', '').trim();
    const open = blocks.at(-1);
    if (single && own && open?.single && open.own && open.end === start - 1) {
      open.texts.push(file.text.slice(pos + 2, end));
      Object.assign(open, { end: start, stop: end });
      continue;
    }
    const texts = single ? [file.text.slice(pos + 2, end)] : file.text.slice(pos + 2, end - 2).split('\n').map((text) => text.replace(/^\s*\*+/, ''));
    blocks.push({ start, end: lineAt(file, end), pos, stop: end, own, single, texts });
  }
  const code = file.text.split('\n');
  return blocks.map(({ texts, own, single, ...block }) => {
    const said = texts.map((text) => text.trim()).filter((text) => text && !DIRECTIVE.test(text));
    const tags = said.findIndex((text) => !single && text.startsWith('@'));
    const lines = LICENCE.test(texts.join(' ')) ? [] : tags < 0 ? said : said.slice(0, tags);
    return { ...block, count: lines.length, restates: own && lines.length === 1 && restates(lines[0], code[block.end] ?? '') };
  });
};

// Every word of the comment is already in the names of the line under it. An export's leading comment is spared:
// the code map lists it.
const restates = (text, next) => {
  if (/^\s*export\b/.test(next) || /[^\x00-\x7f]|\d|https?:/.test(text)) return false;
  const words = (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((word) => word.length > 1 && !STOP_WORDS.has(word));
  const names = (next.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]+/g) ?? []);
  return words.length > 1 && words.every((word) => names.some((name) => name === word || (word.length > 3 && name.startsWith(word.slice(0, Math.max(4, word.length - 3))))));
};

// A scan of the text that skips strings, templates, regular expressions and JSX text.
const commentRanges = (file) => {
  const kinds = ts.SyntaxKind;
  const textKinds = new Set([
    ...[kinds.StringLiteral, kinds.NoSubstitutionTemplateLiteral, kinds.TemplateHead, kinds.TemplateMiddle],
    ...[kinds.TemplateTail, kinds.RegularExpressionLiteral, kinds.JsxText],
  ]);
  const skip = [];
  const visit = (node) => {
    if (textKinds.has(node.kind)) skip.push([node.kind === kinds.JsxText ? node.pos : node.getStart(file), node.end]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  skip.sort((a, b) => a[0] - b[0]);
  const { text } = file;
  const found = [];
  const mark = /\/[/*]/g;
  let next = 0;
  for (let match = mark.exec(text); match; match = mark.exec(text)) {
    const pos = match.index;
    while (next < skip.length && skip[next][1] <= pos) next += 1;
    if (next < skip.length && skip[next][0] <= pos) {
      mark.lastIndex = skip[next][1];
      continue;
    }
    const single = match[0] === '//';
    const at = text.indexOf(single ? '\n' : '*/', pos + 2);
    const end = at < 0 ? text.length : single ? at : at + 2;
    found.push({ pos, end, single });
    mark.lastIndex = end;
  }
  return found;
};

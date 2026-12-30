// What a file does, its look aside: the text of each top-level declaration without types, comments, markup and styles, and
// of the names of the file it leans on. Two versions with one such text do the same thing.

import { extname } from 'node:path';
import { bindingNames, EMBEDDED_FILE, hasModifier } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';

// The code a file runs when it is loaded, in no declaration.
export const ON_LOAD = '(on load)';

// Calls that make styles, attributes and constants that hold them, calls that give a text of the interface.
const STYLE_CALL = /^(?:styled|css|keyframes|createGlobalStyle|cva|tv|makeStyles|createStyles|StyleSheet\.create)\b/;
const STYLE_ATTRIBUTE = /^(?:class|className|classNames|style|styles|sx|css|tw)$|(?:Style|ClassName)$/;
const STYLE_VALUE = /^(?:theme|styles?|tokens|colou?rs|palette|spacing|designTokens)\b/;
const TEXT_CALL = /^(?:[\w$]+\.)*(?:t|\$t|formatMessage)$/;

export const memo = (make) => {
  const known = new Map();
  return (key) => {
    if (!known.has(key)) known.set(key, make(key));
    return known.get(key);
  };
};

// Code as text that no layout changes.
const squeezed = (text) => text.replace(/\s+/g, '').replace(/,(?=[)\]}])/g, '');
export const printed = (node, file) => squeezed(ts.createPrinter({ removeComments: true }).printNode(ts.EmitHint.Unspecified, node, file));

// The names a statement declares: a default export with no name of its own is `default`, code that only runs is ON_LOAD.
export const statementNames = (statement) => {
  if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.flatMap(({ name }) => bindingNames(name));
  if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isImportEqualsDeclaration(statement) || ts.isEmptyStatement(statement)) return [];
  if (ts.isExportAssignment(statement)) return ts.isIdentifier(statement.expression) ? [] : ['default'];
  if (statement.name) return [statement.name.text];
  return [hasModifier(statement, ts.SyntaxKind.DefaultKeyword) ? 'default' : ON_LOAD];
};

const withoutTypes = (path, text) => {
  if (!text.trim()) return '';
  const extension = EMBEDDED_FILE.test(path) ? '.ts' : /^\.[cm]?js$/.test(extname(path)) ? '.jsx' : extname(path).replace(/^\.[cm]ts$/, '.ts');
  const compilerOptions = { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true };
  return ts.transpileModule(text, { compilerOptions, fileName: `a${extension}` }).outputText.replace(/^export \{\};$/m, '');
};

const isJsx = (node) => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
const isStyle = (node) => (ts.isCallExpression(node) && STYLE_CALL.test(node.expression.getText())) || (ts.isTaggedTemplateExpression(node) && STYLE_CALL.test(node.tag.getText()));
const PLAIN = () => new Set([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword]);
const isLook = (node) =>
  ts.isLiteralExpression(node) || PLAIN().has(node.kind) || (ts.isPrefixUnaryExpression(node) && isLook(node.operand)) || (ts.isPropertyAccessExpression(node) && STYLE_VALUE.test(node.getText()));

// Markup becomes the list of what its attributes and children compute, and of the components with a logic of their own it
// stands up (isPart, by the tag); the other tags, literals, texts and styles are gone, and so are the imports.
const withoutLook = (isPart) => (context) => {
  const { factory } = ts;
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) return undefined;
    if (isStyle(node)) return factory.createNull();
    if (isJsx(node)) return listOf(partsOf(node));
    return ts.visitEachChild(node, visit, context);
  };
  // The logic in a value the markup takes: [expression], none for a look.
  const valuesOf = (node) => {
    if (!node || isLook(node) || isStyle(node)) return [];
    if (isJsx(node)) return partsOf(node);
    if (ts.isParenthesizedExpression(node)) return valuesOf(node.expression);
    if (ts.isObjectLiteralExpression(node)) return node.properties.flatMap((each) => (ts.isFunctionLike(each) ? [factory.createObjectLiteralExpression([visit(each)])] : valuesOf(each.initializer ?? each.expression ?? each.name)));
    if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(valuesOf);
    if (ts.isTemplateExpression(node)) return node.templateSpans.flatMap((each) => valuesOf(each.expression));
    if (ts.isCallExpression(node) && TEXT_CALL.test(node.expression.getText())) return node.arguments.flatMap(valuesOf);
    if (ts.isConditionalExpression(node)) return [visit(node.condition), ...valuesOf(node.whenTrue), ...valuesOf(node.whenFalse)];
    return [visit(node)];
  };
  const partsOf = (node) => {
    const { attributes, tagName } = node.openingElement ?? node;
    const tag = tagName?.getText() ?? '';
    const taken = (attributes?.properties ?? []).flatMap((each) => {
      const name = each.name?.getText() ?? '';
      const value = each.initializer?.expression ?? each.expression;
      if (STYLE_ATTRIBUTE.test(name)) return [];
      return /^(?:on[A-Z]|ref$|key$)/.test(name) && value ? [factory.createAssignment(factory.createIdentifier(name), visit(value))] : valuesOf(value);
    });
    const inside = (node.children ?? []).flatMap((each) => (ts.isJsxText(each) ? [] : valuesOf(isJsx(each) ? each : each.expression)));
    return [...(isPart(tag.split('.')[0]) ? [factory.createIdentifier(tag)] : []), ...taken, ...inside];
  };
  const listOf = (values) => factory.createArrayLiteralExpression(values, true);
  return (file) => ts.visitEachChild(file, visit, context);
};

export const identifiersIn = (node) => {
  const found = new Set();
  const visit = (child) => {
    // A tag of a namespace (Cart.Row) is made as one identifier.
    if (ts.isIdentifier(child)) for (const word of child.text.split('.')) found.add(word);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
};

// A file's text (its scripts alone) → { names, namesOf(name): it and the names of the file it leans on at any depth,
// textOf(name): what they all do, wordsOf(name): the identifiers they write }.
export const logicOf = (path, text, isPart) => {
  const code = withoutTypes(path, text);
  const file = ts.createSourceFile('a.tsx', code, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
  const { transformed } = ts.transform(file, [withoutLook(isPart)]);
  const texts = new Map();
  const words = new Map();
  for (const statement of transformed[0].statements) {
    if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text === 'use strict') continue;
    const own = printed(statement, transformed[0]).replace(/^export(?:default)?/, '');
    // An enum is written as a variable and a call that fills it.
    const [, filled] = /^\(function\(([\w$]+)\)/.exec(own) ?? [];
    for (const name of texts.has(filled) ? [filled] : statementNames(statement)) {
      texts.set(name, (texts.get(name) ?? '') + own);
      words.set(name, new Set([...(words.get(name) ?? []), ...identifiersIn(statement)]));
    }
  }
  const namesOf = memo((name) => {
    const names = new Set([name]);
    for (const each of names) for (const word of words.get(each) ?? []) if (texts.has(word)) names.add(word);
    return [...names];
  });
  const textOf = (name) => [...namesOf(name)].sort().map((each) => texts.get(each) ?? '').join('\n');
  return { names: [...texts.keys()], namesOf, textOf, wordsOf: (name) => new Set(namesOf(name).flatMap((each) => [...(words.get(each) ?? [])])) };
};

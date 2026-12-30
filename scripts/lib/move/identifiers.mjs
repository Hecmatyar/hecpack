// What rename asks about one name in one file: where the file exports it, which identifiers carry it, what one of them
// stands for, and whether it binds the name in a scope.

import { hasModifier } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';

// The names a declaration binds: a, and every one in [a, b] or { a, b: c } at any depth.
const boundBy = (name) => (ts.isIdentifier(name) ? [name] : name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundBy(element.name))));

// The nodes that export `name` from the file: a declaration's own or `export { local as name }`. byDefault: the file
// exports it as its default, which has no name to rename.
export const exportNodes = (file, name) => {
  const nodes = [];
  let byDefault = false;
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.moduleSpecifier || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
      for (const item of statement.exportClause.elements) {
        if (item.name.text === name) nodes.push(item.name);
        else if (item.name.text === 'default') byDefault ||= item.propertyName?.text === name;
      }
    } else if (ts.isExportAssignment(statement)) {
      byDefault ||= !statement.isExportEquals && ts.isIdentifier(statement.expression) && statement.expression.text === name;
    } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      const declared = ts.isVariableStatement(statement) ? statement.declarationList.declarations.flatMap((item) => boundBy(item.name)) : statement.name && ts.isIdentifier(statement.name) ? [statement.name] : [];
      const mine = declared.filter((node) => node.text === name);
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) byDefault ||= mine.length > 0;
      else nodes.push(...mine);
    }
  }
  return { nodes, byDefault };
};

// The module a file re-exports `name` from, by name or through an `export *`: { specifier, path: its file when it
// resolves }; undefined when it does not.
export const reexportedFrom = (checker, file, name) => {
  const lines = file.statements.filter((node) => ts.isExportDeclaration(node) && node.moduleSpecifier);
  const byName = lines.find(({ exportClause }) => exportClause && ts.isNamedExports(exportClause) && exportClause.elements.some((item) => item.name.text === name));
  const star = lines.find((node) => {
    const module = !node.exportClause && checker.getSymbolAtLocation(node.moduleSpecifier);
    return module && checker.getExportsOfModule(module).some((symbol) => symbol.name === name);
  });
  const found = byName ?? star;
  return found && { specifier: found.moduleSpecifier.text, path: checker.getSymbolAtLocation(found.moduleSpecifier)?.valueDeclaration?.fileName };
};

export const identifierAt = (file, position) => {
  const visit = (node) => {
    if (position < node.getStart(file) || position >= node.end) return undefined;
    if (ts.isIdentifier(node)) return node.getStart(file) === position ? node : undefined;
    return ts.forEachChild(node, visit);
  };
  return ts.forEachChild(file, visit);
};

export const identifiersNamed = (file, name) => {
  const found = [];
  const visit = (node) => {
    if (ts.isIdentifier(node) && node.text === name) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

// The symbol behind an import or export alias; any other symbol itself.
export const targetOf = (checker, symbol) => (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);

// What an identifier stands for, undefined when it resolves to nothing.
export const symbolOf = (checker, node) => {
  const symbol = node && checker.getSymbolAtLocation(node);
  const target = symbol && targetOf(checker, symbol);
  return target?.declarations?.length ? target : undefined;
};

// The text kept around a shorthand property, whose key and value part in a rename: { old } → { old: new } where the
// value is renamed, so readers of the key go on working; { new: old } where it was reached as a type's property.
export const keptAround = (checker, node, renamed) => {
  const parent = node?.parent;
  if (!parent || !ts.isShorthandPropertyAssignment(parent) || parent.name !== node) return ['', ''];
  const value = checker.getShorthandAssignmentValueSymbol(parent);
  return value && renamed.has(targetOf(checker, value)) ? [`${node.text}: `, ''] : ['', `: ${node.text}`];
};

const MEMBERS = ['isPropertyAssignment', 'isPropertyDeclaration', 'isPropertySignature', 'isMethodDeclaration', 'isMethodSignature', 'isGetAccessorDeclaration', 'isSetAccessorDeclaration', 'isEnumMember'];

// Whether the identifier binds or uses its name in a scope of the file: not a member's (x.name, { name: 1 }), a JSX
// attribute's, or the other module's in `import { name as local }`.
export const isScopeName = (node) => {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.name !== node;
  if (ts.isQualifiedName(parent)) return parent.right !== node;
  if (ts.isImportSpecifier(parent) || ts.isBindingElement(parent)) return parent.propertyName !== node;
  if (ts.isJsxAttribute(parent) || ts.isImportTypeNode(parent) || ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return false;
  return !(MEMBERS.some((is) => ts[is](parent)) && parent.name === node);
};

// An object literal's key and nothing else: the shape a mock's factory gives a module, which no type ties to it.
export const isObjectKey = (symbol) => symbol.declarations.every((node) => ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node));

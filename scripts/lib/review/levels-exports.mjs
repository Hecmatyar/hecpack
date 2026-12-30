// What a module gives to the others: what an export takes and returns, and when it fires. A change of either is the
// module's own (level 1); a change of its body alone is a doubt, since only a reader sees whether its users feel it.

import { ts } from '../code/typescript.mjs';
import { memo, printed } from './levels-logic.mjs';

const EFFECT = /^(?:use\w*Effect|createEffect|\$effect|watchEffect|watchPostEffect)$/;
const WATCH = /^(?:watch|addEventListener|addListener|useEventListener)$/;
const TIMER = /^(?:setTimeout|setInterval|debounce|throttle|use(?:Debounce|Throttle|Interval|Timeout)\w*)$/;

const bare = (node) => {
  let inner = node;
  while (inner && (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner) || ts.isSatisfiesExpression?.(inner) || ts.isNonNullExpression(inner))) inner = inner.expression;
  return inner;
};
// The keys of the objects a function returns, its inner functions apart.
const returnedKeys = (own, file) => {
  const keys = new Set();
  const take = (node) => {
    const value = bare(node);
    if (value && ts.isObjectLiteralExpression(value)) for (const each of value.properties) keys.add(each.name ? each.name.getText(file) : printed(each, file));
  };
  const visit = (node) => {
    if (ts.isReturnStatement(node)) take(node.expression);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  if (own.body && ts.isBlock(own.body)) visit(own.body);
  else take(own.body);
  return [...keys].sort();
};

// side → (declaration) → { text: its parameters by place and type, its return, the functions of an object the same way;
// types: name → each type of the same module it names, at any depth }. The names of the parameters, but for the keys of an
// untyped object, and the default values are not in it.
export const signaturesOf = (side, nameOf) => {
  const typeIn = (name, path) => side.declarationsOf(path).find((each) => each.isType && each.name === name);
  const typeAt = memo((key) => {
    const [path, name] = key.split('\0');
    const own = typeIn(name, path);
    if (own) return own;
    const from = side.takesOf(path).find((each) => each.local === name);
    return from && nameOf(from.path) === nameOf(path) ? typeIn(from.name, from.path) : null;
  });
  const typeText = (node, path, seen) => {
    const visit = (child) => {
      const at = ts.isTypeReferenceNode(child) ? child.typeName : ts.isExpressionWithTypeArguments(child) ? child.expression : null;
      const found = at && ts.isIdentifier(at) && typeAt(`${path}\0${at.text}`);
      if (found && !seen.has(found.name)) {
        seen.set(found.name, { name: found.name, path: found.path, line: found.line });
        seen.get(found.name).text = typeText(found.node, found.path, seen);
      }
      ts.forEachChild(child, visit);
    };
    visit(node);
    return printed(node, side.source(path));
  };
  const parameterText = ({ name, type, dotDotDotToken, questionToken, initializer }, path, seen) => {
    const keys = !type && ts.isObjectBindingPattern(name) ? `{${name.elements.map((each) => `${(each.propertyName ?? each.name).getText()}${each.initializer ? '?' : ''}`).sort()}}` : '';
    return [dotDotDotToken ? '...' : '', type ? typeText(type, path, seen) : keys, questionToken || initializer ? '?' : ''].join('');
  };
  const valueText = (node, path, seen) => {
    const own = bare(node);
    if (!own) return '';
    if (ts.isFunctionLike(own)) return `(${own.parameters.map((each) => parameterText(each, path, seen)).join()}):${own.type ? typeText(own.type, path, seen) : returnedKeys(own, side.source(path))}`;
    if (ts.isCallExpression(own)) return [valueText(own.expression, path, seen), ...(own.typeArguments ?? []).map((each) => typeText(each, path, seen)), ...own.arguments.map((each) => valueText(each, path, seen))].filter(Boolean).join(' ');
    if (ts.isClassDeclaration(own) || ts.isObjectLiteralExpression(own)) {
      return (own.members ?? own.properties)
        .flatMap((each) => {
          if (each.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.PrivateKeyword) || (each.name && ts.isPrivateIdentifier(each.name))) return [];
          const text = valueText(ts.isFunctionLike(each) ? each : each.initializer, path, seen);
          return text ? [`${each.name?.getText() ?? 'constructor'}${text}`] : [];
        })
        .sort()
        .join();
    }
    return '';
  };
  return ({ node, path }) => {
    const types = new Map();
    const isOwn = ts.isFunctionLike(node) || ts.isClassDeclaration(node);
    return { text: [node.type && !isOwn ? typeText(node.type, path, types) : '', valueText(isOwn ? node : (node.initializer ?? node.expression), path, types)].join(' '), types };
  };
};

// When a declaration fires: its effects with what they follow, its listeners with their event, its timers with their delay,
// those of the names of its file it leans on too. → sorted texts: useEffect [id].
export const firesOf = (side, { path, name }) => {
  const file = side.source(path);
  const names = new Set(side.logicAt(path).namesOf(name));
  const found = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const { expression, arguments: args } = node;
      const called = ts.isPropertyAccessExpression(expression) ? expression.name.text : ts.isIdentifier(expression) ? expression.text : '';
      const say = (arg, none) => found.push(`${called} ${arg ? printed(arg, file).slice(0, 60) : none}`);
      if (EFFECT.test(called)) say(args[1], 'every time');
      else if (WATCH.test(called) && args.length > 1) say(args[0]);
      else if (TIMER.test(called) && args.length > 1) say(args[1]);
    }
    ts.forEachChild(node, visit);
  };
  for (const { name: own, node, isType } of side.declarationsOf(path)) if (names.has(own) && !isType) visit(node);
  return found.sort();
};

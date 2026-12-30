// Which data each file touches and how: client stores and contexts, query keys, endpoints, tables, document
// collections, device storage. One row of CALLS a stack, tried in order on every call; what no call shows (a store used
// by its name, SQL in a string, a route file) stands beside it. A name built at run time or passed in is listed as not
// resolved, never guessed. A new stack is one more row.
//
//   { calls: the called name, on: the text before the dot (no `on`: a bare call only), op, data(call) }
//   data → the id, null when the call is of this stack but its name cannot be read, undefined when it is not of it
//
// Ids: store:<path>#<name>, query:<key/parts>, endpoint:</path>, table:<name>, collection:<path>, storage:<key>, a part
// known only at run time as *. Ops: defines, answers (serves the endpoint), writes, refreshes (asks for the data
// again), calls (an action of a store), reads (takes it once), listens (follows it).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODE_FILE, lineOf } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';

export const OPS = ['defines', 'answers', 'writes', 'refreshes', 'calls', 'reads', 'listens'];

const FETCH = /^(?:fetch|\$fetch|ofetch|useFetch|axios|ky|got)$/;
const HTTP_CLIENT = /(?:^|\.)(?:axios|ky|got|http|api|\w*(?:Api|Http|HttpClient|ApiClient|Axios))$/;
const HTTP_SERVER = /^(?:app|server|fastify|router|\w+Router)$/;
const DATABASE = /(?:^|\.)(?:db|tx|trx|database|knex|supabase\w*|\w*[sS]upabase|kysely|drizzle)(?:\(\))?$/;
const ORM_READ = /^(?:find\w*|count\w*|aggregate|groupBy|exists|distinct|paginate)$/;
const ORM_WRITE = /^(?:create\w*|insert\w*|update\w*|upsert\w*|delete\w*|remove|save|bulk\w+|replaceOne|destroy|increment|decrement|softDelete|restore)$/;
const ORM_CALL = new RegExp(`${ORM_READ.source}|${ORM_WRITE.source}`);
const DOC_READ = /^(?:get|find\w*|count\w*|aggregate|distinct|listDocuments)$/;
const DOC_WRITE = /^(?:set|add|create|update\w*|delete\w*|insert\w*|replaceOne|bulkWrite|drop)$/;

const ormOp = ({ name }) => (ORM_READ.test(name) ? 'reads' : 'writes');
const table = (name) => (name && !name.startsWith('*') ? `table:${name.trim().split(/\s/)[0].replace(/["'`[\]]/g, '').replace(/^public\./, '').replace(/^\p{Lu}(?!\p{Lu})/u, (letter) => letter.toLowerCase())}` : null);

const CALLS = [
  // TanStack Query, SWR
  { calls: /^use(?:Suspense|Infinite|SuspenseInfinite)?Quer(?:y|ies)$|^useSWR\w*$/, op: 'listens', data: ({ at, args }) => at.queryKey(args[0]) },
  { calls: /^(?:prefetch|fetch|ensure)(?:Infinite)?Query(?:Data)?$|^getQueryData$/, on: /[cC]lient$|^utils\b/, op: 'reads', data: ({ at, args }) => at.queryKey(args[0]) },
  { calls: /^setQuer(?:y|ies)Data$/, on: /./, op: 'writes', data: ({ at, args }) => at.queryKey(args[0]) },
  { calls: /^(?:invalidate|refetch|reset|remove|cancel)Queries$/, on: /./, op: 'refreshes', data: ({ at, args }) => at.queryKey(args[0]) },
  { calls: /^mutate$/, op: 'refreshes', data: ({ at, args }) => at.queryKey(args[0]) ?? undefined },
  // tRPC and generated API hooks
  { calls: /^use(?:Suspense|Infinite)?Query$|^useSubscription$/, on: /\./, op: 'listens', data: ({ on }) => procedure(on) },
  { calls: /^useMutation$/, on: /\./, op: 'writes', data: ({ on }) => procedure(on) },
  { calls: /^use[A-Z]\w*(?:Query|Subscription)$/, op: 'listens', data: ({ at, node }) => (at.isOwnFunction(node.expression) ? undefined : `query:${node.expression.text}`) },
  { calls: /^use[A-Z]\w+Mutation$/, op: 'writes', data: ({ at, node }) => (at.isOwnFunction(node.expression) ? undefined : `query:${node.expression.text}`) },
  // HTTP: a client's calls, a server's routes
  { calls: FETCH, op: ({ at, args }) => methodOp(at.option(args[1] ?? args[0], 'method')), data: ({ at, node, args }) => (at.isOwnFunction(node.expression) ? undefined : endpoint(at.text(args[0]) ?? at.option(args[0], 'url'))) },
  { calls: /^(?:get|post|put|patch|delete|all|route)$/, on: HTTP_SERVER, op: 'answers', data: ({ at, args }) => (args.length && at.text(args[0])?.startsWith('/') ? endpoint(at.text(args[0])) : undefined) },
  { calls: /^(?:get|head|post|put|patch|delete)$/, on: HTTP_CLIENT, op: ({ name }) => methodOp(name), data: ({ at, args }) => endpoint(at.text(args[0])) },
  // Prisma, Drizzle's db.query
  { calls: ORM_CALL, on: /(?:^|\.)(?:prisma|\w*Prisma|db|tx|trx)\.(?:query\.)?\w+$/, op: ormOp, data: ({ on }) => table(on.split('.').at(-1)) },
  // Drizzle, Supabase, Knex, Kysely
  { calls: /^(?:insert|update|delete)$/, on: DATABASE, op: 'writes', data: ({ at, args }) => (args[0] && ts.isIdentifier(args[0]) ? table(at.tableOf(args[0])) : undefined) },
  { calls: /^(?:insertInto|updateTable|deleteFrom|replaceInto|mergeInto)$/, on: /./, op: 'writes', data: ({ at, args }) => table(at.text(args[0])) },
  { calls: /^selectFrom$/, on: /./, op: 'reads', data: ({ at, args }) => table(at.text(args[0])) },
  { calls: /^(?:from|table)$/, on: DATABASE, op: ({ after }) => (after.some((name) => /^(?:insert|update|upsert|delete|del|truncate)$/.test(name)) ? 'writes' : 'reads'), data: ({ at, args }) => table(at.text(args[0])) },
  { calls: /^from$/, on: /\bselect(?:Distinct\w*)?\(/, op: 'reads', data: ({ at, args }) => (args[0] && ts.isIdentifier(args[0]) ? table(at.tableOf(args[0])) : null) },
  // Model classes and repositories: Mongoose, Sequelize, TypeORM
  { calls: ORM_CALL, on: /^(?:this\.)?\w+Repo(?:sitory)?$/, op: ormOp, data: ({ on }) => table(on.replace(/^this\./, '').replace(/Repo(?:sitory)?$/, '')) },
  { calls: ORM_CALL, on: /^[A-Z]\w*$/, op: ormOp, data: ({ at, callee }) => (at.isModel(callee.expression) ? table(callee.expression.text) : undefined) },
  { calls: /^(?:pg|mysql|sqlite)Table$/, op: 'defines', data: ({ at, args }) => table(at.text(args[0])) },
  { calls: /^(?:model|define)$/, on: /^(?:mongoose|sequelize)$/, op: 'defines', data: ({ at, args }) => table(at.text(args[0])) },
  { calls: /^model$/, op: 'defines', data: ({ at, args }) => (at.from('model') === 'mongoose' ? table(at.text(args[0])) : undefined) },
  // Firestore, Mongo
  { calls: /^get(?:Doc|Count|Aggregate)s?(?:From\w+)?$/, op: 'reads', data: ({ at, args }) => at.reference(args[0]) },
  { calls: /^onSnapshot$/, op: 'listens', data: ({ at, args }) => at.reference(args[0]) },
  { calls: /^(?:set|add|update|delete)Doc$/, op: 'writes', data: ({ at, args }) => at.reference(args[0]) },
  { calls: /^(?:onSnapshot|watch)$/, on: /./, op: 'listens', data: ({ at, callee }) => at.collection(callee.expression) },
  { calls: /^(?:set|create|update|delete|get)$/, on: /(?:^|\.)(?:\w*[bB]atch|tx|trx|t|transaction|\w*[wW]riter)$/, op: ({ name }) => (name === 'get' ? 'reads' : 'writes'), data: ({ at, args }) => at.reference(args[0]) },
  { calls: DOC_READ, on: /./, op: 'reads', data: ({ at, callee }) => at.collection(callee.expression) },
  { calls: DOC_WRITE, on: /./, op: 'writes', data: ({ at, callee }) => at.collection(callee.expression) },
  // The device's own storage
  { calls: /^(?:get|multiGet)(?:Item|String|Number|Boolean)?(?:Async)?$/, on: /(?:[sS]torage|SecureStore|mmkv)$/, op: 'reads', data: ({ at, args }) => stored(at.text(args[0])) },
  { calls: /^(?:set|remove|delete|multiSet|multiRemove)(?:Item)?(?:Async)?$/, on: /(?:[sS]torage|SecureStore|mmkv)$/, op: 'writes', data: ({ at, args }) => stored(at.text(args[0])) },
];

const methodOp = (method) => (/^(?:get|head)$/i.test(method ?? 'get') ? 'reads' : 'writes');
const procedure = (on) => (on.includes('(') ? null : `endpoint:${on.split('.').slice(1).join('.')}`);
const stored = (key) => (key ? `storage:${key.replace(/\s/g, '_')}` : null);
// The path alone, the host and the query left out, each part known only at run time as *.
const endpoint = (url) => {
  if (!url) return null;
  const path = url.replace(/^\w+:\/\/[^/]+/, '').replace(/^\*+(?=\/)/, '').replace(/[?#].*$/, '');
  const parts = path.split('/').map((part) => (/^[:[{]/.test(part) ? '*' : part)).filter(Boolean);
  return parts.length && parts.some((part) => part !== '*') ? `endpoint:/${parts.join('/')}` : null;
};

// ---- Stores ------------------------------------------------------------------------------------------

// What makes a store that lives outside a component: the library, and its call when the library has others.
const HOLDERS = [
  { from: /^(?:zustand|jotai|valtio|recoil|pinia|nanostores|@xstate\/store|@preact\/signals[\w-]*)(?:\/|$)/, call: /^(?:create\w*|atom\w*|selector\w*|proxy|defineStore|signal|computed|map|deepMap)$/ },
  { from: /^@reduxjs\/toolkit$/, call: /^createSlice$/ },
  { from: /^(?:react|preact|solid-js|use-context-selector)(?:\/|$)/, call: /^createContext$/ },
];
const HOLDER_METHODS = { getState: 'reads', getInitialState: 'reads', get: 'reads', peek: 'reads', setState: 'writes', set: 'writes', setKey: 'writes', reset: 'writes', subscribe: 'listens', listen: 'listens', sub: 'listens' };
// Functions that take the store as their first argument; any other use…(store) listens.
const HOLDER_TAKERS = { useSetAtom: ['writes'], useSetRecoilState: ['writes'], useResetRecoilState: ['writes'], useAtom: ['listens', 'writes'], useRecoilState: ['listens', 'writes'], get: ['reads'], snapshot: ['reads'], set: ['writes'], subscribe: ['listens'], use: ['listens'] };
const SELECTOR = /^use(?:App|Typed)?Selector$/;

// ---- SQL and schemas by text ---------------------------------------------------------------------------

const SQL_NAME = String.raw`((?:["\`\[]?[\w$]+["\`\]]?\.)*["\`\[]?[A-Za-z_][\w$]*["\`\]]?)`;
const SQL = [
  ['reads', new RegExp(String.raw`\bselect\b[^;]{0,2000}?\bfrom\s+${SQL_NAME}`, 'gi')],
  ['reads', new RegExp(String.raw`\bjoin\s+${SQL_NAME}(?=[^;]{0,80}?\b(?:on|using)\b)`, 'gi')],
  ['writes', new RegExp(String.raw`\b(?:insert\s+(?:or\s+\w+\s+)?into|replace\s+into|merge\s+into|delete\s+from|truncate\s+table)\s+${SQL_NAME}`, 'gi')],
  ['writes', new RegExp(String.raw`\bupdate\s+${SQL_NAME}\s+(?:as\s+\w+\s+)?set\b`, 'gi')],
];
const DEFINED = [
  [/\.sql$/, new RegExp(String.raw`\b(?:create|alter)\s+table\s+(?:if\s+(?:not\s+)?exists\s+)?${SQL_NAME}`, 'gi')],
  [/\.prisma$/, /^model\s+(\w+)\s*\{/gm],
  [/\.py$/, /^class\s+(\w+)\((?:[\w.]*\.)?(?:Model|Base)\)/gm],
  [/\.rb$/, /^\s*class\s+(\w+)\s*<\s*(?:ApplicationRecord|ActiveRecord::Base)/gm],
];
// A string that starts as a statement, in one case throughout: «Select a date from the list» is a sentence.
const isStatement = (text) => /^\s*(?:(?:SELECT|WITH|INSERT|REPLACE|UPDATE|DELETE|MERGE|TRUNCATE)|(?:select|with|insert into|replace into|update|delete from|merge into|truncate table))\s/.test(text);

// quoted: the text is code of another language, where only what follows a quote may be a lower-case statement.
const sqlUses = (text, quoted = false) =>
  SQL.flatMap(([op, pattern]) =>
    [...text.matchAll(pattern)]
      .filter((match) => !quoted || /^[A-Z]+\b/.test(match[0]) || /["'`]\s*$/.test(text.slice(Math.max(0, match.index - 80), match.index)))
      .map((match) => ({ op, data: table(match[1]), index: match.index + match[0].length - match[1].length })),
  );

const textUses = (path, text) => {
  const lineAt = (index) => text.slice(0, index).split('\n').length;
  return [
    ...sqlUses(text, !path.endsWith('.sql')),
    ...DEFINED.filter(([file]) => file.test(path)).flatMap(([, pattern]) => [...text.matchAll(pattern)].map((match) => ({ op: 'defines', data: table(match[1]), index: match.index + match[0].indexOf(match[1]) }))),
  ].map(({ op, data, index }) => ({ op, data, line: lineAt(index) }));
};

// ---- The reader --------------------------------------------------------------------------------------

const strip = (node) => {
  let inner = node;
  while (inner && (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner) || ts.isSatisfiesExpression?.(inner) || ts.isNonNullExpression(inner) || ts.isAwaitExpression(inner))) inner = inner.expression;
  return inner;
};
const isFunction = (node) => !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node));
// What a function gives back when that is all it says: the arrow's expression, or its one return.
const resultOf = (fn) => {
  if (!fn.body) return null;
  if (!ts.isBlock(fn.body)) return strip(fn.body);
  const returns = fn.body.statements.filter(ts.isReturnStatement);
  return returns.length === 1 ? strip(returns[0].expression) : null;
};
const DEPTH = 6;

// project (project.mjs) → path → { uses: [{ data, op, line }], unresolved: [{ line, op, text }] }, each file read once.
// onUse({ path, node, op, data }): called for every call found, for a reader that compares the calls themselves.
export const createDataReader = ({ root, nodes, source, facts, names, parsed, onUse = null }) => {
  const isParsed = (path) => parsed && CODE_FILE.test(path);

  // The consts, functions and classes at the top of a file, by name.
  const topLevel = memo((path) => new Map(source(path).statements.flatMap(namedIn)));

  // An identifier → { path, node }: what it is declared as, in its own scope or through the imports; null for a
  // parameter, a destructured name and what is out of the project.
  const lookup = (path, name) => {
    for (let scope = name.parent; scope; scope = scope.parent) {
      if (scope.parameters?.some((item) => holdsName(item.name, name.text))) return null;
      const found = (scope.statements ?? []).flatMap(namedIn).find(([own]) => own === name.text);
      if (found) return found[1] && { path, node: found[1] };
    }
    if (!Object.hasOwn(facts(path).bindings, name.text)) return null;
    const target = names.local(path, name.text);
    const node = target?.local && nodes.has(target.path) && isParsed(target.path) ? topLevel(target.path).get(target.local) : null;
    return node ? { path: target.path, node } : null;
  };

  // The text an expression gives, its run-time parts as *; null when it is none.
  const textAt = (path, given, depth = 0) => {
    const node = strip(given);
    if (!node || depth > DEPTH) return null;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return node.text;
    if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => (textAt(path, span.expression, depth + 1) ?? '*') + span.literal.text).join('');
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const sides = [node.left, node.right].map((side) => textAt(path, side, depth + 1));
      return sides.every((side) => side === null) ? null : sides.map((side) => side ?? '*').join('');
    }
    const value = valueAt(path, node, depth + 1);
    return value && value.node !== node ? textAt(value.path, value.node, depth + 1) : null;
  };

  // The expression behind a name or a property of a constant object → { path, node }.
  const valueAt = (path, given, depth = 0) => {
    const node = strip(given);
    if (!node || depth > DEPTH) return null;
    if (ts.isIdentifier(node)) {
      const found = lookup(path, node);
      return found && ts.isIdentifier(found.node) ? valueAt(found.path, found.node, depth + 1) : found;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const holder = valueAt(path, node.expression, depth + 1);
      const property = holder && ts.isObjectLiteralExpression(holder.node) && holder.node.properties.find((item) => ts.isPropertyAssignment(item) && nameOf(item.name) === node.name.text);
      return property ? { path: holder.path, node: strip(property.initializer) } : null;
    }
    return { path, node };
  };

  const optionAt = (path, node, name) => {
    const value = node && valueAt(path, node);
    const property = value && ts.isObjectLiteralExpression(value.node) && value.node.properties.find((item) => ts.isPropertyAssignment(item) && nameOf(item.name) === name);
    return property ? { path: value.path, node: property.initializer } : null;
  };

  // query:cart/items/* of ['cart', 'items', id], a key factory followed; one that gives no key stays by its own name.
  const keyAt = (path, given) => {
    const own = given && optionAt(path, given, 'queryKey');
    if (own) return keyAt(own.path, own.node);
    const node = strip(given);
    if (!node || ts.isObjectLiteralExpression(node)) return null;
    // SWR's key as a function that may give null.
    if (isFunction(node)) return resultOf(node) ? keyAt(path, resultOf(node)) : null;
    if (ts.isConditionalExpression(node)) return keyAt(path, node.whenTrue) ?? keyAt(path, node.whenFalse);
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isArrayLiteralExpression(node)) {
      const parts = node.elements.map((item) => (ts.isSpreadElement(item) ? keyAt(path, item.expression)?.slice('query:'.length) : textAt(path, item)) ?? '*');
      return parts.length && parts[0] !== '*' ? `query:${parts.join('/').replace(/\s/g, '_')}` : null;
    }
    const text = textAt(path, node);
    if (text) return text.startsWith('*') ? null : `query:${text.replace(/\s/g, '_')}`;
    const called = ts.isCallExpression(node) ? node.expression : node;
    const value = valueAt(path, called);
    const key = value && value.node !== called ? keyAt(value.path, value.node) : null;
    const factory = dotted(called);
    return key ?? (factory?.includes('.') ? `query:${factory}` : null);
  };

  // A document reference → its segments with every id as *, null when its path cannot be read, undefined when it is none.
  const FIRE = /fire(?:store|base)/;
  const segmentsAt = (path, given, depth = 0) => {
    const node = strip(given);
    if (!node || depth > DEPTH) return undefined;
    if (ts.isIdentifier(node)) {
      const found = lookup(path, node);
      return found && !isFunction(found.node) ? segmentsAt(found.path, found.node, depth + 1) : undefined;
    }
    if (!ts.isCallExpression(node)) return undefined;
    const callee = node.expression;
    const split = (text, from) => text.split('/').filter(Boolean).map((part, index) => ((from + index) % 2 ? '*' : part));
    if (ts.isIdentifier(callee)) {
      if (/^(?:collection|doc|collectionGroup)$/.test(callee.text)) {
        if (!FIRE.test(facts(path).bindings[callee.text]?.[0] ?? '')) return undefined;
        const [first, ...rest] = node.arguments;
        const base = segmentsAt(path, first, depth + 1) ?? [];
        const texts = rest.map((item) => textAt(path, item));
        const joined = [];
        for (const text of texts) {
          if (text === null && (base.length + joined.length) % 2 === 0) return null;
          joined.push(...(text === null ? ['*'] : split(text, base.length + joined.length)));
        }
        return [...base, ...joined, ...(callee.text === 'doc' && (base.length + joined.length) % 2 ? ['*'] : [])];
      }
      if (/^query$/.test(callee.text)) return segmentsAt(path, node.arguments[0], depth + 1);
      const found = lookup(path, callee);
      const result = found && isFunction(found.node) && resultOf(found.node);
      return result ? segmentsAt(found.path, result, depth + 1) : undefined;
    }
    if (!ts.isPropertyAccessExpression(callee)) return undefined;
    const method = callee.name.text;
    const base = segmentsAt(path, callee.expression, depth + 1);
    if (method === 'collection' || method === 'collectionGroup') {
      if (!node.arguments.length) return undefined;
      const text = textAt(path, node.arguments[0]);
      return text === null ? null : [...(base ?? []), ...split(text, (base ?? []).length)];
    }
    if (method === 'doc') return base ? (base.length % 2 ? [...base, '*'] : base) : node.arguments.length && /(?:^|\.)(?:db|firestore)(?:\(\))?$/.test(callee.expression.getText()) ? split(textAt(path, node.arguments[0]) ?? '', 0) : base;
    return base;
  };
  const collectionAt = (path, node) => {
    const segments = segmentsAt(path, node);
    if (!segments) return segments;
    const own = segments.length % 2 ? segments : segments.slice(0, -1);
    return own.length && own[own.length - 1] !== '*' ? `collection:${own.join('/').replace(/\s/g, '_')}` : null;
  };

  // The stores a file declares: Map name → { id, slice, action }, a slice's destructured actions under their own names.
  const holdersOf = memo((path) => {
    const found = new Map();
    if (!isParsed(path)) return found;
    const { bindings } = facts(path);
    for (const statement of source(path).statements.filter(ts.isVariableStatement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        const value = strip(initializer);
        if (ts.isObjectBindingPattern(name) && value && ts.isPropertyAccessExpression(value) && value.name.text === 'actions') {
          const slice = found.get(value.expression.getText());
          if (slice) for (const item of name.elements) if (ts.isIdentifier(item.name)) found.set(item.name.text, { ...slice, action: true });
        }
        if (!value || !ts.isCallExpression(value) || !ts.isIdentifier(name)) continue;
        let callee = value;
        while (ts.isCallExpression(callee)) callee = callee.expression;
        const [root, call] = ts.isPropertyAccessExpression(callee) ? [callee.expression.getText(), callee.name.text] : [callee.getText(), null];
        const [from, imported] = Object.hasOwn(bindings, root) ? bindings[root] : [];
        if (!from || !HOLDERS.some((row) => row.from.test(from) && row.call.test(call ?? (imported === 'default' ? root : imported)))) continue;
        const slice = optionAt(path, value.arguments[0], 'name');
        found.set(name.text, { id: `store:${path}#${name.text}`, line: lineOf(source(path), name), slice: slice && textAt(slice.path, slice.node) });
      }
    }
    return found;
  });
  const holderAt = (path, node) => {
    if (!node || !ts.isIdentifier(node)) return null;
    if (!Object.hasOwn(facts(path).bindings, node.text)) return holdersOf(path).get(node.text) ?? null;
    const target = names.local(path, node.text);
    return target?.local && nodes.has(target.path) ? (holdersOf(target.path).get(target.local) ?? null) : null;
  };
  let slices;
  const sliceNamed = (name) => {
    slices ??= new Map([...nodes.keys()].filter(isParsed).flatMap((path) => [...holdersOf(path).values()].filter((item) => item.slice && !item.action).map((item) => [item.slice, item.id])));
    return slices.get(name) ?? null;
  };
  // The slice a selector starts from: (state) => state.cart.items → cart.
  const selectedSlice = (path, node) => {
    const value = node && valueAt(path, node);
    if (!isFunction(value?.node)) return null;
    const state = value.node.parameters[0]?.name.getText();
    let result = resultOf(value.node);
    while (result && ts.isPropertyAccessExpression(result) && result.expression.getText() !== state) result = strip(result.expression);
    return result && ts.isPropertyAccessExpression(result) ? sliceNamed(result.name.text) : null;
  };

  const readerAt = (path) => ({
    text: (node) => textAt(path, node),
    option: (node, name) => {
      const found = optionAt(path, node, name);
      return found && textAt(found.path, found.node);
    },
    queryKey: (node) => keyAt(path, node),
    collection: (node) => collectionAt(path, node),
    // The same for an argument that must be a reference: in a file of the library one that cannot be followed is named.
    reference: (node) => {
      const found = collectionAt(path, node);
      return found === undefined && Object.values(facts(path).bindings).some(([from]) => FIRE.test(from)) ? null : found;
    },
    from: (name) => facts(path).bindings[name]?.[0],
    isOwnFunction: (node) => ts.isIdentifier(node) && isFunction(lookup(path, node)?.node),
    // A schema's constant → the table it defines, else its own name.
    tableOf: (node) => {
      const value = lookup(path, node);
      return (value && ts.isCallExpression(value.node) && textAt(value.path, value.node.arguments[0])) || node.text;
    },
    isModel: (node) => {
      const value = lookup(path, node)?.node;
      if (!value) return false;
      if (ts.isClassDeclaration(value)) return /@Entity\b|\bextends\s+\w*Model\b|\bextends\s+BaseEntity\b/.test(value.getText().slice(0, 400));
      return ts.isCallExpression(value) && /(?:^|\.)(?:model|define)$/.test(value.expression.getText());
    },
  });

  const codeUses = (path) => {
    const file = source(path);
    const at = readerAt(path);
    const uses = [];
    const unresolved = [];
    const add = (node, op, data) => {
      onUse?.({ path, node, op, data });
      if (data) uses.push({ data, op, line: lineOf(file, node) });
      else unresolved.push({ line: lineOf(file, node), op, text: short(node.getText(file)) });
    };
    // A call of a store, on a store or with a store → whether it was one.
    const holderCall = (node, callee) => {
      const [first] = node.arguments;
      if (ts.isIdentifier(callee)) {
        const own = holderAt(path, callee);
        const taken = own ?? holderAt(path, strip(first));
        const ops = own ? [own.action ? 'writes' : 'listens'] : taken && (HOLDER_TAKERS[callee.text] ?? (/^use[A-Z]/.test(callee.text) ? ['listens'] : null));
        if (ops) ops.forEach((op) => add(node, op, taken.id));
        else if (SELECTOR.test(callee.text)) add(node, 'listens', selectedSlice(path, first));
        return !!ops || SELECTOR.test(callee.text);
      }
      const own = ts.isPropertyAccessExpression(callee) && holderAt(path, callee.expression);
      const op = own && HOLDER_METHODS[callee.name.text];
      if (!op) return false;
      // useCart.getState().add(…): an action of the store.
      const isAction = op === 'reads' && ts.isPropertyAccessExpression(node.parent) && ts.isCallExpression(node.parent.parent) && node.parent.parent.expression === node.parent;
      add(node, isAction ? 'calls' : op, own.id);
      return true;
    };
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = strip(node.expression);
        if (!holderCall(node, callee)) {
          const bareCall = ts.isIdentifier(callee);
          const name = bareCall ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
          const on = bareCall || !name ? null : callee.expression.getText(file).replace(/\s+/g, '');
          const call = { node, callee, name, on, args: node.arguments, at, after: namesAfter(node) };
          for (const row of name ? CALLS : []) {
            if (!row.calls.test(name) || (row.on === undefined ? !bareCall : row.on && (bareCall || !row.on.test(on)))) continue;
            const data = row.data(call);
            if (data === undefined) continue;
            add(node, typeof row.op === 'function' ? row.op(call) : row.op, data);
            break;
          }
        }
      } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = ts.isPropertyAccessExpression(node.tagName) && node.tagName.name.text === 'Provider' ? node.tagName.expression : node.tagName;
        const own = holderAt(path, tag);
        if (own) add(node, 'writes', own.id);
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isPropertyAccessExpression(node.left)) {
        let root = node.left;
        while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression;
        const own = holderAt(path, root);
        if (own) add(node, 'writes', own.id);
      } else if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
        const text = textAt(path, node) ?? '';
        const found = isStatement(text) ? sqlUses(text) : [];
        for (const { op, data } of found) add(node, op, data);
        if (!found.length && isStatement(text) && /\*/.test(text) && /\b(?:from|into|set)\b/i.test(text)) add(node, /^\s*(?:select|with)/i.test(text) ? 'reads' : 'writes', null);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    for (const { id, line, action } of holdersOf(path).values()) if (!action) uses.push({ op: 'defines', data: id, line });
    for (const [name, line] of routeMethods(path, facts(path).exports)) uses.push({ op: 'answers', data: name, line });
    return { uses: distinct(uses), unresolved: distinct(unresolved) };
  };

  return memo((path) => {
    if (isParsed(path)) return codeUses(path);
    return { uses: distinct(textUses(path, readFileSync(join(root, path), 'utf8'))), unresolved: [] };
  });
};

const memo = (make) => {
  const known = new Map();
  return (key) => {
    if (!known.has(key)) known.set(key, make(key));
    return known.get(key);
  };
};
const holdsName = (pattern, name) => (ts.isIdentifier(pattern) ? pattern.text === name : pattern.elements.some((item) => !ts.isOmittedExpression(item) && holdsName(item.name, name)));
const destructured = (pattern) => (ts.isIdentifier(pattern) ? [pattern.text] : pattern.elements.flatMap((item) => (ts.isOmittedExpression(item) ? [] : destructured(item.name))));
// What a statement declares: [[name, node]], node null when the name is destructured or has no value.
const namedIn = (statement) => {
  if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.flatMap(({ name, initializer }) => (ts.isIdentifier(name) ? [[name.text, strip(initializer) ?? null]] : destructured(name).map((own) => [own, null])));
  return (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name ? [[statement.name.text, statement]] : [];
};
const nameOf = (name) => (ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : null);
const dotted = (node) => {
  const inner = strip(node);
  const callee = ts.isCallExpression(inner) ? inner.expression : inner;
  const text = callee.getText();
  return /^[\w$]+(?:\.[\w$]+)*$/.test(text) ? text : null;
};
const short = (text) => {
  const line = text.replace(/\s+/g, ' ');
  return line.length > 90 ? `${line.slice(0, 89)}…` : line;
};
const distinct = (items) => [...new Map(items.map((item) => [JSON.stringify(item), item])).values()];
// The methods called on the result, in order: from('cart').insert(row).select() → insert, select.
const namesAfter = (node) => {
  const found = [];
  let at = node;
  while (ts.isPropertyAccessExpression(at.parent) && at.parent.expression === at) {
    found.push(at.parent.name.text);
    at = ts.isCallExpression(at.parent.parent) && at.parent.parent.expression === at.parent ? at.parent.parent : at.parent;
  }
  return found;
};

// File-based endpoints: Next's app/**/route.ts and pages/api, SvelteKit's +server.ts, Nuxt's server/api.
const ROUTE_FILES = [/(?:^|\/)app\/(.+)\/route\.[cm]?[jt]sx?$/, /(?:^|\/)pages\/(api\/.+?)(?:\/index)?\.[cm]?[jt]sx?$/, /(?:^|\/)routes\/(.+)\/\+server\.[jt]s$/, /(?:^|\/)server\/(api\/.+?)(?:\.(?:get|post|put|patch|delete))?\.[jt]s$/];
const routeMethods = (path, exports) => {
  const route = ROUTE_FILES.map((pattern) => pattern.exec(path)?.[1]).find(Boolean);
  if (!route) return [];
  const data = endpoint(`/${route.split('/').filter((part) => !/^\(.*\)$/.test(part)).join('/')}`);
  const own = exports.filter(({ name }) => /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|default)$/.test(name));
  return data ? own.map(({ line }) => [data, line]) : [];
};

// ---- The table ---------------------------------------------------------------------------------------

// uses: [{ op, path, line }] of one piece of data, placeOf: path → the module or feature it belongs to. → a line an op,
// the places by name, each with its first line and how many more: writes: items src/a.ts:12 +2 · outside src/b.ts:3
export const useLines = (uses, placeOf) =>
  OPS.flatMap((op) => {
    const places = new Map();
    for (const use of uses.filter((item) => item.op === op)) places.set(placeOf(use.path), [...(places.get(placeOf(use.path)) ?? []), use]);
    if (!places.size) return [];
    return [`${op}: ${[...places].map(([place, [first, ...more]]) => `${place} ${first.path}:${first.line}${more.length ? ` +${more.length}` : ''}`).join(' · ')}`];
  });

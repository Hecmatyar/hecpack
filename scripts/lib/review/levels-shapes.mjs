// The shape of stored data and who may touch it: the types and schemas a call that keeps data names, and the files that
// are no code (a database schema, access rules).

import { ts } from '../code/typescript.mjs';
import { textEntries } from './excerpt.mjs';
import { identifiersIn } from './levels-logic.mjs';
import { isKept } from './levels-sides.mjs';

export const SCHEMA_FILE = /\.(?:prisma|sql|graphql|gql|proto|rules)$/;
const SCHEMA_PACKAGE = /^(?:zod|valibot|yup|joi|superstruct|arktype|io-ts|@sinclair\/typebox|@hapi\/joi)(?:\/|$)/;
const ACCESS = /\b(?:policy|grant|revoke|row\s+level\s+security)\b/i;
const SHOWN = 3;

// ---- Types and schemas -------------------------------------------------------------------------------

// The members of a type or a schema at any depth (today.photos) and the literals it is made of (a Pick's, a union's).
const membersOf = (type) => {
  const found = new Set();
  const visit = (node, owner) => {
    let inside = owner;
    if ((ts.isPropertySignature(node) || ts.isMethodSignature(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) && node.name) {
      inside = `${owner}${node.name.getText()}`;
      found.add(inside);
      inside += '.';
    } else if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) found.add(`${owner}${node.getText()}`);
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(type, '');
  return found;
};

const isSchema = (side, { path, node }) => {
  if (!ts.isVariableDeclaration(node) || !node.initializer) return false;
  const { bindings } = side.facts(path);
  return [...identifiersIn(node.initializer)].some((word) => SCHEMA_PACKAGE.test(bindings[word]?.[0] ?? ''));
};

// Whether a declaration's name reaches a call that keeps data: in one that names it, or in a type that does.
const isStored = (side, { path, name }) => {
  const asked = new Map([[`${path}#${name}`, { path, name }]]);
  for (const each of asked.values()) {
    const places = [[each.path, each.name], ...[...(side.nodes.get(each.path)?.dependents ?? [])].flatMap((user) => side.takesOf(user).filter((item) => item.path === each.path && item.name === each.name && item.local).map((item) => [user, item.local]))];
    for (const [at, word] of places) {
      for (const own of side.declarationsOf(at)) {
        if (!(at === each.path && own.name === each.name) && !identifiersIn(own.node).has(word)) continue;
        if (side.usesOf(at).some(({ data, line }) => (isKept(data) || side.isPersisted(data)) && own.from <= line && line <= own.to)) return true;
        if (own.isType || isSchema(side, own)) for (const given of own.exported.length ? own.exported : [own.name]) asked.set(`${at}#${given}`, { path: at, name: given });
      }
    }
  }
  return false;
};

// The exported types and schemas that gained or lost a member and are stored → [{ name, path, line, what }].
export const shapeChanges = (sides, paths) => {
  const [was, is] = sides.map((side) => new Map(paths.filter(side.isRead).flatMap((path) => side.declarationsOf(path).filter((each) => each.exported.length && (each.isType || isSchema(side, each))).map((each) => [each.name, each]))));
  return [...is].flatMap(([name, now]) => {
    const old = was.get(name);
    if (!old) return [];
    const [before, after] = [membersOf(old.node), membersOf(now.node)];
    const changes = [...[...after].filter((each) => !before.has(each)).map((each) => `+${each}`), ...[...before].filter((each) => !after.has(each)).map((each) => `-${each}`)];
    if (!changes.length || !(isStored(sides[1], now) || isStored(sides[0], old))) return [];
    return [{ name, path: now.path, line: now.line, what: `${name}: ${changes.slice(0, SHOWN).join(', ')}${changes.length > SHOWN ? ` +${changes.length - SHOWN}` : ''}` }];
  });
};

// ---- Schemas and access rules ------------------------------------------------------------------------

const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(?:\/\/|--|#).*$/gm, '').replace(/\s+(?:\/\/|--)\s.*$/gm, '');
const PARAMETER = /\{[^}]*\}/g;

// Two versions of a schema or rules file → [{ line: null when gone, what, data: the ids it may be known by }].
export const schemaChanges = (path, was, is) => {
  const isRules = path.endsWith('.rules');
  const [before, after] = [was, is].map((text) => {
    const lines = (text ?? '').split(/\r?\n/);
    const entries = textEntries(text ?? '');
    const found = new Map();
    const inEntry = new Set();
    for (const entry of entries) {
      const inner = entries.filter((each) => each !== entry && entry.from <= each.from && each.to <= entry.to);
      const own = lines.slice(entry.from - 1, entry.to).filter((_, at) => !inner.some(({ from, to }) => from <= entry.from + at && entry.from + at <= to));
      for (let at = entry.from; at <= entry.to; at += 1) inEntry.add(at);
      const label = [...entry.owners.filter((name) => name.startsWith('/')), entry.label].filter((name, at, all) => !(at < all.length - 1 && name === entry.label)).join('').replace(/^\/databases\/\{[^}]*\}\/documents(?=\/)/, '');
      const known = found.get(label);
      found.set(label, { line: known?.line ?? entry.from, text: `${known?.text ?? ''}${withoutComments(own.join('\n')).replace(/\s+/g, '')}`, isAccess: isRules || ACCESS.test(own.join(' ')) });
    }
    const rest = withoutComments(lines.filter((_, at) => !inEntry.has(at + 1)).join('\n'));
    found.set('', { line: null, text: rest.replace(/\s+/g, ''), isAccess: isRules || ACCESS.test(rest) });
    return found;
  });
  return [...new Set([...after.keys(), ...before.keys()])].flatMap((label) => {
    const [old, now] = [before.get(label), after.get(label)];
    if ((old?.text ?? '') === (now?.text ?? '')) return [];
    const word = old?.text ? (now?.text ? 'changed' : 'gone') : 'new';
    const parts = label.replace(PARAMETER, '*').split('/').filter(Boolean);
    while (parts.at(-1)?.startsWith('*')) parts.pop();
    const table = label.replace(/^public\./, '').replace(/^\p{Lu}(?!\p{Lu})/u, (letter) => letter.toLowerCase());
    return [{ line: now?.line ?? null, what: `${(now ?? old).isAccess ? 'access rules' : 'shape'}${label ? ` of ${label}` : ''} ${word}`, data: label ? [`table:${table}`, `collection:${parts.join('/')}`] : [] }];
  });
};

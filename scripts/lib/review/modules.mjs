// The modules of a feature: its files split into zones of responsibility, by folder and file name. A slice review judges
// them one by one, and a contract holds them (contract.mjs); the `holds` lines of the contract come before any name.

import { ROLE_RANK, SHARED_UI } from '../arch/rules.mjs';

const ROLE_FOLDERS = [...Object.keys(ROLE_RANK), ...SHARED_UI];
const APP = '(app)';

// A folder or file name in the singular, lower case.
export const singular = (word) => word.toLowerCase().replace(/ies$/, 'y').replace(/s$/, '');

// Names that say what a part of a module is, not which module it belongs to.
const PART_NAMES = new Set([...ROLE_FOLDERS, 'list', 'card', 'index'].map(singular));
const isRole = (folder) => ROLE_FOLDERS.includes(folder) || /^use[A-Z]/.test(folder);

// The words of a file name, its extensions and the `use` of a hook apart.
const stemOf = (path) => path.split('/').at(-1).replace(/\..*$/, '').replace(/^use(?=[A-Z])/, '');
const wordsOf = (name) => name.split(/(?=[A-Z])|[-_. ]/).filter(Boolean).map(singular);

// Items ({ path, flow: the folders below the feature's own, layer, app, takes: [path] }) → [{ name, items }].
// A module is a top folder of the feature, singular and plural as one, with every deeper folder or file that carries its
// name, the deepest one deciding; below `depth` (a narrowed feature) it is the first folder that is no role folder. A
// role folder (components, hooks, store) is no module: its file goes to the module all its users sit in, else to the one
// its name holds the words of, else to the root of its layer, `(features)`. A layer's root files that only put its
// modules together stand apart, `(features-wiring)`: in one module with the files the modules take they would make a
// cycle with each. Screens outside the feature's folders are `(app)`.
export const modulesOf = (items, { depth = 0, holderOf = () => null } = {}) => {
  const topOf = ({ flow }) => {
    const inner = flow.slice(depth);
    const top = depth ? inner.find((folder) => !isRole(folder)) : inner[0];
    return top && !isRole(top) ? top : null;
  };
  const zones = new Map();
  for (const top of items.filter((item) => !item.app).map(topOf)) {
    if (!top) continue;
    const known = zones.get(singular(top)) ?? '';
    zones.set(singular(top), top.length > known.length ? top : known);
  }
  const named = (word) => (PART_NAMES.has(singular(word)) ? undefined : zones.get(singular(word)));
  const byName = (item) => {
    const deeper = item.flow.slice(depth + 1).reverse();
    const top = topOf(item);
    return (item.app ? deeper : [stemOf(item.path), ...deeper]).map(named).find(Boolean) ?? (top && zones.get(singular(top)));
  };

  const zoneOf = new Map();
  for (const item of items) {
    const zone = holderOf(item.path) ?? byName(item);
    if (zone) zoneOf.set(item.path, zone);
  }
  const loose = items.filter((item) => !item.app && !zoneOf.has(item.path));
  const isRoleFile = ({ flow }) => flow.length > depth && !/^use[A-Z]/.test(flow[depth]);
  placeRoleFiles(loose.filter(isRoleFile), { items, zoneOf, byWords: (path) => zoneInWords(stemOf(path), zones) });
  const wiring = wiringFiles(loose.filter((item) => !zoneOf.has(item.path)), { items, zoneOf, isRoleFile });

  const groups = new Map();
  for (const item of items) {
    const name = zoneOf.get(item.path) ?? (item.app ? APP : `(${item.layer}${wiring.has(item.path) ? '-wiring' : ''})`);
    groups.set(name, [...(groups.get(name) ?? []), item]);
  }
  return [...groups].map(([name, own]) => ({ name, items: own })).sort((a, b) => a.name.localeCompare(b.name));
};

// Gives each role file the zone all its users sit in, as long as one more finds its own; then the rest by their words.
const placeRoleFiles = (files, { items, zoneOf, byWords }) => {
  const usersOf = new Map();
  for (const { path, takes } of items) for (const taken of takes) usersOf.set(taken, [...(usersOf.get(taken) ?? []), path]);
  const settle = () => {
    let left = files.filter(({ path }) => !zoneOf.has(path));
    for (let before = Infinity; left.length < before; ) {
      before = left.length;
      for (const { path } of left) {
        const found = new Set((usersOf.get(path) ?? []).map((user) => zoneOf.get(user) ?? null));
        const [zone] = found;
        if (found.size === 1 && zone) zoneOf.set(path, zone);
      }
      left = left.filter(({ path }) => !zoneOf.has(path));
    }
    return left;
  };
  for (const { path } of settle()) {
    const zone = byWords(path);
    if (zone) zoneOf.set(path, zone);
  }
  settle();
};

// The root files that take from a zone, directly or through each other, and that no zone needs.
const wiringFiles = (loose, { items, zoneOf, isRoleFile }) => {
  const takesOf = new Map(items.map(({ path, takes }) => [path, takes]));
  const own = new Set(loose.map(({ path }) => path));
  const needed = new Set();
  const need = (path) => {
    for (const taken of takesOf.get(path) ?? []) {
      if (!own.has(taken) || needed.has(taken)) continue;
      needed.add(taken);
      need(taken);
    }
  };
  [...zoneOf.keys()].forEach(need);
  const reaches = (path, seen = new Set()) => {
    if (seen.has(path)) return false;
    seen.add(path);
    return (takesOf.get(path) ?? []).some((taken) => zoneOf.has(taken) || (own.has(taken) && reaches(taken, seen)));
  };
  return new Set(loose.filter((item) => !isRoleFile(item) && !needed.has(item.path) && reaches(item.path)).map(({ path }) => path));
};

// The zone whose words a file name holds: the one of most words, then the last in the name (useCartItemPrice → price).
const zoneInWords = (stem, zones) => {
  const words = wordsOf(stem);
  let found = null;
  for (const [key, zone] of zones) {
    if (PART_NAMES.has(key)) continue;
    const own = wordsOf(zone);
    const at = words.findLastIndex((_, index) => own.every((word, offset) => words[index + offset] === word));
    if (at < 0) continue;
    if (!found || own.length > found.size || (own.length === found.size && at > found.at)) found = { zone, size: own.length, at };
  }
  return found?.zone ?? null;
};

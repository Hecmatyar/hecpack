// module-contract: the contract a slice review accepted for a feature's modules (a `contract` block in its note,
// ../review/contract.mjs) holds in the code. A private name stays in its module; a piece of data is written and listened
// to only by its owner and has one owner in all the notes; two modules never take names from each other inside one
// layer; a link the contract calls wrong stays out, or, left in by the user, is struck off once it is gone; every name
// the contract points at is still there. A link no line names is no finding: the next review judges it. A feature with
// no block, or a draft alone, is not checked. The modules are those of the review's bundle, the contract's own holds
// lines first; data the reader cannot resolve is never reported.
//
// Every run looks through the files it covers, so a file outside the feature that takes a private name shows on its own
// edit. A wrong line of the note shows when the run covers the note or a file of the feature.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODE_FILE } from '../code/source.mjs';
import { contractBlocks, contractNames, holdsOf, parseContract, wrongLink } from '../review/contract.mjs';
import { featureModules, findFeature, layerName, matcherOf, projectOf, readNotes, UnknownFeature } from '../review/project.mjs';

const RULE = 'module-contract';

// The rule as project.mjs runs it: { root, layout, tree, graph, facts, rules, covered } → [{ rule, file, line, note }].
export const moduleContract = ({ covered, ...base }) => {
  const contracts = acceptedContracts(readNotes(base.root));
  if (!contracts.length) return [];
  const project = projectOf(base);
  return contracts.flatMap((contract) => contractFindings(project, contract, { contracts, covered }));
};

// The contract blocks of a note's text as the findings need them: [{ feature, modules, problems, draft, note, lineOf, at }],
// lineOf: the note's line of a line of the block (with a module: the one below it), at: the same as text.
export const contractsIn = (note, text) =>
  contractBlocks(text).map((block) => {
    const lines = block.text.split('\n').map((line) => line.trimEnd());
    const lineOf = (line, module) => block.line + Math.max(lines.indexOf(line, module ? Math.max(lines.indexOf(`module ${module}`), 0) : 0), 0);
    return { ...parseContract(block.text), draft: block.draft, note, lineOf, at: (line, module) => `«${line}», ${note}:${lineOf(line, module)}` };
  });

export const acceptedContracts = (notes) => notes.flatMap(({ file, text }) => contractsIn(file, text)).filter(({ draft }) => !draft);
export const hasContracts = (root) => acceptedContracts(readNotes(root)).length > 0;

// Everything the code says against a contract. contracts: the accepted ones of all the notes, for the owners.
export const contractFindings = (project, contract, { contracts = acceptedContracts(project.notes), covered = () => true } = {}) => {
  const map = contractMap(project, contract);
  const inCode = new Set(map?.modules.map(({ name }) => name));
  const isGone = ({ name, holds }) => !inCode.has(name) && !holds.length;
  const context = { project, map, covered, files: [...project.nodes.keys()].filter(covered), contract: { ...contract, modules: contract.modules.filter((module) => !isGone(module)) } };
  return [
    ...noteFindings(context, { contracts, contract, gone: contract.modules.filter(isGone) }),
    ...(map ? [...privateFindings(context), ...cycleFindings(context), ...dataFindings(context), ...wrongFindings(context)] : []),
  ];
};

// The feature's modules in the code as a bundle cuts them, or null when the code has no such feature.
export const contractMap = (project, contract) => {
  try {
    const feature = findFeature(project, contract.feature ?? '');
    return { ...featureModules(project, feature, { holds: holdsOf(contract) }), feature };
  } catch (error) {
    if (error instanceof UnknownFeature) return null;
    throw error;
  }
};

const finding = (file, line, note) => ({ rule: RULE, file, line, note });

// ---- The note ----------------------------------------------------------------------------------------

// What is wrong with a name the contract points at, or null.
export const nameProblem = ({ root, tree, facts, parsed }, { path, name }) => {
  const value = `${path}#${name}`;
  if (!tree.fileSet.has(path)) return `no file: ${value}`;
  const text = readFileSync(join(root, path), 'utf8');
  const known =
    parsed && CODE_FILE.test(path)
      ? facts(path).exports.some((item) => item.name === name) || new RegExp(`\\b(?:const|let|var|function\\*?|class|interface|type|enum)\\s+${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(text)
      : new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);
  return known ? null : `no such name: ${value}`;
};

const noteFindings = ({ project, map, covered }, { contracts, contract, gone }) => {
  const { note, feature, problems, lineOf } = contract;
  if (!covered(note) && ![...(map?.moduleOf.keys() ?? [])].some(covered) && !contractNames(contract).some(({ path }) => covered(path))) return [];
  const onLine = (line, text, module) => finding(note, lineOf(line, module), text);
  return [
    ...problems.map((problem) => onLine(`feature ${feature}`, problem)),
    ...(map ? gone.map(({ name }) => onLine(`module ${name}`, `the code of ${feature} has no module ${name}: give it holds lines or take it out`)) : [onLine(`feature ${feature}`, `the code has no feature ${feature}`)]),
    ...[...(map ? borderProblems(contract, map) : []), ...ownerProblems(contracts, contract)].map(({ module, line, text }) => onLine(line, text, module)),
    ...contractNames(contract).flatMap((named) => {
      const problem = nameProblem(project, named);
      return problem ? [onLine(named.line, `${problem} («${named.kind}» of ${named.module}): put its new place there, or take the line out`, named.module)] : [];
    }),
  ];
};

// A holds glob with no file of the feature or with one another module holds too, a wrong depends on no module.
const borderProblems = ({ feature, modules }, map) => {
  const paths = [...map.moduleOf.keys()];
  const names = new Set([...modules, ...map.modules].map(({ name }) => name));
  const holder = new Map();
  const problemOf = (module, glob) => {
    const taken = paths.filter(matcherOf([glob]));
    if (!taken.length) return `no file of ${feature} under it («holds» of ${module}): put its new path there, or take the line out`;
    const shared = taken.find((path) => (holder.get(path) ?? module) !== module);
    for (const path of taken) if (!holder.has(path)) holder.set(path, module);
    return shared ? `${shared} is held twice: ${holder.get(shared)}, ${module}; leave it to one` : null;
  };
  return modules.flatMap(({ name: module, holds, wrong }) => [
    ...holds.flatMap((glob) => {
      const text = problemOf(module, glob);
      return text ? [{ module, line: `holds ${glob}`, text }] : [];
    }),
    ...wrong.flatMap((value) => {
      const { link, to } = wrongLink(value);
      return link === 'depends' && !to.startsWith('@') && !names.has(to) ? [{ module, line: `wrong ${value}`, text: `${feature} has no module ${to}: name the one it became, or take the line out` }] : [];
    }),
  ]);
};

const ownersOf = (modules) => new Map(modules.flatMap(({ name, owns }) => owns.map((data) => [data, name])));

// Data that the accepted contract of another feature gives an owner too.
const ownerProblems = (contracts, { feature, modules }) =>
  modules.flatMap(({ name: module, owns }) =>
    owns.flatMap((data) => {
      const other = contracts.find((item) => item.feature !== feature && ownersOf(item.modules).has(data));
      const line = `owns ${data}`;
      return other ? [{ module, line, text: `${ownersOf(other.modules).get(data)} of ${other.feature} owns it already (${other.at(line)}): one of the two contracts loses the line` }] : [];
    }),
  );

// ---- The code ----------------------------------------------------------------------------------------

// Private names taken by any file outside their module, their types too.
const privateFindings = ({ project, map, files, contract: { modules, at } }) => {
  const owners = new Map(modules.flatMap((module) => module.private.map((value) => [value, module.name])));
  if (!owners.size) return [];
  return files.flatMap((path) =>
    project.takesOf(path).flatMap(({ name, path: declared, line }) => {
      const value = `${declared}#${name}`;
      const owner = owners.get(value);
      return owner && owner !== map.moduleOf.get(path) ? [finding(path, line, `${name} is private to ${owner} (${at(`private ${value}`, owner)}): take what ${owner} gives instead, or move this code into it`)] : [];
    }),
  );
};

// Two modules that take names from each other inside one layer, on the first of its imports the run covers; a lazy
// import closes none, and a pair the contract names neither of is not its business.
const cycleFindings = ({ project, map, files, contract: { modules } }) => {
  const { moduleOf, feature } = map;
  const layerOf = (path) => layerName(project, path, feature.key);
  const linksOf = (path) =>
    project
      .takesOf(path)
      .filter((item) => !item.type && !item.lazy && !item.forwards && moduleOf.has(path) && moduleOf.has(item.path) && moduleOf.get(path) !== moduleOf.get(item.path) && layerOf(path) === layerOf(item.path))
      .map((item) => ({ path, line: item.line, name: item.name, from: moduleOf.get(path), to: moduleOf.get(item.path), layer: layerOf(path) }));
  const every = [...moduleOf.keys()].flatMap(linksOf);
  const named = new Set(modules.map(({ name }) => name));
  const run = new Set(files);
  const seen = new Set();
  return every.flatMap((link) => {
    const key = [link.layer, ...[link.from, link.to].sort()].join('\0');
    const back = every.find((other) => other.from === link.to && other.to === link.from && other.layer === link.layer);
    if (!run.has(link.path) || !back || seen.has(key) || !(named.has(link.from) || named.has(link.to))) return [];
    seen.add(key);
    const said = ({ from, name, path, line }) => `${from} takes ${name} at ${path}:${line}`;
    return [finding(link.path, link.line, `a cycle inside ${link.layer}: ${said(link)}, ${said(back)}: move a name so that one way is left`)];
  });
};

// A write or a listener of owned data in any file outside its owner.
const dataFindings = ({ project, map, files, contract: { modules, at } }) => {
  const owners = ownersOf(modules);
  if (!owners.size) return [];
  return files.flatMap((path) =>
    project.dataAt(path).uses.flatMap(({ data, op, line }) => {
      const owner = owners.get(data);
      if (!owner || !['writes', 'listens'].includes(op) || owner === map.moduleOf.get(path)) return [];
      const owned = `${data}, owned by ${owner} (${at(`owns ${data}`, owner)})`;
      return [finding(path, line, op === 'writes' ? `writes ${owned}: call the action ${owner} gives` : `listens to ${owned}: take the data from ${owner}`)];
    }),
  );
};

// The links of the feature's modules a wrong line may name: [{ module, link, names, path, line }].
export const contractLinks = (project, map, files = [...map.moduleOf.keys()]) => {
  const callsOf = (path) => {
    if (map.moduleOf.has(path)) return [map.moduleOf.get(path)];
    return project.ownersOf(path).flatMap((key) => {
      const name = project.labels.get(key) ?? key;
      return [`@${name}`, `@${layerName(project, path, key)}/${name}`];
    });
  };
  return files.filter((path) => map.moduleOf.has(path)).flatMap((path) => {
    const module = map.moduleOf.get(path);
    return [
      ...project.takesOf(path).filter(({ type, forwards }) => !type && !forwards).map((item) => ({ module, link: 'depends', names: callsOf(item.path), path, line: item.line })),
      ...project.dataAt(path).uses.filter(({ op }) => ['reads', 'listens'].includes(op)).map(({ data, line }) => ({ module, link: 'reads', names: [data], path, line })),
    ];
  });
};

export const wrongUses = (links, module, value) => {
  const { link, to } = wrongLink(value);
  return links.filter((has) => has.module === module && has.link === link && has.names.includes(to));
};

// The links the contract calls wrong: one that is back, on each of its places, and one the user left that is gone.
const wrongFindings = ({ project, map, covered, files, contract: { modules, note, lineOf, at } }) => {
  if (!modules.some(({ wrong }) => wrong.length)) return [];
  const links = contractLinks(project, map);
  const run = new Set(files);
  return modules.flatMap(({ name, wrong }) =>
    wrong.flatMap((value) => {
      const uses = wrongUses(links, name, value);
      const { link, to, left } = wrongLink(value);
      const line = `wrong ${value}`;
      if (left) return uses.length || !(covered(note) || [...map.moduleOf.keys()].some(covered)) ? [] : [finding(note, lineOf(line, name), `the code has lost this link of ${name}: take « left» off the line, it then keeps the link out`)];
      const places = new Map(uses.filter(({ path }) => run.has(path)).map((use) => [`${use.path}:${use.line}`, use]));
      return [...places.values()].map((use) => finding(use.path, use.line, `${name} ${link} ${to}, a wrong link (${at(line, name)}): take it out; leaving it is the user's word`));
    }),
  );
};

// What `contract.mjs` does with a contract (its text: contract.mjs here, its rule: arch/moduleContract.mjs): takes the one
// a report gives into the feature's note, or checks it, or prints the lines of a file's module.
//
// A report gives a contract in one of three ways, the first found is taken:
//   a ```contract block        whole: a feature with no contract yet
//   <module> · add|remove <line> · <why>
//                             a change of the contract the note holds (its draft first), a line each, a list mark,
//                             `Contract:` and backquotes around a part allowed, <line> as the block writes it. `add does …`
//                             opens a module the contract lacks and rewords one it has, `remove module <name>` takes a
//                             module out with its lines. A fence with a language (```json) is not read
//   Contract: holds           the contract of the note as it stands
//
// A narrowed target (cart/files) goes into its feature's contract: the modules of its block replace those of their name
// or join them, the others stay.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { acceptedContracts, contractFindings, contractLinks, contractMap, contractsIn, wrongUses } from '../arch/moduleContract.mjs';
import { CODE_FILE } from '../code/source.mjs';
import { TYPESCRIPT_MISSING } from '../code/typescript.mjs';
import {
  acceptedBlock,
  blockText,
  changedModules,
  contractBlocks,
  contractBreaks,
  contractDeltas,
  deltaText,
  HOLDS,
  holdsOf,
  latestBlock,
  openDisputes,
  parseContract,
  unmarked,
  withContract,
  wrongLink,
} from './contract.mjs';
import { featureModules, findFeature, isTest, matcherOf, normalize, NOTES, UnknownFeature } from './project.mjs';

const LEFT_LINKS = 'wrong links the user leaves in the code:';
const CLOSED = 'wrong links the code does not have, fixed or mistyped; the line keeps them out:';
const section = (title, lines) => (lines.length ? [`contract: ${title}`, ...lines] : []);
const findingLines = (findings) => findings.map(({ file, line, note }) => `${file}:${line} ${note}`);

// The feature an argument names, its folder left out → { name, note, text }: its note, '' when there is none yet.
const noteOf = (project, asked) => {
  const first = asked.split('/')[0];
  const known = project.notes.find(({ key }) => key === normalize(first));
  const name = contractBlocks(known?.text ?? '').find(({ feature }) => feature && normalize(feature) === normalize(first))?.feature ?? project.labels.get(normalize(first)) ?? first;
  return { name, note: known?.file ?? `${NOTES}/${name}.md`, text: known?.text ?? `# ${name}\n` };
};

// What the check cannot see in this project, a line.
const blindLine = (project, map) => {
  const paths = [...(map?.moduleOf.keys() ?? [])];
  if (!project.parsed && paths.some((path) => CODE_FILE.test(path))) return [`contract: only files, names and holds lines are checked, no import: it ${TYPESCRIPT_MISSING}`];
  return paths.length && paths.every((path) => !CODE_FILE.test(path)) ? ['contract: only files, names, holds lines and SQL are checked: imports are read from JavaScript and TypeScript alone'] : [];
};

// The modules a report gives a feature: { modules, deltas }, or { problems }.
const reportedModules = ({ name, asked, report, inForce, latest }) => {
  const modulesIn = (block) => (block ? parseContract(block.text).modules : []);
  const part = asked.includes('/');
  const given = contractBlocks(report).find(({ feature }) => feature && (feature === asked || normalize(feature) === normalize(asked)));
  if (given) {
    const { modules, problems } = parseContract(given.text);
    // A narrowed map calls the root files of its folder (features); in the feature that name is another module.
    const roots = part ? modules.filter((module) => module.name.startsWith('(')).map((module) => `module ${module.name} is another one in ${name}: give this one a name of its own and holds lines`) : [];
    if (problems.length + roots.length) return { problems: ['contract: the block is wrong:', ...problems, ...roots] };
    if (!part) return { modules, deltas: [] };
    const own = new Map(modules.map((module) => [module.name, module]));
    const before = modulesIn(inForce);
    return { modules: [...before.map((module) => own.get(module.name) ?? module), ...modules.filter((module) => !before.some((item) => item.name === module.name))], deltas: [] };
  }
  const { deltas, problems } = contractDeltas(report);
  if (!deltas.length && !problems.length && !HOLDS.test(report)) {
    return { problems: [`contract: no block of ${asked} in the report, no \`<module> · add|remove <line>\` and no \`Contract: holds\``] };
  }
  if (!latest) return { problems: [`contract: ${name} has no contract to change, the report must give its block whole`] };
  const changed = changedModules(modulesIn(latest), deltas);
  const wrong = [...problems, ...changed.problems];
  return wrong.length ? { problems: ['contract: a change is wrong:', ...wrong] } : { modules: changed.modules, deltas };
};

// The contract a report gives as the note would hold it: { note, text, block, accepted, modules, deltas, gone, open, left,
// closed, map, findings }; of its wrong lines `open` those the code breaks, `left` those the user has left there before,
// `closed` those whose link went or never was; or { problems }.
const reportedContract = ({ project, feature: asked, report, date }, { dropGone = false } = {}) => {
  const { name, note, text: old } = noteOf(project, asked);
  const inForce = acceptedBlock(old, name);
  const made = reportedModules({ name, asked, report, inForce, latest: latestBlock(old, name) });
  if (made.problems) return made;

  // A file moved since the report: its holds line goes, the accepted contract's too.
  const isGone = (glob) => (/[*{]/.test(glob) ? !project.tree.files.some(matcherOf([glob])) : !existsSync(join(project.root, glob)));
  const gone = dropGone ? made.modules.flatMap((module) => module.holds.filter(isGone).map((glob) => `${module.name}: holds ${glob}`)) : [];
  const live = (modules) => (dropGone ? modules.map((module) => ({ ...module, holds: module.holds.filter((glob) => !isGone(glob)) })) : modules);
  const accepted = inForce && { feature: name, modules: live(parseContract(inForce.text).modules) };
  const given = { feature: name, modules: live(made.modules) };

  const map = contractMap(project, given);
  if (!map) return { problems: [`contract: the code has no feature ${name}`] };
  const links = given.modules.some(({ wrong }) => wrong.length) ? contractLinks(project, map) : [];
  const before = new Set((accepted?.modules ?? []).flatMap((module) => module.wrong.map((value) => `${module.name}: ${value}`)));
  const found = { open: [], left: [], closed: [] };
  const modules = given.modules.map((module) => ({
    ...module,
    wrong: module.wrong.map((typed) => {
      const value = unmarked(typed);
      const line = `${module.name}: ${value}`;
      if (!wrongUses(links, module.name, value).length) {
        if (!before.has(line)) found.closed.push(line);
        return value;
      }
      found[before.has(`${line} left`) ? 'left' : 'open'].push(line);
      return `${value} left`;
    }),
  }));
  const block = blockText({ feature: name, modules });
  const text = withContract(old, block, date);
  const contract = contractsIn(note, text).find(({ feature, draft }) => feature === name && !draft);
  if (contract.problems.length) return { problems: ['contract: the block is wrong:', ...contract.problems] };
  const contracts = [...acceptedContracts(project.notes).filter(({ feature }) => feature !== name), contract];
  const findings = contractFindings(project, contract, { contracts });
  // The findings on the note itself, by the line of the block each stands on: the block is not in the note yet.
  const wrong = findings.filter(({ file }) => file === note).map(({ line, note: said }) => `${said}: «${text.split('\n')[line - 1]}»`);
  return { ...found, note, text, block, accepted, modules, deltas: made.deltas, gone, map, wrong, broken: findingLines(findings.filter(({ file }) => file !== note)) };
};

// → { refused, lines, note, text }: text the whole new note, nothing written here.
export const acceptContract = ({ project, feature, report, date, answered = false, agreed = false }) => {
  const made = reportedContract({ project, feature, report, date }, { dropGone: true });
  if (made.problems) return { refused: true, lines: made.problems };
  if (made.wrong.length) return { refused: true, lines: ['contract: the block is wrong:', ...made.wrong] };
  const refusals = [
    ...section('goes against the accepted one; the user decides, then --agreed:', made.accepted && !agreed ? contractBreaks(made.accepted, made) : []),
    ...section('the report leaves these to the user; after the answer --answered:', answered ? [] : openDisputes(report)),
    ...section('wrong links the code still has; fix them first, or --agreed when the user leaves them:', agreed ? [] : made.open),
    ...section('the code breaks it today; fix these first:', made.broken),
  ];
  if (refusals.length) return { refused: true, lines: refusals };
  return {
    refused: false,
    note: made.note,
    text: made.text,
    lines: [
      `contract: ${feature}, ${made.modules.length} modules accepted in ${made.note}`,
      ...made.deltas.map((delta) => `contract: ${deltaText(delta)}`),
      ...made.gone.map((line) => `contract: dropped, its path is gone: ${line}`),
      ...section(CLOSED, made.closed),
      ...section(LEFT_LINKS, [...made.left, ...made.open]),
      ...blindLine(project, made.map),
    ],
  };
};

// What a report gives a feature against the code, nothing written: { refused, lines }.
export const checkReport = ({ project, feature, report, date }) => {
  const made = reportedContract({ project, feature, report, date });
  if (made.problems) return { refused: true, lines: made.problems };
  if (made.wrong.length + made.broken.length) return { refused: true, lines: [...section('the block is wrong:', made.wrong), ...section('the code breaks it today:', made.broken)] };
  return {
    refused: false,
    lines: [
      `contract: ${feature}, ${made.modules.length} modules of the report hold; nothing written`,
      ...section('wrong links the code has; accept waits for their fixes:', made.open),
      ...section(LEFT_LINKS, made.left),
      ...section(CLOSED, made.closed),
      ...blindLine(project, made.map),
    ],
  };
};

// The accepted contract of a feature against the code, a draft only named: { refused, lines }.
export const checkContract = ({ project, feature }) => {
  const { name, note, text } = noteOf(project, feature);
  const own = contractsIn(note, text).filter((contract) => contract.feature === name);
  const draft = own.find((contract) => contract.draft);
  const inForce = own.find((contract) => !contract.draft);
  if (!own.length) return { refused: true, lines: [`contract: no block of ${feature} in ${note}`] };
  const drafted = draft ? [`contract: ${name}, a draft of ${draft.modules.length} modules, not in force: nothing is held to it until accept`] : [];
  if (!inForce) return { refused: false, lines: drafted };
  const findings = contractFindings(project, inForce);
  if (findings.length) return { refused: true, lines: findingLines(findings) };
  const left = inForce.modules.flatMap((module) => module.wrong.filter((value) => wrongLink(value).left).map((value) => `${module.name}: ${unmarked(value)}`));
  return { refused: false, lines: [`contract: ${feature}, ${inForce.modules.length} modules hold`, ...section(LEFT_LINKS, left), ...drafted, ...blindLine(project, contractMap(project, inForce))] };
};

// The module each file sits in with that module's contract lines, a running review's draft first: [line].
export const fileLines = ({ project, files }) => {
  const byFeature = new Map();
  const loose = [];
  const tests = [];
  for (const path of files) {
    if (isTest(path)) tests.push(path);
    const owners = isTest(path) ? [] : project.ownersOf(path);
    for (const key of owners) byFeature.set(key, [...(byFeature.get(key) ?? []), path]);
    if (!owners.length && !isTest(path)) loose.push(path);
  }
  return [
    ...[...byFeature].flatMap(([key, paths]) => moduleLines(project, key, paths)),
    ...(loose.length ? [`no feature: ${loose.join(', ')}`] : []),
    ...(tests.length ? [`tests, in no module: ${tests.join(', ')}`] : []),
  ];
};

const moduleLines = (project, key, paths) => {
  const { name, text } = noteOf(project, project.labels.get(key) ?? key);
  const block = latestBlock(text, name);
  const contract = block && parseContract(block.text);
  const kind = block?.draft ? 'contract draft' : 'contract';
  const { moduleOf } = modulesFor(project, name, contract, paths);
  const byModule = new Map();
  for (const path of paths) byModule.set(moduleOf.get(path), [...(byModule.get(moduleOf.get(path)) ?? []), path]);
  return [...byModule].flatMap(([module, own]) => {
    const found = contract?.modules.find((item) => item.name === module);
    const [, , ...lines] = found ? blockText({ feature: name, modules: [found] }).split('\n') : [];
    return [
      `${name} · module ${module}`,
      ...own.map((path) => `  ${path}`),
      ...(found ? [`  ${kind}:`, ...lines.map((line) => `    ${line}`)] : [contract ? `  the ${kind} of ${name} has no module ${module}` : `  no contract of ${name}`]),
      '',
    ];
  });
};

// A file new since the feature was read, or a deleted one, still gets its module by its path.
const modulesFor = (project, name, contract, paths) => {
  try {
    return featureModules(project, findFeature(project, name), { holds: contract ? holdsOf(contract) : [], paths });
  } catch (error) {
    if (!(error instanceof UnknownFeature)) throw error;
    return { moduleOf: new Map() };
  }
};

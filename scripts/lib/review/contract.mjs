// The contract of a feature's modules: one fixed-shape block in its note (.claude/hecpack/features/<feature>.md). It
// holds only what a reader must judge: the links the code has are never stored, a bundle prints them fresh. A slice
// review's report gives it, `contract.mjs accept` puts it into the note, the `module-contract` rule of the architecture
// check holds the code to it, the next bundle prints it. This file is its text alone; what the code says to it is in
// arch/moduleContract.mjs, what accept refuses in accept.mjs. The fence is ```contract, then a fact a line, a kind and
// its value:
//
//   feature <name>            first line, the name the bundle takes
//   module <name>             opens a module, named as in the bundle or by its holds lines; the lines below are its own
//   does <phrase>             its responsibility, once
//   holds <glob>              files that are its own whatever their names say; * stays inside a folder, ** is any depth,
//                             a folder takes everything under it
//   reads <data>              a read the scripts cannot see in the code, and only such
//   private <path>#<name>     a name nothing outside the module may take
//   owns <data>               data only it writes and listens to; one owner a piece, in all the notes
//   wrong depends <module>    a link the code must not have: to a module of this feature, or @<feature> or
//   wrong reads <data>        @<layer>/<feature> for another; to data of another owner. While the code has it accept is
//                             closed; once it is gone the line stays and keeps it out. A breach of private or owns and a
//                             cycle inside one layer need no line, the scripts see them; a copy or a rule in two places
//                             they never see
//
// `accept` ends a wrong line with ` left` when the user leaves its link in the code: the rule is then silent while the
// link stands, and asks for the mark to go once it is gone. A line `draft` below the feature makes the block a draft:
// nothing is held to it until accept.
//
// <data> is named as the bundle's data table names it: store:<path>#<name>, query:<key>, endpoint:<path>, table:<name>,
// collection:<path>, storage:<key>; any other <kind>:<name> for what the table does not know.

export const HEADING = '## Contract';
const BLOCK = /^```contract\n([\s\S]*?)^```$/gm;
const SECTION = /\n*^## Contract(?: draft)?\n[\s\S]*?(?=^## |$(?![\s\S]))/gm;
export const LISTS = ['holds', 'reads', 'private', 'owns', 'wrong'];
// The lines only the user takes back: `reads` tells a reader what the scripts cannot, nothing is held to it.
const JUDGED = ['holds', 'private', 'owns', 'wrong'];
const LEFT = / left$/;
const NAME = /^[^\s#]+#[\w$]+$/;
const DATA = /^(?!store:)[a-z]+:\S+$/;

// The contract blocks of a text: [{ feature, draft, text, line }], text without its fence, line where its first line stands.
export const contractBlocks = (text) =>
  [...text.matchAll(BLOCK)].map((match) => {
    // A block a person indented reads the same.
    const block = match[1].split('\n').map((line) => line.trim()).join('\n').trimEnd();
    return { feature: /^feature (\S+)$/m.exec(block)?.[1] ?? null, draft: /^draft$/m.test(block), text: block, line: text.slice(0, match.index).split('\n').length + 1 };
  });

const emptyModule = (name) => ({ name, does: null, ...Object.fromEntries(LISTS.map((list) => [list, []])) });

// A block's text → { feature, modules: [{ name, does, holds, reads, private, owns, wrong }], problems: [text] }.
export const parseContract = (text) => {
  const problems = [];
  const modules = [];
  let feature = null;
  text.split('\n').forEach((line, index) => {
    if (!line.trim() || (line.trim() === 'draft' && feature && !modules.length)) return;
    const at = `line ${index + 1}: `;
    const [, kind, value] = /^(\w+) (\S.*)$/.exec(line.trim()) ?? [];
    const module = modules.at(-1);
    if (kind === 'feature' && !feature && !module) feature = value;
    else if (kind === 'module') {
      if (modules.some(({ name }) => name === value)) problems.push(`${at}module ${value} stands twice`);
      modules.push(emptyModule(value));
    } else if (kind === 'does' && module && !module.does) module.does = value;
    else if (LISTS.includes(kind) && module) {
      if (isValue(kind, value)) module[kind].push(value);
      else problems.push(`${at}not a ${kind} value: ${value}`);
    } else problems.push(`${at}not a contract line: ${line.trim()}`);
  });
  if (!feature) problems.push('no feature line');
  if (!modules.length) problems.push('no module');
  return { feature, modules, problems: [...problems, ...clashes(modules)] };
};

const isValue = (kind, value) => {
  if (kind === 'wrong') {
    const { link, to } = wrongLink(value);
    return !!link && isValue(link, to);
  }
  if (kind === 'depends') return /^[^\s/]\S*$/.test(value);
  if (kind === 'holds') return /^[^\s/]\S*$/.test(value) && !value.startsWith('..');
  if (kind === 'private') return NAME.test(value);
  return DATA.test(value) || (value.startsWith('store:') && NAME.test(value));
};

export const unmarked = (value) => value.replace(LEFT, '');

// The value of a wrong line → { link: 'depends' | 'reads', to, left }, left: the user left the link in the code.
export const wrongLink = (value) => {
  const [, link, to] = /^(depends|reads) (.+)$/.exec(unmarked(value)) ?? [];
  return { link, to, left: LEFT.test(value) };
};

// What the lines say against each other: a module with no duty, a private name or a piece of data under two modules.
const clashes = (modules) => {
  const twice = (kind) => {
    const held = new Map();
    for (const module of modules) for (const value of module[kind]) held.set(value, [...(held.get(value) ?? []), module.name]);
    return [...held].filter(([, by]) => by.length > 1);
  };
  return [
    ...modules.filter(({ does }) => !does).map(({ name }) => `module ${name} has no does line`),
    ...twice('private').map(([value, by]) => `${value} is private twice: ${by.join(', ')}`),
    ...twice('owns').map(([value, by]) => `${value} has two owners: ${by.join(', ')}`),
  ];
};

// Every name of the code the lines point at: [{ module, line, kind, path, name }], line as the block writes it.
export const contractNames = ({ modules }) =>
  modules.flatMap((module) =>
    ['private', 'owns', 'reads'].flatMap((kind) =>
      module[kind]
        .filter((value) => NAME.test(value) && (kind === 'private' || value.startsWith('store:')))
        .map((value) => {
          const [path, name] = value.replace(/^store:/, '').split('#');
          return { module: module.name, line: `${kind} ${value}`, kind, path, name };
        }),
    ),
  );

// The regrouping a contract gives the modules: [{ module, globs }].
export const holdsOf = ({ modules }) => modules.filter(({ holds }) => holds.length).map(({ name, holds }) => ({ module: name, globs: holds }));

export const blockText = ({ feature, modules }) =>
  [
    `feature ${feature}`,
    ...modules.flatMap((module) => [`module ${module.name}`, `does ${module.does}`, ...LISTS.flatMap((kind) => module[kind].map((value) => `${kind} ${value}`))]),
  ].join('\n');

// ---- The note ----------------------------------------------------------------------------------------

// A note without its contract sections, the draft's too, and without a block that stands outside them.
export const withoutContract = (note) => note.replace(SECTION, '\n').replace(BLOCK, '');

// A note with the block as its accepted contract, in place of the one it had and of a draft.
export const withContract = (note, text, date) =>
  [withoutContract(note).trimEnd(), '', HEADING, '', `Accepted ${date} by a slice review; it changes through \`contract.mjs accept\`.`, '', '```contract', text, '```', ''].join('\n');

// A feature's block in a note's text → { draft, text, line } or null: the draft of a running review, else the one in force.
export const latestBlock = (text, feature) => {
  const own = contractBlocks(text).filter((block) => block.feature === feature);
  return own.find(({ draft }) => draft) ?? own[0] ?? null;
};
export const acceptedBlock = (text, feature) => contractBlocks(text).find((block) => block.feature === feature && !block.draft) ?? null;

// ---- What a new contract takes back ------------------------------------------------------------------

// The lines the new contract drops or changes and what more its modules hold: [line]. Added names, data, modules and
// wrong lines are fine, and a name moved to another file is no change.
export const contractBreaks = (accepted, next) => {
  const before = judgedFacts(accepted);
  const after = judgedFacts(next);
  const known = new Set(accepted.modules.map(({ name }) => name));
  return [
    ...[...before].filter(([key]) => !after.has(key)).map(([, { line }]) => `- ${line}`),
    ...[...after].filter(([key, { module, kind }]) => kind === 'holds' && known.has(module) && !before.has(key)).map(([, { line }]) => `+ ${line}`),
  ];
};

// The judged facts by a key that leaves a name's file and a `left` mark out.
const judgedFacts = ({ modules }) =>
  new Map(
    modules.flatMap(({ name: module, does, ...lists }) =>
      [['does', does], ...JUDGED.flatMap((kind) => lists[kind].map((value) => [kind, unmarked(value)]))].map(([kind, value]) => [
        [module, kind, String(value).replace(/[^:#\s]*#/, '#')].join('\0'),
        { module, kind, line: `${module}: ${kind} ${value}` },
      ]),
    ),
  );

// ---- A report ----------------------------------------------------------------------------------------

// Blocks other scripts read: their lines are no change of the contract.
const TYPED_FENCE = /^```\w[^\n]*\n[\s\S]*?^```$/gm;
const DELTA = /^[\s>*-]*(?:`?Contract:[`*\s]*)?([^·]*\S) · `?(add|remove) (.*\S)\s*$/;
export const HOLDS = /^[\s>*`-]*Contract:[`*\s]*holds\b/m;
const DISPUTED = /\bdisputed[*_`]*\s*[:·](?!\s*none\b)/i;
// A finding that says nothing of a border or an owner: only FLOW ones may.
const PLAIN_FINDING = /^[\s>*_`|\d.-]*(?:BUG|CONTRADICTION|DRIFT|DEBT)\b/;
const bare = (text) => text.replace(/^`+|`+$/g, '').trim();

// The changes a report gives, a line each: { deltas: [{ module, add, kind, value }], problems: [text] }.
export const contractDeltas = (report) => {
  const deltas = [];
  const problems = [];
  for (const line of report.replace(TYPED_FENCE, '').split('\n')) {
    const [, name, change, rest] = DELTA.exec(line) ?? [];
    if (!name) continue;
    const module = bare(name);
    const [, kind, value] = /^(\w+) (\S.*)$/.exec(bare(rest.split(' · ')[0])) ?? [];
    if (/\s/.test(module) || !['module', 'does', ...LISTS].includes(kind)) problems.push(`not \`<module> · add|remove <a line of a contract>\`: ${line.trim()}`);
    else deltas.push({ module, add: change === 'add', kind, value });
  }
  return { deltas, problems };
};

export const deltaText = ({ module, add, kind, value }) => `${module} · ${add ? 'add' : 'remove'} ${kind} ${value}`;

// The modules of a contract after the changes: { modules, problems }.
export const changedModules = (before, deltas) => {
  const modules = new Map(before.map((module) => [module.name, { ...module }]));
  const problems = [];
  // First what opens a module, wherever its line stands.
  for (const { module: name, add, kind } of deltas) if (add && ['module', 'does'].includes(kind) && !modules.has(name)) modules.set(name, emptyModule(name));
  for (const delta of deltas) {
    const { module: name, add, kind, value } = delta;
    const module = modules.get(name);
    if (!module) problems.push(`no module ${name} in the contract, \`${name} · add does <phrase>\` opens one: ${deltaText(delta)}`);
    else if (kind === 'module') {
      if (!add) modules.delete(name);
    } else if (kind === 'does') {
      if (add) module.does = value;
    } else {
      const same = (has) => unmarked(has) === unmarked(value);
      const known = module[kind].some(same);
      if (add && !known) module[kind] = [...module[kind], value];
      if (!add && !known) problems.push(`no such line in the contract: ${deltaText(delta)}`);
      if (!add) module[kind] = module[kind].filter((has) => !same(has));
    }
  }
  return { modules: [...modules.values()], problems };
};

// The lines of a report that leave a border or an owner to the user, its contract block and plain findings aside.
export const openDisputes = (report) =>
  report
    .replace(BLOCK, '')
    .split('\n')
    .filter((line) => DISPUTED.test(line) && !PLAIN_FINDING.test(line))
    .map((line) => line.trim());

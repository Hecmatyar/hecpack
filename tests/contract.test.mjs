import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseOptions, run } from '../scripts/contract.mjs';
import { contractFindings, contractsIn } from '../scripts/lib/arch/moduleContract.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { contractBreaks, contractDeltas, openDisputes, parseContract, withContract, withoutContract } from '../scripts/lib/review/contract.mjs';
import { featureModules, findFeature, loadProject } from '../scripts/lib/review/project.mjs';

const skip = !loadTypeScript(process.cwd()) && 'no TypeScript package to parse with (npm i -g typescript or HECPACK_TYPESCRIPT)';
const NOTE = '.claude/hecpack/features/notes.md';
const STORE = 'store:src/features/notes/records/useNotes.ts#useNotes';

const put = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

// Three modules: the list takes from the editor, both use the store of records, a page of another feature opens the list.
const CODE = {
  'package.json': JSON.stringify({ name: 'notes', dependencies: { zustand: '5.0.0' } }),
  'src/features/notes/records/useNotes.ts': "import { create } from 'zustand';\n\nexport const useNotes = create(() => ({ rows: [] }));\nexport const setRows = (rows) => useNotes.setState({ rows });\n",
  'src/features/notes/editor/save.ts': "import { setRows } from '../records/useNotes';\n\nexport const save = (row: string) => setRows([row]);\nexport const clean = (row: string) => row.trim();\n",
  'src/features/notes/editor/open.ts': "import { clean } from './save';\n\nexport const open = () => clean('x');\n",
  'src/features/notes/list/rows.ts': "import { save } from '../editor/save';\nimport { useNotes } from '../records/useNotes';\n\nexport const rows = () => useNotes.getState().rows;\nexport const add = () => save('x');\n",
  'src/features/home/home.ts': "import { rows } from '../notes/list/rows';\n\nexport const home = () => rows();\n",
};

const repo = (t, files = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  put(root, { ...CODE, ...files });
  return root;
};
const block = (...lines) => ['```contract', 'feature notes', ...lines, '```', ''].join('\n');
const RECORDS = ['module records', 'does keeps the rows', `owns ${STORE}`];
const EDITOR = ['module editor', 'does saves a row', 'private src/features/notes/editor/save.ts#clean'];
const LIST = ['module list', 'does shows the rows'];
const WHOLE = block(...EDITOR, ...LIST, ...RECORDS);
const noteWith = (text) => withContract('# Notes\n\nThe rows of the user.\n', text.replace(/^`{3}.*\n?/gm, '').trimEnd(), '2030-01-02');

const accept = (root, report, flags = {}, feature = 'notes') => {
  put(root, { 'tmp/report.md': report });
  return run({ root, command: 'accept', feature, report: join(root, 'tmp/report.md'), date: '2030-01-02', ...flags });
};
const check = (root, report, feature = 'notes') => {
  if (report) put(root, { 'tmp/report.md': report });
  return run({ root, command: 'check', feature, report: report ? join(root, 'tmp/report.md') : null, date: '2030-01-02' });
};
const note = (root) => readFileSync(join(root, NOTE), 'utf8');

test('a report\'s block goes into a new note, check holds it, lines shows a file its module', { skip }, (t) => {
  const root = repo(t);
  assert.deepEqual(check(root), { exitCode: 1, lines: [`contract: no block of notes in ${NOTE}`] });
  assert.deepEqual(check(root, WHOLE), { exitCode: 0, lines: ['contract: notes, 3 modules of the report hold; nothing written'] });
  assert.ok(!existsSync(join(root, NOTE)));
  assert.deepEqual(accept(root, `# Report\n\n${WHOLE}`), { exitCode: 0, lines: [`contract: notes, 3 modules accepted in ${NOTE}`, `contract: a new note, git add ${NOTE}`] });
  assert.match(note(root), /^# notes\n\n## Contract\n\nAccepted 2030-01-02 .*\n\n`{3}contract\nfeature notes\nmodule editor\n/);
  assert.deepEqual(check(root), { exitCode: 0, lines: ['contract: notes, 3 modules hold'] });
  const { lines } = run({ root, command: 'lines', files: ['src/features/notes/editor/save.ts', 'package.json', 'src/features/notes/editor/save.test.ts'] });
  assert.deepEqual(lines, [
    'notes · module editor',
    '  src/features/notes/editor/save.ts',
    '  contract:',
    '    does saves a row',
    '    private src/features/notes/editor/save.ts#clean',
    '',
    'no feature: package.json',
    'tests, in no module: src/features/notes/editor/save.test.ts',
  ]);
});

test('what the code breaks refuses it, no flag opens that; a wrong block names its lines', { skip }, (t) => {
  const root = repo(t);
  put(root, { 'src/features/notes/list/more.ts': "import { clean } from '../editor/save';\nimport { useNotes } from '../records/useNotes';\n\nexport const more = () => useNotes((state) => state.rows).map(clean);\n" });
  const { exitCode, lines } = accept(root, WHOLE, { agreed: true, answered: true });
  assert.equal(exitCode, 1);
  assert.equal(lines[0], 'contract: the code breaks it today; fix these first:');
  assert.match(lines[1], /^src\/features\/notes\/list\/more\.ts:1 clean is private to editor \(«private .*», \.claude\/hecpack\/features\/notes\.md:\d+\)/);
  assert.match(lines[2], /^src\/features\/notes\/list\/more\.ts:4 listens to store:.*, owned by records/);
  assert.equal(lines.length, 3);
  assert.ok(!existsSync(join(root, NOTE)));

  const wrong = accept(root, block('module editor', 'does saves', 'private src/features/notes/editor/save.ts#gone', 'module ghost', 'does nothing'));
  assert.equal(wrong.exitCode, 1);
  assert.equal(wrong.lines[0], 'contract: the block is wrong:');
  assert.match(wrong.lines.join('\n'), /the code of notes has no module ghost.*«module ghost»\n.*no such name: src\/features\/notes\/editor\/save\.ts#gone/);
  assert.match(accept(root, block('module editor', 'keeps nothing')).lines.join('\n'), /not a contract line: keeps nothing\nmodule editor has no does line/);
  assert.match(accept(root, '# Nothing of a contract').lines[0], /^contract: no block of notes in the report/);
});

test('a later report changes lines; taking one back is the user\'s word, so is an open dispute', { skip }, (t) => {
  const root = repo(t, { [NOTE]: noteWith(WHOLE) });
  const added = accept(root, '- Contract: `list · add private src/features/notes/list/rows.ts#add` · only the list uses it\n');
  assert.deepEqual(added.lines, [`contract: notes, 3 modules accepted in ${NOTE}`, 'contract: list · add private src/features/notes/list/rows.ts#add']);
  assert.match(note(root), /^# Notes\n\nThe rows of the user\.\n\n## Contract\n/);
  assert.match(note(root), /does shows the rows\nprivate src\/features\/notes\/list\/rows\.ts#add\n/);

  const back = 'editor · remove private src/features/notes/editor/save.ts#clean · all may use it\n';
  assert.deepEqual(accept(root, back), { exitCode: 1, lines: ['contract: goes against the accepted one; the user decides, then --agreed:', '- editor: private src/features/notes/editor/save.ts#clean'] });
  assert.equal(accept(root, back, { agreed: true }).exitCode, 0);
  assert.doesNotMatch(note(root), /#clean/);

  const open = 'list · add does shows the rows\n- disputed: who owns the filter\n';
  assert.deepEqual(accept(root, open), { exitCode: 1, lines: ['contract: the report leaves these to the user; after the answer --answered:', '- disputed: who owns the filter'] });
  assert.equal(accept(root, open, { answered: true }).exitCode, 0);
  assert.equal(accept(root, 'Contract: holds\n').exitCode, 0);
  assert.match(accept(root, 'list · remove owns table:rows · gone\n').lines.join('\n'), /^contract: a change is wrong:\nno such line in the contract: list · remove owns table:rows$/);
});

test('a wrong link closes accept while the code has it; left by the user it is marked until it is gone', { skip }, (t) => {
  const root = repo(t, { [NOTE]: noteWith(WHOLE) });
  const report = 'list · add wrong depends editor · the list must not save\n';
  assert.deepEqual(accept(root, report).lines, ['contract: wrong links the code still has; fix them first, or --agreed when the user leaves them:', 'list: depends editor']);
  assert.deepEqual(check(root, report).lines.slice(1), ['contract: wrong links the code has; accept waits for their fixes:', 'list: depends editor']);
  assert.deepEqual(accept(root, report, { agreed: true }).lines.slice(-2), ['contract: wrong links the user leaves in the code:', 'list: depends editor']);
  assert.match(note(root), /^wrong depends editor left$/m);
  assert.deepEqual(check(root), { exitCode: 0, lines: ['contract: notes, 3 modules hold', 'contract: wrong links the user leaves in the code:', 'list: depends editor'] });

  put(root, { 'src/features/notes/list/rows.ts': "import { useNotes } from '../records/useNotes';\n\nexport const rows = () => useNotes.getState().rows;\n" });
  assert.match(check(root).lines[0], /the code has lost this link of list: take « left» off the line/);
  assert.equal(accept(root, 'Contract: holds\n').exitCode, 0);
  assert.match(note(root), /^wrong depends editor$/m);
  put(root, { 'src/features/notes/list/rows.ts': CODE['src/features/notes/list/rows.ts'] });
  assert.match(check(root).lines[0], /^src\/features\/notes\/list\/rows\.ts:1 list depends editor, a wrong link/, 'back again');
});

test('holds regroups the modules; a part of the feature changes its own modules; a gone path is dropped', { skip }, (t) => {
  const root = repo(t, { [NOTE]: noteWith(WHOLE) });
  const apart = 'opening · add does opens a note\nopening · add holds src/features/notes/editor/open.ts\n';
  assert.match(accept(root, apart).lines[1], /editor\/open\.ts:1 clean is private to editor/, 'the file is another module\'s now');
  assert.equal(accept(root, `${apart}editor · remove private src/features/notes/editor/save.ts#clean\n`, { agreed: true }).exitCode, 0);
  assert.equal(run({ root, command: 'lines', files: ['src/features/notes/editor/open.ts'] }).lines[0], 'notes · module opening');

  put(root, { [NOTE]: noteWith(block(...LIST, ...RECORDS, 'module old', 'does moved', 'holds src/features/notes/editor', 'holds src/features/notes/gone.ts')) });
  assert.match(check(root).lines[0], /no file of notes under it \(«holds» of old\)/);
  assert.match(accept(root, 'Contract: holds\n').lines.join('\n'), /contract: dropped, its path is gone: old: holds src\/features\/notes\/gone\.ts/);

  const part = ['```contract', 'feature notes/list', 'module list', 'does shows and filters the rows', '```'].join('\n');
  assert.deepEqual(accept(root, part, {}, 'notes/list').lines[1], '- list: does shows the rows');
  assert.equal(accept(root, part, { agreed: true }, 'notes/list').exitCode, 0);
  assert.match(note(root), /module list\ndoes shows and filters the rows\nmodule records\ndoes keeps the rows\n/);
  assert.match(accept(root, part.replace('module list', 'module (features)'), {}, 'notes/list').lines[1], /module \(features\) is another one in notes/);
});

test('the arch rule: silent without a block and for a draft, a cycle and another feature\'s claim on the same data', { skip }, (t) => {
  const findings = (root) => {
    const project = loadProject(root);
    return project.notes.flatMap(({ file, text }) => contractsIn(file, text)).filter(({ draft }) => !draft).flatMap((contract) => contractFindings(project, contract));
  };
  const root = repo(t, { [NOTE]: noteWith(WHOLE).replace('feature notes', 'feature notes\ndraft') });
  put(root, { 'src/features/notes/editor/back.ts': "import { rows } from '../list/rows';\n\nexport const back = () => rows();\n" });
  assert.deepEqual(findings(root), []);
  assert.match(check(root).lines[0], /^contract: notes, a draft of 3 modules, not in force/);

  put(root, { [NOTE]: noteWith(WHOLE) });
  assert.deepEqual(findings(root).map(({ rule, file, line }) => [rule, file, line]), [['module-contract', 'src/features/notes/editor/back.ts', 1]]);
  assert.match(findings(root)[0].note, /^a cycle inside features: editor takes rows at .*, list takes save at /);

  rmSync(join(root, 'src/features/notes/editor/back.ts'));
  put(root, { '.claude/hecpack/features/home.md': `# Home\n\n${['```contract', 'feature home', 'module home', 'does opens', 'holds src/features/home/home.ts', `owns ${STORE}`, '```'].join('\n')}\n` });
  assert.match(findings(root).map(({ note: said }) => said).join('\n'), /records of notes owns it already/);
});

test('without TypeScript names and files are still checked, and it says what is not', (t) => {
  const root = repo(t);
  put(root, { 'report.md': WHOLE, 'wrong.md': block('module editor', 'does saves', 'private src/features/notes/editor/save.ts#gone') });
  const env = { ...process.env, PATH: '/nonexistent', NODE_PATH: '', HECPACK_TYPESCRIPT: '' };
  const cli = (...args) => execFileSync(process.execPath, [new URL('../scripts/contract.mjs', import.meta.url).pathname, ...args, '--project', root], { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(cli('accept', 'notes', 'report.md'), /3 modules accepted[^]*only files, names and holds lines are checked, no import/);
  assert.throws(() => cli('accept', 'notes', 'wrong.md'), (error) => error.status === 1 && /no such name: .*#gone/.test(error.stderr));
  assert.throws(() => cli('accept', 'notes'), (error) => error.status === 2 && /usage: contract\.mjs accept/.test(error.stderr));
});

test('the text of a contract: indented lines, clashes, what goes back, the changes and disputes of a report', () => {
  const { modules, problems } = parseContract('feature notes\n\nmodule a\n  does one\n  owns table:rows\n\nmodule b\n  does two\n  owns table:rows\n  owns nothing');
  assert.deepEqual(modules.map(({ name, does, owns }) => [name, does, owns]), [['a', 'one', ['table:rows']], ['b', 'two', ['table:rows']]]);
  assert.deepEqual(problems, ['line 10: not a owns value: nothing', 'table:rows has two owners: a, b']);

  const contract = (...lines) => parseContract(['feature notes', 'module a', 'does one', ...lines].join('\n'));
  assert.deepEqual(contractBreaks(contract('private a.ts#x', 'reads table:y'), contract('private moved/a.ts#x', 'owns table:z')), [], 'a moved name, a new line and a lost read');
  assert.deepEqual(contractBreaks(contract('wrong depends b left'), contract('wrong depends b')), []);
  assert.deepEqual(contractBreaks(contract('owns table:z'), contract('holds src/a/**')), ['- a: owns table:z', '+ a: holds src/a/**']);

  const { deltas, problems: wrong } = contractDeltas('- `a · add private x.ts#y` · why\n* a · remove module a\n\n```json\na · add owns table:t\n```\na · add banana split\n');
  assert.deepEqual(deltas.map(({ module, add, kind, value }) => [module, add, kind, value]), [['a', true, 'private', 'x.ts#y'], ['a', false, 'module', 'a']]);
  assert.equal(wrong.length, 1);
  assert.deepEqual(openDisputes('- disputed: none\n- BUG a.ts:1 disputed: a plain finding\n- FLOW a → b · disputed: who owns it\n'), ['- FLOW a → b · disputed: who owns it']);

  const text = withContract('# Notes\n\nText.\n\n## Contract draft\n\nold\n\n## Links\n\nmore\n', 'feature notes', '2030-01-02');
  assert.equal(withoutContract(text).includes('feature notes'), false);
  assert.match(text, /Text\.\n[^]*## Links\n\nmore\n[^]*## Contract\n/);
  assert.doesNotMatch(text, /old/);
});

test('without layers a folder is a feature once its note stands: its files are found, held and listed', { skip }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  put(root, {
    'package.json': '{ "name": "tool", "type": "module" }',
    'lib/parse/words.mjs': 'export const words = (text) => text.split(LIMIT);\nexport const LIMIT = 9;\n',
    'lib/print/print.mjs': "import { words } from '../parse/words.mjs';\n\nexport const print = (text) => words(text);\n",
    'main.mjs': "import { print } from './lib/print/print.mjs';\n\nprint('x');\n",
  });
  const report = (name) => ['```contract', 'feature parse', `module ${name}`, 'does splits a text', 'private lib/parse/words.mjs#LIMIT', '```'].join('\n');
  const [, module] = /^parse · module (\S+)$/.exec(run({ root, command: 'lines', files: ['lib/parse/words.mjs'] }).lines[0]) ?? [];
  assert.equal(module, undefined, 'no slice, no note: no feature takes it');
  const { modules } = featureModules(loadProject(root), findFeature(loadProject(root), 'parse'));
  assert.equal(accept(root, report(modules[0].name), {}, 'parse').exitCode, 0);
  assert.equal(run({ root, command: 'lines', files: ['lib/parse/words.mjs'] }).lines[0], `parse · module ${modules[0].name}`);
  put(root, { 'lib/print/print.mjs': "import { LIMIT } from '../parse/words.mjs';\n\nexport const print = LIMIT;\n" });
  assert.match(check(root, null, 'parse').lines[0], /^lib\/print\/print\.mjs:1 LIMIT is private to/);
});

test('the options', (t) => {
  const root = repo(t);
  assert.throws(() => parseOptions([], root), /expected accept/);
  assert.throws(() => parseOptions(['accept', 'notes'], root), /expected accept/);
  assert.throws(() => parseOptions(['accept', 'notes', 'none.md'], root), /no report: none\.md/);
  assert.throws(() => parseOptions(['check', 'notes', '--agreed'], root), /go with accept/);
  assert.deepEqual(parseOptions(['lines', 'src/features/home/home.ts', '--project', root], root).files, ['src/features/home/home.ts']);
});

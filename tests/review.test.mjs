// review.mjs without panes: the readings, their briefs, the index, the files before a builder, the record and the coverage.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { run as cutBundle } from '../scripts/bundle.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { bugsBrief, continueBrief, readBrief } from '../scripts/lib/review/briefs.mjs';
import { contractBlocks, contractDeltas, parseContract } from '../scripts/lib/review/contract.mjs';
import { reviewsIn } from '../scripts/lib/review/coverage.mjs';
import { questionsOf } from '../scripts/lib/review/questions.mjs';
import { addAfter, addNote, showText, tableText, workIn } from '../scripts/lib/review/record.mjs';
import { findingsOf, notReachedOf } from '../scripts/lib/review/reports.mjs';
import { projectSlug } from '../scripts/lib/usage.mjs';
import { parseOptions, run } from '../scripts/review.mjs';
import { PLUGIN, scratch } from './helpers.mjs';

const F = 'tmp/handoff/slice-cart';
const BUNDLE = `# Slice bundle: cart

Base: abc1234 · 4 code files in the feature
Level: feature · judge the whole
Scope: whole, named by the user; no diff
Out of scope, never judged: \`src/cart/old/**\` (2 files of the feature)

## Contract: none accepted

## Data

- endpoint:/api/cart · owns? (features)
  writes: (features) src/cart/api.ts:4
  listens: (features) src/cart/api.ts:9
- storage:cart · owns? (features)
  writes: (features) src/cart/store.ts:2

## Code

#### src/cart/api.ts
#### src/cart/store.ts
`;
const lineOf = (n, of, level = 'feature', feature = 'cart') => `tmp/handoff/slice-${feature}/slice-${feature}-${n}-bundle.md ~40k tokens · ${feature} ${n}/${of} · ${level} · m${n} · 4 files, 1 changed`;

const project = (t, files = {}, { git = false } = {}) => {
  const root = scratch();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) put(path, text);
  const call = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  if (git) {
    call('init', '-q');
    call('add', '-A');
    call('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  }
  const review = async (...argv) => {
    const { exitCode, lines } = await run(parseOptions([...argv, '--project', root], root));
    return { exitCode, text: lines.join('\n') };
  };
  return { root, put, review, read: (path) => readFileSync(join(root, path), 'utf8') };
};
const one = { [`${F}/bundles.txt`]: lineOf(1, 1), [`${F}/slice-cart-1-bundle.md`]: BUNDLE };
const two = { [`${F}/bundles.txt`]: `${lineOf(1, 2)}\n${lineOf(2, 2)}\n`, [`${F}/slice-cart-1-bundle.md`]: BUNDLE, [`${F}/slice-cart-2-bundle.md`]: BUNDLE.replaceAll('src/cart/', 'src/till/') };

// ---- Briefs ------------------------------------------------------------------------------------------

const RUN = { feature: 'cart', base: 'abc1234', words: 'the cart', level: 'feature', whole: true, out: [], report: `${F}/read-1.md` };
const KNOWN = { bundle: 'b.md', settled: ['the coupon stays'], debts: ['d.md:4 · one'], twins: [{ copy: 'a', original: 'b' }], asked: [{ id: 'auth/read-1 Q2', words: 'who clears it' }] };
const fenced = (text, title) => /^`{3}\n([\s\S]*?)^`{3}$/m.exec(text.slice(text.indexOf(`## ${title}`)))[1];

test('every shape a brief shows is one its parser reads', () => {
  const brief = readBrief({ ...RUN }, { ...KNOWN, modules: 'm1', of: '1 of 2', contract: null });
  const [finding] = findingsOf(fenced(brief, 'A finding'));
  assert.deepEqual([finding.n, finding.class, finding.severity, finding.size, finding.mark, finding.place], [4, 'BUG', 'high', 'quick', 'clear', 'src/cart/total.ts:12']);
  const left = notReachedOf(fenced(brief, 'Not reached'));
  assert.deepEqual(left.items.map(({ type, rests, files }) => [type, rests, files.length]), [['reading', '4', 2], ['device', 'offer · holds one price', 0]]);
  const [block] = contractBlocks(brief);
  const contract = parseContract(block.text);
  assert.deepEqual([contract.problems, contract.modules.map(({ name }) => name)], [[], ['cart', 'till']]);

  const asked = [...brief.matchAll(/`(Q\d · [^`]+)`/g)].map(([, line]) => line.replace('<name>', 'auth'));
  assert.equal(asked.length, 3);
  assert.deepEqual(questionsOf([{ slug: 'cart', reports: [{ name: 'read-1', text: asked.join('\n') }] }]).of('cart').open.map(({ status }) => status), ['contract', 'whole', 'feature:auth']);
  const answer = /`(auth\/read-1 Q2 · decided[^`]+)`/.exec(brief)[1];
  const questions = questionsOf([{ slug: 'cart', reports: [{ name: 'read-1', text: answer }] }, { slug: 'auth', reports: [{ name: 'read-1', text: 'Q2 · feature:cart · who clears it' }] }]);
  assert.equal(questions.of('auth').open.length, 0);
  assert.deepEqual(contractDeltas('cart · add private src/cart/a.ts#x · read outside').problems, []);
});

test('a brief says its pass first, only what this run has, and nothing undefined', () => {
  const every = [
    ...['module', 'flow', 'feature'].flatMap((level) => [null, 'draft', 'accepted'].flatMap((contract) => [undefined, 'm1'].flatMap((modules) => [false, true].map((inPane) => readBrief({ ...RUN, level, inPane }, { bundle: 'b.md', contract, modules, of: modules && '1 of 2' }))))),
    bugsBrief(RUN, { bundle: 'b.md', contract: 'accepted' }),
    continueBrief(RUN, { from: 'read-1.md', items: ['N1 · x'], next: 5 }),
  ];
  for (const brief of every) {
    assert.match(brief, /^(?:READ|CONTINUE) cart(?: · modules m1)?(?: · bugs only)?\n/);
    assert.doesNotMatch(brief, /undefined|null|\n{3}|\[object|, and\s*\./);
    assert.doesNotMatch(brief, /Settled by the user|On record as open|Twins:/);
  }
  assert.match(readBrief(RUN, KNOWN), /## Settled by the user[\s\S]*- the coupon stays\n[\s\S]*- d\.md:4 · one\n[\s\S]*- `a` = `b`\n[\s\S]*- auth\/read-1 Q2 · who clears it/);
  assert.match(readBrief({ ...RUN, inPane: true }, KNOWN), /Your last message is the report/);
  assert.doesNotMatch(readBrief({ ...RUN, level: 'module' }, { bundle: 'b.md', contract: null }), /## The contract/);
  assert.match(continueBrief(RUN, { from: 'r', items: ['x'], next: 5 }), /numbered on from 5;/);
});

// ---- Readings ----------------------------------------------------------------------------------------

test('packs: a line a reading, with whether a second one pays', async (t) => {
  const { review, put } = project(t, one);
  put('all.txt', `bundle: a note\n${lineOf(1, 1)}\n${lineOf(1, 1, 'module')}\n`);
  const { text } = await review('packs', 'all.txt');
  const lines = text.split('\n');
  assert.equal(lines[0], `1 · cart · ~40k tokens · feature · m1 · ${F}/slice-cart-1-bundle.md · bugs: yes (it writes and listens to endpoint:/api/cart)`);
  assert.match(lines[1], /^2 · .* · bugs: no \(one module\)$/);
  put('none.txt', 'nothing\n');
  await assert.rejects(review('packs', 'none.txt'), /no line of a bundle/);
});

test('read: the brief of a pack with what is known of the feature; --save writes it', async (t) => {
  const { review, put, read } = project(t, two);
  put('.claude/hecpack/review/settled.md', '## Every feature\n- not released\n\n## cart\n- keeps its coupon\n\n## auth\n- no\n');
  put('.claude/hecpack/review/held.md', '## cart\n- a rare race\n');
  const { text } = await review('read', 'cart', '--pack', '2', '--words', 'the  cart\nonly');
  assert.match(text, /^READ cart · modules m2\nBundle: tmp\/handoff\/slice-cart\/slice-cart-2-bundle\.md \(2 of 2\)\n/);
  assert.match(text, /Base: abc1234\nScope, in the user's words: «the cart only»\. Left out \(context, never judged\): `src\/till\/old\/\*\*`\./);
  assert.match(text, /- not released\n- keeps its coupon\n/);
  assert.match(text, /- \.claude\/hecpack\/review\/held\.md:2 · a rare race/);
  assert.doesNotMatch(text, /- no\n/);

  const saved = await review('read', 'cart', '--pack', '1', '--bugs', '--words', 'x', '--save');
  assert.equal(saved.text, `brief: ${F}/read-1-bugs-brief.md\nreport: ${F}/read-1-bugs.md`);
  assert.match(read(`${F}/read-1-bugs-brief.md`), /^READ cart · modules m1 · bugs only\n/);
  await assert.rejects(review('read', 'cart', '--words', 'x'), /--pack: 1 to 2/);
  await assert.rejects(review('read', 'cart', '--pack', '1'), /--words/);
  await assert.rejects(review('read', 'auth', '--words', 'x'), /no bundle of auth in tmp\/handoff\/slice-auth\/bundles\.txt/);
  put(`${F}/read-1.md`, 'DONE');
  await assert.rejects(review('read', 'cart', '--pack', '1', '--words', 'x'), /read-1\.md is there/);
});

test('continue: only what a reading settles goes on, under the next numbers and a name of its own', async (t) => {
  const { review, put } = project(t, one);
  put(`${F}/read-1.md`, 'PARTIAL · cart\n\n3. DEBT · `a.ts:1` · x · quick · clear\n\nNot reached:\n- N1 · reading · the lock · files: `src/lock.ts`\n- N2 · device · the price\n');
  const { text } = await review('continue', 'cart', `${F}/read-1.md`);
  assert.match(text, /^CONTINUE cart\n/);
  assert.match(text, /- N1 · the lock · files: `src\/lock\.ts`\n/);
  assert.doesNotMatch(text, /N2 · the price/);
  assert.match(text, /numbered on from 4;/);
  assert.match(text, /Report: tmp\/handoff\/slice-cart\/read-1-more\.md/);
  put(`${F}/read-1-more.md`, 'DONE\n\nNot reached:\n- N1 · user · the wording\n');
  await assert.rejects(review('continue', 'cart', 'read-1-more'), /no reading settles what is left: N1 user: the wording/);
  assert.match((await review('continue', 'cart', 'read-1')).text, /read-1-more-2\.md/);
  put(`${F}/read-1.md`, 'DONE\n');
  await assert.rejects(review('continue', 'cart', 'read-1'), /says nothing of «Not reached»/);
});

// ---- Findings ----------------------------------------------------------------------------------------

const FIRST = 'DONE · cart\n\n1. BUG (high) · `src/cart/api.ts:4` · lost save · quick · clear\n2. DEBT · `src/cart/a.ts:1` · dead · quick · held: rare\n\nQ1 · feature:auth · who clears it\n\nNot reached:\n- N1 · device · cold start\n';
const SECOND = 'DONE · cart\n\n1. DRIFT · `api.ts:9` · two sums · large · disputed: which wins · a or b · a\n2. BUG · `x.ts:1` · y · known: `d.md:4`\n\nNot reached: none\n';

test('findings: the index by mark, the open points, one file in two reports; what looks like a finding is told', async (t) => {
  const { review, put } = project(t, two);
  put(`${F}/read-1.md`, FIRST);
  put(`${F}/read-2.md`, `${SECOND}\nBUG in the retry too: ` + 'see `src/r.ts:1`\n');
  put('tmp/handoff/slice-auth/bundles.txt', lineOf(1, 1, 'feature', 'auth'));
  put('tmp/handoff/slice-auth/read-1.md', 'Q4 · feature:cart · is it kept\n');
  const { text } = await review('findings', 'cart');
  assert.match(text, /^# cart · findings: read-1 2, read-2 2\n/);
  assert.match(text, /\n## clear\nread-1 1 · BUG · high · src\/cart\/api\.ts:4 · quick · clear · /);
  assert.match(text, /\n## disputed\nread-2 1 · DRIFT · - · api\.ts:9 · large · disputed: which wins · a or b · a · two sums\n/);
  assert.match(text, /\n## held\nread-1 2 · DEBT .* held: rare/);
  assert.match(text, /\n## no mark\nread-2 2 · BUG · - · x\.ts:1 · - · - · known: d\.md:4 · y/);
  assert.match(text, /\n## open questions\nauth\/read-1 Q4 · asked of this feature · is it kept\nread-1 Q1 · feature:auth · who clears it\n/);
  assert.match(text, /\n## not reached\nread-1 N1 · device · cold start\n/);
  assert.match(text, /\n## two reports, one file\nsrc\/cart\/api\.ts · read-1 1, read-2 1$/);

  put('tmp/out.md', 'DONE\n\nread-1 1 · done\nread-2 1: dropped, meant\n');
  const left = (await review('findings', 'cart', '--out', 'tmp/out.md')).text;
  assert.match(left, /named by no builder: 2/);
  assert.doesNotMatch(left, /read-1 1 · BUG|not reached/);
  await assert.rejects(review('findings', 'auth', '--folder', 'tmp/handoff/slice-none'), /no reading's report/);
});

test('contract: the blocks of several readings are one; two that hold the same module clash', async (t) => {
  const { review, put } = project(t, two);
  const block = (module) => `DONE\n\n\`\`\`contract\nfeature cart\nmodule ${module}\ndoes a thing\nholds src/${module}/**\n\`\`\`\n\nNot reached: none\n`;
  put(`${F}/read-1.md`, block('cart'));
  put(`${F}/read-2.md`, block('till'));
  const { exitCode, text } = await review('contract', 'cart');
  assert.equal(exitCode, 0);
  assert.deepEqual(parseContract(contractBlocks(text)[0].text).modules.map(({ name }) => name), ['cart', 'till']);
  put(`${F}/read-2.md`, block('cart'));
  const clash = await review('contract', 'cart');
  assert.deepEqual([clash.exitCode, /module cart stands in another reading's block/.test(clash.text)], [1, true]);
  put(`${F}/read-1.md`, 'cart · add private src/cart/a.ts#x · read outside\n');
  put(`${F}/read-2.md`, 'Contract: holds\n');
  assert.match((await review('contract', 'cart')).text, /^cart · add private src\/cart\/a\.ts#x/);
});

test('contract --out: the lines of the builders go into the block, in the order of their reports', async (t) => {
  const { review, put } = project(t, two);
  put(`${F}/read-1.md`, 'DONE\n\n```contract\nfeature cart\nmodule till\ndoes pays\nholds src/till/pay.ts\nprivate src/till/pay.ts#lock\n```\n\nNot reached: none\n');
  put(`${F}/read-2.md`, 'DONE\n\nNot reached: none\n');
  put(`${F}/fix.md`, 'DONE\n- read-1 1 · done\nContract: till · remove private src/till/pay.ts#lock\nContract: till · remove holds src/till/pay.ts\nContract: till · add holds src/till/order.ts\n');
  put(`${F}/fix-2.md`, 'Contract: till · remove holds src/till/order.ts\nContract: till · add holds src/till/send.ts\n');
  const outs = ['--out', `${F}/fix.md`, '--out', `${F}/fix-2.md`];
  const { exitCode, text } = await review('contract', 'cart', ...outs);
  const [till] = parseContract(contractBlocks(text)[0].text).modules;
  assert.deepEqual([exitCode, till.holds, till.private], [0, ['src/till/send.ts'], []]);

  const early = await review('contract', 'cart', '--out', `${F}/fix-2.md`);
  assert.deepEqual([early.exitCode, /no such line in the contract: till · remove holds src\/till\/order\.ts/.test(early.text)], [1, true]);

  put(`${F}/read-1.md`, 'Contract: holds\n');
  assert.match((await review('contract', 'cart', ...outs)).text, /^till · remove private .*\ntill · remove holds src\/till\/pay\.ts\ntill · add holds src\/till\/order\.ts\n/);
});

// ---- Snapshot ----------------------------------------------------------------------------------------

test('snapshot: the files before the builder, then what changed, a new and a deleted one too', async (t) => {
  const { root, put, review, read } = project(t, { 'src/a.ts': 'one\n', 'src/b.ts': 'two\n', 'src/c.ts': 'same\n' });
  const at = `${F}/before`;
  assert.equal((await review('snapshot', at, ...['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/new.ts'].flatMap((path) => ['--file', path]))).text, `3 of 4 files in ${at}`);
  put('src/a.ts', 'ONE\n');
  rmSync(join(root, 'src/b.ts'));
  put('src/new.ts', 'new\n');
  assert.equal((await review('snapshot', at, '--diff', '--file', 'src/new.ts')).text, `3 of 4 files changed: ${at}.diff`);
  const diff = read(`${at}.diff`);
  assert.match(diff, /^--- a\/src\/a\.ts\n\+\+\+ b\/src\/a\.ts\n@@ [\s\S]*-one\n\+ONE\n/);
  assert.match(diff, /--- a\/src\/b\.ts\n\+\+\+ \/dev\/null\n/);
  assert.match(diff, /--- \/dev\/null\n\+\+\+ b\/src\/new\.ts\n/);
  await assert.rejects(review('snapshot', at, '--file', 'src/a.ts'), /the snapshot is there/);
  assert.equal((await review('snapshot', `${F}/several`, '--file', 'src/a.ts', 'src/c.ts')).text, `2 of 2 files in ${F}/several`);
  await assert.rejects(review('snapshot', `${F}/other`, '--file', 'src'), /src is a folder/);
  await assert.rejects(review('snapshot', `${F}/other`), /--file <path>… or --diff/);
  await assert.rejects(review('snapshot', `${F}/other`, '--diff'), /no snapshot/);
});

// ---- Record ------------------------------------------------------------------------------------------

const reply = (id, minute, usage, content = []) => JSON.stringify({ type: 'assistant', timestamp: `2026-01-31T10:${minute}:00Z`, message: { id, model: 'claude-x', usage, content } });
const prompt = (text) => JSON.stringify({ type: 'user', timestamp: '2026-01-31T10:00:00Z', message: { role: 'user', content: text } });

test('the work of a transcript: a message of several blocks counts once', (t) => {
  const { root, put } = project(t);
  put('a.jsonl', [prompt('go'), reply('m1', '05', { input_tokens: 1, cache_read_input_tokens: 9, output_tokens: 2 }), reply('m1', '05', { input_tokens: 1, cache_read_input_tokens: 9, output_tokens: 2 }), reply('m2', '30', { cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 5 }), '{cut'].join('\n'));
  const { calls, peak, read, out, from, to } = workIn(join(root, 'a.jsonl'));
  assert.deepEqual([calls, peak, read, out, (to - from) / 60_000], [2, 50, 49, 7, 30]);
  assert.equal(workIn(join(root, 'a.jsonl'), { from: Date.parse('2026-02-01') }), null);
});

test('show, table and note: the steps from the folder, their cost from the transcripts, the entry in history.md', (t) => {
  const { root, put, read } = project(t, one);
  const home = join(root, 'home');
  put(`${F}/read-1-brief.md`, readBrief(RUN, { bundle: 'b.md', contract: null }));
  put(`${F}/read-1.md`, FIRST);
  put(`${F}/fix-brief.md`, 'Fix them.\n');
  put(`${F}/fix.md`, 'DONE\n');
  const agent = `home/projects/${projectSlug(root)}/s1/subagents/agent-1.jsonl`;
  put(agent, [prompt(`Read ${F}/read-1-brief.md and do it.`), reply('m1', '34', { cache_read_input_tokens: 150_000, output_tokens: 8_000 })].join('\n'));

  const shown = showText(root, { feature: 'cart', home });
  assert.match(shown, /read-1 · READ · 2026-01-31 · DONE · level feature · 34 min · peak 150k · 1 calls · read 150k, out 8k · findings BUG 1, DEBT 1\n/);
  assert.match(shown, /\nfix · FIX · .* · DONE · 0 min · cost unknown: no transcript\nREVIEW · not run\nTOTAL · level feature · READ 1, FIX 1 · /);
  assert.match(tableText(root, { feature: 'cart', home }), /\| READ \| 1 \| 34 \| 150k \| 150k \| 8k \|\n\| FIX \| 1 \| 0 \| - \| - \| - \|\n\| REVIEW \| not run \|/);

  assert.equal(addNote(root, { feature: 'cart', kind: 'held', words: 'the  contract', home }), 'left: failed, change');
  assert.equal(addNote(root, { feature: 'cart', kind: 'failed', words: 'nothing', home }), 'left: change');
  assert.equal(existsSync(join(root, '.claude/hecpack/review/history.md')), false);
  addNote(root, { feature: 'cart', kind: 'change', words: 'ask first', home });
  addAfter(root, { feature: 'cart', words: 'the till was rebuilt', transcript: join(root, agent), now: Date.parse('2026-02-01T12:00:00Z'), home });
  const history = read('.claude/hecpack/review/history.md');
  assert.match(history, /\n\n- cart · 2026-01-31 · level feature · READ 1, FIX 1 · .* · findings BUG 1, DEBT 1 · not run: REVIEW\n {2}- held: the contract\n {2}- failed: nothing\n {2}- change next: ask first\n {2}- after: 2026-02-01 · the till was rebuilt · 34 min · peak 150k .*\n$/);
  assert.equal(history.match(/^- cart/gm).length, 1);
  assert.throws(() => addNote(root, { feature: 'cart', kind: 'good', words: 'x', home }), /held\|failed\|change/);
  assert.throws(() => showText(root, { feature: 'auth', home }), /no run folder/);
});

test('show: a follow-up in the same agent has its own cost, a plain answer belongs to the step it answers', (t) => {
  const { root, put } = project(t, one);
  const home = join(root, 'home');
  for (const task of ['fix', 'fix-2']) put(`${F}/${task}-brief.md`, 'Fix them.\n');
  const sent = (minute, text) => JSON.stringify({ type: 'user', timestamp: `2026-01-31T10:${minute}:00Z`, message: { role: 'user', content: text } });
  put(
    `home/projects/${projectSlug(root)}/s1/subagents/agent-1.jsonl`,
    [
      sent('00', `Your brief is ${F}/fix-brief.md.`),
      reply('m1', '05', { cache_read_input_tokens: 10_000, output_tokens: 1_000 }),
      sent('06', 'The answer is A.'),
      reply('m2', '10', { cache_read_input_tokens: 20_000, output_tokens: 1_000 }),
      sent('20', `Your next brief is ${F}/fix-2-brief.md.`),
      reply('m3', '27', { cache_read_input_tokens: 30_000, output_tokens: 4_000 }),
    ].join('\n'),
  );
  const shown = showText(root, { feature: 'cart', home });
  assert.match(shown, /\nfix · .* · 10 min · peak 20k · 2 calls · read 30k, out 2k\n/);
  assert.match(shown, /\nfix-2 · .* · 7 min · peak 30k · 1 calls · read 30k, out 4k\n/);
});

// ---- Coverage ----------------------------------------------------------------------------------------

test('the history says what was read whole and what in part', () => {
  const reviews = reviewsIn('- cart · 2026-01-02 · level feature · x\n  - held: y\n- cart · 2026-01-05 · level module · x\n- cart/panel · 2026-01-06 · level feature · x\n- Auth · 2026-01-07 (again) · level flow, module · x\n');
  assert.deepEqual(reviews.get('cart'), { date: '2026-01-02', parts: null });
  assert.deepEqual(reviews.get('auth'), { date: '2026-01-07', parts: 'flow, module' });
});

const APP = {
  'package.json': '{"name":"shop"}',
  '.gitignore': 'tmp/\n',
  'src/features/cart/cart.ts': "export const save = () => fetch('/api/cart', { method: 'POST' });\nexport const load = () => fetch('/api/cart');\n",
  'src/features/auth/auth.ts': 'export const auth = 1;\n',
  'src/features/auth/auth.test.ts': 'export const auth = 1;\n',
  'src/shared/lib.ts': 'export const lib = 1;\n',
};

test('coverage: never read first, then in part, then the oldest, with the files changed since', async (t) => {
  const { put, review } = project(t, APP, { git: true });
  put('.claude/hecpack/review/history.md', '- cart · 2020-01-02 · level feature · x\n');
  const { text } = await review('coverage');
  assert.match(text, /^auth · 1 files, ~\S+ tokens · never\ncart · 1 files, ~\S+ tokens · 2020-01-02 · 1 changed since\nfeatures: 2 · never read: 1 /);
  assert.match(text, /code no feature takes:\n {2}src\/shared · 1$/);
  const { units } = JSON.parse((await review('coverage', '--json')).text);
  assert.deepEqual(units.map(({ name, review: last }) => [name, last]), [['auth', 'never'], ['cart', '2020-01-02']]);
});

// ---- The command -------------------------------------------------------------------------------------

test('a real bundle goes through packs, read and findings', { skip: !loadTypeScript(process.cwd()) && 'no TypeScript package' }, async (t) => {
  const { root, put, review } = project(t, APP, { git: true });
  mkdirSync(join(root, F), { recursive: true });
  put(`${F}/bundles.txt`, cutBundle({ root, targets: ['cart'], out: join(root, F) }).lines.join('\n'));
  assert.match((await review('packs', `${F}/bundles.txt`)).text, /^1 · cart · ~\d+k tokens · feature · .* · bugs: no \(lasting data it writes: endpoint:\/api\/cart\)$/);
  assert.match((await review('read', 'cart', '--words', 'the cart')).text, /^READ cart\nBundle: tmp\/handoff\/slice-cart\/slice-cart-bundle\.md\n/);
});

test('arguments: a wrong one is told with the usage, from a folder below the root too', (t) => {
  const { root, put } = project(t, { ...APP, ...one }, { git: true });
  const node = (...args) => spawnSync(process.execPath, [join(PLUGIN, 'scripts/review.mjs'), ...args], { cwd: join(root, 'src'), encoding: 'utf8' });
  for (const args of [[], ['nope'], ['read'], ['read', 'a', 'b'], ['toString'], ['read', 'cart', '--pack', 'x'], ['read', 'cart', '--cap', '1'], ['findings', 'a', 'b', '--out', 'x'], ['packs', '../../x']]) {
    const { status, stderr } = node(...args);
    assert.equal(status, 2, args.join(' '));
    assert.match(stderr, /^review: /);
  }
  assert.match(node('read').stderr, /expected read <feature>/);
  const good = node('packs', `${F}/bundles.txt`);
  assert.deepEqual([good.status, good.stderr], [0, '']);
  const refused = node('findings', 'cart');
  assert.deepEqual([refused.status, refused.stderr], [2, `review: no reading's report in ${F}\n`]);
  put('jobs.json', '[]');
  assert.match(node('run', 'cart', '--jobs', 'jobs.json').stderr, /a JSON array of jobs/);
  assert.match(node('collect', 'cart').stdout, /^nothing is owed$/m);
});

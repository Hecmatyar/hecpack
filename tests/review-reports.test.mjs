// What the scripts of a slice review read from reports (lib/review/reports.mjs, questions.mjs), in the shapes models really write,
// and what they know beside them (settled.mjs).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { questionsOf } from '../scripts/lib/review/questions.mjs';
import { findingsOf, namedIn, notReachedOf, repeatedIn, statusOf, unreadOf } from '../scripts/lib/review/reports.mjs';
import { recordedFor, settledFor } from '../scripts/lib/review/settled.mjs';
import { FIXTURES } from './helpers.mjs';

const LOOSE = readFileSync(join(FIXTURES, 'review/loose-report.md'), 'utf8');
const short = ({ n, class: kind, severity, size, mark }) => [n, kind, severity, size, mark].map((part) => part || '-').join(' ');

test('a report in five shapes gives all its findings, with class, severity, size and mark', () => {
  const findings = findingsOf(LOOSE);
  assert.deepEqual(findings.map(short), ['1 BUG high quick clear', '2 FLOW - large disputed', '3 DRIFT - quick clear', '4 DEBT - quick held', '5 BUG low quick settled']);
  assert.deepEqual(findings.map(({ files }) => files[0]), ['src/cart/api.ts', 'src/till/Pay.tsx', 'src/cart/total.ts', 'src/cart/old.ts', 'src/cart/Row.tsx']);
  assert.match(findings[1].why, /^the till may own it/);
  assert.match(findings[0].gist, /a refused save is shown as saved/);
  assert.deepEqual(unreadOf(LOOSE), []);
});

test('the shape a brief asks for reads whole', () => {
  const [finding, ...rest] = findingsOf('4. BUG (high) · `src/cart/total.ts:12` · the sum is wrong · `a - b` · add · quick · clear\n   Plan: files: `src/cart/total.ts`, `src/cart/sum.ts` (new) · visible: no\n');
  assert.equal(short(finding), '4 BUG high quick clear');
  assert.equal(finding.place, 'src/cart/total.ts:12');
  assert.equal(rest.length, 0);
});

test('prose, lists of what is fine and the parts of a finding are no findings of their own', () => {
  const text = '1. BUG (low) · `a.ts:1` · x · quick · clear\n- Evidence: `b.ts:2`\n- Fix: drop it\n\nChecked, fine:\n1. the store · `c.ts:3`\n2. the lock\n\nThe flow is short, a bug in it was not found.\n';
  assert.deepEqual(findingsOf(text).map(short), ['1 BUG low quick clear']);
});

test('two findings under one number are told', () => {
  assert.deepEqual(repeatedIn(findingsOf('1. BUG (low) · `a.ts:1` · x · quick · clear\n\n1. DEBT · `b.ts:1` · y · quick · clear\n')), [1]);
});

test('what was not reached: its type, what it rests on, its files; none and silence are two things', () => {
  assert.deepEqual(notReachedOf(LOOSE), {
    isSaid: true,
    items: [
      { id: 'N1', type: 'reading', settles: 'whether a refusal frees the lock', rests: '2', files: ['src/cart/lib/lock.ts', 'src/cart/api.ts'] },
      { id: 'N2', type: 'device', settles: 'the price on a cold start', rests: '3', files: [] },
    ],
  });
  for (const none of ['Not reached: none', '## Not reached\n\nNone.', '**Not reached:** nothing', '- Not reached: none']) assert.deepEqual(notReachedOf(`DONE\n\n${none}\n`), { isSaid: true, items: [] }, none);
  assert.deepEqual(notReachedOf('DONE\n'), { isSaid: false, items: [] });
  assert.deepEqual(notReachedOf('Not reached:\n- the retry in `a.ts`\n- N1 · user · the wording\n').items.map(({ id, type, files }) => [id, type, files]), [['N1', 'reading', ['a.ts']], ['N1.2', 'user', []]]);
});

test('the word a report opens with is found under a title, not in its prose', () => {
  assert.equal(statusOf(LOOSE).word, 'DONE');
  assert.equal(statusOf('Status: PARTIAL · cart\n').word, 'PARTIAL');
  assert.equal(statusOf('All is well.\n\nOne.\n\nTwo.\n\nDONE\n'), null);
});

test('the findings a builder names, by reading and number or under its heading', () => {
  const named = (text, readings = ['read-1', 'read-2', 'read-1-bugs']) => [...namedIn(text, readings)].sort();
  assert.deepEqual(named('read-1 1, 3 and 5 · done\n**read-1-bugs #2** dropped: no\n'), ['read-1 1', 'read-1 3', 'read-1 5', 'read-1-bugs 2']);
  assert.deepEqual(named('## read-2\n1. done\n2-3: fixed\nThe 4 files are typed.\n'), ['read-2 1', 'read-2 2', 'read-2 3']);
  assert.deepEqual(named('Item 2 — rejected: it is meant\n', ['read-1']), ['read-1 2']);
  assert.deepEqual(named('1. done\n'), []);
});

test('questions: asked, answered here or by another feature, and a line in no shape', () => {
  const questions = questionsOf([
    { slug: 'cart', reports: [{ name: 'read-1', text: LOOSE }, { name: 'read-2', text: 'read-1 Q1 · decided · the api retries\nQ1 · whole · who clears it\nQ7 maybe later\n' }] },
    { slug: 'auth', reports: [{ name: 'read-1', text: '- `cart/read-1 Q2` · disputed · it keeps it · clear or keep · keep\n' }] },
  ]);
  const { open, strays } = questions.of('cart');
  assert.deepEqual(open.map(({ id, status, answer }) => [id, status, answer?.status]), [['read-1 Q2', 'feature:auth', 'disputed'], ['read-2 Q1', 'whole', undefined]]);
  assert.deepEqual(strays, ['read-2 · Q7 maybe later']);
  assert.deepEqual(questions.answers('cart').map(({ id, by }) => [id, by]), [['read-1 Q2', 'auth/read-1']]);
});

test('settled: every feature, the feature and the one above it; twins by the files read; a malformed twin is told', () => {
  const text = '# Settled\n\n## Every feature\n- not released yet\n\n## Twins\n- `apps/a/price.ts` = `apps/b/price.ts`\n- `src/x` = `src/y`\n\n## cart, orders\n- keeps its coupon\n  for a week\n\n## auth\n- no\n';
  assert.deepEqual(settledFor(text, { feature: 'cart/panel', files: ['apps/b/price.ts'] }), { lines: ['not released yet', 'keeps its coupon for a week'], twins: [{ copy: 'apps/a/price.ts', original: 'apps/b/price.ts' }] });
  assert.equal(settledFor(text, { feature: 'Orders', files: ['src/y/z.ts'] }).twins.length, 1);
  assert.throws(() => settledFor('## Twins\n- a and b\n', { feature: 'cart', files: [] }), /settled\.md:2: not/);
});

test('the debts of a feature: under its heading, by its area, by a file it has', () => {
  const text = '# Debt\n\n## cart\n- one\n\n## Other\n- **CART** two\n- three in `total.ts:4`\n- four in `src/auth/a.ts`\n';
  assert.deepEqual(recordedFor({ path: 'd.md', text }, { feature: 'cart', files: ['src/cart/total.ts'] }), ['d.md:4 · one', 'd.md:7 · **CART** two', 'd.md:8 · three in `total.ts:4`']);
});

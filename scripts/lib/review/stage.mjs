// A slice review's run folder, tmp/handoff/slice-<feature>/, and what the commands of review.mjs make from it: the readings
// its bundles give, the brief of each, the index of what they found. Its files, the same as subagents and as panes:
//
//   bundles.txt            what bundle.mjs printed, a line a bundle; several calls may stand in it
//   <task>-brief.md        what was sent; <task>.md its report. A reading is read-<n>, n the feature's bundle, read-<n>-bugs the
//                          second, bugs-only one, …-more, …-more-2 the readings that go on where one stopped
//   notes.json             the three notes and the works after the review (record.mjs)
//   stage/, status.txt     the panes' (panes.mjs)

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKLOG_DIR } from '../plan.mjs';
import { bugsBrief, continueBrief, readBrief } from './briefs.mjs';
import { blockText, changedModules, contractBlocks, contractDeltas, deltaText, HOLDS, openDisputes, parseContract } from './contract.mjs';
import { groupBy, HANDOFF, normalize } from './project.mjs';
import { questionsOf } from './questions.mjs';
import { cut, findingsOf, LEFT_TYPES, namedIn, notReachedOf, plain, repeatedIn, unreadOf } from './reports.mjs';
import { HELD, recordedFor, SETTLED, settledFor } from './settled.mjs';

// What the caller gave wrong, or what is not there to work on: exit code 2.
export class Refused extends Error {}

export const textIn = (root, path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '');
export const slugOf = (feature) => feature.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '');
export const folderOf = (feature) => `${HANDOFF}/slice-${slugOf(feature)}`;
const slugIn = (folder) => folder.replace(/^.*\//, '').replace(/^slice-/, '');

// ---- Bundles -----------------------------------------------------------------------------------------

const BUNDLE = /^(\S+-bundle\.md) ~(\d+)k tokens · (\S+) (\d+)\/(\d+) · (module|flow|feature) · (.+) · (\d+) files, (\d+) changed$/;

// What bundle.mjs printed → [{ n, path, tokens (k), feature, level, modules, isOnly }], n counted a feature.
export const bundlesIn = (text) => {
  const counts = new Map();
  return text.split('\n').flatMap((line) => {
    const [, path, tokens, feature, , of, level, modules] = BUNDLE.exec(line.trim()) ?? [];
    if (!path) return [];
    counts.set(feature, (counts.get(feature) ?? 0) + 1);
    return [{ n: counts.get(feature), path, tokens: Number(tokens), feature, level, modules, isOnly: of === '1' }];
  });
};

const LASTING = new Set(['endpoint', 'table', 'collection', 'storage']);
// Pieces of data with lives of their own a second reading is worth.
const MANY = 3;

// What a bundle says of itself → { base, whole, out: [glob], contract: accepted | draft | null, files: the code it opens,
// data: [{ id, writes: [path], listens: [path] }], hasGraph }.
export const headOf = (text) => {
  const [head] = text.split(/^## /m, 1);
  const table = /^## Data\n([\s\S]*?)(?=^## )/m.exec(`${text}\n## `)?.[1] ?? '';
  const data = [];
  for (const line of table.split('\n')) {
    const id = /^- ([a-z]+:\S+)/.exec(line)?.[1];
    if (id) data.push({ id, writes: [], listens: [] });
    const [, use, places] = /^\s+(writes|listens): (.*)$/.exec(line) ?? [];
    if (use && data.length) data.at(-1)[use].push(...[...places.matchAll(/(\S+):\d+/g)].map(([, path]) => path));
  }
  return {
    base: /^Base: ([^·\n]+?)\s*(?:·|$)/m.exec(head)?.[1] ?? 'none',
    whole: /^Scope: whole/m.test(head),
    out: [...(/^Out of scope[^:]*: (.*)$/m.exec(head)?.[1] ?? '').matchAll(/`([^`]+)`/g)].map(([, glob]) => glob),
    contract: /^## Accepted contract/m.test(text) ? 'accepted' : /^## Contract draft/m.test(text) ? 'draft' : null,
    files: [...text.matchAll(/^#### (\S+)/gm)].map(([, path]) => path),
    data,
    hasGraph: !/^No import graph/m.test(head),
  };
};

// Whether a second, bugs-only reading of a bundle pays, for there a bug costs data: → { pays, why }.
export const bugsPay = ({ level }, { data, files, hasGraph }) => {
  if (level === 'module') return { pays: false, why: 'one module' };
  if (!hasGraph) return { pays: false, why: 'no data table: yours to say, by what the feature saves and sends' };
  const isHere = (path) => files.includes(path);
  const written = data.filter(({ id, writes }) => LASTING.has(id.split(':')[0]) && writes.some(isHere));
  const both = written.find(({ listens }) => listens.some(isHere));
  if (both) return { pays: true, why: `it writes and listens to ${both.id}` };
  return written.length >= MANY ? { pays: true, why: `it writes ${written.length} pieces of lasting data` } : { pays: false, why: written.length ? `lasting data it writes: ${written.map(({ id }) => id).join(', ')}` : 'it writes no lasting data' };
};

// A line a reading: «<n> · <feature> · ~<n>k tokens · <level> · <modules> · <bundle> · bugs: yes (<why>)».
export const packLines = (root, text) => {
  const bundles = bundlesIn(text);
  if (!bundles.length) throw new Refused('no line of a bundle in it: give what bundle.mjs printed');
  return bundles.map((bundle) => {
    const { pays, why } = bugsPay(bundle, headOf(textIn(root, bundle.path)));
    return `${bundle.n} · ${bundle.feature} · ~${bundle.tokens}k tokens · ${bundle.level} · ${bundle.modules} · ${bundle.path} · bugs: ${pays ? 'yes' : 'no'} (${why})`;
  });
};

const bundlesFor = (root, { feature, folder }) => {
  const own = bundlesIn(textIn(root, `${folder}/bundles.txt`)).filter((bundle) => normalize(bundle.feature) === normalize(feature));
  if (!own.length) throw new Refused(`no bundle of ${feature} in ${folder}/bundles.txt: mkdir -p ${folder}, then bundle.mjs ${feature} --out ${folder} > ${folder}/bundles.txt`);
  const lost = own.find(({ path }) => !existsSync(join(root, path)));
  if (lost) throw new Refused(`no file ${lost.path}: run bundle.mjs again`);
  return own.map((bundle) => ({ ...bundle, head: headOf(textIn(root, bundle.path)) }));
};

// ---- What is known -----------------------------------------------------------------------------------

const debtFiles = (root) => {
  const config = textIn(root, '.claude/hecpack/config.json');
  const backlog = (config && JSON.parse(config).paths?.backlog) || BACKLOG_DIR;
  return [`${backlog.replace(/\/$/, '')}/tech-debt.md`, HELD];
};
const knownFor = (root, feature, files) => {
  const settled = settledFor(textIn(root, SETTLED), { feature, files });
  return { settled: settled.lines, twins: settled.twins, debts: debtFiles(root).flatMap((path) => recordedFor({ path, text: textIn(root, path) }, { feature, files })) };
};

const isReport = (name) => /\.md$/.test(name) && !/-(?:brief|bundle|message)\.md$/.test(name);
// The readings' reports of a run folder, in order: [{ name, text }].
export const readingsIn = (root, folder) =>
  (existsSync(join(root, folder)) ? readdirSync(join(root, folder)) : [])
    .filter((name) => name.startsWith('read-') && isReport(name))
    .map((name) => name.replace(/\.md$/, ''))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((name) => ({ name, text: textIn(root, `${folder}/${name}.md`) }));

// The questions of every run folder there is, this one's too.
const questionsBeside = (root, folder) => {
  const beside = existsSync(join(root, HANDOFF)) ? readdirSync(join(root, HANDOFF)).filter((name) => name.startsWith('slice-') && existsSync(join(root, HANDOFF, name, 'bundles.txt'))).map((name) => `${HANDOFF}/${name}`) : [];
  const runs = [...new Set([...beside, folder])].map((path) => ({ slug: slugIn(path), reports: readingsIn(root, path) }));
  const questions = questionsOf(runs);
  // Open questions of the others to this feature, by their whole ids.
  const askedOf = (feature) => {
    const keys = new Set([normalize(feature), normalize(feature.split('/')[0])]);
    return runs.filter(({ slug }) => slug !== slugIn(folder)).flatMap(({ slug }) => questions.of(slug).open.filter(({ status }) => status.startsWith('feature:') && keys.has(normalize(status.slice(8)))).map(({ id, words }) => ({ id: `${slug}/${id}`, words })));
  };
  return { ...questions, askedOf };
};

// ---- Briefs ------------------------------------------------------------------------------------------

// The name of the reading that goes on from a report: read-1-more, read-1-more-2; taken: names given already.
export const moreOf = (root, folder, from, taken = []) => {
  const name = `${from.replace(/-more(?:-\d+)?$/, '')}-more`;
  const isTaken = (each) => taken.includes(each) || existsSync(join(root, `${folder}/${each}.md`));
  if (!isTaken(name)) return name;
  for (let at = 2; ; at += 1) if (!isTaken(`${name}-${at}`)) return `${name}-${at}`;
};

// One reading of a feature → { task, folder, text }. n: which of its bundles.
export const readStage = (root, { feature, folder = folderOf(feature), n, bugs = false, words, inPane = false }) => {
  const bundles = bundlesFor(root, { feature, folder });
  if (!words?.trim()) throw new Refused('--words: what the user said of the scope, in their words');
  const bundle = n === undefined && bundles.length === 1 ? bundles[0] : bundles.find((each) => each.n === n);
  if (!bundle) throw new Refused(`--pack: 1 to ${bundles.length}, the lines of packs`);
  const { head, level } = bundle;
  const task = `read-${bundle.n}${bugs ? '-bugs' : ''}`;
  const report = `${folder}/${task}.md`;
  if (existsSync(join(root, report))) throw new Refused(`${report} is there: that reading is done`);
  const name = bundle.feature;
  const every = bundles.flatMap((each) => each.head.files);
  const { settled, debts } = knownFor(root, name, every);
  const run = { feature: name, base: head.base, words: words.replace(/\s+/g, ' ').trim(), level, whole: head.whole, out: head.out, report, inPane };
  const own = { bundle: bundle.path, contract: head.contract, settled, debts, ...(bundles.length > 1 && { modules: bundle.modules, of: `${bundle.n} of ${bundles.length}` }) };
  if (bugs) return { task, folder, text: bugsBrief(run, own) };
  const isReadTwice = bugsPay(bundle, head).pays;
  const { twins } = knownFor(root, name, head.files);
  const asked = bundle.n === 1 ? questionsBeside(root, folder).askedOf(name) : [];
  return { task, folder, text: readBrief(run, { ...own, isReadTwice, twins, asked }) };
};

// read-1 for F/read-1.md.
export const reportName = (path) => path.replace(/^.*\//, '').replace(/\.md$/, '');

// The reading that goes on where a report stopped → { task, folder, text }; refused when a reading settles nothing of what is left.
export const continueStage = (root, { feature, folder = folderOf(feature), from, task: given, inPane = false }) => {
  const name = reportName(from);
  const path = `${folder}/${name}.md`;
  const text = textIn(root, path);
  if (!text) throw new Refused(`no report ${path}`);
  const { isSaid, items: left } = notReachedOf(text);
  if (!isSaid) throw new Refused(`${path} says nothing of «Not reached»: ask its writer for that part`);
  const items = left.filter(({ type }) => type === 'reading');
  if (!items.length) throw new Refused(left.length ? `no reading settles what is left: ${left.map(({ id, type, settles }) => `${id} ${type}: ${settles}`).join('; ')}` : `${path} reached everything`);
  const bundles = bundlesFor(root, { feature, folder });
  const bundle = bundles.find(({ n }) => n === Number(/^read-(\d+)/.exec(name)?.[1])) ?? bundles[0];
  const task = given ?? moreOf(root, folder, name);
  const run = { feature: bundle.feature, base: bundle.head.base, level: bundle.level, whole: bundle.head.whole, report: `${folder}/${task}.md`, inPane };
  const lines = items.map(({ id, settles, rests, files }) => [id, settles, rests && `rests: ${rests}`, files.length && `files: ${files.map((file) => `\`${file}\``).join(', ')}`].filter(Boolean).join(' · '));
  return { task, folder, text: continueBrief(run, { from: path, items: lines, next: Math.max(0, ...findingsOf(text).map(({ n }) => n)) + 1, settled: knownFor(root, bundle.feature, bundle.head.files).settled }) };
};

// ---- The index ---------------------------------------------------------------------------------------

// A point the user settled is fixed like a clear one; its mark says which it is.
const GROUPS = [
  ['clear', ['clear', 'settled']],
  ['disputed', ['disputed']],
  ['held', ['held']],
  ['no mark', [undefined]],
];
const WHY = 120;
const findingLine = ({ id, class: kind, severity, place, size, mark, why, known, gist }) => [id, kind, severity, place, size, why ? `${mark}: ${cut(why, WHY)}` : mark, ...(known ? [`known: ${known}`] : []), gist].map((column) => column || '-').join(' · ');

// The files two reports place a finding in, possibly one cause; a path cited short is the whole one it ends.
const sharedLines = (findings) => {
  const paths = [...new Set(findings.flatMap(({ files }) => files))];
  const wholeOf = (path) => paths.find((each) => each.endsWith(`/${path}`)) ?? path;
  const placed = findings.flatMap(({ files, id, report }) => [...new Set(files.map(wholeOf))].map((file) => ({ file, id, report })));
  return [...groupBy(placed, ({ file }) => file)].filter(([, own]) => new Set(own.map(({ report }) => report)).size > 1).map(([file, own]) => `${file} · ${own.map(({ id }) => id).join(', ')}`);
};

const leftLines = (readings) => {
  const left = readings.map(({ name, text }) => ({ name, ...notReachedOf(text) }));
  return [
    ...left.filter(({ isSaid }) => !isSaid).map(({ name }) => `${name} · says nothing of it: ask its writer`),
    ...LEFT_TYPES.flatMap((type) => left.flatMap(({ name, items }) => items.filter((item) => item.type === type).map(({ id, settles, rests, files }) => [`${name} ${id}`, type, settles, rests && `rests: ${rests}`, files.join(', ')].filter(Boolean).join(' · ')))),
  ];
};

const questionLines = (questions, slug, feature) => {
  const { open, strays } = questions.of(slug);
  const isAcross = ({ status }) => status.startsWith('feature:');
  const line = ({ id, status, words, answer }) => [id, status, words, answer && `disputed by ${answer.by}: ${answer.words}`].filter(Boolean).join(' · ');
  return [
    ...open.filter((item) => !isAcross(item)).map(line),
    ...strays.map((stray) => `${stray} · in no shape of a question`),
    ...questions.askedOf(feature).map(({ id, words }) => `${id} · asked of this feature · ${words}`),
    ...open.filter(isAcross).map(line),
  ];
};

// The index of a feature's readings, a line a finding: «read-1 4 · BUG · high · src/a.ts:12 · quick · clear · how it begins».
// outs: the texts of builders' reports, and then only the findings none of them names.
export const findingsText = (root, { feature, folder = folderOf(feature), outs = [] }) => {
  const readings = readingsIn(root, folder);
  if (!readings.length) throw new Refused(`no reading's report in ${folder}`);
  const all = readings.flatMap(({ name, text }) => findingsOf(text).map((finding) => ({ ...finding, report: name, id: `${name} ${finding.n}` })));
  const names = readings.map(({ name }) => name);
  const named = new Set(outs.flatMap((text) => [...namedIn(text, names)]));
  const shown = all.filter(({ id }) => !named.has(id));
  const questions = questionsBeside(root, folder);
  const slug = slugIn(folder);
  const parts = [
    ...GROUPS.map(([title, marks]) => [title, shown.filter(({ mark }) => marks.includes(mark)).map(findingLine)]),
    ...(outs.length
      ? []
      : [
          ['open questions', questionLines(questions, slug, feature)],
          ['answered elsewhere', questions.answers(slug).map(({ id, by, status, words }) => `${id} · ${status} by ${by} · ${words}`)],
          ['not reached', leftLines(readings)],
          ['two reports, one file', sharedLines(all)],
        ]),
  ];
  return [
    `# ${feature} · findings: ${names.map((name) => `${name} ${all.filter(({ report }) => report === name).length}`).join(', ')}${outs.length ? ` · named by no builder: ${shown.length}` : ''}`,
    ...readings.flatMap(({ name, text }) => {
      const lines = unreadOf(text);
      const twice = repeatedIn(findingsOf(text));
      return [
        ...(lines.length ? [`! ${name}: ${lines.length} more read as no finding, look at the report; the first: ${plain(lines[0])}`] : []),
        ...(twice.length ? [`! ${name}: two findings under one number: ${twice.join(', ')}`] : []),
      ];
    }),
    ...parts.filter(([, lines]) => lines.length).map(([title, lines]) => `\n## ${title}\n${lines.join('\n')}`),
  ].join('\n');
};

// ---- The contract of several readings ----------------------------------------------------------------

// What the readings of a feature give its contract, as one text contract.mjs accept takes: their blocks joined into one, else
// the lines of change; what they leave to the user below it. outs: [{ name, text }], the builders' reports in their order,
// whose lines of change (a file moved or gone since the readings) come after. → { text, problems }.
export const contractText = (root, { feature, folder = folderOf(feature), outs = [] }) => {
  const readings = readingsIn(root, folder);
  if (!readings.length) throw new Refused(`no reading's report in ${folder}`);
  const blocks = readings.flatMap(({ name, text }) => contractBlocks(text).slice(0, 1).map((block) => ({ name, ...parseContract(block.text) })));
  const modules = blocks.flatMap(({ name, modules: own }) => own.map((module) => ({ name, module })));
  const twice = modules.filter(({ module }, at) => modules.findIndex((each) => each.module.name === module.name) < at);
  const deltasOf = (reports) => reports.map(({ name, text }) => ({ name, ...contractDeltas(text) }));
  const deltas = deltasOf(readings);
  const built = deltasOf(outs);
  const joined = changedModules(modules.map(({ module }) => module), blocks.length ? built.flatMap(({ deltas: own }) => own) : []);
  const problems = [
    ...blocks.flatMap(({ name, problems: own }) => own.map((problem) => `${name}: ${problem}`)),
    ...twice.map(({ name, module }) => `${name}: module ${module.name} stands in another reading's block too: keep one`),
    ...[...(blocks.length ? [] : deltas), ...built].flatMap(({ name, problems: own }) => own.map((problem) => `${name}: ${problem}`)),
    ...joined.problems,
  ];
  const lines = [...new Set([...deltas, ...built].flatMap(({ deltas: own }) => own.map(deltaText)))];
  const given = blocks.length
    ? ['```contract', blockText({ feature: blocks[0].feature ?? feature, modules: joined.modules }), '```']
    : lines.length
      ? lines
      : readings.some(({ text }) => HOLDS.test(text))
        ? ['Contract: holds']
        : [];
  if (!given.length) throw new Refused(`no reading of ${feature} gives a contract`);
  const disputes = readings.flatMap(({ name, text }) => openDisputes(text).map((line) => `${name}: ${line}`));
  return { text: [...given, ...(disputes.length ? ['', ...disputes] : [])].join('\n'), problems };
};

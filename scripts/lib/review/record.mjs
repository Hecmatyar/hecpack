// What a feature's review took and gave, made from its run folder when asked: nothing is kept while it runs. A step is a brief
// or a report there (stage.mjs) or a pane's record: when it ran and what it cost comes from the transcript Claude Code
// keeps of it, else its minutes from the files' own times and no cost. By hand come only the three notes a review ends with
// and the works after it, in the folder's notes.json; with the third note the entry goes into
// .claude/hecpack/review/history.md, the newest last:
//
//   - cart · 2026-01-31 · level feature · READ 2, FIX 1 · 34 min · peak 120–150k · read 5.1M, out 80k · findings BUG 2 · not run: REVIEW
//     - held: …
//     - failed: …
//     - change next: …
//     - after: …

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { isAgentFile, transcriptFiles } from '../usage.mjs';
import { CLASSES, findingsOf, statusOf } from './reports.mjs';
import { REVIEW } from './settled.mjs';
import { folderOf, Refused, textIn } from './stage.mjs';

export const HISTORY = `${REVIEW}/history.md`;
const TITLE = '# History of the slice reviews\n\nWhat each took and gave, and its three notes, made from its run folder by hecpack (review.mjs), the newest last.\n';
// The stages of a review: READ always, FIX when it found something, REVIEW when the change is risky.
const STAGES = ['READ', 'FIX', 'REVIEW'];
export const NOTES = { held: 'held', failed: 'failed', change: 'change next' };
export const claudeHome = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');

const dayOf = (ms) => new Date(ms).toLocaleDateString('sv');
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

// ---- Transcripts -------------------------------------------------------------------------------------

// What a transcript did between two times (ms) → { from, to, calls, peak, read, out }: model calls, the largest context,
// tokens read from the cache and written; null for nothing there.
export const workIn = (file, { from = 0, to = Infinity } = {}) => {
  const messages = new Map();
  const times = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const at = Date.parse(row?.timestamp);
    if (!(at >= from && at <= to) || !['user', 'assistant'].includes(row.type)) continue;
    times.push(at);
    const { id, usage, model } = row.message ?? {};
    // A message of several blocks stands several times under one id.
    if (row.type === 'assistant' && usage && model !== '<synthetic>') messages.set(id ?? row.uuid, usage);
  }
  if (!times.length) return null;
  const all = [...messages.values()];
  const sum = (key) => all.reduce((total, usage) => total + (usage[key] ?? 0), 0);
  return {
    from: Math.min(...times),
    to: Math.max(...times),
    calls: all.length,
    peak: Math.max(0, ...all.map((usage) => (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0))),
    read: sum('cache_read_input_tokens'),
    out: sum('output_tokens'),
  };
};

const HEAD_BYTES = 1 << 18;
const startOf = (file) => {
  const handle = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    return buffer.toString('utf8', 0, readSync(handle, buffer, 0, HEAD_BYTES, 0));
  } finally {
    closeSync(handle);
  }
};
// The prompt a subagent was started with.
const promptOf = (file) => {
  for (const line of startOf(file).split('\n')) {
    try {
      const { type, message } = JSON.parse(line);
      if (type === 'user') return typeof message.content === 'string' ? message.content : message.content.map((block) => block.text ?? '').join('\n');
    } catch {
      // A line cut by the end of what was read, or none.
    }
  }
  return '';
};

// What a subagent was sent, its start first: [{ at (ms), text }]. A follow-up is a user message too, a tool's result is none.
const sentTo = (file) =>
  readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    try {
      const { type, timestamp, message } = JSON.parse(line);
      if (type !== 'user') return [];
      const blocks = typeof message.content === 'string' ? [{ text: message.content }] : message.content;
      if (blocks.some((block) => block.type === 'tool_result')) return [];
      const text = blocks.map((block) => block.text ?? '').join('\n');
      return text.startsWith('<system-reminder>') ? [] : [{ at: Date.parse(timestamp), text }];
    } catch {
      return [];
    }
  });

// The subagents of the project started since a time: a step's is the newest one sent its brief or its report's path, at its
// start or as a follow-up, → { file, from, to }: from that message to the next one that brings another brief of the folder.
const agentsSince = (root, home, since) => {
  const files = transcriptFiles(root, home).filter((file) => isAgentFile(file) && statSync(file).mtimeMs >= since);
  let agents;
  return (folder, task) => {
    agents ??= files.map((file) => ({ file, at: statSync(file).mtimeMs, prompt: promptOf(file) })).sort((a, b) => b.at - a.at);
    const names = (text) => [`${folder}/${task}-brief.md`, `Report: ${folder}/${task}.md`].some((path) => text.includes(path));
    for (const agent of agents.filter(({ prompt }) => prompt.includes(`${folder}/`))) {
      agent.sent ??= sentTo(agent.file);
      const at = agent.sent.findIndex(({ text }) => names(text));
      if (at < 0) continue;
      const next = agent.sent.slice(at + 1).find(({ text }) => text.includes(`${folder}/`) && text.includes('-brief.md') && !names(text));
      return { file: agent.file, from: agent.sent[at].at, to: next && next.at - 1 };
    }
    return undefined;
  };
};

// ---- Steps -------------------------------------------------------------------------------------------

const timeOf = (path) => (existsSync(path) ? statSync(path).mtimeMs : undefined);
const stageOf = (task, brief, record) => record?.stage ?? (/^(?:READ|CONTINUE) /.test(brief) || task.startsWith('read-') ? 'READ' : /^review/i.test(task) ? 'REVIEW' : 'FIX');

// The steps of a run folder in the order they began: [{ task, stage, status, level, findings: [class] of a reading, from, to
// (ms), work: { calls, peak, read, out } or null }].
export const stepsOf = (root, folder, home = claudeHome()) => {
  const at = join(root, folder);
  if (!existsSync(at)) throw new Refused(`no run folder ${folder}`);
  const names = readdirSync(at);
  const records = existsSync(join(at, 'stage')) ? readdirSync(join(at, 'stage')).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(join(at, 'stage', name), 'utf8'))) : [];
  const tasks = new Set([...names.flatMap((name) => /^(.+)-brief\.md$/.exec(name)?.[1] ?? (/^read-.*\.md$/.test(name) && !/-(?:bundle|message)\.md$/.test(name) ? name.slice(0, -3) : [])), ...records.map(({ task }) => task)]);
  const start = Math.min(...names.map((name) => timeOf(join(at, name))));
  const agentFor = agentsSince(root, home, start);
  return [...tasks]
    .map((task) => {
      const record = records.find((each) => each.task === task);
      const [briefAt, reportAt] = [`${task}-brief.md`, `${task}.md`].map((name) => timeOf(join(at, name)));
      const [brief, report] = [`${task}-brief.md`, `${task}.md`].map((name) => textIn(root, `${folder}/${name}`));
      const stage = stageOf(task, brief, record);
      const { file, ...times } = record ? { file: record.transcript, from: Date.parse(record.from), to: record.to ? Date.parse(record.to) : undefined } : (agentFor(folder, task) ?? {});
      const work = file && existsSync(file) ? workIn(file, times) : null;
      const from = work?.from ?? (record?.from ? Date.parse(record.from) : (briefAt ?? reportAt));
      return {
        task,
        stage,
        status: (report && (statusOf(report)?.word ?? 'no status')) || (record?.word ?? 'no report'),
        level: /\bLevel `(module|flow|feature)`/.exec(brief)?.[1],
        ...(stage === 'READ' && report && { findings: findingsOf(report).map((finding) => finding.class) }),
        from,
        to: work?.to ?? (record?.to ? Date.parse(record.to) : (reportAt ?? from)),
        work,
      };
    })
    .sort((a, b) => a.from - b.from || a.task.localeCompare(b.task, 'en', { numeric: true }));
};

const range = (values) => {
  const [low, high] = [Math.min(...values), Math.max(...values)];
  return low === high ? `${low}` : `${low}–${high}`;
};
const short = (tokens) => (tokens < 1_000_000 ? `${Math.round(tokens / 1000)}k` : `${(tokens / 1_000_000).toFixed(1)}M`);
const minutesOf = (steps) => Math.round((Math.max(...steps.map(({ to }) => to)) - Math.min(...steps.map(({ from }) => from))) / 60_000);
const costOf = (steps) => {
  const works = steps.flatMap(({ work }) => work ?? []);
  if (!works.length) return null;
  const sum = (key) => works.reduce((total, work) => total + work[key], 0);
  return { peak: `${range(works.map(({ peak }) => Math.round(peak / 1000)))}k`, calls: sum('calls'), read: short(sum('read')), out: short(sum('out')), missing: steps.length - works.length };
};
const costText = (steps) => {
  const cost = costOf(steps);
  return cost ? `peak ${cost.peak} · ${cost.calls} calls · read ${cost.read}, out ${cost.out}${cost.missing ? ` (${cost.missing} without a transcript)` : ''}` : 'cost unknown: no transcript';
};
const countsText = (classes) => CLASSES.map((name) => [name, classes.filter((each) => each === name).length]).filter(([, count]) => count).map((pair) => pair.join(' ')).join(', ') || 'none';
const levelsText = (steps) => {
  const levels = [...new Set(steps.flatMap(({ level }) => level ?? []))];
  return levels.length ? `level ${levels.join(', ')}` : null;
};
const missingStages = (steps) => STAGES.filter((stage) => !steps.some((step) => step.stage === stage));

const totalText = (steps) =>
  [
    levelsText(steps),
    STAGES.map((stage) => [stage, steps.filter((step) => step.stage === stage).length]).filter(([, count]) => count).map((pair) => pair.join(' ')).join(', '),
    `${minutesOf(steps)} min`,
    costText(steps),
    `findings ${countsText(steps.flatMap(({ findings = [] }) => findings))}`,
    missingStages(steps).length && `not run: ${missingStages(steps).join(', ')}`,
  ]
    .filter(Boolean)
    .join(' · ');

// ---- Notes and history -------------------------------------------------------------------------------

const readNotes = (root, folder) => ({ notes: {}, after: [], ...JSON.parse(textIn(root, `${folder}/notes.json`) || '{}') });
const saveNotes = (root, folder, kept) => writeFileSync(join(root, folder, 'notes.json'), `${JSON.stringify(kept, null, 2)}\n`);
const noteLines = ({ notes, after }) => [...Object.entries(NOTES).flatMap(([kind, title]) => (notes[kind] ? [`${title}: ${notes[kind]}`] : [])), ...after.map((line) => `after: ${line}`)];

const givenIn = (root, feature, folder = folderOf(feature), home) => {
  const steps = stepsOf(root, folder, home);
  if (!steps.length) throw new Refused(`no reading in ${folder} yet`);
  return { folder, steps, kept: readNotes(root, folder) };
};

// The entry of history.md, made anew where it stands, else at the end.
const keepHistory = (root, { feature, folder, steps, kept }) => {
  const own = folder === folderOf(feature) ? '' : ` (${basename(folder)})`;
  const head = `- ${feature} · ${dayOf(steps[0].from)}${own} · `;
  const entry = [`${head}${totalText(steps)}`, ...noteLines(kept).map((line) => `  - ${line}`)];
  const lines = (textIn(root, HISTORY) || TITLE).trimEnd().split('\n');
  const from = lines.findIndex((line) => line.startsWith(head));
  if (from < 0) lines.push(...(/^[- ]/.test(lines.at(-1)) ? [] : ['']), ...entry);
  else {
    const next = lines.findIndex((line, at) => at > from && !line.startsWith('  '));
    lines.splice(from, (next < 0 ? lines.length : next) - from, ...entry);
  }
  mkdirSync(dirname(join(root, HISTORY)), { recursive: true });
  writeFileSync(join(root, HISTORY), `${lines.join('\n')}\n`);
};
const isWhole = ({ notes }) => Object.keys(NOTES).every((kind) => notes[kind]);

// One of the three notes a review ends with → the line to print; a note given again replaces the old one.
export const addNote = (root, { feature, folder, kind, words, home }) => {
  if (!(kind in NOTES) || !words?.trim()) throw new Refused('note <feature> held|failed|change "…"');
  const given = { feature, ...givenIn(root, feature, folder, home) };
  given.kept.notes[kind] = oneLine(words);
  saveNotes(root, given.folder, given.kept);
  if (isWhole(given.kept)) {
    keepHistory(root, given);
    return `the three notes are in: ${HISTORY}`;
  }
  return `left: ${Object.keys(NOTES).filter((each) => !given.kept.notes[each]).join(', ')}`;
};

// A work after the review that is no step of it: a rebuild, fixes the next day. transcript: what its cost is read from.
export const addAfter = (root, { feature, folder, words, transcript, now = Date.now(), home }) => {
  if (!words?.trim()) throw new Refused('after <feature> "<one phrase>" [--transcript <file>]');
  if (transcript && !existsSync(transcript)) throw new Refused(`no transcript ${transcript}`);
  const given = { feature, ...givenIn(root, feature, folder, home) };
  const work = transcript && workIn(transcript);
  given.kept.after.push([dayOf(now), oneLine(words), work && `${minutesOf([work])} min · ${costText([{ work }])}`].filter(Boolean).join(' · '));
  saveNotes(root, given.folder, given.kept);
  if (isWhole(given.kept)) keepHistory(root, given);
  return `after: in${isWhole(given.kept) ? `, in ${HISTORY} too` : ''}`;
};

// ---- Show --------------------------------------------------------------------------------------------

export const showText = (root, { feature, folder, home }) => {
  const { folder: at, steps, kept } = givenIn(root, feature, folder, home);
  return [
    `# ${feature} · ${at}`,
    ...steps.map((step) => [step.task, step.stage, dayOf(step.from), step.status, levelsText([step]), `${minutesOf([step])} min`, costText([step]), step.findings && `findings ${countsText(step.findings)}`].filter(Boolean).join(' · ')),
    ...missingStages(steps).map((stage) => `${stage} · not run`),
    `TOTAL · ${totalText(steps)}`,
    ...noteLines(kept),
  ].join('\n');
};

// The cost of a review as a markdown table, for the report to the user.
export const tableText = (root, { feature, folder, home }) => {
  const { steps } = givenIn(root, feature, folder, home);
  const row = (label, own) => {
    const cost = costOf(own);
    return [label, own.length, minutesOf(own), ...(cost ? [cost.peak, cost.read, cost.out] : ['-', '-', '-'])];
  };
  const stages = STAGES.map((stage) => [stage, steps.filter((step) => step.stage === stage)]);
  const rows = [['Stage', 'Runs', 'Minutes', 'Peak context', 'Read', 'Written'], Array(6).fill('---'), ...stages.map(([stage, own]) => (own.length ? row(stage, own) : [stage, 'not run', '', '', '', ''])), row('Total', steps)];
  return [`${feature}\n`, ...rows.map((cells) => `| ${cells.join(' | ')} |`)].join('\n');
};

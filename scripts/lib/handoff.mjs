// The handoff notes in tmp/handoff/: which files are notes, which belong to one task, which are still in use,
// and their way out: a finished note goes to tmp/handoff/archive/, which no list of notes reads, and is
// deleted there after ARCHIVE_DAYS. Only .md files directly in the folder are touched.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { basename, join, parse, relative } from 'node:path';
import { SKIP_DIRS } from './detect.mjs';

export const HANDOFF = 'tmp/handoff';
export const ARCHIVE = 'archive';
export const STALE_DAYS = 7;
export const ARCHIVE_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;
const INSTRUCTIONS = new Set(['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md']);
// What a task's files add to its name: task-plan.md, task.report.md, task-report-2.md.
const PART = /^[.-](?:brief|plan|report|result|review|notes?|bundle)(?:-\d+)?$/;

const markdownIn = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name).sort()
    : [];

// A review bundle (scripts/bundle.mjs) is a feature's code, not a note or a brief.
const isBundle = (name) => /^slice-.+-bundle\.md$/.test(name);

// The notes, briefs, plans and reports of a project: no archive, no review bundles.
export const handoffNotes = (root) => markdownIn(join(root, HANDOFF)).filter((name) => !isBundle(name));

const belongsTo = (task, name) => {
  const stem = name.slice(0, -3);
  return stem === task || (stem.startsWith(task) && PART.test(stem.slice(task.length)));
};

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const names = (text, name) => new RegExp(`(?<![\\p{L}\\p{N}_.-])${escaped(name)}(?![\\p{L}\\p{N}_-])`, 'u').test(text);

// Every CLAUDE.md of the project, the nested ones included.
const instructionFiles = (root) => {
  const out = [...INSTRUCTIONS].map((name) => join(root, '.claude', name)).filter((path) => existsSync(path));
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'tmp' && !SKIP_DIRS.has(entry.name)) walk(path);
      } else if (INSTRUCTIONS.has(entry.name)) out.push(path);
    }
  };
  walk(root);
  return out;
};

// The files outside tmp/handoff/ that keep a note alive by naming it: the backlog's plans and the CLAUDE.md files.
const keepers = (root, backlog) =>
  [join(root, backlog, 'plans.md'), ...instructionFiles(root)]
    .filter((path) => existsSync(path))
    .map((path) => ({ by: relative(root, path), text: readFileSync(path, 'utf8') }));

// The notes in use → why: touched within STALE_DAYS, named by a keeper, or named by (or a part of the same
// task as) a note in use, and so on. Notes that only name each other are not in use.
const inUse = ({ root, backlog, now }) => {
  const dir = join(root, HANDOFF);
  const all = markdownIn(dir);
  const used = new Map();
  const queue = [];
  const use = (name, why) => {
    if (used.has(name)) return;
    used.set(name, why);
    queue.push(name);
  };
  for (const name of all) if (now - statSync(join(dir, name)).mtimeMs <= STALE_DAYS * DAY) use(name, 'recent');
  for (const { by, text } of keepers(root, backlog)) for (const name of all) if (names(text, name)) use(name, `named in ${by}`);
  for (const live of queue) {
    // A bundle quotes the project's code: a name in it is no reference.
    const text = isBundle(live) ? '' : readFileSync(join(dir, live), 'utf8');
    for (const name of all) {
      if (names(text, name)) use(name, `named in ${HANDOFF}/${live}`);
      else if (belongsTo(live.slice(0, -3), name)) use(name, `goes with ${HANDOFF}/${live}`);
    }
  }
  return used;
};

// False when another session moved the note first. A name already archived gets a number: nothing is replaced.
const moveToArchive = (dir, name, now) => {
  const archive = join(dir, ARCHIVE);
  mkdirSync(archive, { recursive: true });
  const { name: stem, ext } = parse(name);
  let target = join(archive, name);
  for (let n = 2; existsSync(target); n += 1) target = join(archive, `${stem}-${n}${ext}`);
  try {
    renameSync(join(dir, name), target);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  // Its time in the archive counts from now, not from its last edit.
  utimesSync(target, new Date(now), new Date(now));
  return true;
};

// The caller says the task is finished, so its files move whatever names them; the lines naming them are
// returned to be updated, and so are the files that only begin like the task (they may be another one's).
export const archiveTask = ({ root, task, backlog, dryRun = false, now = Date.now() }) => {
  const dir = join(root, HANDOFF);
  const stem = basename(task).replace(/\.md$/, '');
  const all = markdownIn(dir);
  const own = all.filter((name) => belongsTo(stem, name));
  const archived = own.filter((name) => dryRun || moveToArchive(dir, name, now));
  const namedIn = own.length ? keepers(root, backlog).filter(({ text }) => own.some((name) => names(text, name))).map(({ by }) => by) : [];
  return { archived, namedIn, similar: stem ? all.filter((name) => name.startsWith(stem) && !own.includes(name)) : [] };
};

export const sweep = ({ root, backlog, dryRun = false, now = Date.now() }) => {
  const dir = join(root, HANDOFF);
  const archive = join(dir, ARCHIVE);
  const deleted = markdownIn(archive).filter((name) => now - statSync(join(archive, name)).mtimeMs > ARCHIVE_DAYS * DAY);
  if (!dryRun) for (const name of deleted) rmSync(join(archive, name), { force: true });
  const all = markdownIn(dir);
  if (!all.length) return { archived: [], kept: [], deleted };
  const used = inUse({ root, backlog, now });
  const archived = all.filter((name) => !used.has(name) && (dryRun || moveToArchive(dir, name, now)));
  const kept = [...used].filter(([, why]) => why !== 'recent').map(([name, why]) => ({ name, why }));
  return { archived, kept, deleted };
};

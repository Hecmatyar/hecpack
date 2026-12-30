// The handoff notes in tmp/handoff/: which files are notes, which belong to one task, which are still in use,
// and their way out: a finished note goes to tmp/handoff/archive/, which no list of notes reads, and is
// deleted there after ARCHIVE_DAYS. Only .md files directly in the folder are touched, and a review's run folder
// (slice-<feature>/), which is one entry as old as its newest file.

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

const isEntry = (entry) => (entry.isDirectory() ? /^slice-[^.]+$/.test(entry.name) : entry.isFile() && entry.name.endsWith('.md'));
const entriesIn = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(isEntry).map((entry) => entry.name).sort() : []);

const isFolder = (name) => !name.endsWith('.md');
const isBundle = (name) => /^slice-.+-bundle\.md$/.test(name);
// A review's folder and its bundle quote the project's code: a name in them is no reference to a note.
const textOf = (dir, name) => (isFolder(name) || isBundle(name) ? '' : readFileSync(join(dir, name), 'utf8'));

const timeOf = (path) => {
  const stat = statSync(path);
  return stat.isDirectory() ? Math.max(stat.mtimeMs, ...readdirSync(path, { recursive: true }).map((name) => statSync(join(path, name)).mtimeMs)) : stat.mtimeMs;
};

// The note files of a project: no archive, no bundles, no run folders.
export const handoffNotes = (root) => entriesIn(join(root, HANDOFF)).filter((name) => !isFolder(name) && !isBundle(name));

// The notes a session may continue from, newest first, since `since`: no archive, no bundles, no reports; a review's run
// folder ends with a slash.
export const notesSince = (root, since) => {
  const dir = join(root, HANDOFF);
  return entriesIn(dir)
    .filter((name) => !/[.-](report|result|bundle)(-\d+)?\.md$/.test(name))
    .map((name) => ({ path: `${HANDOFF}/${name}${isFolder(name) ? '/' : ''}`, time: timeOf(join(dir, name)) }))
    .filter((note) => note.time >= since)
    .sort((a, b) => b.time - a.time)
    .map((note) => note.path);
};

const belongsTo = (task, name) => {
  const stem = name.replace(/\.md$/, '');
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

// The notes in use → why: touched within STALE_DAYS, named by a keeper, an open pane's, or named by (or a part of the same
// task as) a note in use, and so on. Notes that only name each other are not in use.
const inUse = ({ root, backlog, now }) => {
  const dir = join(root, HANDOFF);
  const all = entriesIn(dir);
  const used = new Map();
  const queue = [];
  const use = (name, why) => {
    if (used.has(name)) return;
    used.set(name, why);
    queue.push(name);
  };
  for (const name of all) if (now - timeOf(join(dir, name)) <= STALE_DAYS * DAY) use(name, 'recent');
  for (const { by, text } of keepers(root, backlog)) for (const name of all) if (names(text, name)) use(name, `named in ${by}`);
  for (const { pane, task, files = [] } of openPanes(root)) for (const name of all) if (files.includes(name) || belongsTo(task, name)) use(name, `of the open pane ${pane}`);
  for (const live of queue) {
    const text = textOf(dir, live);
    for (const name of all) {
      if (names(text, name)) use(name, `named in ${HANDOFF}/${live}`);
      else if (belongsTo(live.replace(/\.md$/, ''), name)) use(name, `goes with ${HANDOFF}/${live}`);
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
  const all = entriesIn(dir);
  const own = all.filter((name) => belongsTo(stem, name));
  const archived = own.filter((name) => dryRun || moveToArchive(dir, name, now));
  const namedIn = own.length ? keepers(root, backlog).filter(({ text }) => own.some((name) => names(text, name))).map(({ by }) => by) : [];
  return { archived, namedIn, similar: stem ? all.filter((name) => name.startsWith(stem) && !own.includes(name)) : [] };
};

// The panes open in this project (scripts/delegate.mjs), by their state files.
const openPanes = (root) => {
  const dir = join(root, 'tmp/delegate');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => /^[\w-]+\.json$/.test(name)).map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')));
};

// A closed pane's notes, once its work is over: `files`, those sent into it, and its task's brief and reports. The plan
// and the task's own note stay, since the next piece goes on from them, and so does what another open pane has.
export const archivePane = ({ root, task, files = [], now = Date.now() }) => {
  const dir = join(root, HANDOFF);
  const others = openPanes(root);
  const isOver = (name) => {
    if (name === `${task}.md` || /-plan(-\d+)?\.md$/.test(name) || others.some((pane) => pane.files?.includes(name))) return false;
    const spent = belongsTo(task, name) && /[.-](brief|report|result|review|bundle)(-\d+)?\.md$/.test(name);
    return files.includes(name) || (spent && !others.some((pane) => pane.task === task));
  };
  return entriesIn(dir).filter((name) => isOver(name) && moveToArchive(dir, name, now));
};

export const sweep = ({ root, backlog, dryRun = false, now = Date.now() }) => {
  const dir = join(root, HANDOFF);
  const archive = join(dir, ARCHIVE);
  const deleted = entriesIn(archive).filter((name) => now - statSync(join(archive, name)).mtimeMs > ARCHIVE_DAYS * DAY);
  if (!dryRun) for (const name of deleted) rmSync(join(archive, name), { recursive: true, force: true });
  const all = entriesIn(dir);
  if (!all.length) return { archived: [], kept: [], deleted };
  const used = inUse({ root, backlog, now });
  const archived = all.filter((name) => !used.has(name) && (dryRun || moveToArchive(dir, name, now)));
  const kept = [...used].filter(([, why]) => why !== 'recent').map(([name, why]) => ({ name, why }));
  return { archived, kept, deleted };
};

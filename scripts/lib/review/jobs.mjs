// The jobs of a slice review that runs in panes (panes.mjs), each a record on disk, <F>/stage/<task>.json, so that any later
// process goes on from it. The file --jobs names is a JSON array; a job is one of
//
//   { "read": 1, "words": "<the scope in the user's words>", "bugs": true }     a reading of that line of packs
//   { "continue": "read-1" }                              the reading that goes on where that report stopped
//   { "task": "fix", "message": "<text, or a file with it>", "role": "builder" }       a new pane: builder, reviewer or slice-reviewer
//   { "task": "fix-2", "message": "…", "pane": "fix" }    a turn into an open pane, by its task here or its id
//
// and any of them may have
//   after      [<task>, …]: sent once the report of each is in. PARTIAL, QUESTION, BLOCKED, PLAN, SPLIT or no report holds it: it
//              stays owed until given again with another after
//   snapshot   { "folder": "<F>/before", "files": [<path>, …] } or { "folder": …, "diff": true }, taken right before the send
//   effort, model   of a new pane, when not the role's own
// A task's report is <F>/<task>.md. A task given again with other fields replaces the old one while it is not sent.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { continueStage, moreOf, readStage, Refused, reportName, textIn } from './stage.mjs';

const FIELDS = ['read', 'bugs', 'words', 'continue', 'task', 'message', 'role', 'pane', 'after', 'snapshot', 'effort', 'model'];
export const STAGE_OF = { 'slice-reviewer': 'READ', builder: 'FIX', reviewer: 'REVIEW' };
// The reports that leave their work open.
export const LEFT_OPEN = /^(?:PARTIAL|QUESTION|BLOCKED|PLAN|SPLIT)$/;

// The records of a run folder. A write goes through a rename: a kill or a reader never meets half a file.
export const recordsIn = (root, folder) => {
  const stage = join(root, folder, 'stage');
  mkdirSync(stage, { recursive: true });
  const fileOf = (task) => join(stage, `${task}.json`);
  const load = (task) => (existsSync(fileOf(task)) ? JSON.parse(readFileSync(fileOf(task), 'utf8')) : null);
  return {
    load,
    all: () => readdirSync(stage).filter((name) => name.endsWith('.json')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map((name) => load(name.slice(0, -5))),
    save: (job) => {
      writeFileSync(`${fileOf(job.task)}.tmp`, `${JSON.stringify(job, null, 2)}\n`);
      renameSync(`${fileOf(job.task)}.tmp`, fileOf(job.task));
      return job;
    },
  };
};

// What delegate.mjs takes in a task: a letter of another script by its number.
const paneName = (folder) => folder.replace(/^.*\//, '').replace(/[^\w.-]/gu, (letter) => letter.codePointAt(0).toString(36));

const taskOf = ({ root, folder }, given, taken) => {
  if (given.read !== undefined) return `read-${given.read}${given.bugs ? '-bugs' : ''}`;
  return given.continue === undefined ? given.task : moreOf(root, folder, reportName(given.continue), taken);
};

const shapeFault = (given) => {
  if (!given || typeof given !== 'object' || Array.isArray(given)) return 'an object';
  const stray = Object.keys(given).find((key) => !FIELDS.includes(key));
  if (stray) return `no field ${stray}`;
  const kinds = ['read', 'continue', 'message'].filter((key) => given[key] !== undefined);
  if (kinds.length !== 1) return 'one of read, continue, message';
  if (kinds[0] !== 'message') return ['task', 'role', 'pane'].some((key) => key in given) ? 'task, role and pane go with a message' : null;
  if (!/^[\w.-]+$/.test(given.task ?? '')) return 'task: letters, digits, . _ -';
  if (/^read-\d/.test(given.task)) return 'task: read-<n> is the name of a reading';
  if (Boolean(given.role) === Boolean(given.pane)) return 'a message goes to a role or into a pane';
  if (given.role && !STAGE_OF[given.role]) return `role: ${Object.keys(STAGE_OF).join(' | ')}`;
  return given.pane && (given.effort || given.model) ? 'an open pane keeps its effort and model' : null;
};
const listFault = ({ after = [], snapshot }) => {
  if (!Array.isArray(after)) return 'after: an array of tasks';
  return snapshot && !(typeof snapshot.folder === 'string' && (snapshot.diff || snapshot.files?.length)) ? 'snapshot: { folder, files } or { folder, diff: true }' : null;
};

// Throws on a task nobody knows and on a circle among what a task waits for, near or far.
const checkAfter = (task, afterOf, path = []) => {
  const names = afterOf(task);
  if (!names) throw new Refused(`job ${path.at(-1)}: after: no job ${task}`);
  if (path.includes(task)) throw new Refused(`after: a circle: ${[...path.slice(path.indexOf(task)), task].join(' → ')}`);
  for (const name of names) checkAfter(name, afterOf, [...path, task]);
};

// Takes the jobs of a file into the run folder → their tasks; every one is checked before the first is saved. isOpen(pane id):
// whether that pane is there.
export const takeJobs = (run, records, file, { isOpen, now }) => {
  const { root, folder, feature } = run;
  let all;
  try {
    all = JSON.parse(textIn(root, file) || 'null');
  } catch (error) {
    throw new Refused(`${file}: ${error.message}`);
  }
  if (!Array.isArray(all) || !all.length) throw new Refused(`${file}: a JSON array of jobs`);
  const known = records.all();
  const jobs = [];
  for (const [at, given] of all.entries()) {
    const wrong = (why) => new Refused(`job ${given?.task ?? at + 1}: ${why}`);
    const fault = shapeFault(given) ?? listFault(given);
    if (fault) throw wrong(fault);
    // The very same job is the one there is, whatever became of it.
    const same = known.find((job) => JSON.stringify(job.given) === JSON.stringify(given));
    if (same) {
      jobs.push(same);
      continue;
    }
    const task = taskOf(run, given, [...known, ...jobs].map((job) => job.task));
    if (jobs.some((job) => job.task === task)) throw wrong(`${task} stands twice`);
    const old = known.find((job) => job.task === task);
    if (old?.state === 'done') throw wrong(`${task} is done: a name of its own`);
    if (old?.pane && isOpen(old.pane)) throw wrong(`${task} is at work in ${old.pane}: a name of its own`);
    if (textIn(root, `${folder}/${task}.md`)) throw wrong(`${folder}/${task}.md is there already`);
    const into = given.pane && (known.find((job) => job.task === given.pane)?.pane ?? given.pane);
    if (into && !isOpen(into)) throw wrong(`no open pane ${given.pane}`);
    if (given.read !== undefined) readStage(root, { feature, folder, n: given.read, bugs: given.bugs, words: given.words, inPane: true });
    if (given.continue !== undefined && !(given.after ?? []).includes(reportName(given.continue))) continueStage(root, { feature, folder, from: given.continue, task, inPane: true });
    const role = given.message === undefined ? 'slice-reviewer' : given.role;
    jobs.push({ task, name: `${paneName(folder)}.${task}`, given, role, ...(into && { into }), stage: STAGE_OF[role], state: 'queued', pane: null, taken: now() });
  }
  const afterOf = (task) => {
    const job = [...jobs, ...known].find((each) => each.task === task);
    return job && (job.given.after ?? []);
  };
  jobs.forEach(({ task }) => checkAfter(task, afterOf));
  jobs.filter((job) => !known.includes(job)).forEach(records.save);
  return jobs.map(({ task }) => task);
};

// What a job sends, made when it goes: a reading's brief, or the message, or the text of the file it names.
export const messageOf = ({ root, folder, feature }, { task, given }) => {
  if (given.read !== undefined) return readStage(root, { feature, folder, n: given.read, bugs: given.bugs, words: given.words, inPane: true }).text;
  if (given.continue !== undefined) return continueStage(root, { feature, folder, from: given.continue, task, inPane: true }).text;
  return !given.message.includes('\n') && /\.\w+$/.test(given.message.trim()) && textIn(root, given.message.trim()) ? textIn(root, given.message.trim()) : given.message;
};

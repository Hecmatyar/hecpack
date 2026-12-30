// The panes of a slice review (modules.panes): sends each job (jobs.mjs) through delegate.mjs, waits, and writes its report
// into the run folder the moment its pane is done. Everything it knows is on disk there, so the same call again, or another
// process, goes on: a report that is in stays, an open pane is waited for, the rest is sent. It answers no permission
// question and closes no pane it did not fail to start.
//
//   run [--jobs <file>] [--cap <n>]   the jobs of the file, without it all that is owed; --cap: so many panes at once at most
//   collect                           waits for the panes still open and takes their reports; sends nothing
//   stop                              the calls at work send nothing more, each ends with the panes it waits on
//
// Run it in the foreground with the longest timeout there is; cut off, the same call goes on. At most three features are read at
// once in a project: a fourth one's reading waits by itself and says so. A line when a message goes in, «<task> · <pane> ·
// sent», and one at the end, «<task> · <pane> · <report> · <its first line> · context=<n>k»; for a job not done what
// delegate.mjs said, whole in <F>/<task>-state.txt when it is long: blocked is a question for the user, then run again.
// Printed lines go to <F>/status.txt too. The last line: «owed: <task> (<why>), …» or «nothing is owed».

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { identity, isAlive, processes, withState } from '../claims.mjs';
import { LEFT_OPEN, messageOf, recordsIn, STAGE_OF, takeJobs } from './jobs.mjs';
import { plain, statusOf } from './reports.mjs';
import { snapshot } from './snapshot.mjs';
import { Refused, textIn } from './stage.mjs';

const DELEGATE = fileURLToPath(new URL('../../delegate.mjs', import.meta.url));
const FEATURES = 3;
// How often a waiting job is looked at again.
const LOOK_MS = 5_000;
const SHOWN = 200;
// delegate.mjs's exit codes.
const [BLOCKED, INTERIM] = [3, 5];
// A pane in one of these is still at work: its place under the cap stays taken.
const KEEPS_PLACE = /^(?:blocked|timeout|interim)$/;

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);

// What reaches outside the run folder: delegate(args) → { code, out }; pane(id) → { role, briefed, transcript } of an open pane
// or null, by the files delegate.mjs keeps.
export const paneDeps = (root) => ({
  delegate: (args) =>
    new Promise((done) => {
      const child = spawn(process.execPath, [DELEGATE, ...args, '--project', root], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk) => (out += chunk));
      child.on('error', (error) => (out += error.message));
      child.on('close', (code) => done({ code: code ?? 1, out: out.trim() }));
    }),
  pane: (id) => {
    const kept = readJson(join(root, 'tmp/delegate', `${id.replace(/[^\w-]/g, '-')}.json`));
    return kept && { role: kept.role, briefed: kept.briefed, transcript: readJson(join(root, 'tmp/delegate', `${kept.session}.state.json`))?.transcript };
  },
  pause: delay,
  now: () => new Date().toISOString(),
  print: console.log,
});

// ---- Who is at work ----------------------------------------------------------------------------------

// The jobs at work by run folder, with the process of each: tmp/hecpack/review.json, changed under its lock.
const holdsIn = (root, folder) => {
  const own = identity(processes()?.get(process.pid)) ?? { pid: process.pid };
  const isLive = (id, table) => {
    if (id.pid === own.pid && id.start === own.start) return true;
    if (table() && id.start) return isAlive(table(), id);
    try {
      process.kill(id.pid, 0);
      return true;
    } catch (error) {
      return error.code === 'EPERM';
    }
  };
  const change = (act) =>
    withState(root, 'review', {}, (state) => {
      // The processes are read only when another one has a job.
      let read;
      const table = () => (read ??= { rows: processes() }).rows;
      for (const [name, jobs] of Object.entries(state)) {
        for (const [task, id] of Object.entries(jobs)) if (!isLive(id, table)) delete jobs[task];
        if (!Object.keys(jobs).length) delete state[name];
      }
      return act(state);
    });
  return {
    // Takes a job for this process → null, or why not: { at: another has it } or { reading: [folder] }, three others being read
    // and this one new.
    take: (task, { isReading, isNew }) =>
      change((state) => {
        if (state[folder]?.[task]) return { at: state[folder][task].pid };
        const read = Object.keys(state).filter((name) => name !== folder && Object.values(state[name]).some((id) => id.isReading));
        if (isReading && isNew && read.length >= FEATURES) return { reading: read };
        (state[folder] ??= {})[task] = { ...own, isReading };
        return null;
      }),
    free: (task) => change((state) => void delete state[folder]?.[task]),
    at: () => change((state) => Object.keys(state[folder] ?? {})),
  };
};

// ---- One job -----------------------------------------------------------------------------------------

const wordIn = (out) => /^(?:state=|error=|(?=refused))(\w+)/m.exec(out)?.[1] ?? 'failed';
const paneIn = (out) => /^pane=(\S+)/m.exec(out)?.[1] ?? null;
const markOf = ({ name }) => `(turn ${name})`;

// Gets a job as far as it goes now → its record. mayOpen: a pane may be started and a message sent.
const follow = async (store, task, mayOpen) => {
  const { root, folder, deps, records, say } = store;
  let job = records.load(task);
  // Another call took its report between the look and the hold.
  if (job.state === 'done') return job;
  const keep = (changes) => (job = records.save({ ...job, ...changes }));
  const owe = (out, word = wordIn(out)) => {
    const line = out.replace(/\s+/g, ' ').trim();
    const isLong = line.length > SHOWN;
    if (isLong) appendFileSync(join(root, folder, `${task}-state.txt`), `${deps.now()}\n${out}\n`);
    say([task, job.pane, isLong ? `${line.slice(0, SHOWN)}… whole: ${folder}/${task}-state.txt` : line].filter(Boolean).join(' · '));
    return keep({ word });
  };
  const seen = (pane) => ({ pane, transcript: deps.pane(pane)?.transcript ?? job.transcript, role: job.role ?? deps.pane(pane)?.role, stage: job.stage ?? STAGE_OF[deps.pane(pane)?.role] });

  // The pane the message is in, or its own one it still has to get into.
  if (job.into) job.pane = readIfSent(deps, job) ? job.into : null;
  else if (!job.pane || !deps.pane(job.pane)) job.pane = paneIn((await deps.delegate(['list'])).out.split('\n').find((line) => line.includes(` task=${job.name} `)) ?? '');
  const isIn = job.pane && (job.into || deps.pane(job.pane)?.briefed);
  if (!isIn) {
    if (!mayOpen) return job;
    const brief = `${folder}/${task}-brief.md`;
    const isFresh = !job.pane;
    if (isFresh) {
      writeFileSync(join(root, brief), `${messageOf(store, job).trimEnd()}\n${job.into ? `\n${markOf(job)}\n` : ''}`);
      const { snapshot: asked } = job.given;
      // The copies of an earlier try stay: new ones could hold the builder's edits.
      if (asked && !(job.snapshot && !asked.diff)) keep({ snapshot: snapshot(root, asked) });
      keep({ from: deps.now(), word: undefined });
    }
    const flags = ['model', 'effort'].flatMap((key) => (job.given[key] ? [`--${key}`, job.given[key]] : []));
    const send = () => deps.delegate(['send', ...(job.into || job.pane ? ['--pane', job.into ?? job.pane, '--message', brief] : ['--role', job.role, '--task', job.name, '--brief', brief, ...flags])]);
    let sent = await send();
    // The pane is closed already: once more, then it is the user's to know.
    if (sent.code && wordIn(sent.out) === 'start_failed') sent = await send();
    const pane = job.into ?? paneIn(sent.out) ?? job.pane;
    if (sent.code && sent.code !== BLOCKED) return owe(sent.out);
    keep(seen(pane));
    if (sent.code === BLOCKED) return owe(sent.out);
    say([task, pane, 'sent', job.snapshot].filter(Boolean).join(' · '));
  }
  const waited = await deps.delegate(['wait', '--pane', job.pane]);
  keep(seen(job.pane));
  if (waited.code) return owe(waited.out);
  const { code, out } = await deps.delegate(['result', '--pane', job.pane]);
  const [context, ...rest] = out.split('\n');
  const text = rest.slice(code === INTERIM ? 1 : 0).join('\n').trim();
  // delegate.mjs calls a report interim when a sentence stands before its status word.
  const status = statusOf(text);
  if (code && !(code === INTERIM && status)) return owe(out);
  const report = `${folder}/${task}.md`;
  writeFileSync(join(root, report), `${text}\n`);
  const said = status?.line ?? plain(text.split('\n')[0]);
  // Said before it is saved: a kill in between says it twice, never loses it.
  say([task, job.pane, report, said.length > SHOWN ? `${said.slice(0, SHOWN)}…` : said, /^context=\S+/.exec(context)?.[0]].filter(Boolean).join(' · '));
  return keep({ state: 'done', word: undefined, status: status?.word ?? 'no status', to: deps.now() });
};

// Whether the message of a turn stands in its pane: the transcript shows its mark.
const readIfSent = ({ pane }, job) => {
  const { transcript } = pane(job.into) ?? {};
  return Boolean(transcript && existsSync(transcript) && readFileSync(transcript, 'utf8').includes(markOf(job)));
};

// ---- One call ----------------------------------------------------------------------------------------

const LATER = 'later';

const lead = async (store, tasks, { cap, mayOpen }) => {
  const { records, holds, deps, say } = store;
  const started = deps.now();
  const isStopped = () => textIn(store.root, `${store.folder}/stage/stop`) >= started;
  const left = [...tasks];
  const running = new Map();
  let kept = 0;
  let isTold = false;
  const unmetOf = (job) => (job.given.after ?? []).map((task) => records.load(task)).filter((other) => other.state !== 'done' || LEFT_OPEN.test(other.status));
  // The job whose report is still to be taken from the pane a turn goes into: a new turn would hide it.
  const firstIn = (job) => job.into && records.all().find((other) => other.task !== job.task && other.state !== 'done' && other.pane === job.into);
  // Whether a job starts now: true, LATER for one that waits for something at work elsewhere, false.
  const isReady = (job) => {
    if (mayOpen) {
      const unmet = unmetOf(job);
      if (unmet.length) return unmet.every(({ task }) => holds.at().includes(task)) && LATER;
      if (firstIn(job)) return holds.at().includes(firstIn(job).task) && LATER;
    }
    const why = holds.take(job.task, { isReading: job.stage === 'READ' && !job.into, isNew: mayOpen && !job.pane });
    if (why?.reading && !isTold) {
      say(`${job.task} · waits, ${FEATURES} features are being read: ${why.reading.join(', ')}`);
      isTold = true;
    }
    return why ? LATER : true;
  };
  const work = async (task) => {
    try {
      const { word } = await follow(store, task, mayOpen);
      if (KEEPS_PLACE.test(word)) kept += 1;
    } catch (error) {
      // One job's fault never takes the others with it.
      say(`${task} · ${error.message}`);
      records.save({ ...records.load(task), word: 'failed' });
    } finally {
      holds.free(task);
      running.delete(task);
    }
  };
  for (;;) {
    let isWaiting = false;
    for (const task of isStopped() ? [] : [...left]) {
      if (running.size + kept >= cap) break;
      const job = records.load(task);
      if (job.state === 'done') {
        say(`${task} · ${job.status} · in already`);
        left.splice(left.indexOf(task), 1);
        continue;
      }
      const ready = isReady(job);
      isWaiting ||= ready === LATER;
      if (ready !== true) continue;
      left.splice(left.indexOf(task), 1);
      running.set(task, work(task));
    }
    if (!running.size && (isStopped() || !isWaiting)) break;
    await Promise.race([...running.values(), ...(left.length && !isStopped() ? [deps.pause(LOOK_MS)] : [])]);
  }
  const why = (job) => {
    if (holds.at().includes(job.task)) return 'at work';
    if (job.state === 'done') return job.status;
    if (job.word || job.pane) return [job.word ?? 'open', job.pane ?? job.into].filter(Boolean).join(', ');
    const unmet = unmetOf(job);
    if (unmet.length) return `waits for ${unmet.map((other) => `${other.task}: ${why(other)}`).join('; ')}`;
    return firstIn(job) ? `not sent: ${job.into} owes ${firstIn(job).task}` : 'not sent';
  };
  const owed = records.all().filter(({ state }) => state !== 'done');
  deps.print(owed.length ? `owed: ${owed.map((job) => `${job.task} (${why(job)})`).join(', ')}` : 'nothing is owed');
  return owed.some(({ task }) => tasks.includes(task)) ? 3 : 0;
};

// run, collect or stop → { exitCode, lines: [] }: it prints as it goes.
export const conduct = async ({ root, command, feature, folder, jobs, cap = Infinity }, given) => {
  const deps = { ...paneDeps(root), ...given };
  if (!existsSync(join(root, folder))) throw new Refused(`no run folder ${folder}`);
  const records = recordsIn(root, folder);
  if (command === 'stop') {
    writeFileSync(join(root, folder, 'stage/stop'), deps.now());
    deps.print('stop: nothing more is sent, the panes at work are waited for');
    return { exitCode: 0, lines: [] };
  }
  const say = (line) => {
    appendFileSync(join(root, folder, 'status.txt'), `${deps.now()} ${line}\n`);
    deps.print(line);
  };
  const store = { root, folder, feature, deps, records, say, holds: holdsIn(root, folder) };
  const owed = () => records.all().filter(({ state }) => state !== 'done').map(({ task }) => task);
  const tasks = jobs ? takeJobs(store, records, jobs, { isOpen: (id) => Boolean(deps.pane(id)), now: deps.now }) : owed();
  return { exitCode: await lead(store, tasks, { cap, mayOpen: command === 'run' }), lines: [] };
};

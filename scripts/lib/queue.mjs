// The heavy-command queue of parallel sessions in one working tree (`modules.queue` in the config): one command at
// a time in each lane. A hook takes a lease for a Bash call (its tool_use_id) before it runs and frees it after.
// State: tmp/hecpack/queue.json (lib/claims.mjs), { leases: [{ id, session, agent, lanes, label, since, limit,
// owner, run }], waiters: [the same with `process`, and `until` once its wait ran out] }, waiters in arrival order;
// owner is the session's process.
// Nothing tells a hook that a call was denied or interrupted, so a lease lives by its command: once the shell that
// runs the line is seen under the session's process (`run`), until it ends; before that for START_MS, which a
// permission prompt may outlast (the lane then goes to whoever waits for it). A command moved to the background
// keeps its lane the same way. Without ps a lease lives for its Bash timeout and START_MS.
// A call takes all its lanes at once, so two calls never each hold a lane the other waits for.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runKind } from '../hooks/guard.mjs';
import { calls, everyCall, PACKAGE_MANAGERS } from '../hooks/shell.mjs';
import { age, identity, inProject, isAlive, processes, readState, sessionProcess, withState } from './claims.mjs';
import { detectE2E, kindsOf, readJson } from './detect.mjs';
import { parseStack, quote, STACK } from './validate.mjs';

export const LANES = ['checks', 'e2e', 'build'];
const NO_LANE = 'none';
const START_MS = 60 * 1000;
const BASH_TIMEOUT_MS = 120 * 1000;
const POLL_MS = 1000;
const KEPT_MS = 60 * 1000;
const NAME = 'queue';
const empty = () => ({ leases: [], waiters: [] });

// ── The lanes of a command ──────────────────────────────────────────────────────────────────────────────────

const CHECKS = new Set(['typecheck', 'lint', 'test']);
const WEB_BUILD = /^(?:vite build|next build|nuxt build|astro build|webpack|rollup|tsup|esbuild|ng build|react-scripts build|go build|cargo build)(?=\s|$)/;
// A call that only prints, or that stays up: it would hold its lane for good.
const NOT_A_RUN = /^--(?:help|version|list|listTests|watch|watchAll|plan|dry-run)$/;
const FOLDER_FLAGS = new Set(['-C', '--cwd', '--prefix', '--dir']);

const rowsOf = (modules) => {
  if (!Array.isArray(modules?.queueLanes)) return [];
  return modules.queueLanes.flatMap((row) => {
    try {
      return row?.pattern && row.lane ? [{ test: new RegExp(row.pattern), lane: String(row.lane) }] : [];
    } catch (error) {
      console.error(`hecpack queue: modules.queueLanes: ${error.message}`);
      return [];
    }
  });
};

// The built-in lanes in their order, then the config's own as they come.
export const laneOrder = (modules) => [...new Set([...LANES, ...rowsOf(modules).map((row) => row.lane)])].filter((lane) => lane !== NO_LANE);

const textOf = ({ program, args }) => [program, ...args].join(' ');

// The commands stack.md names (the user may have edited them) and the suite's own runner script, with their lane.
const projectCommands = (root) => {
  const file = join(root, STACK);
  const stack = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const e2e = /^## E2E[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(stack)?.[1] ?? '';
  const suites = e2e
    .split('\n')
    .filter((line) => /^\s*[-*]\s/.test(line) && !/must be up/i.test(line))
    .flatMap((line) => /`([^`]+\s[^`]+)`/.exec(line)?.[1] ?? []);
  const runners = detectE2E(root, readJson(join(root, 'package.json')), []).filter((item) => item.runner === 'custom').map((item) => item.command);
  const rows = [...[...suites, ...runners].map((command) => ['e2e', command]), ...parseStack(stack).map(({ command }) => ['checks', command])];
  return rows.flatMap(([lane, command]) => {
    const first = calls(command, root)[0];
    return first ? [{ lane, text: textOf(first) }] : [];
  });
};

const laneOfKind = (root, call) => {
  const heavy = runKind(call, (cwd) => scriptsOf(root, cwd));
  if (heavy === 'e2e' || heavy === 'build') return heavy;
  const kinds = kindsOf(root, call.words.map(quote).join(' '), inProject(root, call.cwd));
  if (kinds.includes('e2e')) return 'e2e';
  if (kinds.some((kind) => CHECKS.has(kind))) return 'checks';
  return [textOf(call), ...bodies(root, call)].some((text) => WEB_BUILD.test(text)) ? 'build' : undefined;
};

const scriptsOf = (root, cwd) => (readJson(join(cwd, 'package.json')) ?? readJson(join(root, 'package.json')))?.scripts ?? {};

// The package script a call runs, as its commands.
const bodies = (root, call) => {
  if (!PACKAGE_MANAGERS.has(call.program)) return [];
  const scripts = scriptsOf(root, call.cwd);
  const body = call.args.map((arg) => (Object.hasOwn(scripts, arg) ? scripts[arg] : undefined)).find((text) => typeof text === 'string');
  return body ? calls(body, call.cwd).map(textOf) : [];
};

const runsIn = ({ args, cwd }) => {
  const at = args.findIndex((arg) => FOLDER_FLAGS.has(arg));
  return at >= 0 && args[at + 1] ? resolve(cwd, args[at + 1]) : cwd;
};

// The lane of one call of a line, by the project's own commands and the config's rows; undefined for a light one and for
// what runs outside the root.
const laneReader = (root, modules) => {
  const rows = rowsOf(modules);
  let known;
  return (call) => {
    if (inProject(root, runsIn(call)) === undefined || call.args.some((arg) => NOT_A_RUN.test(arg))) return undefined;
    const text = textOf(call);
    const texts = [call.words.join(' '), text, ...bodies(root, call)];
    const own = rows.find(({ test }) => texts.some((item) => test.test(item)));
    if (own) return own.lane;
    if (call.args.some((arg) => /(?:^|\/)scripts\/validate\.mjs$/.test(arg))) return 'checks';
    known ??= projectCommands(root);
    return known.find((item) => text === item.text || text.startsWith(`${item.text} `))?.lane ?? laneOfKind(root, call);
  };
};

// The lanes a Bash line needs, in the lanes' order; [] for a light one.
export const lanesOf = (root, line, cwd, modules = {}) => {
  const lanes = new Set(calls(line, cwd).map(laneReader(root, modules)));
  return laneOrder(modules).filter((lane) => lanes.has(lane));
};

// ── Lines the queue refuses ─────────────────────────────────────────────────────────────────────────────────

// The output file of a command the Bash tool moved to the background, and the queue's own state.
const TASK_OUTPUT = /(^|\/)tasks\/[^/]*\.output$/;
const QUEUE_STATE = /(^|\/)tmp\/hecpack\/queue\.json$/;
const watchesJob = ({ program, words, args }, outputs) =>
  ['ps', 'pgrep'].includes(program) ||
  (program === 'kill' && args.includes('-0')) ||
  words.some((word, at) => TASK_OUTPUT.test(word) || QUEUE_STATE.test(word) || outputs.has(word) || (/(^|\/)queue\.mjs$/.test(word) && words[at + 1] === 'status'));

// Whether a line polls: a loop of it sleeps and looks again at a job that runs elsewhere (its output, its process, the
// queue) or runs a heavy command again. One look after a sleep, and a loop that waits for a server or a file, do not.
export const polls = (root, line, cwd, modules = {}) => {
  const looped = everyCall(line, cwd).filter((call) => call.loop);
  if (!looped.some((call) => call.program === 'sleep')) return false;
  const outputs = new Set([...line.matchAll(/\b(\w+)=["']?[^\s"';]*\/tasks\/[^\s"';/]*\.output\b/g)].flatMap(([, name]) => [`$${name}`, `\${${name}}`]));
  const laneOf = laneReader(root, modules);
  return looped.some((call) => watchesJob(call, outputs) || (call.program && laneOf(call)));
};

const SKIPS_CACHE = { __proto__: null, nx: /^--skip(-nx-c|NxC)ache(=(?!false$).*)?$/, turbo: /^--force(=(?!false$).*)?$/ };

// Whether a line throws a task runner's cache away and says no reason (`# why: …` on the line): the cache returns what
// did not change at once, so the flag only holds the lane longer.
export const skipsCache = (line, cwd) => !/#\s*why:\s*\S/.test(line) && calls(line, cwd).some(({ program, args }) => args.some((arg) => SKIPS_CACHE[program]?.test(arg)));

// ── Leases ──────────────────────────────────────────────────────────────────────────────────────────────────

// The longest plain run of a line without quotes and backslashes: how the shell's arguments quote it varies.
const bare = (text) => text.replace(/[\s'"\\]/g, '');
const needleOf = (command) => command.split(/[^\x20-\x7e]+/).map(bare).reduce((best, part) => (part.length > best.length ? part : best), '');

// The topmost process under the session's that runs the lease's command.
const findRun = (table, { owner, needle }) => {
  if (!owner || !needle) return undefined;
  const children = new Map();
  for (const row of table.values()) children.set(row.parent, [...(children.get(row.parent) ?? []), row]);
  const queue = [...(children.get(owner.pid) ?? [])];
  for (const row of queue) {
    if (bare(row.args).includes(needle)) return identity(row);
    queue.push(...(children.get(row.pid) ?? []));
  }
  return undefined;
};

// Whether a lease still holds; ties it to its command's process on the way.
const holds = (lease, table, now) => {
  if (!table) return now - lease.since < lease.limit + START_MS;
  if (lease.run) return isAlive(table, lease.run);
  if (lease.owner && !isAlive(table, lease.owner)) return false;
  lease.run = findRun(table, lease);
  return Boolean(lease.run) || now - lease.since < START_MS;
};

// Whether a waiter still waits: its hook's process lives, or its wait ran out so lately that its turn may run it again.
const waits = (waiter, table, now) => (waiter.until ? now < waiter.until : !table || !waiter.process || isAlive(table, waiter.process));

const shares = (a, b) => a.lanes.some((lane) => b.lanes.includes(lane));
const sameTurn = (a, b) => a.session === b.session && a.agent === b.agent;

// One try for the lanes of `ask`: → { status: 'granted' }, { status: 'refused', by } when the same turn's running
// command holds a later lane, or { status: 'waiting', by } with what is in the way; the call then has its place.
export const request = (root, ask, { order = LANES, table = processes(), now = Date.now() } = {}) =>
  withState(root, NAME, empty(), (state) => {
    state.leases = state.leases.filter((lease) => holds(lease, table, now));
    state.waiters = state.waiters.filter((waiter) => waits(waiter, table, now));
    // Its own place in line, or the one the same command of this turn kept when its wait ran out.
    const isOwn = (waiter) => waiter.id === ask.id || Boolean(waiter.until && sameTurn(waiter, ask) && waiter.needle === ask.needle);
    const drop = () => {
      state.waiters = state.waiters.filter((waiter) => !isOwn(waiter));
    };
    const own = state.leases.filter((lease) => sameTurn(lease, ask) && (lease.run || !table));
    const later = own.find((lease) => ask.lanes.some((lane) => !lease.lanes.includes(lane) && lease.lanes.some((held) => order.indexOf(held) > order.indexOf(lane))));
    if (later) {
      drop();
      return { status: 'refused', by: [later] };
    }
    const place = state.waiters.findIndex(isOwn);
    const ahead = place < 0 ? state.waiters : state.waiters.slice(0, place);
    const by = [...state.leases, ...ahead].filter((item) => shares(item, ask));
    if (by.length) {
      if (place < 0) state.waiters.push({ ...ask, since: now });
      else if (state.waiters[place].id !== ask.id) state.waiters[place] = { ...ask, since: state.waiters[place].since };
      return { status: 'waiting', by };
    }
    drop();
    const { process: _, ...lease } = ask;
    state.leases.push({ ...lease, since: now });
    return { status: 'granted' };
  });

// Keeps the place of a call whose wait ran out for KEPT_MS, so running the command again goes on waiting there.
const keepPlace = (root, id, now = Date.now()) =>
  withState(root, NAME, empty(), (state) => {
    for (const waiter of state.waiters) if (waiter.id === id) Object.assign(waiter, { until: now + KEPT_MS });
  });

// Waits for the lanes up to `waitMs`: the last answer of `request`, 'waiting' when the time ran out.
export const acquire = async (root, { id, session, agent = '', lanes, command, limit = BASH_TIMEOUT_MS }, { order, waitMs, pollMs = POLL_MS }) => {
  const table = processes();
  const ask = {
    id, session, agent, lanes, limit,
    label: command.trim().split('\n')[0].slice(0, 120),
    needle: needleOf(command),
    owner: sessionProcess(table),
    process: identity(table?.get(process.pid)),
  };
  const deadline = Date.now() + waitMs;
  for (let answer = request(root, ask, { order, table }); ; answer = request(root, ask, { order })) {
    if (answer.status !== 'waiting') return answer;
    if (Date.now() >= deadline) {
      keepPlace(root, id);
      return answer;
    }
    await delay(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }
};

// Frees the lease of a finished call; one that went on in the background keeps it until its process ends.
export const release = (root, id, { background = false } = {}) => {
  if (!readState(root, NAME, empty()).leases.some((lease) => lease.id === id)) return;
  const table = background ? processes() : undefined;
  withState(root, NAME, empty(), (state) => {
    state.leases = state.leases.filter((lease) => {
      if (lease.id !== id) return true;
      lease.run ??= table && findRun(table, lease);
      return background && Boolean(lease.run);
    });
  });
};

export const describe = (item, now = Date.now()) =>
  `\`${item.label}\` of session ${item.session.slice(0, 8)}${item.agent ? ' (a subagent)' : ''}, ${item.run ? `pid ${item.run.pid}, ` : ''}${age(item.since, now)}`;

// Each lane with what holds it and what waits, dead ones left out; writes nothing.
export const status = (root, order = LANES, now = Date.now()) => {
  const { leases, waiters } = readState(root, NAME, empty());
  const table = leases.length || waiters.length ? processes() : undefined;
  const live = leases.filter((lease) => holds(lease, table, now));
  const waiting = waiters.filter((waiter) => waits(waiter, table, now));
  return order.map((lane) => ({ lane, held: live.filter((item) => item.lanes.includes(lane)), waiting: waiting.filter((item) => item.lanes.includes(lane)) }));
};

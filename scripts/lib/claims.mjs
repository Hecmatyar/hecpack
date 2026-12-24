// File claims for parallel sessions in one working tree (`modules.claims` in the config), and what they share with
// the command queue (queue.mjs): the locked state files and the processes a session runs in.
// State: tmp/hecpack/<name>.json under the project's root, so a hook and a script find it without the plugin's
// environment; the folder ignores itself for git. claims.json is
// { <session>: { owner, seen, claims: [{ path, glob, folder, note, since }] } }, paths from the root.
// A claim ends with its session: released by the SessionEnd hook, or passed over once the session's process
// (`owner`) is gone; where no process could be told, once the session was not seen for SEEN_LIMIT_MS.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const CONFIG = '.claude/hecpack/config.json';
const STATE_DIR = 'tmp/hecpack';
const SEEN_LIMIT_MS = 60 * 60 * 1000;
// The hook stamps a session seen at most this often.
const SEEN_EVERY_MS = 60 * 1000;

// ── The project ─────────────────────────────────────────────────────────────────────────────────────────────

// The nearest folder at or above `dir` that hecpack set up; undefined without one.
export const projectRoot = (dir) => {
  const at = resolve(dir);
  if (existsSync(join(at, CONFIG))) return realpathSync(at);
  return dirname(at) === at ? undefined : projectRoot(dirname(at));
};

// The config's `modules` when this one is on; undefined when it is off or the project has no config.
export const moduleOn = (root, name) => {
  const file = join(root, CONFIG);
  if (!existsSync(file)) return undefined;
  const { modules } = JSON.parse(readFileSync(file, 'utf8'));
  return modules?.[name] === true ? modules : undefined;
};

// ── State files ─────────────────────────────────────────────────────────────────────────────────────────────

const LOCK_STALE_MS = 5000;
const LOCK_WAIT_MS = 8000;
const SLEEPER = new Int32Array(new SharedArrayBuffer(4));

const readText = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
};

// Taken by creating the file; one older than LOCK_STALE_MS (its writer died) is renamed away first, so of the
// waiters only one removes it.
const lock = (file) => {
  const token = `${process.pid}-${Math.random()}`;
  for (const started = Date.now(); ; ) {
    try {
      writeFileSync(file, token, { flag: 'wx' });
      return () => readText(file) === token && rmSync(file, { force: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const since = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (since && Date.now() - since > LOCK_STALE_MS) {
      const away = `${file}.${process.pid}`;
      try {
        renameSync(file, away);
        rmSync(away, { force: true });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    } else if (Date.now() - started > LOCK_WAIT_MS) throw new Error(`${file} is held for over ${LOCK_WAIT_MS / 1000} s`);
    else Atomics.wait(SLEEPER, 0, 0, 10);
  }
};

const stateFile = (root, name) => join(root, STATE_DIR, `${name}.json`);

const parseState = (file, text, empty) => {
  if (text === undefined) return empty;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${file} does not parse: remove it`);
  }
};

export const readState = (root, name, empty) => parseState(stateFile(root, name), readText(stateFile(root, name)), empty);

// Runs `change` on the state under its lock and writes back what it changed; returns change's result.
export const withState = (root, name, empty, change) => {
  const file = stateFile(root, name);
  const dir = dirname(file);
  if (!existsSync(join(dir, '.gitignore'))) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.gitignore'), '*\n');
  }
  const unlock = lock(`${file}.lock`);
  try {
    const before = readText(file);
    const state = parseState(file, before, empty);
    const result = change(state);
    const after = `${JSON.stringify(state, null, 1)}\n`;
    if (after !== before) {
      writeFileSync(`${file}.${process.pid}`, after);
      renameSync(`${file}.${process.pid}`, file);
    }
    return result;
  } finally {
    unlock();
  }
};

// ── Processes ───────────────────────────────────────────────────────────────────────────────────────────────

const ROW = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/;
const SHELL = /^-?(?:ba|da|z|fi|k)?sh$/;

// Every process: Map pid → { pid, parent, start (ms), args }; undefined where ps cannot tell (Windows, a sandbox).
export const processes = () => {
  try {
    const text = execFileSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,lstart=,args='], {
      encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    });
    const rows = text.split('\n').flatMap((line) => {
      const [, pid, parent, start, args] = ROW.exec(line) ?? [];
      return pid ? [{ pid: Number(pid), parent: Number(parent), start: Date.parse(start), args }] : [];
    });
    return rows.length ? new Map(rows.map((row) => [row.pid, row])) : undefined;
  } catch {
    return undefined;
  }
};

export const identity = (row) => row && { pid: row.pid, start: row.start };

// The same process, not a later one under its pid (ps may round a start by a second).
export const isAlive = (table, id) => {
  const row = table.get(id.pid);
  return Boolean(row) && Math.abs(row.start - id.start) <= 2000;
};

// The process of the session above this one: the nearest that is not a shell, and with `named` the nearest whose
// command line names Claude (a script's own parents may be wrappers that end with the command).
export const sessionProcess = (table, { named = false, pid = process.ppid } = {}) => {
  for (let row = table?.get(pid); row && row.pid > 1; row = table.get(row.parent)) {
    if (SHELL.test(basename(row.args.split(' ')[0]))) continue;
    if (!named || /claude/i.test(row.args)) return identity(row);
  }
  return undefined;
};

// ── What a claim covers ─────────────────────────────────────────────────────────────────────────────────────

const ANY = Symbol('?');
const STAR = Symbol('*');
const DEEP = Symbol('**');
const GLOB = /[*?]|\{[^{}]*,[^{}]*\}/;

const braces = (glob) => {
  const [whole, list] = /\{([^{}]*,[^{}]*)\}/.exec(glob) ?? [];
  return whole ? list.split(',').flatMap((item) => braces(glob.replace(whole, () => item))) : [glob];
};

// `**/` is any folders or none.
const folders = (glob) => {
  const at = glob.indexOf('**/');
  if (at < 0) return [glob];
  return folders(glob.slice(at + 3)).flatMap((rest) => [glob.slice(0, at) + rest, `${glob.slice(0, at)}**\0${rest}`]);
};

const tokens = (glob) =>
  (glob.match(/\*\*|[^]/g) ?? []).map((part) => ({ '**': DEEP, '*': STAR, '?': ANY, '\0': '/' })[part] ?? part);

// A claim as token lists: what it names, and everything below it when it may name a folder.
const patterns = ({ path, glob, folder }) => {
  if (!path) return [[DEEP]];
  const named = glob ? braces(path).flatMap(folders).map(tokens) : [[...path]];
  return folder ? [...named, ...named.map((list) => [...list, '/', DEEP])] : named;
};

const shareChar = (a, b) => {
  if (a === DEEP || b === DEEP) return true;
  if (a === '/' || b === '/') return a === b;
  return typeof a === 'symbol' || typeof b === 'symbol' || a === b;
};

// Whether some path matches both token lists.
const intersect = (a, b) => {
  const seen = new Set();
  const from = (i, j) => {
    const key = i * (b.length + 1) + j;
    if (seen.has(key)) return false;
    seen.add(key);
    if (i === a.length && j === b.length) return true;
    const manyA = a[i] === STAR || a[i] === DEEP;
    const manyB = b[j] === STAR || b[j] === DEEP;
    if ((manyA && from(i + 1, j)) || (manyB && from(i, j + 1))) return true;
    return i < a.length && j < b.length && !(manyA && manyB) && shareChar(a[i], b[j]) && from(manyA ? i : i + 1, manyB ? j : j + 1);
  };
  return from(0, 0);
};

const covers = (a, b) => a.path === b.path || (a.folder && (!a.path || b.path.startsWith(`${a.path}/`)));

export const meets = (a, b) => {
  if (!a.glob && !b.glob) return covers(a, b) || covers(b, a);
  return patterns(a).some((one) => patterns(b).some((other) => intersect(one, other)));
};

// The real path of what may not exist yet: its nearest folder's.
const real = (path) => {
  if (existsSync(path)) return realpathSync(path);
  return dirname(path) === path ? path : join(real(dirname(path)), basename(path));
};

// A path from the root with / between names; undefined outside it.
export const inProject = (root, full) => {
  const path = relative(real(root), real(full)).split(sep).join('/');
  return path === '..' || path.startsWith('../') || isAbsolute(path) ? undefined : path;
};

// A file, a folder with all under it, or a glob (* ? ** {a,b}; an existing path is taken as it is, brackets are
// always literal), given from `cwd`. A name not made yet, and a glob's last one, is a folder's when it ends with /
// or has no dot.
export const toClaim = (root, cwd, arg) => {
  const full = resolve(cwd, arg);
  const path = inProject(root, full);
  if (path === undefined) throw new Error(`${arg} is outside ${root}`);
  const found = statSync(full, { throwIfNoEntry: false });
  return { path, glob: !found && GLOB.test(path), folder: found ? found.isDirectory() : arg.endsWith('/') || !basename(path).includes('.') };
};

// ── Claims ──────────────────────────────────────────────────────────────────────────────────────────────────

const NAME = 'claims';

const isLive = (entry, table, now) => (entry.owner && table ? isAlive(table, entry.owner) : now - entry.seen < SEEN_LIMIT_MS);

const heldIn = (state, session, wanted) =>
  Object.entries(state).flatMap(([id, entry]) =>
    id === session ? [] : entry.claims.filter((held) => wanted.some((claim) => meets(claim, held))).map((held) => ({ ...held, session: id, entry })),
  );

// The claims of other live sessions that meet `wanted`; the processes are read only when some claim meets.
export const heldByOthers = (root, session, wanted, now = Date.now()) => {
  const met = heldIn(readState(root, NAME, {}), session, wanted);
  if (!met.length) return [];
  const table = processes();
  return met.filter(({ entry }) => isLive(entry, table, now));
};

// Claims all of `wanted`, or none when another live session holds one of them: → the claims in the way.
export const claim = (root, { session, wanted, note, owner, table = processes(), now = Date.now() }) =>
  withState(root, NAME, {}, (state) => {
    for (const [id, entry] of Object.entries(state)) if (id !== session && !isLive(entry, table, now)) delete state[id];
    const held = heldIn(state, session, wanted);
    if (held.length) return held;
    const own = (state[session]?.claims ?? []).filter((item) => !wanted.some(({ path }) => path === item.path));
    const holder = owner ?? state[session]?.owner;
    state[session] = { ...(holder && { owner: holder }), seen: now, claims: [...own, ...wanted.map((item) => ({ ...item, note, since: now }))] };
    return [];
  });

// Frees the session's claims on these paths, or all without `wanted`: → { freed, left }.
export const release = (root, { session, wanted }) => {
  if (!readState(root, NAME, {})[session]) return { freed: [], left: [] };
  return withState(root, NAME, {}, (state) => {
    const claims = state[session]?.claims ?? [];
    const isFreed = (held) => !wanted || wanted.some(({ path }) => path === held.path);
    const left = claims.filter((held) => !isFreed(held));
    if (left.length) state[session].claims = left;
    else delete state[session];
    return { freed: claims.filter(isFreed), left };
  });
};

// Keeps the claims of a session at work: seen now, and tied to its process.
export const touch = (root, session, now = Date.now()) => {
  const entry = readState(root, NAME, {})[session];
  if (!entry || (entry.owner && now - entry.seen < SEEN_EVERY_MS)) return;
  const owner = sessionProcess(processes());
  withState(root, NAME, {}, (state) => {
    if (state[session]) Object.assign(state[session], { seen: now, ...(owner && { owner }) });
  });
};

export const listClaims = (root, now = Date.now()) => {
  const state = readState(root, NAME, {});
  const table = Object.keys(state).length ? processes() : undefined;
  return Object.entries(state)
    .filter(([, entry]) => isLive(entry, table, now))
    .flatMap(([session, entry]) => entry.claims.map((held) => ({ ...held, session })));
};

export const age = (since, now = Date.now()) => `${Math.max(0, Math.round((now - since) / 60000))} min`;

export const describe = (held, now = Date.now()) => `${held.path || '.'}: «${held.note}», session ${held.session}, for ${age(held.since, now)}`;

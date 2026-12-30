#!/usr/bin/env node
// delegate: how the orchestrating session starts and talks to Code Mode panes (core/panes.md). A pane
// is a separate `claude` in herdr or tmux that plays one hecpack role: started in the project's root with Code
// Mode on, on the role's model and effort from `agentModels`, its rules injected by the context hook.
//
//   node delegate.mjs send --role <role> --task <slug> --brief <file> [--model <m>] [--effort <e>]
//   node delegate.mjs send --pane <id> --message <file|text>     a follow-up
//   node delegate.mjs wait --pane <id> [--timeout-min <n>]       until the pane is done or asks something
//   node delegate.mjs answer --pane <id> --choice <yes|no>       the user's pick for a blocked pane
//   node delegate.mjs result --pane <id>                         its report, with its context
//   node delegate.mjs close --pane <id>
//   node delegate.mjs list
//   node delegate.mjs engine                                     what panes would run in here
//
// Every command takes --project <dir>; without it the project is the nearest folder up from the current one that
// hecpack has set up. Output: key=value lines, the last `state=`, `refused:` or `error=` line saying how it ended.
// Exit code: 0 done. 1 refused or failed: `state=start_failed` (a new pane whose claude did not start or did not take
// the brief: closed already, send again); `state=startup_stuck`, `plugin_off`, `code_mode_off`, `stalled` and `gone`,
// with the pane's last screen lines, the pane left open; `state=interrupted` (a refused question or Escape ended the
// turn with no report: send what to do instead). 2 wrong arguments. 3 `state=blocked`: the question printed, above it
// `request=<tool>: <the whole call>`. 4 `state=timeout`. 5 `state=interim` (`result`: the last message opens with no
// status word, so it is not the report yet).
// State, in tmp/delegate/: <pane>.json (role, task, session, `briefed`, `lastReply`, the reply before its latest prompt,
// `files`, the notes of tmp/handoff sent into it), and by session .state.json (hooks/pane-state.mjs), .ask
// (lib/delegate/requests.mjs) and .settings.json (lib/delegate/start.mjs); `close` removes them all.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { agentDefaults, modelReason } from './hooks/agent-model.mjs';
import { compactionPoint, thresholdAt } from './hooks/context-size.mjs';
import { PANE_ROLES } from './hooks/role.mjs';
import { EngineError, findBinary, findEngine, hookFile, hookState, sleep } from './lib/delegate/engine.mjs';
import { herdrEngine } from './lib/delegate/herdr.mjs';
import { dropRequests, readRequests, requestLine, requestsOn } from './lib/delegate/requests.mjs';
import { settingsFile, startArgs } from './lib/delegate/start.mjs';
import { tmuxEngine } from './lib/delegate/tmux.mjs';
import { lastTurn } from './lib/delegate/transcript.mjs';
import { archivePane, HANDOFF } from './lib/handoff.mjs';

const CONFIG = '.claude/hecpack/config.json';
// A follow-up past `builderFollowUp` needs a `size: S` line, and past the checkpoint less an S's ~30k none goes in.
const S_COST = 30000;
const SIZE_S = /^\s*`?size:\s*S`?\s*$/im;
// The status words of the roles' report formats, after any markdown in front.
const REPORT = /^[\s#>*_`-]*(?:\d+\.\s*)?[*_`]*(?:DONE|QUESTION|PLAN|SPLIT|PARTIAL|BLOCKED|CLEAN|NEEDS_CHANGES|Stuck)\b/;
// The statuses after which nobody needs the brief again; any other goes on from it.
const FINISHED = /^[\s#>*_`-]*(?:\d+\.\s*)?[*_`]*(?:DONE|CLEAN|NEEDS_CHANGES)\b/;
const CODE_MODE_ON = /Code Mode \(experimental\) is on/;
// Claude Code's own reason when it has no Code Mode here (a gateway or proxy, a plan without it).
const CODE_MODE_REFUSED = /Code Mode \(experimental\) isn't available[^\n]*(?:\n(?=[^\s⚠])[^\n]*)?/;
const YES_HIGHLIGHTED = /^\s*❯\s*1\.\s*Yes\b/m;
// Claude Code's prompt reads a text opening with these as a command, bash mode or a memory note.
const COMMAND_START = /^\s*[/!#]/;
const SCREEN_LINES = 15;

const PLUGIN_ROOT = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
// `banner`: the engine may call claude ready before it has drawn its Code Mode line.
const TIMES = { start: 90000, poll: 1000, grace: 15000, screen: 5000, banner: 15000 };

const OPTIONS = Object.fromEntries(['role', 'task', 'brief', 'pane', 'message', 'timeout-min', 'model', 'effort', 'choice', 'project'].map((name) => [name, { type: 'string' }]));

const USAGE = `usage: delegate.mjs send --role <${PANE_ROLES.join('|')}> --task <slug> --brief <file> [--model <m>] [--effort <e>]
       delegate.mjs send --pane <id> --message <file|text>
       delegate.mjs wait --pane <id> [--timeout-min <n>]
       delegate.mjs answer --pane <id> --choice <yes|no>
       delegate.mjs result|close --pane <id>
       delegate.mjs list|engine`;

class UsageError extends Error {}

/** One command line; resolves to its exit code. deps: root, config, engine(name?), claude, claudeDir, out, times. */
export const run = async (argv, deps) => {
  const ctx = { ...deps, times: { ...TIMES, ...deps.times } };
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
    } catch (error) {
      throw new UsageError(error.message);
    }
    const [command, ...rest] = parsed.positionals;
    if (!COMMANDS[command] || rest.length) throw new UsageError(command ? `unknown command ${[command, ...rest].join(' ')}` : 'no command');
    if (['wait', 'answer', 'result', 'close'].includes(command) && !parsed.values.pane) throw new UsageError(`${command} needs --pane <id>`);
    return await COMMANDS[command](parsed.values, ctx);
  } catch (error) {
    if (error instanceof UsageError) {
      ctx.out(`error=usage: ${error.message}`);
      ctx.out(USAGE);
      return 2;
    }
    if (!(error instanceof EngineError)) throw error;
    ctx.out(`error=${error.code}: ${error.message}`);
    return 1;
  }
};

const send = (values, ctx) => {
  if (!values.pane) return open(values, ctx);
  if (values.model || values.effort || values.role) throw new UsageError('--role, --model and --effort go with a new pane');
  return followUp(values, ctx);
};

/** The role's model and effort: its row in agentModels, a Fable row's effort being high; overrides must fit it. */
export const paneModel = (config, role, picked = {}) => {
  const type = `hecpack:${role}`;
  const own = agentDefaults(type);
  const row = config.agentModels?.[type] ?? own;
  const model = picked.model ?? row.model;
  const inRow = model === row.model ? row.effort : [row.fallback, row.risky].find((other) => other?.model === model)?.effort;
  const effort = picked.effort ?? inRow ?? (model === 'fable' ? 'high' : own.effort);
  const reason = modelReason(config, type, { model, effort }, own);
  if (reason) throw new UsageError(reason);
  return { model, effort };
};

const open = async ({ role, task, brief, model: pickedModel, effort: pickedEffort }, ctx) => {
  if (!PANE_ROLES.includes(role)) throw new UsageError(`--role is one of ${PANE_ROLES.join(', ')}`);
  if (!/^[\w.-]+$/.test(task ?? '')) throw new UsageError('--task <slug>: letters, digits, . _ -');
  if (!isFile(brief)) throw new UsageError('--brief <file>: the first prompt');
  if (ctx.config.without?.includes(`hecpack:${role}`)) throw new UsageError(`${role} is left out in this project (without in ${CONFIG})`);
  const { model, effort } = paneModel(ctx.config, role, { model: pickedModel, effort: pickedEffort });
  const engine = ctx.engine();
  const state = { engine: engine.name, role, task, session: randomUUID(), model, effort, root: ctx.root, briefed: false, files: noteNames(ctx, brief) };
  try {
    return await start(ctx, engine, state, readFileSync(brief, 'utf8'));
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    // A pane whose claude did not start or did not take the brief is no use, and a new try opens its own.
    await end(ctx, engine, state).catch(() => {});
    ctx.out(`state=start_failed: ${error.code}: ${error.message}`);
    return 1;
  }
};

const start = async (ctx, engine, state, brief) => {
  const { role, task, session, model, effort } = state;
  const command = [ctx.claude, '--session-id', session, '--model', model, ...(effort ? ['--effort', effort] : []), '--permission-mode', ctx.config.panePermissionMode ?? 'auto', ...startArgs(state, ctx.config), ...pluginArgs(ctx)];
  const env = { HECPACK_ROLE: 'worker', HECPACK_AGENT: role, CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' };
  const pane = await engine.open({ root: ctx.root, title: `${role}:${task}`, env, command });
  state.pane = pane;
  writeState(ctx, state);
  ctx.out(`pane=${pane} engine=${engine.name} role=${role} model=${model}${effort ? ` effort=${effort}` : ''}`);
  ctx.out(`look=${engine.look(ctx.root, pane)}`);
  const now = await engine.ready(state, ctx.times.start, command);
  if (now === 'blocked') return blocked(ctx, engine, state);
  if (now === 'stuck') return leftOpen(ctx, engine, state, `state=startup_stuck pane=${pane}: claude neither got ready nor asked anything; the pane stays open (close --pane)`);
  if (await notReady(ctx, engine, state)) return 1;
  await submit(ctx, engine, { ...state, lastReply: null }, brief);
  return 0;
};

const followUp = async ({ pane, message }, ctx) => {
  if (!message) throw new UsageError('--message <file|text>');
  const state = readState(ctx, pane);
  const engine = ctx.engine(state.engine);
  const text = isFile(message) ? readFileSync(message, 'utf8') : message;
  const { context, reply } = turnOf(ctx, state);
  const refusal = followUpRefusal(context, text, ctx.config.thresholds, compactionPoint({ model: state.model, context: context ?? 0, thresholds: ctx.config.thresholds }));
  if (refusal) {
    ctx.out(`refused: context=${kilo(context)}: ${refusal}`);
    return 1;
  }
  // A pane that asked something at startup may still be starting after the answer.
  const now = state.briefed ? await engine.status(state) : await started(ctx, engine, state);
  if (now !== 'idle') {
    ctx.out(`refused: state=${now}: ${{ working: 'wait first', blocked: 'answer its question first (answer --pane)', gone: 'close it and start a fresh pane' }[now] ?? 'look at the pane first'}`);
    return 1;
  }
  // A pane that asked something at startup has not had its brief: it goes in now, checked the same way.
  if (!state.briefed && (await notReady(ctx, engine, state))) return 1;
  await submit(ctx, engine, { ...state, lastReply: reply, files: [...(state.files ?? []), ...noteNames(ctx, message)] }, text);
  ctx.out(`pane=${pane} context=${kilo(context)}`);
  return 0;
};

const started = async (ctx, engine, state) => {
  for (const until = Date.now() + ctx.times.start; ; await sleep(500)) {
    const now = await engine.status(state);
    if (['idle', 'blocked', 'gone'].includes(now) || Date.now() >= until) return now;
  }
};

export const followUpRefusal = (context, text, thresholds, point) => {
  if (context === null || context <= thresholdAt('builderFollowUp', thresholds, point)) return undefined;
  if (context > thresholdAt('agentCheckpoint', thresholds, point) - S_COST) return 'too close to its checkpoint even for a small follow-up; start a fresh pane with the previous report';
  return SIZE_S.test(text) ? undefined : 'goes on only with a line `size: S` (one place, a few steps); otherwise start a fresh pane with the previous report';
};

const submit = async (ctx, engine, state, text) => {
  // Noted before it goes in, so `wait` can tell the reply to this prompt from the one before it.
  writeState(ctx, { ...state, briefed: true });
  dropRequests(state);
  await engine.prompt(state, COMMAND_START.test(text) ? `Task: ${text}` : text);
};

const wait = async ({ pane, 'timeout-min': minutes = '120' }, ctx) => {
  const ms = Number(minutes) * 60000;
  if (!(ms > 0)) throw new UsageError('--timeout-min <minutes>');
  const state = readState(ctx, pane);
  if (!state.briefed) throw new EngineError('no_brief', `${pane} has not had its brief yet: answer its question, then send it with --message`);
  const engine = ctx.engine(state.engine);
  let quiet;
  for (const until = Date.now() + ms; Date.now() < until; await sleep(ctx.times.poll)) {
    const now = await engine.status(state);
    if (now === 'gone') return leftOpen(ctx, engine, state, `state=gone pane=${pane}: its claude ended; take what result has, close it, start a fresh pane`);
    if (now === 'blocked') return blocked(ctx, engine, state);
    const turn = turnOf(ctx, state);
    // Neither a refused question nor Escape fires a Stop event, so the state the hooks wrote may still say working.
    if (isAnswered(state, turn) && turn.interrupted && (now === 'idle' || !turn.resumed)) return interrupted(ctx, state);
    if (now !== 'idle') {
      quiet = undefined;
      continue;
    }
    if (isAnswered(state, turn)) {
      ctx.out('state=done');
      return 0;
    }
    // Idle with no reply yet: right after a prompt, or with the last lines of the transcript still being written.
    quiet ??= Date.now();
    if (Date.now() - quiet >= ctx.times.grace) return leftOpen(ctx, engine, state, `state=stalled pane=${pane}: idle with no reply to its latest prompt; the pane stays open (close --pane)`);
  }
  ctx.out('state=timeout');
  return 4;
};

// Whether the turn has a reply (or the interrupt that ended it) to the pane's latest prompt.
const isAnswered = (state, { reply }) => reply !== null && reply !== state.lastReply;

const interrupted = (ctx, state) => {
  setIdle(state);
  ctx.out('state=interrupted: a refused question or Escape ended the turn with no report; send what to do instead (--message), or close the pane');
  return 1;
};

// Yes presses Enter on the highlighted «1. Yes», no presses Escape. Any other screen is the user's to answer in the
// pane itself.
const answer = async ({ pane, choice }, ctx) => {
  if (choice !== 'yes' && choice !== 'no') throw new UsageError('answer needs --choice yes|no');
  const state = readState(ctx, pane);
  const engine = ctx.engine(state.engine);
  const now = await engine.status(state);
  if (now !== 'blocked') {
    ctx.out(`refused: state=${now}: no question to answer`);
    return 1;
  }
  const screen = tail(await engine.screen(pane));
  if (!YES_HIGHLIGHTED.test(screen)) {
    ctx.out(`refused: the screen shows no highlighted «1. Yes»: the user answers in the pane (${engine.look(ctx.root, pane)})`);
    ctx.out(screen);
    return 1;
  }
  // Before the key: the next question may come right after it.
  dropRequests(state);
  await engine.key(state, choice === 'yes' ? 'enter' : 'escape');
  // The dialog takes a moment to go; `wait` must not read it as a new question.
  for (const until = Date.now() + ctx.times.screen; Date.now() < until && (await engine.status(state)) === 'blocked'; ) await sleep(100);
  // A refused call ends the turn with no Stop event.
  if (choice === 'no') setIdle(state);
  ctx.out(`answered pane=${pane} choice=${choice}`);
  return 0;
};

const result = async ({ pane }, ctx) => {
  const state = readState(ctx, pane);
  const turn = turnOf(ctx, state);
  const { context, text, codeMode } = turn;
  ctx.out(`context=${kilo(context)} ${codeModeUse(codeMode)}`);
  if (!isAnswered(state, turn)) {
    ctx.out('state=stalled: no reply to the latest prompt; wait first if the pane is at work');
    return 1;
  }
  if (turn.interrupted) return interrupted(ctx, state);
  if (REPORT.test(text)) {
    ctx.out(text);
    return 0;
  }
  ctx.out('state=interim: no status word opens the last message, so the turn ended before the report; wait again');
  ctx.out(text);
  return 5;
};

const close = async ({ pane }, ctx) => {
  const state = readState(ctx, pane);
  const { text, interrupted: cut } = turnOf(ctx, state);
  await end(ctx, ctx.engine(state.engine), state);
  ctx.out(`closed pane=${pane}`);
  if (cut || !FINISHED.test(text ?? '')) return 0;
  const archived = archivePane(state);
  if (archived.length) ctx.out(`archived=${archived.join(',')}`);
  return 0;
};

// Ends a pane, when it was opened, and its files.
const end = async (ctx, engine, state) => {
  rmSync(settingsFile(state), { force: true });
  if (!state.pane) return;
  await engine.close(state);
  for (const file of [stateFile(ctx, state.pane), hookFile(state)]) rmSync(file, { force: true });
  dropRequests(state);
};

const list = async (_values, ctx) => {
  const dir = join(ctx.root, 'tmp/delegate');
  const states = existsSync(dir)
    ? readdirSync(dir).filter((name) => /^[\w-]+\.json$/.test(name)).map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')))
    : [];
  if (!states.length) ctx.out('none');
  for (const state of states) {
    const engine = ctx.engine(state.engine);
    const { context, codeMode } = turnOf(ctx, state);
    ctx.out(`pane=${state.pane} role=${state.role} task=${state.task} state=${await engine.status(state)} context=${kilo(context)} ${codeModeUse(codeMode)}`);
  }
  return 0;
};

const engineCommand = (_values, ctx) => {
  const found = findEngine();
  if (!findBinary('claude')) {
    ctx.out('engine=none reason=no `claude` command: panes need Claude Code in the terminal, signed in');
    return 1;
  }
  ctx.out(`engine=${found.engine ?? 'none'}`);
  if (found.install) ctx.out(`recommended=herdr install=${found.install.command} site=${found.install.site}`);
  return found.engine ? 0 : 1;
};

const COMMANDS = { send, wait, answer, result, close, list, engine: engineCommand };

const blocked = async (ctx, engine, state) => {
  const screen = await engine.screen(state.pane);
  const asked = requestsOn(screen, readRequests(state));
  ctx.out(`state=blocked pane=${state.pane}`);
  if (asked.length > 1) ctx.out(`requests=${asked.length}: the screen asks about one of these and does not say which`);
  for (const request of asked) ctx.out(requestLine(request));
  ctx.out(tail(screen));
  return 3;
};

const leftOpen = async (ctx, engine, { pane }, line) => {
  ctx.out(line);
  try {
    ctx.out(tail(await engine.screen(pane)));
  } catch {
    // No screen left to show.
  }
  return 1;
};

// hecpack run from a folder of its own (`claude --plugin-dir`) is not installed, so the pane is pointed at it too.
const pluginArgs = ({ claudeDir }) => (PLUGIN_ROOT.startsWith(join(claudeDir, 'plugins')) ? [] : ['--plugin-dir', PLUGIN_ROOT]);

// Before the brief goes in: hecpack's own hook has run in the pane (else it would work without its rules), and
// Code Mode is on. Both can show a moment after the session is ready.
const notReady = async (ctx, engine, state) => {
  const seen = { hook: false, codeMode: false, refused: undefined };
  for (const until = Date.now() + ctx.times.banner; ; await sleep(250)) {
    seen.hook ||= hookState(state) !== undefined;
    const screen = await engine.screen(state.pane);
    seen.codeMode ||= CODE_MODE_ON.test(screen);
    seen.refused ??= screen.match(CODE_MODE_REFUSED)?.[0].replaceAll('\n', ' ');
    if (seen.hook && seen.codeMode) return false;
    if (seen.hook && seen.refused) break;
    if (Date.now() >= until) break;
  }
  if (!seen.hook) {
    await leftOpen(ctx, engine, state, `state=plugin_off pane=${state.pane}: hecpack's hooks did not run there, so the brief was not sent (a first-start question such as the theme or the sign-in waits on its screen, or the plugin is off for \`claude\` in a terminal); the pane stays open (close --pane)`);
    return true;
  }
  await leftOpen(ctx, engine, state, `state=code_mode_off pane=${state.pane}: ${seen.refused ?? 'its screen has no «Code Mode (experimental) is on»'}; the brief was not sent; the pane stays open (close --pane)`);
  return true;
};

const turnOf = (ctx, state) => lastTurn(hookState(state)?.transcript ?? transcriptPath(ctx, state.session));

const transcriptPath = (ctx, session) => {
  const projects = join(ctx.claudeDir, 'projects');
  const named = join(projects, ctx.root.replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`);
  if (existsSync(named) || !existsSync(projects)) return named;
  return readdirSync(projects).map((name) => join(projects, name, `${session}.jsonl`)).find(existsSync) ?? named;
};

const stateFile = (ctx, pane) => join(ctx.root, 'tmp/delegate', `${pane.replace(/[^\w-]/g, '-')}.json`);
const setIdle = (state) => writeFileSync(hookFile(state), JSON.stringify({ ...hookState(state), state: 'idle' }));

const writeState = (ctx, state) => {
  const file = stateFile(ctx, state.pane);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
};

const readState = (ctx, pane) => {
  const file = stateFile(ctx, pane);
  if (!existsSync(file)) throw new EngineError('unknown_pane', `${pane} has no state in tmp/delegate`);
  return JSON.parse(readFileSync(file, 'utf8'));
};

// The name of a file that lies directly in tmp/handoff, as a list; [] for any other text or path.
const noteNames = (ctx, path) => (isFile(path) && realpathSync(dirname(resolve(path))) === join(ctx.root, HANDOFF) ? [basename(path)] : []);

const isFile = (path) => Boolean(path) && existsSync(path) && statSync(path).isFile();
// The screen's last lines without the blank ones and the ruled lines.
const tail = (text) => text.split('\n').filter((line) => /[^\s\u2500-\u257f]/.test(line)).slice(-SCREEN_LINES).join('\n');
const kilo = (tokens) => (tokens === null ? '-' : `${Math.round(tokens / 1000)}k`);
const codeModeUse = (calls) => (calls ? `code_mode=used calls=${calls}` : 'code_mode=unused');

const findRoot = (from) => {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, CONFIG))) return realpathSync(dir);
    if (dirname(dir) === dir) return undefined;
  }
};

const pickEngine = (name) => {
  const found = findEngine();
  const picked = name ?? process.env.HECPACK_PANE_ENGINE ?? found.engine;
  if (picked === 'herdr' && found.herdr) return herdrEngine({ binary: found.herdr });
  if (picked === 'tmux' && found.tmux) return tmuxEngine({ binary: found.tmux });
  throw new EngineError('no_engine', `${picked ?? 'neither herdr nor tmux'} ${picked ? 'is not' : 'is'} installed: run the role as a subagent; for panes install herdr (${found.install?.command ?? ''}, ${found.install?.site ?? ''})`);
};

const main = async () => {
  const argv = process.argv.slice(2);
  const at = argv.findIndex((arg) => arg === '--project');
  const root = findRoot(at === -1 ? (process.env.CLAUDE_PROJECT_DIR ?? process.cwd()) : argv[at + 1]);
  if (!root && argv[0] !== 'engine') {
    console.log(`error=no_project: no ${CONFIG} here or above; run /hecpack:init first`);
    return 1;
  }
  return run(argv, {
    root,
    config: root ? JSON.parse(readFileSync(join(root, CONFIG), 'utf8')) : {},
    engine: pickEngine,
    claude: findBinary('claude') ?? 'claude',
    claudeDir: process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
    out: (line) => console.log(line),
  });
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  });
}

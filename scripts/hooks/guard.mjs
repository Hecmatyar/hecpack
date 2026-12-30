#!/usr/bin/env node
// PreToolUse (Bash, the edit tools, the desktop's simulator tool): the guards of `guards` in
// .claude/hecpack/config.json, each on unless set to false. A guard asks the user (a permission prompt naming the
// reason, the command and what the agent said it is for) and never refuses, except the read-only one, which refuses a
// write the agent must not make, and the git one inside a subagent. A line counts by the programs it runs (shell.mjs),
// so a search or a text that only names a command passes, and so does a form that starts nothing (help, a version, a
// list, a dry run).
// - userRuns (Bash): what only the user starts (session.md § Working with the user): an e2e run or e2e tool, an
//   app build or release (native, store, OTA update, publish), a deploy or migration of a hosted service, a
//   simulator or emulator boot (the simulator tool's too), and a dependency change (an install of named packages, a
//   removal, an update). A package script counts by its name and by the command it runs in the package.json of the
//   folder the line runs in. Unit tests, typecheck, lint and web builds pass, and so does a bare install of what the
//   manifests already list.
// - manifests (edit tools): a manifest, lockfile, workspace or build config, or a file under a generated native
//   project (ios/, android/ beside an app's package.json). An edit that changes only the package's own version
//   passes (a version bump is routine).
// - ask (Bash): the project's own list, [{ pattern, reason }]: a regular expression matched against each command of
//   the line and of the package script it runs. files (edit tools): globs of the project's files whose edit asks
//   first; one without a slash matches the name in any folder. Both lists work with the booleans off.
// - destructiveGit (Bash): git that can discard work someone else left in the tree (DISCARDS): stash, reset, checkout
//   and switch, restore of the tree, clean, rebase, a forced branch delete or worktree removal. The main session
//   asks, a subagent is refused. Commit, merge and pull are git policy, which stays the user's.
// - readOnlyAgents (all of them): hecpack's reviewing and design agents (READ_ONLY) write nothing in the project but their
//   own output (OWN); a write outside the project (a scratch folder, /dev/null) passes. Only what an edit tool or
//   a Bash line names is judged, not what a script it runs writes.
// A project without the config is not set up by hecpack: the hook stays silent. A failure lets the call through and
// tells the user that it went unchecked.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { paneAgent } from './role.mjs';
import { calls, commands, everyCall, managerWords, PACKAGE_MANAGERS } from './shell.mjs';
import { globRegExp } from '../lib/arch/rules.mjs';

export { calls, commands };

const CONFIG = '.claude/hecpack/config.json';

export const READ_ONLY = new Set(['hecpack:reviewer', 'hecpack:slice-reviewer', 'hecpack:thinker', 'hecpack:checker', 'hecpack:e2e-runner', 'hecpack:design-lead', 'hecpack:designer']);
// The folders a read-only agent may still write in the project, * for any one name: the thinker's probe scripts, the
// design specs and mockups, a slice review's reports in its run folder.
export const OWN = { 'hecpack:thinker': ['tmp/thinker/'], 'hecpack:design-lead': ['tmp/design/'], 'hecpack:designer': ['tmp/design/'], 'hecpack:slice-reviewer': ['tmp/handoff/slice-*/'] };

// The reviewing role a call belongs to: the subagent's own, or that of the pane it runs in (role.mjs).
const readOnlyAgent = (type) => [type, paneAgent()].find((agent) => READ_ONLY.has(agent));

// ── What only the user starts ───────────────────────────────────────────────────────────────────────────────

const E2E_SCRIPT = /(^|[:_.-])e2e([:_.-]|$)/i;
const BUILD_SCRIPT = /(^|[:_.-])(ios|android|native|release|deploy|submit|publish|eas|testflight|store)([:_.-]|$)/i;

const nxTargets = (args) => args.flatMap((arg, i) => {
  if (arg === '-t' || arg === '--target' || arg === '--targets') return (args[i + 1] ?? '').split(',');
  const flag = arg.match(/^--targets?=(.+)$/);
  if (flag) return flag[1].split(',');
  const target = arg.match(/^[^-][^:]*:([^:]+)/);
  return target ? [target[1]] : [];
});

const kindOfTarget = (target) => (E2E_SCRIPT.test(target) ? 'e2e' : BUILD_SCRIPT.test(target) ? 'build' : undefined);

// Global flags that take a value, so the value is not read as the subcommand (`kubectl -n prod apply`).
const VALUE_FLAGS = new Set([
  '-n', '--namespace', '--context', '--cluster', '--kube-context', '--kubeconfig', '-P', '--project', '-c', '--config', '--account', '--token', '-C', '--cwd',
  '-s', '--stack', '--stage', '--site', '-S', '--scope', '-t', '-A', '-Q', '-a', '--app', '-H', '--host', '-l', '--log-level', '-r', '--region', '-R', '--repo',
  '-e', '--env', '--workdir', '--auth', '--filter', '--user', '--server',
]);

const subcommands = (args) => args.filter((arg, i) => !arg.startsWith('-') && !VALUE_FLAGS.has(args[i - 1])).join(' ');

// Whether one of the flags stands among a call's own words, those before `--`.
const has = (args, ...flags) => {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).some((arg) => flags.includes(arg));
};

// A call that only prints its help or version.
const tellsAbout = (args) => has(args, '--help') || args[0] === 'help' || (args.length === 1 && /^(-h|-v|-V|--?version|-help)$/.test(args[0]));

// Deploys, publishes and migrations of a hosted service, by the subcommands that start one.
const DEPLOYS = {
  firebase: /^deploy\b/,
  netlify: /^deploy\b/,
  wrangler: /^(pages |versions )?(deploy|publish)\b/,
  fly: /^deploy\b/,
  terraform: /^(apply|destroy)\b/,
  pulumi: /^(up|update|destroy)\b/,
  kubectl: /^(apply|delete|scale|set image|rollout (restart|undo))\b/,
  helm: /^(upgrade|install)\b/,
  docker: /^(image |compose )?push\b/,
  supabase: /^db push\b/,
  prisma: /^migrate deploy\b/,
  gh: /^release create\b/,
  rails: /^db:migrate(\s|$)/,
  serverless: /^deploy\b(?! list)/,
};
const DEPLOY_ALIASES = { 'firebase-tools': 'firebase', 'netlify-cli': 'netlify', ntl: 'netlify', flyctl: 'fly', tofu: 'terraform', rake: 'rails', sls: 'serverless' };
const VERCEL_READS = /^(build|pull|env|ls|list|inspect|logs)\b/;

const isDeploy = ({ program, args }) => {
  const name = DEPLOY_ALIASES[program] ?? program;
  const sub = subcommands(args);
  if (args.some((arg) => /^--dry-run(=(client|server|true))?$/.test(arg))) return false;
  if (name === 'vercel') return /(^| )--(prod|production|target[= ]production)( |$)/.test(args.join(' ')) && !VERCEL_READS.test(sub);
  if (name === 'netlify' && !args.some((arg) => /^(-p|--prod(-if-unlocked)?(=true)?)$/.test(arg))) return false;
  if (name === 'docker' && args.includes('--push')) return true;
  return Object.hasOwn(DEPLOYS, name) && DEPLOYS[name].test(sub);
};

const MAESTRO_RUNS = new Set(['test', 'cloud', 'upload', 'record', 'studio', 'mcp', 'driver-setup']);
const MAESTRO_COMMANDS = new Set([...MAESTRO_RUNS, 'start-device', 'hierarchy', 'query', 'list-devices', 'list-cloud-devices', 'check-syntax', 'download-samples', 'login', 'logout', 'bugreport', 'chat']);
const EAS_STARTS = /^(build(:(run|resign|dev|internal))?|submit(:internal)?|update(:(republish|rollback|roll-back-to-embedded|edit|delete))?|(worker:)?deploy(:(promote|delete))?|workflow:run|channel:(edit|rollout)|metadata:push)$/;
const FASTLANE_READS = new Set(['lanes', 'list', 'actions', 'action', 'env', 'search_plugins']);
const GRADLE_BUILD = /^(:?[\w-]+:)*(assemble|bundle|install|publish)/i;

// Whether the words after `simctl` boot or create a device; `bootstatus -b` boots the one it waits for.
const simctlBoots = (args) => {
  let at = 0;
  while (args[at]?.startsWith('-')) at += args[at] === '--set' ? 2 : 1;
  return ['boot', 'create', 'clone'].includes(args[at]) || (args[at] === 'bootstatus' && args.includes('-b'));
};

// The flag after which an interpreter takes code from the line.
const INLINE = { __proto__: null, node: /^(-e|--eval|-p|--print)$/, python: /^-c$/, python3: /^-c$/, osascript: /^-e$/, ruby: /^-e$/, perl: /^-e$/ };
// Code that boots or creates a simulator or an emulator, the command also as the items of an argument list.
const BOOTS = [
  /\bsimctl\W{1,6}(boot|create|clone)\b/, /\bsimctl\W{1,6}bootstatus\b.*\W-b\b/, /\bopen\W{1,6}-a\W{1,6}Simulator\b/, /\bSimulator\.app\b/, /\bapplication\W{1,3}Simulator\b/,
  /\bcom\.apple\.iphonesimulator\b/, /\bemulator\b[^\n;|&]*\W-avd\b/, /(^|['"/;&|(])\s*emulator\W{1,7}@\w/, /\bavdmanager\W{1,6}create\b/,
];

// Whether the code an interpreter takes from the line (after its flag, or a here-document read as its script) boots one.
const codeBoots = ({ program, args, bodies = [] }) => {
  if (!INLINE[program]) return false;
  const at = args.findIndex((arg) => INLINE[program].test(arg));
  const code = at !== -1 ? args.slice(at + 1).join(' ') : args.some((arg) => !arg.startsWith('-')) ? '' : bodies.join('\n');
  return BOOTS.some((pattern) => pattern.test(code));
};

const DEPENDENCY = new Set(['add', 'remove', 'rm', 'r', 'uninstall', 'un', 'unlink', 'update', 'up', 'upgrade', 'upgrade-interactive', 'u', 'dedupe', 'ddp', 'prune', 'import']);
const INSTALL = new Set(['install', 'i', 'in', 'install-test', 'it']);
const NOT_SCRIPTS = new Set(['ci', 'exec', 'x', 'dlx', 'why', 'list', 'ls', 'outdated', 'info', 'view', 'audit', 'create', 'init', 'config', 'npm']);

// The package script a call runs, with the words passed on to it: `npm run x -- a`, `yarn x a`, `npm test`.
const scriptOf = ({ program, args }) => {
  if (!PACKAGE_MANAGERS.has(program)) return undefined;
  const words = managerWords(args);
  const runs = ['run', 'run-script'].includes(words[0]?.word);
  const named = words[runs ? 1 : 0];
  if (!named) return undefined;
  const name = !runs && ['t', 'tst'].includes(named.word) ? 'test' : named.word;
  if (!runs && (program === 'npm' ? !['test', 'start'].includes(name) : NOT_SCRIPTS.has(name) || DEPENDENCY.has(name) || INSTALL.has(name))) return undefined;
  const rest = args.slice(named.at + 1);
  const end = rest.indexOf('--');
  return { name, rest, passed: program === 'npm' ? (end === -1 ? [] : rest.slice(end + 1)) : rest.filter((arg) => arg !== '--') };
};

// What a package script runs: the calls of its body, the words passed on added to the last one, or the installed
// program of that name (`yarn wrangler …`).
const scriptCalls = (call, scripts, { passed = true } = {}) => {
  const script = scriptOf(call);
  if (!script) return [];
  const body = scripts(call.cwd)[script.name];
  if (typeof body === 'string') {
    const list = calls(body, call.cwd);
    const last = list.at(-1);
    return passed && last ? [...list.slice(0, -1), { ...last, args: [...last.args, ...script.passed], words: [...last.words, ...script.passed] }] : list;
  }
  if (call.program === 'npm') return [];
  return [{ ...call, program: script.name, args: script.rest, words: [script.name, ...script.rest] }];
};

const kindOfScript = (call, scripts, depth) => {
  const script = scriptOf(call);
  if (!script) return undefined;
  const kindOf = (list) => list.map((inner) => runKind(inner, scripts, depth + 1)).find(Boolean);
  const kind = depth > 2 ? undefined : kindOf(scriptCalls(call, scripts));
  // Words that make a script start nothing: `npm run e2e -- --list`.
  const quieted = !kind && depth <= 2 && script.passed.length > 0 && kindOf(scriptCalls(call, scripts, { passed: false }));
  return quieted ? undefined : (kindOfTarget(script.name) ?? kind);
};

const kindOfManager = (call, scripts, depth) => {
  const [verb, ...rest] = managerWords(call.args).map(({ word }) => word);
  const dry = call.program === 'npm' && has(call.args, '--dry-run');
  if (verb === 'publish' || (verb === 'npm' && rest[0] === 'publish')) return dry ? undefined : 'build';
  if (DEPENDENCY.has(verb) || (INSTALL.has(verb) && rest.length) || (verb === 'audit' && rest.includes('fix'))) return dry ? undefined : 'dependency';
  return kindOfScript(call, scripts, depth);
};

// What one call starts that needs the user; undefined for any other, also for the forms that start nothing (help, a
// version, a list, a dry run). `scripts` reads a package.json's scripts for a folder.
export const runKind = (call, scripts = () => ({}), depth = 0) => {
  const { program, args } = call;
  const sub = args.find((arg) => !arg.startsWith('-'));
  if (codeBoots(call)) return 'simulator';
  if (tellsAbout(args)) return undefined;
  if (isDeploy(call)) return 'deploy';
  switch (program) {
    case 'playwright':
      return sub === 'test' && (!has(args, '--list') || args.some((arg) => arg.startsWith('--ui'))) ? 'e2e' : undefined;
    case 'cypress':
      return ['run', 'open'].includes(sub) ? 'e2e' : undefined;
    case 'detox':
      return ['test', 'build'].includes(sub) ? 'e2e' : undefined;
    case 'maestro': {
      const command = args.find((arg) => MAESTRO_COMMANDS.has(arg));
      return command === 'start-device' ? 'simulator' : MAESTRO_RUNS.has(command) ? 'e2e' : undefined;
    }
    case 'wdio':
    case 'testcafe':
    case 'nightwatch':
      return 'e2e';
    case 'eas':
    case 'eas-cli':
      return EAS_STARTS.test(sub ?? '') ? 'build' : undefined;
    case 'expo':
      if (sub === 'prebuild' || /^run:(ios|android)$/.test(sub ?? '')) return 'build';
      if (sub === 'start') return has(args, '--ios', '-i', '--android', '-a') ? 'simulator' : undefined;
      if (sub !== 'install' || has(args, '--check')) return undefined;
      return has(args, '--fix') || args.filter((arg) => !arg.startsWith('-')).length > 1 ? 'dependency' : undefined;
    case 'react-native':
      return /^(run|build)-(ios|android)$/.test(sub ?? '') ? 'build' : undefined;
    case 'xcodebuild':
      return has(args, '-version', '-list', '-showsdks', '-showBuildSettings', '-showdestinations', '-help') ? undefined : 'build';
    case 'fastlane':
      return FASTLANE_READS.has(sub) ? undefined : 'build';
    case 'gradle':
    case 'gradlew':
      return !has(args, '--dry-run', '-m') && args.some((arg) => GRADLE_BUILD.test(arg)) ? 'build' : undefined;
    case 'pod':
      return ['install', 'update'].includes(sub) ? 'build' : undefined;
    case 'xcrun': {
      const at = args.findIndex((arg) => ['simctl', 'xcodebuild', 'altool'].includes(arg));
      return at === -1 ? undefined : runKind({ ...call, program: args[at], args: args.slice(at + 1) }, scripts, depth);
    }
    case 'simctl':
      return simctlBoots(args) ? 'simulator' : undefined;
    case 'altool':
      return has(args, '--upload-app', '--upload-package') ? 'build' : undefined;
    case 'open':
      return args.some((arg) => /(^|\/)Simulator(\.app)?$/.test(arg) || arg === 'com.apple.iphonesimulator') ? 'simulator' : undefined;
    case 'emulator':
      return args.some((arg) => arg === '-avd' || arg.startsWith('@')) ? 'simulator' : undefined;
    case 'avdmanager':
      return sub === 'create' ? 'simulator' : undefined;
    case 'nx':
    case 'turbo':
      return nxTargets(program === 'turbo' && sub === 'run' ? ['-t', ...args.slice(1)] : args).map(kindOfTarget).find(Boolean);
    case 'pip':
    case 'pip3':
      if (has(args, '--dry-run')) return undefined;
      return sub === 'install' && args.some((arg, i) => i > 0 && !arg.startsWith('-') && args[i - 1] !== '-r' && args[i - 1] !== '--requirement') ? 'dependency' : sub === 'uninstall' ? 'dependency' : undefined;
    case 'poetry':
    case 'uv':
      return ['add', 'remove'].includes(sub) || (program === 'uv' && sub === 'pip' && ['install', 'uninstall'].includes(args[1])) ? 'dependency' : undefined;
    case 'cargo':
      return ['add', 'remove'].includes(sub) ? 'dependency' : undefined;
    case 'go':
      return sub === 'get' ? 'dependency' : undefined;
    default:
      return PACKAGE_MANAGERS.has(program) ? kindOfManager(call, scripts, depth) : undefined;
  }
};

const RUN_REASON = {
  e2e: 'an e2e run, which only the user starts (hecpack session.md: e2e runs and app builds are never started by an agent unless the user names that run now)',
  build: 'an app build, release, deploy or publish, which only the user starts (hecpack session.md: e2e runs and app builds are never started by an agent unless the user names it now)',
  deploy: 'a deploy, publish or migration of a hosted service, which only the user starts (it reaches people and data outside this project folder)',
  simulator: 'a simulator or emulator boot, which only the user approves (hecpack session.md: ask with the reason and the device)',
  dependency: 'a dependency change, which the user approves first (hecpack session.md: work outside the code is proposed first; existing dependencies come first)',
};

const packageScripts = (cwd) => {
  try {
    return JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).scripts ?? {};
  } catch {
    return {};
  }
};

// A call as a question shows it, on one line, and what the agent said the command is for.
const shown = ({ words }) => {
  const line = words.join(' ').replace(/\s+/g, ' ');
  return `\`${line.length > 160 ? `${line.slice(0, 159)}…` : line}\``;
};
const describedBy = (description) => (typeof description === 'string' && description.trim() ? ` The agent describes it as "${description.trim()}".` : '');

export const runReason = (line, cwd, scripts = packageScripts, description = undefined) => {
  const found = calls(line, cwd).flatMap((call) => {
    const kind = runKind(call, scripts);
    return kind ? [{ call, kind }] : [];
  });
  // What only the user starts is named before a dependency change in the same line.
  const { call, kind } = found.find((item) => item.kind !== 'dependency') ?? found[0] ?? {};
  return kind && `hecpack: ${shown(call)} is ${RUN_REASON[kind]}.${describedBy(description)} Allow it only if you asked for it.`;
};

// The desktop app's simulator tool: these actions boot a device, or attach to one, which boots it.
const SIMULATOR_TOOL = 'mcp__Claude_Code_iOS_Simulator__control';
const BOOTING_ACTIONS = new Set(['attach', 'launch', 'open_url', 'boot']);
export const toolReason = (tool, { action, device } = {}) =>
  tool === SIMULATOR_TOOL && BOOTING_ACTIONS.has(action)
    ? `hecpack: the simulator tool's "${action}"${device ? ` of ${device}` : ''} is ${RUN_REASON.simulator}. Allow it only if you asked for it.`
    : undefined;

// ── Git that can discard work ───────────────────────────────────────────────────────────────────────────────

const GIT_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);

// A git call as { sub, args, cwd }, its global flags read (`git -C <dir> -c a=b reset`); undefined for another program.
const gitOf = ({ program, args, cwd }) => {
  if (program !== 'git') return undefined;
  let at = 0;
  let folder = cwd;
  while (args[at]?.startsWith('-')) {
    if (args[at] === '-C' && args[at + 1]) folder = resolve(folder, args[at + 1].replace(/^~(?=\/|$)/, homedir()));
    at += GIT_VALUE_FLAGS.has(args[at]) ? 2 : 1;
  }
  return { sub: args[at], args: args.slice(at + 1), cwd: folder };
};

// Whether a flag is given, by its long name or its letter, also in a cluster (`-fd`). `valued`: the letters
// that take a value, so what follows them in a cluster is not read as flags.
const flagged = (args, long, letter, valued = '') => {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).some((arg) => {
    if (arg.startsWith('--')) return arg === long;
    if (!arg.startsWith('-')) return false;
    const stop = [...arg].findIndex((char) => valued.includes(char));
    return (stop === -1 ? arg : arg.slice(0, stop)).includes(letter);
  });
};

// A new branch at the current commit leaves the tree as it is; any other switch can refuse, carry or drop changes.
const switches = (args) => {
  const rest = args.filter((arg) => arg !== '-q' && arg !== '--quiet');
  return !(rest.length === 2 && ['-b', '-c', '--create'].includes(rest[0]));
};

// The subcommands that can discard work, each with the test of its arguments.
const DISCARDS = {
  stash: (args) => !['list', 'show', 'create', 'store'].includes(args[0]),
  reset: () => true,
  checkout: switches,
  switch: switches,
  restore: (args) => !flagged(args, '--staged', 'S', 's') || flagged(args, '--worktree', 'W', 's'),
  clean: (args) => !flagged(args, '--dry-run', 'n', 'e'),
  rebase: (args) => !args.includes('--show-current-patch'),
  branch: (args) => flagged(args, '', 'D', 'u') || (flagged(args, '--delete', 'd', 'u') && flagged(args, '--force', 'f', 'u')),
  worktree: (args) => args[0] === 'remove' && flagged(args, '--force', 'f'),
};

const discards = ({ sub, args }) => Object.hasOwn(DISCARDS, sub) && !args.some((arg) => arg === '--help' || arg === '-h') && DISCARDS[sub](args);

// Every subcommand that changes the tree, the index or the history: what a read-only agent never runs.
const CHANGES_TREE = new Set(['add', 'rm', 'mv', 'commit', 'checkout', 'restore', 'reset', 'stash', 'clean', 'merge', 'rebase', 'pull', 'apply', 'switch', 'cherry-pick', 'revert', 'am']);

export const gitReason = (line, cwd, subagent = false, scripts = packageScripts) => {
  const found = (call, depth) => {
    const git = gitOf(call);
    if (git) return discards(git);
    return depth <= 2 && scriptCalls(call, scripts).some((inner) => found(inner, depth + 1));
  };
  const call = calls(line, cwd).find((item) => found(item, 0));
  if (!call) return undefined;
  const next = subagent
    ? 'A subagent never runs it: leave the tree as it is, undo your own edits by editing the files, and report what needs it.'
    : 'Allow it only if you asked for it.';
  return `hecpack: ${shown(call)} can discard uncommitted or unmerged work that is not yours: the user and other sessions work in the same tree (guards.destructiveGit in ${CONFIG}). ${next}`;
};

// ── The project's own lists ─────────────────────────────────────────────────────────────────────────────────

// A command that matches a row of `guards.ask`, on the line itself or in the package script it runs.
export const askReason = (line, cwd, rows, scripts = packageScripts) => {
  if (!Array.isArray(rows)) return undefined;
  const list = rows.flatMap((row) => {
    try {
      return row?.pattern ? [{ test: new RegExp(row.pattern), reason: row.reason }] : [];
    } catch (error) {
      console.error(`hecpack guard hook: guards.ask: ${error.message}`);
      return [];
    }
  });
  const find = (call, depth) => {
    const texts = [call.words.join(' '), [call.program, ...call.args].join(' ')];
    const row = list.find(({ test }) => texts.some((text) => test.test(text)));
    if (row) return row;
    return depth > 2 ? undefined : scriptCalls(call, scripts).map((inner) => find(inner, depth + 1)).find(Boolean);
  };
  for (const call of list.length ? calls(line, cwd) : []) {
    const row = find(call, 0);
    if (row) return `hecpack: ${shown(call)} asks first in this project (guards.ask in ${CONFIG})${row.reason ? `: ${row.reason}` : ''}. Allow it only if you asked for it.`;
  }
  return undefined;
};

// A file under a glob of `guards.files`.
export const fileReason = (root, input, globs) => {
  const file = input.file_path ?? input.notebook_path;
  if (typeof file !== 'string' || !Array.isArray(globs)) return undefined;
  const path = relative(root, resolve(root, file)).split(sep).join('/');
  if (path.startsWith('..')) return undefined;
  const glob = globs.find((item) => typeof item === 'string' && item && globRegExp(item.includes('/') ? item.replace(/^\.?\//, '') : `**/${item}`).test(path));
  return glob && `hecpack: ${path} asks before an edit in this project (guards.files in ${CONFIG}: ${glob}). Allow it only if the reason for the edit holds.`;
};

// ── Manifests ───────────────────────────────────────────────────────────────────────────────────────────────

const MANIFESTS = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'bun.lock', 'bun.lockb',
  'app.json', 'eas.json', 'nx.json', 'turbo.json', 'lerna.json', '.npmrc', '.yarnrc.yml',
  'Podfile', 'Podfile.lock', 'Gemfile', 'Gemfile.lock', 'Cargo.toml', 'Cargo.lock', 'go.mod', 'go.sum',
  'pyproject.toml', 'poetry.lock', 'uv.lock', 'Pipfile', 'Pipfile.lock', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'gradle.properties',
]);
const MANIFEST_PATTERN = /^(app\.config\.[cm]?[jt]s|requirements[\w.-]*\.txt)$/;
const LOCKFILES = /(^package-lock\.json|^npm-shrinkwrap\.json|\.lock|lock\.ya?ml|\.lockb|^go\.sum)$/;

// The generated native project an edit lands in: ios/ or android/ beside a package.json (an Expo or React
// Native app), never a source folder of that name elsewhere.
const nativeProject = (root, path) => {
  const parts = relative(root, path).split(sep);
  const at = parts.findIndex((part) => part === 'ios' || part === 'android');
  return at !== -1 && at < parts.length - 1 && existsSync(join(root, ...parts.slice(0, at), 'package.json'));
};

// The text a file has after an edit tool's call, or undefined when it cannot be told.
const after = (tool, input, before) => {
  if (tool === 'Write') return input.content;
  const edits = tool === 'MultiEdit' ? input.edits : tool === 'Edit' ? [input] : undefined;
  if (!edits || before === undefined) return undefined;
  let text = before;
  for (const edit of edits) {
    if (typeof edit.old_string !== 'string' || !text.includes(edit.old_string)) return undefined;
    text = edit.replace_all ? text.split(edit.old_string).join(edit.new_string) : text.replace(edit.old_string, () => edit.new_string);
  }
  return text;
};

// The paths of the values that differ between two parsed JSON files, dotted.
const changedKeys = (a, b, path = []) => {
  const both = a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b);
  if (!both) return JSON.stringify(a) === JSON.stringify(b) ? [] : [path.join('.')];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) => changedKeys(a[key], b[key], [...path, key]));
};

const VERSION_KEYS = { 'package.json': ['version'], 'app.json': ['expo.version', 'version'] };

// Whether two texts of a manifest differ only in the package's (or the Expo app's) own version.
export const versionOnly = (before, next, name = 'package.json') => {
  try {
    const keys = changedKeys(JSON.parse(before), JSON.parse(next));
    return keys.length > 0 && keys.every((key) => VERSION_KEYS[name].includes(key));
  } catch {
    return false;
  }
};

export const manifestReason = (root, tool, input) => {
  const file = input.file_path ?? input.notebook_path;
  if (typeof file !== 'string') return undefined;
  const path = isAbsolute(file) ? file : join(root, file);
  if (relative(root, path).startsWith('..')) return undefined;
  const name = basename(path);
  if (nativeProject(root, path)) return `hecpack: ${relative(root, path)} is in a generated native project, which changes only when the task requires it (hecpack session.md: manifests and config, the reason stated first). Allow it only if the reason holds.`;
  if (!MANIFESTS.has(name) && !MANIFEST_PATTERN.test(name)) return undefined;
  if (LOCKFILES.test(name)) return `hecpack: ${relative(root, path)} is a lockfile, which is never edited by hand: the package manager writes it. Allow it only if you asked for this edit.`;
  if (Object.hasOwn(VERSION_KEYS, name)) {
    const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    const next = after(tool, input, before);
    if (before !== undefined && next !== undefined && versionOnly(before, next, name)) return undefined;
  }
  return `hecpack: ${relative(root, path)} is a manifest or project config, which changes only when the task requires it, the reason stated first (hecpack session.md). Allow it only if the reason holds.`;
};

// ── Read-only agents ────────────────────────────────────────────────────────────────────────────────────────

// The paths a Bash line writes: output redirections, tee, mv, rm, cp's destination, touch, mkdir, sed -i, and
// git commands that change the tree or the index. `null` for a write whose target cannot be told.
export const bashWrites = (line, cwd) =>
  everyCall(line, cwd).flatMap((call) => {
    const { program, args } = call;
    const git = gitOf(call);
    const paths = args.filter((arg) => !arg.startsWith('-'));
    const at = (path) => (/[$`]/.test(path) || /^~(?!\/|$)/.test(path) ? null : resolve(call.cwd, path.replace(/^~(?=\/|$)/, homedir())));
    const out = call.writes.map(at);
    if (['tee', 'rm', 'rmdir', 'touch', 'mkdir', 'unlink', 'truncate', 'chmod'].includes(program)) out.push(...paths.map(at));
    else if (['mv', 'cp', 'ln', 'rsync', 'install'].includes(program) && paths.length) out.push(at(paths.at(-1)), ...(program === 'mv' ? paths.slice(0, -1).map(at) : []));
    else if ((program === 'sed' || program === 'perl') && args.some((arg) => /^-[a-zA-Z]*i/.test(arg))) out.push(...paths.slice(1).map(at));
    else if (git && (CHANGES_TREE.has(git.sub) || discards(git))) out.push(git.cwd);
    else if (PACKAGE_MANAGERS.has(program) && ['install', 'i', 'add', 'remove', 'uninstall', 'update', 'ci'].includes(managerWords(args)[0]?.word)) out.push(call.cwd);
    else if ((program === 'prettier' && args.some((arg) => arg === '--write' || arg === '-w')) || (program === 'eslint' && args.includes('--fix'))) out.push(call.cwd);
    else if (call.words.some((word) => /(^|\/)move\.mjs$/.test(word)) && !call.words.includes('--dry-run')) out.push(call.cwd);
    return out;
  });

// A folder of OWN and what is in it; * is a folder's name, never a file's.
const ownPattern = (dir) => new RegExp(`^${dir.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/.]+')}`);

export const readOnlyReason = (root, agent, tool, input, cwd = root) => {
  if (!READ_ONLY.has(agent)) return undefined;
  const own = (OWN[agent] ?? []).map(ownPattern);
  const inProject = (path) => {
    const inside = relative(root, path).split(sep).join('/');
    return !inside.startsWith('..') && !own.some((pattern) => pattern.test(`${inside}/`));
  };
  const targets = tool === 'Bash' ? bashWrites(String(input.command ?? ''), cwd) : [input.file_path ?? input.notebook_path].filter((file) => typeof file === 'string').map((file) => resolve(root, file));
  const bad = targets.find((path) => path === null || (inProject(path) && !/^\/dev\//.test(path)));
  if (bad === undefined) return undefined;
  const where = OWN[agent] ? ` except ${OWN[agent].join(', ')}` : '';
  return `${agent} is read-only: it writes nothing in the project${where} (${bad === null ? 'a path a variable leaves unknown' : relative(root, bad) || '.'}). Report the change instead; write scratch files outside the project.`;
};

// ── The hook ────────────────────────────────────────────────────────────────────────────────────────────────

const decide = (decision, reason) =>
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } }));

// Whether a project has hecpack's config: the hook says nothing anywhere else, a failure included.
const setUp = (root) => existsSync(join(root, CONFIG));

const main = (input, root) => {
  const guards = JSON.parse(readFileSync(join(root, CONFIG), 'utf8')).guards ?? {};
  const on = (name) => guards[name] !== false;
  const tool = input.tool_name;
  const args = input.tool_input ?? {};
  const cwd = typeof input.cwd === 'string' ? input.cwd : root;
  if (tool === SIMULATOR_TOOL) {
    const boots = on('userRuns') && toolReason(tool, args);
    return boots ? decide('ask', boots) : undefined;
  }
  const readOnly = on('readOnlyAgents') && readOnlyReason(root, readOnlyAgent(input.agent_type), tool, args, cwd);
  if (readOnly) return decide('deny', readOnly);
  const line = String(args.command ?? '');
  // agent_id is set only inside a subagent; agent_type alone can be a main session started as an agent.
  // A pane plays a subagent's role, so it is refused the same way.
  const agent = Boolean(input.agent_id || paneAgent());
  const git = tool === 'Bash' && on('destructiveGit') && gitReason(line, cwd, agent);
  if (git) return decide(agent ? 'deny' : 'ask', git);
  const ask = tool === 'Bash'
    ? askReason(line, cwd, guards.ask) || (on('userRuns') && runReason(line, cwd, undefined, args.description))
    : fileReason(root, args, guards.files) || (on('manifests') && manifestReason(root, tool, args));
  return ask ? decide('ask', ask) : undefined;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let root = process.env.CLAUDE_PROJECT_DIR;
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    root = resolve(root ?? input.cwd ?? '.');
    if (setUp(root)) main(input, root);
  } catch (error) {
    if (root && setUp(root)) process.stdout.write(JSON.stringify({ systemMessage: `hecpack guard hook failed (${String(error.message).split('\n')[0]}): this call was not checked.` }));
  }
}

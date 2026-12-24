#!/usr/bin/env node
// PreToolUse (Bash, Edit, Write, MultiEdit, NotebookEdit): the guards of `guards` in .claude/hecpack/config.json,
// each on unless set to false. A guard asks the user (a permission prompt naming the reason) and never refuses,
// except the read-only one, which refuses a write the agent must not make, and the git one inside a subagent:
// - userRuns (Bash): what only the user starts (session.md § Working with the user): an e2e run or e2e tool, an
//   app build or release (native, store, OTA update, publish), a deploy or migration of a hosted service, a
//   simulator or emulator boot, and a dependency change (an install of named packages, a removal, an update). A package script counts by its name
//   and by the command it runs in the package.json of the folder the line runs in. Unit tests, typecheck, lint
//   and web builds pass, and so does a bare install of what the manifests already list.
// - manifests (edit tools): a manifest, lockfile, workspace or build config, or a file under a generated native
//   project (ios/, android/ beside an app's package.json). A package.json edit that changes only the package's
//   own `version` passes (a version bump is routine).
// - ask (Bash): the project's own list, [{ pattern, reason }]: a regular expression matched against each command of
//   the line and of the package script it runs. files (edit tools): globs of the project's files whose edit asks
//   first; one without a slash matches the name in any folder. Both lists work with the booleans off.
// - destructiveGit (Bash): git that can discard work someone else left in the tree (DISCARDS): stash, reset, checkout
//   and switch, restore of the tree, clean, rebase, a forced branch delete or worktree removal. The main session
//   asks, a subagent is refused. Commit, merge and pull are git policy, which stays the user's.
// - readOnlyAgents (all of them): hecpack's reviewing and design agents (READ_ONLY) write nothing in the project but their
//   own output (OWN); a write outside the project (a scratch folder, /dev/null) passes. Only what an edit tool or
//   a Bash line names is judged, not what a script it runs writes.
// A project without the config is not set up by hecpack: the hook stays silent. A failure lets the call through.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { paneAgent } from './role.mjs';
import { globRegExp } from '../lib/arch/rules.mjs';

const CONFIG = '.claude/hecpack/config.json';

export const READ_ONLY = new Set(['hecpack:reviewer', 'hecpack:slice-reviewer', 'hecpack:thinker', 'hecpack:checker', 'hecpack:e2e-runner', 'hecpack:design-lead', 'hecpack:designer']);
// What a read-only agent may still write in the project: the thinker's probe scripts, the design specs and mockups.
export const OWN = { 'hecpack:thinker': ['tmp/thinker/'], 'hecpack:design-lead': ['tmp/design/'], 'hecpack:designer': ['tmp/design/'] };

// The reviewing role a call belongs to: the subagent's own, or that of the pane it runs in (role.mjs).
const readOnlyAgent = (type) => [type, paneAgent()].find((agent) => READ_ONLY.has(agent));

// ── Reading a Bash line ─────────────────────────────────────────────────────────────────────────────────────

// Words of one command, quotes removed; a quoted word keeps its spaces.
const words = (text) => {
  const out = [];
  let word = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = null;
      else if (char === '\\' && quote === '"' && i + 1 < text.length) word += text[(i += 1)];
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      has = true;
    } else if (char === '\\' && i + 1 < text.length) {
      word += text[(i += 1)];
      has = true;
    } else if (/\s/.test(char)) {
      if (has || word) out.push(word);
      word = '';
      has = false;
    } else {
      word += char;
      has = true;
    }
  }
  if (has || word) out.push(word);
  return out;
};

// The commands of a line: split at ; && || | & and newlines and inside $( ) and backticks, outside quotes.
export const commands = (line) => {
  const out = [];
  let current = '';
  let quote = null;
  const flush = () => {
    if (current.trim()) out.push(current.trim());
    current = '';
  };
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      else if (char === '\\' && quote === '"') current += line[(i += 1)] ?? '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === '\\') {
      current += char + (line[(i += 1)] ?? '');
    } else if (char === '$' && line[i + 1] === '(') {
      flush();
      i += 1;
    } else if ('\n;|&()`'.includes(char)) {
      // `2>&1` and `&>` are redirections, not separators.
      if (char === '&' && (line[i - 1] === '>' || line[i + 1] === '>')) current += char;
      else flush();
    } else {
      current += char;
    }
  }
  flush();
  return out;
};

const WRAPPERS = new Set(['sudo', 'env', 'time', 'nice', 'nohup', 'command', 'exec', 'caffeinate', 'xargs']);
// Shell keywords a command can follow (`if a; then git …`, `{ git …; }`).
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{']);
const RUNNERS = { npx: 0, bunx: 0, 'pnpx': 0 };

// One command as { program, args, cwd }: assignments, wrappers and runners (npx, pnpm dlx, npm exec) stripped,
// `bash -c '…'` read as its own line; a `cd` moves the folder the next commands run in.
export const calls = (line, cwd) => {
  const out = [];
  let folder = cwd;
  for (const text of commands(line)) {
    let list = words(text).filter((word) => !/^\d?>>?/.test(word) && !/^</.test(word));
    while (list.length && KEYWORDS.has(list[0])) list.shift();
    while (list.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[0])) list.shift();
    while (list.length && WRAPPERS.has(list[0])) {
      list.shift();
      while (list.length && (list[0].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[0]))) list.shift();
    }
    if (!list.length) continue;
    const [first, ...rest] = list;
    if (first === 'cd') {
      if (rest[0] && !rest[0].includes('$')) folder = resolve(folder, rest[0].replace(/^~(?=\/|$)/, homedir()));
      continue;
    }
    if (['bash', 'sh', 'zsh'].includes(first) && rest[0] === '-c' && rest[1]) {
      out.push(...calls(rest[1], folder));
      continue;
    }
    let program = basename(first);
    let args = rest;
    const dlx = (program === 'pnpm' || program === 'yarn') && args[0] === 'dlx';
    const exec = ['npm', 'pnpm', 'bundle'].includes(program) && args[0] === 'exec';
    if (program in RUNNERS || dlx || exec) {
      if (dlx || exec) args = args.slice(1);
      while (args.length && args[0].startsWith('-')) args = args.slice(args[0] === '-p' || args[0] === '--package' ? 2 : 1);
      if (!args.length) continue;
      program = basename(args[0]).replace(/@[^/]*$/, '');
      args = args.slice(1);
    }
    out.push({ program, args, cwd: folder, words: list });
  }
  return out;
};

// ── What only the user starts ───────────────────────────────────────────────────────────────────────────────

const E2E_SCRIPT = /(^|[:_.-])e2e([:_.-]|$)/i;
const BUILD_SCRIPT = /(^|[:_.-])(ios|android|native|release|deploy|submit|publish|eas|testflight|store)([:_.-]|$)/i;
const PACKAGE_MANAGERS = new Set(['npm', 'yarn', 'pnpm', 'bun']);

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

// The package script a call runs, by name: `npm run x`, `yarn x`, `pnpm x`, `bun run x`.
const scriptOf = ({ program, args }) => {
  if (!PACKAGE_MANAGERS.has(program)) return undefined;
  const [verb, name] = args.filter((arg) => !arg.startsWith('-'));
  if (verb === 'run' || verb === 'run-script') return name;
  return program !== 'npm' && verb && !['test', 'exec', 'dlx', 'why', 'list', 'ls', 'outdated', 'info', 'view'].includes(verb) ? verb : undefined;
};

// What a package script runs: the calls of its body, or the installed program of that name (`yarn wrangler …`).
const scriptCalls = (call, scripts) => {
  const name = scriptOf(call);
  if (!name) return [];
  const body = scripts(call.cwd)[name];
  if (typeof body === 'string') return calls(body, call.cwd);
  if (call.program === 'npm') return [];
  const args = call.args.slice(call.args.indexOf(name) + 1);
  return [{ ...call, program: name, args, words: [name, ...args] }];
};

// The reason one call needs the user, or undefined. `scripts` reads a package.json's scripts for a folder.
export const runKind = (call, scripts = () => ({}), depth = 0) => {
  const { program, args } = call;
  const sub = args.find((arg) => !arg.startsWith('-'));
  if (isDeploy(call)) return 'deploy';
  switch (program) {
    case 'playwright':
      return sub === 'test' ? 'e2e' : undefined;
    case 'cypress':
      return ['run', 'open'].includes(sub) ? 'e2e' : undefined;
    case 'detox':
      return ['test', 'build'].includes(sub) ? 'e2e' : undefined;
    case 'maestro':
      if (sub === 'start-device') return 'simulator';
      return ['test', 'record', 'cloud', 'studio'].includes(sub) ? 'e2e' : undefined;
    case 'wdio':
    case 'testcafe':
    case 'nightwatch':
      return 'e2e';
    case 'eas':
    case 'eas-cli':
      return ['build', 'submit', 'update', 'deploy', 'workflow:run'].includes(sub) ? 'build' : undefined;
    case 'expo':
      if (sub === 'prebuild' || /^run:(ios|android)$/.test(sub ?? '')) return 'build';
      return sub === 'install' && args.filter((arg) => !arg.startsWith('-')).length > 1 ? 'dependency' : undefined;
    case 'react-native':
      return /^(run|build)-(ios|android)$/.test(sub ?? '') ? 'build' : undefined;
    case 'xcodebuild':
    case 'fastlane':
      return 'build';
    case 'gradle':
    case 'gradlew':
      return args.some((arg) => /^(assemble|bundle|install|publish)/i.test(arg)) ? 'build' : undefined;
    case 'pod':
      return ['install', 'update'].includes(sub) ? 'build' : undefined;
    case 'xcrun':
      return args[0] === 'simctl' && ['boot', 'create', 'clone'].includes(args[1]) ? 'simulator' : undefined;
    case 'open':
      return args.some((arg) => /Simulator(\.app)?$/.test(arg)) ? 'simulator' : undefined;
    case 'emulator':
      return args.some((arg) => arg === '-avd' || arg.startsWith('@')) ? 'simulator' : undefined;
    case 'avdmanager':
      return sub === 'create' ? 'simulator' : undefined;
    case 'nx':
    case 'turbo':
      return nxTargets(program === 'turbo' && sub === 'run' ? ['-t', ...args.slice(1)] : args).map(kindOfTarget).find(Boolean);
    case 'pip':
    case 'pip3':
      return sub === 'install' && args.some((arg, i) => i > 0 && !arg.startsWith('-') && args[i - 1] !== '-r' && args[i - 1] !== '--requirement') ? 'dependency' : sub === 'uninstall' ? 'dependency' : undefined;
    case 'poetry':
    case 'uv':
      return ['add', 'remove'].includes(sub) || (program === 'uv' && sub === 'pip' && ['install', 'uninstall'].includes(args[1])) ? 'dependency' : undefined;
    case 'cargo':
      return ['add', 'remove'].includes(sub) ? 'dependency' : undefined;
    case 'go':
      return sub === 'get' ? 'dependency' : undefined;
    default:
      break;
  }
  if (!PACKAGE_MANAGERS.has(program)) return undefined;
  const positional = args.filter((arg) => !arg.startsWith('-'));
  const [verb, ...rest] = positional;
  if (['add', 'remove', 'rm', 'uninstall', 'un', 'unlink', 'update', 'up', 'upgrade', 'upgrade-interactive'].includes(verb)) return 'dependency';
  if (['install', 'i', 'in'].includes(verb)) return rest.length ? 'dependency' : undefined;
  if (verb === 'audit' && args.includes('fix')) return 'dependency';
  if (verb === 'publish' || (verb === 'npm' && rest[0] === 'publish')) return 'build';
  const script = scriptOf(call);
  if (!script) return undefined;
  const byName = kindOfTarget(script);
  if (byName) return byName;
  if (depth > 2) return undefined;
  return scriptCalls(call, scripts).map((inner) => runKind(inner, scripts, depth + 1)).find(Boolean);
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

export const runReason = (line, cwd, scripts = packageScripts) => {
  for (const call of calls(line, cwd)) {
    const kind = runKind(call, scripts);
    if (kind) return `hecpack: \`${call.words.join(' ').slice(0, 160)}\` is ${RUN_REASON[kind]}. Allow it only if you asked for it.`;
  }
  return undefined;
};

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
  return `hecpack: \`${call.words.join(' ').slice(0, 160)}\` can discard uncommitted or unmerged work that is not yours: the user and other sessions work in the same tree (guards.destructiveGit in ${CONFIG}). ${next}`;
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
    if (row) return `hecpack: \`${call.words.join(' ').slice(0, 160)}\` asks first in this project (guards.ask in ${CONFIG})${row.reason ? `: ${row.reason}` : ''}. Allow it only if you asked for it.`;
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

// Whether two package.json texts differ only in the package's own `version`.
export const versionOnly = (before, next) => {
  try {
    const a = JSON.parse(before);
    const b = JSON.parse(next);
    if (a.version === b.version) return false;
    return JSON.stringify({ ...a, version: null }) === JSON.stringify({ ...b, version: null });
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
  if (name === 'package.json') {
    const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    const next = after(tool, input, before);
    if (before !== undefined && next !== undefined && versionOnly(before, next)) return undefined;
  }
  return `hecpack: ${relative(root, path)} is a manifest or project config, which changes only when the task requires it, the reason stated first (hecpack session.md). Allow it only if the reason holds.`;
};

// ── Read-only agents ────────────────────────────────────────────────────────────────────────────────────────

// The paths a Bash line writes: output redirections, tee, mv, rm, cp's destination, touch, mkdir, sed -i, and
// git commands that change the tree or the index. `null` for a write whose target cannot be told.
export const bashWrites = (line, cwd) => {
  const out = [];
  for (const text of commands(line)) {
    for (const match of text.matchAll(/(?:^|[^<>&\d])\d?>>?\s*(?!&)("[^"]*"|'[^']*'|[^\s;|&]+)/g)) {
      const target = match[1].replace(/^["']|["']$/g, '');
      out.push(target.includes('$') || /^~(?!\/)/.test(target) ? null : target.replace(/^~(?=\/)/, homedir()));
    }
  }
  for (const call of calls(line, cwd)) {
    const { program, args } = call;
    const git = gitOf(call);
    const paths = args.filter((arg) => !arg.startsWith('-'));
    const at = (path) => (path.includes('$') || path.startsWith('~') && !path.startsWith('~/') ? null : resolve(call.cwd, path.replace(/^~(?=\/)/, homedir())));
    if (['tee', 'rm', 'rmdir', 'touch', 'mkdir', 'unlink', 'truncate', 'chmod'].includes(program)) out.push(...paths.map(at));
    else if (['mv', 'cp', 'ln', 'rsync', 'install'].includes(program) && paths.length) out.push(at(paths.at(-1)), ...(program === 'mv' ? paths.slice(0, -1).map(at) : []));
    else if ((program === 'sed' || program === 'perl') && args.some((arg) => /^-[a-zA-Z]*i/.test(arg))) out.push(...paths.slice(1).map(at));
    else if (git && (CHANGES_TREE.has(git.sub) || discards(git))) out.push(git.cwd);
    else if (PACKAGE_MANAGERS.has(program) && ['install', 'i', 'add', 'remove', 'uninstall', 'update', 'ci'].includes(paths[0])) out.push(call.cwd);
    else if ((program === 'prettier' && args.some((arg) => arg === '--write' || arg === '-w')) || (program === 'eslint' && args.includes('--fix'))) out.push(call.cwd);
    else if (program === 'move.mjs' || /\/move\.mjs$/.test(call.words.find((word) => /move\.mjs$/.test(word)) ?? '')) {
      if (!call.words.includes('--dry-run')) out.push(call.cwd);
    }
  }
  return out.map((path) => (path === null ? null : resolve(cwd, path)));
};

export const readOnlyReason = (root, agent, tool, input, cwd = root) => {
  if (!READ_ONLY.has(agent)) return undefined;
  const own = (OWN[agent] ?? []).map((dir) => join(root, dir));
  const inProject = (path) => !relative(root, path).startsWith('..') && !own.some((dir) => (path + sep).startsWith(dir));
  const targets = tool === 'Bash' ? bashWrites(String(input.command ?? ''), cwd) : [input.file_path ?? input.notebook_path].filter((file) => typeof file === 'string').map((file) => resolve(root, file));
  const bad = targets.find((path) => path === null || (inProject(path) && !/^\/dev\//.test(path)));
  if (bad === undefined) return undefined;
  const where = OWN[agent] ? ` except ${OWN[agent].join(', ')}` : '';
  return `${agent} is read-only: it writes nothing in the project${where} (${bad === null ? 'a path a variable leaves unknown' : relative(root, bad) || '.'}). Report the change instead; write scratch files outside the project.`;
};

// ── The hook ────────────────────────────────────────────────────────────────────────────────────────────────

const decide = (decision, reason) =>
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } }));

const main = () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  const file = join(root, CONFIG);
  if (!existsSync(file)) return;
  const guards = JSON.parse(readFileSync(file, 'utf8')).guards ?? {};
  const on = (name) => guards[name] !== false;
  const tool = input.tool_name;
  const args = input.tool_input ?? {};
  const cwd = typeof input.cwd === 'string' ? input.cwd : root;
  const readOnly = on('readOnlyAgents') && readOnlyReason(root, readOnlyAgent(input.agent_type), tool, args, cwd);
  if (readOnly) return decide('deny', readOnly);
  const line = String(args.command ?? '');
  // agent_id is set only inside a subagent; agent_type alone can be a main session started as an agent.
  // A pane plays a subagent's role, so it is refused the same way.
  const agent = Boolean(input.agent_id || paneAgent());
  const git = tool === 'Bash' && on('destructiveGit') && gitReason(line, cwd, agent);
  if (git) return decide(agent ? 'deny' : 'ask', git);
  const ask = tool === 'Bash'
    ? askReason(line, cwd, guards.ask) || (on('userRuns') && runReason(line, cwd))
    : fileReason(root, args, guards.files) || (on('manifests') && manifestReason(root, tool, args));
  if (ask) decide('ask', ask);
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`hecpack guard hook: ${error.message}`);
  }
}

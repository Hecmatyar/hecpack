// The validation of a change, planned from its files: the project's own checks (stack.md § Validation, which
// the user may have edited, else what detection finds), narrowed to the packages the change reaches. Typecheck
// runs for the changed packages and the ones that import them, lint for the changed ones; tests run in the
// runner's related form, and whole only when a changed file is shared by the tests or the runner has no such
// form. The import graph needs the project's TypeScript; without it importers come from the manifests and their
// tests are named as not run. What only the user starts (the guard's list) and slow suites are never planned, and a
// command that edits files runs in its checking form or is named.

import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { basename, delimiter, join, posix } from 'node:path';
import { calls, runKind } from '../hooks/guard.mjs';
import { checkingForm } from './checking-form.mjs';
import { CODE_FILE, importsOf, resolveFile, resolveImport } from './code/source.mjs';
import { detectTechs, detectValidation, packageManager, readJson } from './detect.mjs';
import { parseJsonc } from './layout.mjs';

export const STACK = '.claude/hecpack/stack.md';
export const ARCHITECTURE = '.claude/hecpack/architecture.md';

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\//;
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;
// What tests share by convention; a runner's config may name more (namedByConfig).
export const SHARED =
  /(?:^|\/)(?:(?:jest|vitest|vite|babel)[\w.-]*\.(?:config|preset|setup|workspace)\.(?:[cm]?[jt]s|json)|\.babelrc[\w.]*|(?:setup-?tests?|test-?setup)\.[cm]?[jt]sx?)$|(?:^|\/)__mocks__\//i;
const RUNNER_CONFIG = /^(jest|vitest)\.config\.(?:[cm]?[jt]s|json)$/;
// Root files every package is checked with.
const ROOT_CONFIG = /^(?:[tj]sconfig[\w.-]*\.json|nx\.json|turbo\.json|\.?eslint[\w.-]*|biome\.jsonc?)$/;
const JS_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|jsonc?|json5|css|scss|sass|less|html|graphql|gql)$|(?:^|\/)\.(?:eslintrc|babelrc|prettierrc)$/;
const LANGUAGES = [
  ['go', /\.go$|(?:^|\/)go\.(?:mod|sum|work)$/, /^(?:go|golangci-lint)\b/],
  ['rust', /\.rs$|(?:^|\/)Cargo\.(?:toml|lock)$/, /^cargo\b/],
  ['python', /\.pyi?$|(?:^|\/)(?:pyproject\.toml|setup\.cfg|requirements[\w.-]*\.txt)$/, /^(?:(?:uv|poetry|pdm|pipenv) run )?(?:python3?|pytest|ruff|mypy|pyright|tox)\b/],
  ['js', JS_FILE, /^(?:npm|npx|pnpm|yarn|bunx?|node|tsc|vue-tsc|jest|vitest|eslint|biome|turbo|nx|deno)\b/],
];
const NO_CHECK = /\.(?:md|mdx|txt|png|jpe?g|gif|webp|avif|ico|svg|pdf|woff2?|ttf|otf|mp[34])$|(?:^|\/)(?:LICENSE|\.gitignore|\.gitkeep)$/i;
const SLOW = /\b(?:slow|integration|emulators?)\b/i;
// A root command that itself runs every package's own.
const FANS_OUT = /(?:^|\s)(?:turbo|nx|lerna)\s|\s(?:-r|--recursive|--workspaces|-ws|--filter)(?:[\s=]|$)|\bworkspaces foreach\b/;
const COMPOUND = /[;|&\n]/;
const SHOWN_FILES = 6;
const PLACEHOLDER = /no test specified/;
const SCRIPT_CALLS = /\b(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+[\w:.-]+/g;

const languageOf = (path) => LANGUAGES.find(([, file]) => file.test(path))?.[0] ?? null;
const languageOfCommand = (command) => LANGUAGES.find(([, , program]) => program.test(command))?.[0] ?? null;

export const quote = (text) => {
  if (/^[\w@%+=:,./-]+$/.test(text)) return text;
  return process.platform === 'win32' ? `"${text}"` : `'${text.replaceAll("'", "'\\''")}'`;
};

// ── The project's checks ────────────────────────────────────────────────────────────────────────────────────

// The bullets of § Validation: a label, then its command in a code span, in any wording around it. A span with
// <project> is the command for named projects, one with <files> the project's own related-tests form.
export const parseStack = (text) => {
  const section = /^## Validation[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? '';
  return section.split('\n').flatMap((line) => {
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line)?.[1];
    if (!bullet) return [];
    const spans = [...bullet.matchAll(/`([^`]+)`/g)].map((match) => match[1].trim());
    const command = spans.find((span) => !/<(?:files|project)>/.test(span));
    if (!command || /\b(?:validate|arch)\.mjs\b/.test(command)) return [];
    return [
      {
        check: bullet.slice(0, bullet.indexOf('`')).replace(/[*:]/g, '').trim() || command,
        command,
        scoped: spans.find((span) => span.includes('<project>')),
        related: spans.find((span) => span.includes('<files>')),
        slow: SLOW.test(bullet),
      },
    ];
  });
};

// → { checks, source }: stack.md's commands when it has any, else detection's.
export const readChecks = (root, workspaces, catalog) => {
  const file = join(root, STACK);
  const written = existsSync(file) ? parseStack(readFileSync(file, 'utf8')) : [];
  if (written.length) return { checks: written, source: STACK };
  const techs = detectTechs(root, workspaces, catalog);
  return { checks: detectValidation(root, readJson(join(root, 'package.json')), techs), source: 'detected' };
};

// ── The change ──────────────────────────────────────────────────────────────────────────────────────────────

const git = (root, args) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
};

// Every uncommitted path (both sides of a rename, untracked files too) from the root; null without git.
export const gitChanged = (root, paths = []) => {
  const under = paths.length ? paths.map((path) => `:(literal)${path}`) : ['.'];
  const out = git(root, ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...under]);
  if (out === null) return null;
  const prefix = (git(root, ['rev-parse', '--show-prefix']) ?? '').trim();
  const fields = out.split('\0').filter(Boolean);
  const changed = [];
  for (let at = 0; at < fields.length; at += 1) {
    changed.push(fields[at].slice(3));
    if (/[RC]/.test(fields[at].slice(0, 2))) changed.push(fields[(at += 1)]);
  }
  return changed.filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length));
};

// A file's text now, or in git: from 'HEAD:' or ':' (staged). null where it is not.
export const textAt = (root, path, from = null) => {
  if (from) return git(root, ['show', `${from}./${path}`]);
  try {
    return readFileSync(join(root, path), 'utf8');
  } catch {
    return null;
  }
};
export const headText = (root, path) => textAt(root, path, 'HEAD:');

// A manifest counts for the tests when its dependencies, runner settings or entries changed since HEAD, not its
// scripts or version.
const MANIFEST_KEYS = [
  ...['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides', 'resolutions', 'pnpm'],
  ...['jest', 'vitest', 'babel', 'type', 'main', 'module', 'exports', 'imports'],
];

export const manifestShared = (root, path) => {
  const before = headText(root, path);
  if (before === null) return true;
  const read = (text) => {
    const pkg = JSON.parse(text);
    return JSON.stringify(MANIFEST_KEYS.map((key) => pkg[key]));
  };
  try {
    return read(before) !== read(readFileSync(join(root, path), 'utf8'));
  } catch {
    return true;
  }
};

// A manifest whose version alone changed since HEAD: nothing the checks read.
const versionOnly = (root, path) => {
  const bare = (text) => JSON.stringify({ ...JSON.parse(text), version: null });
  try {
    return bare(headText(root, path)) === bare(readFileSync(join(root, path), 'utf8'));
  } catch {
    return false;
  }
};

// ── Who imports the change ──────────────────────────────────────────────────────────────────────────────────

// Importers over all code, tests included: Map path → Set of importing files. A package whose entry is build
// output is one node, its folder with a slash, that its importers point at.
export const readImporters = ({ layout, tree, source, deleted = [] }) => {
  const files = new Set([...tree.fileSet, ...deleted]);
  const exists = (path) => !!resolveFile(files, path, layout.platforms);
  const named = layout.packages.filter((item) => item.dir !== '.' && item.name);
  const importers = new Map();
  const add = (target, path) => {
    if (!importers.has(target)) importers.set(target, new Set());
    importers.get(target).add(path);
  };
  for (const path of tree.files.filter((file) => CODE_FILE.test(file))) {
    for (const { specifier } of importsOf(source(path))) {
      if (/^\.\.?(?:\/|$)/.test(specifier)) {
        add(resolveImport(files, path, specifier, layout.platforms), path);
        continue;
      }
      const alias = layout.resolveAlias(path, specifier, exists);
      const target = alias && resolveFile(files, alias.target, layout.platforms);
      const owner = !target && named.find((item) => specifier === item.name || specifier.startsWith(`${item.name}/`));
      if (target) add(target, path);
      else if (owner) add(`${owner.dir}/`, path);
    }
  }
  return importers;
};

// The file an import of a platform file's base name finds: Foo.tsx for Foo.ios.tsx, the first variant without one.
const platformBase = ({ layout, fileSet }, path) => {
  const name = layout.platforms.length && new RegExp(`^(.+)\\.(?:${layout.platforms.join('|')})\\.\\w+$`).exec(path)?.[1];
  return name ? resolveFile(fileSet, name, layout.platforms) : null;
};

// The files that reach a changed file, itself left out.
const reaching = (graph, path) => {
  const { importers, layout } = graph;
  const seen = new Set();
  const queue = [path, platformBase(graph, path)].filter(Boolean);
  while (queue.length) {
    const at = queue.pop();
    const project = layout.projectOf(at);
    for (const next of [...(importers.get(at) ?? []), ...(importers.get(`${project}/`) ?? [])]) {
      if (seen.has(next) || next === path) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
};

// Without a graph: the packages whose manifests lead to the given ones.
const dependents = (layout, dirs) => {
  const reached = new Set(dirs);
  for (let size = -1; size !== reached.size; ) {
    size = reached.size;
    const names = layout.packages.filter((item) => reached.has(item.dir) && item.name).map((item) => item.name);
    for (const { dir, deps } of layout.packages) if (dir !== '.' && names.some((name) => deps.has(name))) reached.add(dir);
  }
  return reached;
};

// ── The plan ────────────────────────────────────────────────────────────────────────────────────────────────

// The script a command runs by name (npm test, yarn lint, pnpm run typecheck), null for any other command.
const scriptName = (command) => /^(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+([\w:.-]+)$/.exec(command.trim())?.[1] ?? null;

// The test runner's command for the tests that reach the files, given quoted in one string (a test file reaches
// itself), or null when the command is no single jest or vitest call.
export const relatedForm = (body, list) => {
  if (COMPOUND.test(body)) return null;
  const plain = body.replace(/\s--(?:coverage(?:\.\w+)*|watch|watchAll)(?:=\S+)?(?=\s|$)/g, '');
  const vitest = /((?:^|[\s/])vitest)(?:\s+(?:run|watch|dev))?(?=\s|$)/;
  if (vitest.test(plain)) {
    return `${plain.replace(vitest, (_, program) => `${program} related ${list} --run`)} --passWithNoTests --coverage.enabled=false`;
  }
  const scripts = /(?:^|\s)react-scripts\s+test(?=\s|$)/.test(plain);
  if (scripts || /(?:^|[\s/])jest(?:\.js)?(?=\s|$)/.test(plain)) {
    return `${plain}${scripts ? ' --watchAll=false' : ''} --passWithNoTests --coverage=false --findRelatedTests ${list}`;
  }
  return null;
};

// files: [{ path, deleted }]; importers: readImporters' map, or null without TypeScript.
// → { runs: [{ check, command, cwd, why, shown: the command with a long file list cut, fansOut: it runs many packages,
// compound: several commands in one }], notes: what is not run and why, uncovered: paths no check takes }.
export const planValidation = ({ root, files, checks, source, layout, tree, importers }) => {
  const runs = [];
  const notes = new Set();
  const covered = new Set();
  const pm = packageManager(root) ?? 'npm';
  const dirs = layout.packages.map((item) => item.dir);
  const packageOf = (dir) => layout.packages.find((item) => item.dir === dir);
  const projectName = (dir) => packageOf(dir).project ?? packageOf(dir).name ?? basename(dir);
  const manifestOf = (dir) => readJson(join(root, dir, 'package.json')) ?? {};
  const scripts = (dir) => manifestOf(dir).scripts ?? {};
  const label = (dir) => (dir === '.' ? 'the root' : dir);
  const from = (dir, path) => posix.relative(dir === '.' ? '' : dir, path);

  // A script followed through scripts that only call another one.
  const bodyOf = (dir, command, depth = 0) => {
    const name = scriptName(command);
    const body = name && scripts(dir)[name];
    return body && depth < 4 ? bodyOf(dir, body, depth + 1) : command;
  };

  // A root command that runs a script of every package edits files when one of those does.
  const packagesEdit = (command) =>
    FANS_OUT.test(command) &&
    dirs.some((dir) => dir !== '.' && command.split(/[\s,]+/).some((name) => typeof scripts(dir)[name] === 'string' && checkingForm(scripts(dir)[name], scripts(dir)) !== scripts(dir)[name]));

  // Adds a run unless only the user starts it or it is a slow suite, judged by the project's own command (`as`), or
  // it edits files and cannot do without.
  const add = (check, dir, command, { why, shown, as = command } = {}) => {
    const cwd = join(root, dir);
    const kind = calls(as, cwd).map((call) => runKind(call, (at) => readJson(join(at, 'package.json'))?.scripts ?? {})).find(Boolean);
    const inner = bodyOf(dir, as).match(SCRIPT_CALLS) ?? [];
    const what = `${check}${dir === '.' ? '' : ` in ${dir}`}: ${as}`;
    if (kind) notes.add(`${what} (${kind}: only the user starts it)`);
    else if ([as, ...inner].some((text) => SLOW.test(text))) notes.add(`${what} (a slow suite, left to CI or the pre-push hook)`);
    else {
      const form = packagesEdit(bodyOf(dir, command)) ? null : checkingForm(command, scripts(dir));
      // Yarn's Plug'n'Play has no node_modules/.bin to run a script's body with.
      if (form === null || (form !== command && existsSync(join(root, '.pnp.cjs')))) notes.add(`${what} (it edits files)`);
      else if (!runs.some((run) => run.command === form && run.cwd === dir)) {
        const reason = form === command ? why : [why, `the checking form of ${command}, which edits files`].filter(Boolean).join('; ');
        runs.push({ check, command: form, cwd: dir, ...(reason && { why: reason }), ...(shown && { shown }), ...(FANS_OUT.test(bodyOf(dir, command)) && { fansOut: true }), ...(COMPOUND.test(bodyOf(dir, form)) && { compound: true }) });
      }
    }
  };

  // A picture or a font says nothing to a check, but one that is gone breaks what still imports it.
  const missed = ({ path, deleted }) => deleted && NO_CHECK.test(path) && !!importers?.get(path)?.size;
  const cover = (list) => list.forEach((file) => covered.add(file.path));
  const isManifest = (path) => basename(path) === 'package.json';
  const bumps = files.filter(({ path, deleted }) => !deleted && isManifest(path) && versionOnly(root, path));
  cover(bumps);
  const live = files.filter((file) => (!NO_CHECK.test(file.path) || missed(file)) && !bumps.includes(file));
  const js = live.filter((file) => languageOf(file.path) === 'js' || LOCKFILE.test(file.path) || missed(file));
  const coverDirs = (take) => cover(js.filter((file) => take(layout.projectOf(file.path))));
  const changedDirs = new Set(js.map((file) => layout.projectOf(file.path)));
  const graph = importers && { importers, layout, fileSet: tree.fileSet };
  const reached = new Map(js.map((file) => [file.path, graph ? reaching(graph, file.path) : new Set()]));
  const sharedManifests = new Set(js.filter(({ path, deleted }) => isManifest(path) && (deleted || manifestShared(root, path))).map((file) => file.path));
  const everywhere = js.some(({ path }) => ROOT_CONFIG.test(path) || LOCKFILE.test(path) || (path === 'package.json' && sharedManifests.has(path)));

  const affected = everywhere ? new Set(dirs) : graph ? new Set(changedDirs) : dependents(layout, changedDirs);
  for (const paths of reached.values()) for (const path of paths) affected.add(layout.projectOf(path));
  const order = (set) => dirs.filter((dir) => set.has(dir));

  // ── Typecheck, lint and the rest ──

  // The configs tsc checks a package with: its tsconfig, or the ones it references when it holds no files itself
  // (a plain `tsc --noEmit` would check nothing there).
  const tscConfigs = (dir) => {
    const own = posix.join(dir, 'tsconfig.json');
    if (!existsSync(join(root, own))) return { configs: [], solution: false };
    let config;
    try {
      config = parseJsonc(readFileSync(join(root, own), 'utf8'));
    } catch {
      return { configs: [own], solution: false };
    }
    if (!(Array.isArray(config.files) && !config.files.length && !config.include && config.references?.length)) return { configs: [own], solution: false };
    const configs = config.references
      .filter((item) => typeof item?.path === 'string')
      .map((item) => posix.join(dir, item.path))
      .map((path) => (path.endsWith('.json') ? path : `${path}/tsconfig.json`))
      .filter((path) => layout.projectOf(path) === dir && existsSync(join(root, path)));
    return { configs, solution: true };
  };

  const staticCheck = ({ check, command, scoped }) => {
    const packages = order(affected).filter((dir) => dir !== '.');
    const projects = packages.map(projectName).join(',');
    const notRoot = (dir) => dir !== '.';
    if (packages.length && scoped) {
      add(check, '.', scoped.replace('<project>', projects));
      return coverDirs(notRoot);
    }
    if (/\bnx run-many\b/.test(command) && !/\s(?:-p|--projects)\b/.test(command)) {
      if (packages.length) add(check, '.', `${command} -p ${projects}`);
      return coverDirs(notRoot);
    }
    if (/\bturbo run\b/.test(command) && !/\s--filter\b/.test(command)) {
      const filters = packages.map((dir) => packageOf(dir).name).filter(Boolean);
      if (filters.length) add(check, '.', `${command} ${filters.map((name) => `--filter=${quote(name)}`).join(' ')}`);
      return coverDirs((dir) => notRoot(dir) && packageOf(dir).name);
    }
    const name = scriptName(command) ?? check;
    const body = bodyOf('.', command);
    const program = COMPOUND.test(body) ? null : /^(?:(?:npx|bunx|yarn|pnpm exec|npm exec(?: --)?)\s+)?(tsc|vue-tsc)\b/.exec(body)?.[1];
    // With a config of its own the command says what it checks.
    const tsc = program && !/\s(?:-b|--build|-p|--project)\b/.test(body) ? program : null;
    const lintOnly = /lint/i.test(check) && !/type|test/i.test(check);
    const rest = [];
    for (const dir of order(lintOnly && !everywhere ? changedDirs : affected)) {
      const { configs, solution } = tsc ? tscConfigs(dir) : { configs: [], solution: false };
      if (dir !== '.' && scripts(dir)[name]) add(check, dir, `${pm} run ${name}`);
      else if (configs.length && (dir !== '.' || solution)) for (const config of configs) add(check, dir, `${tsc} --noEmit -p ${quote(from(dir, config))}`);
      else {
        rest.push(dir);
        continue;
      }
      coverDirs((at) => at === dir);
    }
    if (!rest.length) return undefined;
    const own = rest.filter((dir) => changedDirs.has(dir));
    const rootConfig = tsc && tscConfigs('.');
    if ((dirs.length > 1 && FANS_OUT.test(body)) || (rootConfig && (rootConfig.solution || !rootConfig.configs.length))) {
      if (own.length) notes.add(`${check}: nothing set up for ${own.map(label).join(', ')}`);
      return undefined;
    }
    add(check, '.', command);
    return coverDirs((dir) => rest.includes(dir));
  };

  // ── Tests ──

  const configsOf = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((name) => RUNNER_CONFIG.test(name)) : []);

  // Where a package's tests run and by what: its own script, runner config or workspace-runner target, else the
  // root's. test: the check from stack.md or detection, null when the root has none.
  const hostOf = (dir, test) => {
    const command = test?.command ?? '';
    const name = scriptName(command) ?? 'test';
    const script = scripts(dir)[name];
    if (dir === '.' && command && !scriptName(command) && !FANS_OUT.test(command)) return { dir, body: command, whole: command };
    if (script && !PLACEHOLDER.test(script)) {
      const body = bodyOf(dir, script);
      if (dir !== '.' || dirs.length === 1 || !FANS_OUT.test(body)) return { dir, body, whole: `${pm} run ${name}` };
    }
    const runner = RUNNER_CONFIG.exec(configsOf(dir)[0] ?? '')?.[1] ?? (manifestOf(dir).jest ? 'jest' : null);
    if (runner) {
      const body = runner === 'vitest' ? 'vitest run' : 'jest';
      return { dir, body, whole: body };
    }
    if (dir === '.') return null;
    const targets = readJson(join(root, dir, 'project.json'))?.targets;
    if (test?.target && targets?.[test.target]) return { dir, body: '', whole: `${command} -p ${projectName(dir)}`, cwd: '.' };
    return hostOf('.', test);
  };

  // A file the runner's config names (setupFiles, a resolver, a global mock).
  const namedByConfig = (dir, path) => {
    const stem = basename(path).replace(/\.\w+$/, '').replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
    const texts = configsOf(dir).map((name) => readFileSync(join(root, dir, name), 'utf8'));
    return new RegExp(`[/'"]${stem}(?:\\.\\w+)?['"]`).test([...texts, JSON.stringify(manifestOf(dir).jest ?? null)].join('\n'));
  };

  const sharedReason = (path, dir) => {
    if (SHARED.test(path)) return `${path} is shared by the tests`;
    if (sharedManifests.has(path)) return `${path} changed what the tests load`;
    if (LOCKFILE.test(path) && !sharedManifests.size) return `${path} changed the installed packages`;
    // A JSON too: a tsconfig whose paths the runner maps, a fixture or a preset.
    return (CODE_FILE.test(path) || (/\.json5?$/.test(path) && !isManifest(path))) && !TEST_FILE.test(path) && namedByConfig(dir, path) ? `the runner config of ${label(dir)} names ${path}` : null;
  };

  const testCheck = (test) => {
    const hosts = new Map();
    const hostFor = (dir) => {
      const host = hostOf(dir, test);
      if (host && !hosts.has(host.dir)) hosts.set(host.dir, { ...host, files: new Set(), why: null });
      return host && hosts.get(host.dir);
    };
    const without = new Set();
    for (const { path, deleted } of js) {
      const dir = layout.projectOf(path);
      const own = hostFor(dir);
      if (own) cover([{ path }]);
      else without.add(label(dir));
      const shared = sharedReason(path, dir);
      if (shared) {
        // A shared file of the root reaches every package's tests.
        for (const at of dir === '.' ? dirs : [dir]) {
          const host = hostFor(at);
          if (host) host.why ??= shared;
        }
      } else if (own && !deleted && !isManifest(path) && !LOCKFILE.test(path) && !ROOT_CONFIG.test(path)) {
        own.files.add(path);
      }
      // A runner sees only its own package, so it is told the tests there that reach a file of another package,
      // and the importers of a deleted file.
      for (const next of reached.get(path)) {
        if (!deleted && !TEST_FILE.test(next)) continue;
        const host = hostFor(layout.projectOf(next));
        if (host && (deleted || host.dir !== own?.dir)) host.files.add(next);
      }
    }
    if (!importers) {
      const others = order(affected).filter((dir) => !changedDirs.has(dir) && dir !== '.');
      const why = 'finding them needs TypeScript in the project';
      if (others.length) notes.add(`tests of the packages that depend on the change (${others.join(', ')}): ${why}`);
      if (js.some((file) => file.deleted)) notes.add(`tests of what imported a deleted file: ${why}`);
    }
    if (without.size) notes.add(`tests: none found for ${[...without].join(', ')}`);
    for (const host of hosts.values()) {
      const list = [...host.files].sort();
      const cwd = host.cwd ?? host.dir;
      if (host.why) add('test', cwd, host.whole, { why: `whole suite: ${host.why}` });
      else if (list.length) {
        const own = test?.related;
        const paths = list.map((path) => quote(own ? path : from(host.dir, path))).join(' ');
        // Yarn's Plug'n'Play has no node_modules/.bin to run a script's body with.
        const related = own ? own.replace('<files>', () => paths) : existsSync(join(root, '.pnp.cjs')) ? null : relatedForm(host.body, paths);
        const shown = list.length > SHOWN_FILES && related?.replace(paths, () => `<${list.length} files>`);
        if (related) add('test', own ? '.' : cwd, related, { as: host.whole, shown });
        else add('test', cwd, host.whole, { why: 'whole suite: no related-tests form for this command' });
      }
    }
  };

  // ── Every check in its order, the tests taken out of a combined command ──

  const kinds = new Set();
  for (const item of checks) {
    const { check, command, scoped, related } = item;
    if (item.slow) {
      notes.add(`${check}: ${command} (a slow suite, left to CI or the pre-push hook)`);
      continue;
    }
    const language = languageOfCommand(command);
    if (language !== 'js') {
      const mine = live.filter((file) => !language || languageOf(file.path) === language);
      if (mine.length) add(check, '.', command);
      cover(mine);
      continue;
    }
    const targets = /(?:\bnx run-many\b.*?\s(?:-t|--targets?)[ =]|\bturbo run )([\w:.][\w:.,-]*(?: [\w:.][\w:.,-]*)*)/.exec(command)?.[1];
    const all = targets?.split(/[ ,]+/).filter(Boolean) ?? [];
    for (const name of targets ? all : [check]) kinds.add(/type|tsc/i.test(name) ? 'typecheck' : /test/i.test(name) ? 'test' : name);
    if (!js.length) continue;
    if (targets) {
      const tests = all.filter((target) => /(?:^|[:_-])tests?(?:$|[:_-])/.test(target));
      const rest = all.filter((target) => !tests.includes(target));
      const only = (text, list) => text?.replace(targets, () => list.join(targets.includes(',') ? ',' : ' '));
      if (rest.length) staticCheck({ check: rest.join(' + '), command: only(command, rest), scoped: only(scoped, rest) });
      if (tests.length) testCheck({ command: only(command, tests), related, target: tests[0] });
    } else if ((/\btests?\b/i.test(check) && !check.includes('+')) || relatedForm(bodyOf('.', command), '')) {
      testCheck(item);
    } else {
      staticCheck(item);
    }
  }
  // Detection reads the root's scripts only: a kind of check only the packages have is taken from them.
  if (source !== STACK && js.length) {
    for (const [kind, pattern] of [
      ['typecheck', /^(?:typecheck|type-check|check-types|types|tsc)$/],
      ['lint', /^lint$/],
    ]) {
      if (kinds.has(kind)) continue;
      for (const dir of order(kind === 'lint' && !everywhere ? changedDirs : affected)) {
        const name = Object.keys(scripts(dir)).find((item) => pattern.test(item));
        if (!name) continue;
        add(kind, dir, `${pm} run ${name}`);
        coverDirs((at) => at === dir);
      }
    }
    if (!kinds.has('test')) testCheck(null);
  }
  return { runs, notes: [...notes], uncovered: files.map((file) => file.path).filter((path) => !covered.has(path)) };
};

// ── The run ─────────────────────────────────────────────────────────────────────────────────────────────────

const FAILURE = /error|✖|✗|×|\bFAIL|●|^not ok|panicked/i;
const FAILURE_LINES = 60;

// A failed run's lines worth reading: each match with the 5 after it (blank ones aside), the last 15 when none matches.
export const failureLines = (log) => {
  const lines = log.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n').map((line) => line.trimEnd()).filter(Boolean);
  const shown = [];
  let until = -1;
  lines.forEach((line, at) => {
    if (FAILURE.test(line)) until = at + 5;
    if (at <= until) shown.push(line);
  });
  if (!shown.length) return lines.slice(-15);
  return shown.length > FAILURE_LINES ? [...shown.slice(0, FAILURE_LINES), `… ${shown.length - FAILURE_LINES} more lines in the log`] : shown;
};

// What a shell or a package manager says of a program that is not there: sh, dash, zsh, yarn, pnpm, cmd (which has
// no exit code of its own for it).
const NOT_RECOGNIZED = /^'([^'\n]+)' is not recognized as an internal or external command/m;
const NO_PROGRAM = [
  /(?:^|[\s:])([\w@./-]+): (?:command )?not found$/m,
  /command not found: ([\w@./-]+)$/m,
  /Command "([\w@./-]+)" not found/m,
  NOT_RECOGNIZED,
];
// The same under an exit code of its own, and a tool that starts but has no config or package to work with.
const NOT_STARTED = [
  [/^(?:\S*\/)?python[\d.]*: No module named (\S+)$/m, (name) => `${name} is not installed`],
  [/This is not the (tsc) command you are looking for/, (name) => `${name} is not installed`],
  [/could not determine executable to run/, () => 'npx found no program of that name'],
  [/^ESLint couldn't find (?:an? |the )?(?:eslint\.config|config|plugin)/m, () => 'eslint has no config it can load'],
  [/^tsc: The TypeScript Compiler - Version/m, () => 'tsc has no tsconfig.json'],
  [/^error TS505[78]: (.+)$/m, (text) => text],
  [/Cannot find (?:package|module) '([^'\n]+)' imported from \S*\.config\.[cm]?[jt]s/, (name) => `its config needs ${name}, which is not installed`],
];
const RUNNERS = /^(?:npx|npm|pnpm|yarn|bunx?|turbo|nx|lerna)$/;

// Why a check that ended with this exit code never started, null when it ran and failed. A command over many
// packages counts only when its runner is missing: another package may have failed for real.
export const notStarted = (root, { cwd = '.', fansOut }, exit, log) => {
  const text = log.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replaceAll('\r', '');
  const noProgram = exit === 126 || exit === 127 || /\bcode 127\b|spawn ENOENT/.test(text);
  const program = (noProgram ? NO_PROGRAM : [NOT_RECOGNIZED]).map((pattern) => pattern.exec(text)?.[1]).find(Boolean);
  if (fansOut) return RUNNERS.test(program ?? '') ? `${program} is not installed` : null;
  if (program) {
    const bare = existsSync(join(root, 'package.json')) && ![root, join(root, cwd)].some((dir) => existsSync(join(dir, 'node_modules')));
    return `${program} is not installed${bare ? ' (the project has no node_modules)' : ''}`;
  }
  for (const [pattern, say] of NOT_STARTED) {
    const match = pattern.exec(text);
    if (match) return say(match[1]);
  }
  return exit === 126 || exit === 127 ? 'the command could not start' : null;
};

// Runs one command as a package script would (node_modules/.bin on the PATH), its output to the log. → exit code
export const runCommand = (root, { command, cwd }, logFile) =>
  new Promise((resolve) => {
    const dir = join(root, cwd);
    const bins = [...new Set([join(dir, 'node_modules/.bin'), join(root, 'node_modules/.bin')])];
    const out = openSync(logFile, 'w');
    const child = spawn(command, {
      cwd: dir,
      shell: true,
      stdio: ['ignore', out, out],
      env: { ...process.env, CI: process.env.CI ?? '1', FORCE_COLOR: '0', PATH: [...bins, process.env.PATH].join(delimiter) },
    });
    closeSync(out);
    child.once('error', () => resolve(127));
    child.once('exit', (code) => resolve(code ?? 1));
  });

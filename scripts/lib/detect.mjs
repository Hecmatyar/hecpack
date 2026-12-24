// Reads a project without changing it: workspaces, technologies with their versions and evidence, the
// validation commands and what CI and the git hooks check, the e2e suite, localization, the design source,
// releases and environments (names, never values), pins, the project's own guards, the folders for the project
// map, the Claude setup the project already has, the rule documents it keeps for its agents (docs.mjs) and its
// layout for move (layout.mjs). Every fact names the file it came from (`source`).

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, posix, relative } from 'node:path';
import { calls, commands as splitLine, runKind } from '../hooks/guard.mjs';
import { SHARED_UI } from './arch/rules.mjs';
import { OTHER_TEST } from './code/other.mjs';
import { readTree } from './code/tree.mjs';
import { findDocs } from './docs.mjs';
import { parseJsonc, readLayout } from './layout.mjs';

export const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'build', 'out', 'out-tsc', 'tmp', 'coverage', '.git', '.next', '.expo',
  '.turbo', '.nx', 'Pods', 'vendor', 'target', '__pycache__', '.venv', 'venv',
]);

export const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

const isDir = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const listDirs = (dir) =>
  isDir(dir)
    ? readdirSync(dir)
        .filter((name) => !name.startsWith('.') && !SKIP_DIRS.has(name) && isDir(join(dir, name)))
        .sort()
    : [];

const globToRegExp = (glob) =>
  new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

// A path relative to `dir`; `*` matches within one segment ("ios/*.xcodeproj").
export const matchPath = (dir, pattern) => {
  const segments = pattern.split('/');
  let current = [dir];
  for (const segment of segments) {
    const next = [];
    for (const base of current) {
      if (!segment.includes('*')) {
        if (existsSync(join(base, segment))) next.push(join(base, segment));
        continue;
      }
      if (!isDir(base)) continue;
      const re = globToRegExp(segment);
      for (const name of readdirSync(base)) if (re.test(name)) next.push(join(base, name));
    }
    current = next;
  }
  return current;
};

// A text file of the project; '' when it is missing or too large to be hand-written.
const MAX_TEXT = 512 * 1024;
const readText = (root, path) => {
  try {
    const file = join(root, path);
    return statSync(file).size > MAX_TEXT ? '' : readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

const readJsonText = (root, path) => {
  try {
    return parseJsonc(readText(root, path));
  } catch {
    return undefined;
  }
};

const uniqueBy = (items, key) => [...new Map(items.toReversed().map((item) => [key(item), item])).values()].reverse();
const filesIn = (dir) => (isDir(dir) ? readdirSync(dir).sort() : []);
const inDir = (dir, path) => (dir ? posix.join(dir, path) : path);

// ── YAML ────────────────────────────────────────────────────────────────────────────────────────────────────

const YAML_KEY = /^("[^"]*"|'[^']*'|[^\s'"[{#&*!|>-][^#]*?|-[^\s#][^#]*?)\s*:(?:\s+(.*))?$/;

const yamlScalar = (raw) => {
  const text = raw.trim().replace(/^&\S+\s*/, '');
  const quoted = /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(text);
  if (quoted) return quoted[2];
  if (/^\[.*\]\s*(?:#.*)?$/.test(text)) {
    return text.slice(1, text.lastIndexOf(']')).split(',').map((item) => item.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);
  }
  return text.replace(/(?:^|\s)#.*$/, '');
};

// The part of YAML that CI files, hook configs and flow headers use: maps, lists, block scalars, inline lists;
// every scalar stays a string. Anchors, merges and inline maps are not resolved. Broken input gives {}.
export const parseYaml = (text) => {
  const rows = text.replaceAll('\r', '').split('\n');
  let at = 0;
  const indentOf = (row) => row.length - row.trimStart().length;
  // The next row with content, or undefined at the end.
  const peek = () => {
    while (at < rows.length && /^\s*(?:#.*|---.*|\.\.\.)?$/.test(rows[at])) at += 1;
    return at < rows.length ? { indent: indentOf(rows[at]), text: rows[at].trim() } : undefined;
  };
  const blockScalar = (indent, folded) => {
    const lines = [];
    while (at < rows.length && (!rows[at].trim() || indentOf(rows[at]) > indent)) lines.push(rows[at++]);
    const own = Math.min(...lines.filter((line) => line.trim()).map(indentOf));
    return lines.map((line) => line.slice(own)).join(folded ? ' ' : '\n').trim();
  };
  const value = (rest, indent) => {
    const plain = (rest ?? '').replace(/^#.*/, '').replace(/^&\S+\s*$/, '');
    const inline = (start) => {
      let full = start;
      while (at < rows.length && full.split('[').length > full.split(']').length) full += ` ${rows[at++].trim()}`;
      return yamlScalar(full);
    };
    if (plain.startsWith('[')) return inline(plain);
    if (!plain) {
      const next = peek();
      if (next && next.indent > indent && next.text.startsWith('[')) {
        at += 1;
        return inline(next.text);
      }
      if (next && (next.indent > indent || (next.indent === indent && /^-(?:\s|$)/.test(next.text)))) return block(next.indent);
      return null;
    }
    if (/^[|>][-+\d]*\s*(?:#.*)?$/.test(plain)) return blockScalar(indent, plain[0] === '>');
    // A plain scalar may go on over deeper rows.
    let full = plain;
    while (at < rows.length && rows[at].trim() && indentOf(rows[at]) > indent) full += ` ${rows[at++].trim()}`;
    return yamlScalar(full);
  };
  const block = (indent) => {
    const list = /^-(?:\s|$)/.test(peek().text);
    const out = list ? [] : {};
    for (let row = peek(); row && row.indent === indent && /^-(?:\s|$)/.test(row.text) === list; row = peek()) {
      if (list) {
        const rest = row.text.slice(1).trimStart();
        if (YAML_KEY.test(rest)) {
          const deeper = indent + row.text.length - rest.length;
          rows[at] = ' '.repeat(deeper) + rest;
          out.push(block(deeper));
        } else {
          at += 1;
          out.push(value(rest, indent));
        }
        continue;
      }
      const match = YAML_KEY.exec(row.text);
      at += 1;
      if (match) out[match[1].replace(/^(["'])(.*)\1$/, '$2')] = value(match[2], indent);
    }
    return out;
  };
  try {
    const first = peek();
    return first ? block(first.indent) : {};
  } catch {
    return {};
  }
};

// The value of a key in one table of a TOML text ('' is the top), as written, or undefined.
const tomlValue = (text, table, key) => {
  const rows = text.split('\n');
  const start = table ? rows.findIndex((row) => row.replace(/#.*/, '').trim() === `[${table}]`) + 1 : 0;
  if (table && !start) return undefined;
  for (const row of rows.slice(start)) {
    if (/^\s*\[/.test(row)) return undefined;
    const match = /^\s*["']?([\w-]+)["']?\s*=\s*(.+)$/.exec(row);
    if (match?.[1] === key) return match[2].replace(/^(["'])(.*?)\1.*$/, '$2').trim();
  }
  return undefined;
};

const isMap = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const asList = (value) => (Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]);

export const packageManager = (root) => {
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(root, 'bun.lockb')) || existsSync(join(root, 'bun.lock'))) return 'bun';
  if (existsSync(join(root, 'package-lock.json'))) return 'npm';
  return existsSync(join(root, 'package.json')) ? 'npm' : undefined;
};

// How the package manager runs an installed program: npx, unless a lockfile names another manager.
const execForm = (root) => ({ pnpm: 'pnpm exec', yarn: 'yarn', bun: 'bunx' })[packageManager(root)] ?? 'npx';

const workspacePatterns = (root, pkg) => {
  const patterns = [];
  const fromPkg = Array.isArray(pkg?.workspaces) ? pkg.workspaces : pkg?.workspaces?.packages;
  if (fromPkg) patterns.push(...fromPkg);
  const pnpm = join(root, 'pnpm-workspace.yaml');
  if (existsSync(pnpm)) {
    patterns.push(...asList(parseYaml(readFileSync(pnpm, 'utf8')).packages).map(String));
  }
  // Nx and Turborepo without declared workspaces keep projects in these folders by convention.
  if (!patterns.length && (existsSync(join(root, 'nx.json')) || existsSync(join(root, 'turbo.json')))) {
    patterns.push('apps/*', 'libs/*', 'packages/*');
  }
  return patterns.filter((pattern) => !pattern.startsWith('!'));
};

const isProject = (dir) =>
  ['package.json', 'project.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'Package.swift'].some(
    (file) => existsSync(join(dir, file)),
  );

export const findWorkspaces = (root, pkg) => {
  const dirs = new Set();
  for (const pattern of workspacePatterns(root, pkg)) {
    const clean = pattern.replace(/\/\*\*$/, '/*').replace(/\/$/, '');
    for (const dir of matchPath(root, clean)) {
      if (isDir(dir) && !SKIP_DIRS.has(basename(dir)) && isProject(dir)) dirs.add(relative(root, dir));
    }
  }
  return [...dirs].sort();
};

export const depsOf = (pkg) => ({
  ...pkg?.peerDependencies,
  ...pkg?.optionalDependencies,
  ...pkg?.devDependencies,
  ...pkg?.dependencies,
});

// The first version of a range (`^18 || ^19` → 18); undefined for a tag, a path or a protocol (workspace:, file:).
const cleanVersion = (range) => /^[\s~^>=<v]*(\d[\w.+-]*)/.exec(String(range ?? '').replace(/^npm:.+@/, ''))?.[1];

// A `catalog:` range of pnpm-workspace.yaml resolved to the range it stands for.
const catalogRange = (pnpm, dep, range) => {
  const name = /^catalog:(.*)$/.exec(range)?.[1];
  if (name === undefined) return range;
  return !name || name === 'default' ? pnpm.catalog?.[dep] ?? pnpm.catalogs?.default?.[dep] : pnpm.catalogs?.[name]?.[dep];
};

// The version actually installed wins over the range in package.json.
const installedVersion = (root, dirs, dep) => {
  for (const dir of dirs) {
    const pkg = readJson(join(root, dir, 'node_modules', dep, 'package.json'));
    if (pkg?.version) return pkg.version;
  }
  return undefined;
};

const PYTHON_MANIFESTS = ['pyproject.toml', 'requirements.txt', 'setup.py'];

// The folders that hold a manifest: the root when it does, else the folders one or two levels down.
const manifestDirs = (root, names) => {
  if (names.some((name) => existsSync(join(root, name)))) return [''];
  const hits = names.flatMap((name) => [`*/${name}`, `*/*/${name}`]).flatMap((pattern) => matchPath(root, pattern));
  return [...new Set(hits.map((file) => relative(root, dirname(file))))].filter((dir) => !dir.split('/').some((part) => SKIP_DIRS.has(part))).sort();
};

// What the manifests of a language name: [{ name, version, source }], Python names in lower case with dashes.
const pythonDeps = (root) =>
  manifestDirs(root, PYTHON_MANIFESTS).flatMap((dir) =>
    filesIn(join(root, dir)).filter((name) => /^(?:pyproject\.toml|requirements[\w.-]*\.txt|setup\.(?:cfg|py)|Pipfile)$/.test(name)).flatMap((file) => {
      const quoted = file !== 'setup.cfg' && !file.endsWith('.txt');
      const text = readText(root, inDir(dir, file)).replace(/(^|\s)#.*$/gm, '$1');
      const row = quoted ? /(?:["']([A-Za-z][\w.-]*)(?:\[[^\]]*\])?\s*(?:[=~<>!]=?\s*([\d.]+)[^"']*)?["'](?!\s*[=:])|^([A-Za-z][\w.-]*)\s*=\s*(?:\{[^}\n]*version\s*=\s*)?["'][~^=<>]*\s*(\d[\d.]*|\*))/gm : /^\s*([A-Za-z][\w.-]*)(?:\[[^\]]*\])?\s*(?:[=~<>!]=?\s*([\d.]+).*)?$/gm;
      return [...text.matchAll(row)].map((match) => ({ name: (match[1] ?? match[3]).toLowerCase().replace(/[._]/g, '-'), version: cleanVersion(match[2] ?? match[4]), source: inDir(dir, file) }));
    }),
  );
const goDeps = (root) =>
  manifestDirs(root, ['go.mod']).flatMap((dir) =>
    [...readText(root, inDir(dir, 'go.mod')).matchAll(/^\s*(?:require\s+)?([\w-]+\.[\w./~-]+)\s+v(\d\S*)(?!.*\/\/ indirect)/gm)].map((match) => ({ name: match[1], version: match[2], source: inDir(dir, 'go.mod') })),
  );
const LANGUAGE_DEPS = { python: pythonDeps, go: goDeps };
const NAMES_DEP = { python: (name, dep) => name === dep, go: (name, dep) => name === dep || name.startsWith(`${dep}/`) };

// The language version a manifest asks for.
const LANGUAGE_VERSIONS = {
  python: (root) => manifestDirs(root, PYTHON_MANIFESTS).map((dir) => readText(root, inDir(dir, 'pyproject.toml'))).map((text) => tomlValue(text, 'project', 'requires-python') ?? tomlValue(text, 'tool.poetry.dependencies', 'python')).find(Boolean),
  go: (root) => manifestDirs(root, ['go.mod']).map((dir) => /^go\s+(\S+)/m.exec(readText(root, inDir(dir, 'go.mod')))?.[1]).find(Boolean),
  rust: (root) => manifestDirs(root, ['Cargo.toml']).map((dir) => tomlValue(readText(root, inDir(dir, 'Cargo.toml')), 'package', 'rust-version')).find(Boolean),
};

export const detectTechs = (root, workspaces, catalog) => {
  const dirs = ['', ...workspaces];
  const pnpm = parseYaml(readText(root, 'pnpm-workspace.yaml'));
  const deps = Object.fromEntries(Object.entries(LANGUAGE_DEPS).map(([language, read]) => [language, read(root)]));
  const packages = dirs
    .map((dir) => ({ dir, pkg: readJson(join(root, dir, 'package.json')) }))
    .filter(({ pkg }) => pkg);
  const found = [];
  for (const tech of catalog.technologies) {
    const evidence = [];
    let version;
    for (const dep of tech.detect.deps ?? []) {
      for (const { dir, pkg } of packages) {
        const range = depsOf(pkg)[dep];
        if (range === undefined) continue;
        evidence.push(`${dep} in ${join(dir, 'package.json')}`);
        version ??= installedVersion(root, ['', dir], dep) ?? cleanVersion(catalogRange(pnpm, dep, String(range)));
      }
    }
    for (const file of tech.detect.files ?? []) {
      for (const dir of dirs) {
        for (const hit of matchPath(join(root, dir), file)) evidence.push(relative(root, hit));
      }
    }
    for (const [language, rows] of Object.entries(deps)) {
      for (const row of rows.filter(({ name }) => tech.detect[language]?.some((dep) => NAMES_DEP[language](name, dep)))) {
        evidence.push(`${row.name} in ${row.source}`);
        version ??= row.version;
      }
    }
    if (tech.detect.appJsonKey) {
      for (const dir of dirs) {
        if (readJson(join(root, dir, 'app.json'))?.[tech.detect.appJsonKey]) {
          evidence.push(`"${tech.detect.appJsonKey}" in ${join(dir, 'app.json')}`);
        }
      }
    }
    if (evidence.length) {
      version ??= cleanVersion(LANGUAGE_VERSIONS[tech.id]?.(root));
      found.push({ ...tech, version, evidence: [...new Set(evidence)].slice(0, 4) });
    }
  }
  // A package.json alone says JavaScript; drop it when TypeScript is there.
  return found.some((tech) => tech.id === 'typescript') ? found.filter((tech) => tech.id !== 'javascript') : found;
};

// Nx infers targets from its plugins; these are the ones that give the checks we run.
const NX_PLUGIN_TARGETS = {
  '@nx/js/typescript': 'typecheck',
  '@nx/eslint/plugin': 'lint',
  '@nx/jest/plugin': 'test',
  '@nx/vite/plugin': 'test',
  '@nx/vitest': 'test',
  '@nx/playwright/plugin': 'e2e',
};

const CHECK_SCRIPTS = [
  ['typecheck', /^(typecheck|type-check|tsc|check-types|types)$/],
  ['lint', /^lint$/],
  // The unit suite under a name of its own, when no script is just `test`.
  ['test', /^test$/, /^(?:test[:_-]?units?|units?(?:[:_-]?tests?)?)$/],
];

const PYTHON_RUNNERS = [['uv.lock', 'uv run '], ['poetry.lock', 'poetry run '], ['pdm.lock', 'pdm run '], ['Pipfile.lock', 'pipenv run ']];

// The checks of the languages that need no package script, run from the root.
const languageChecks = (root, ids) => {
  const out = [];
  for (const dir of ids.has('python') ? manifestDirs(root, PYTHON_MANIFESTS) : []) {
    const files = filesIn(join(root, dir));
    const manifests = files.filter((name) => /^(?:pyproject\.toml|requirements[\w.-]*\.txt|setup\.(?:cfg|py)|tox\.ini|Pipfile)$/.test(name));
    const [, prefix] = PYTHON_RUNNERS.find(([lock]) => files.includes(lock)) ?? [null, ''];
    // A tool counts by its own config file, else by a manifest that names it.
    const from = (word, own) => files.find((name) => own.test(name)) ?? manifests.find((name) => new RegExp(`\\b${word}\\b`).test(readText(root, inDir(dir, name))));
    const add = (check, tool, args, source) => source && out.push({ check, command: `${prefix}${tool}${args}`, source: inDir(dir, source) });
    add('lint', 'ruff', ` check ${dir || '.'}`, from('ruff', /^\.?ruff\.toml$/));
    // A config that names its files is run as it is.
    const named = !dir && (['files', 'packages', 'modules'].some((key) => tomlValue(readText(root, 'pyproject.toml'), 'tool.mypy', key)) || ['mypy.ini', '.mypy.ini', 'setup.cfg'].some((name) => tomlValue(readText(root, name), 'mypy', 'files')));
    add('typecheck', 'mypy', named ? '' : ` ${dir || '.'}`, from('mypy', /^\.?mypy\.ini$/));
    const pytest = from('pytest', /^(?:pytest\.ini|conftest\.py)$/);
    add('test', 'pytest', dir && ` ${dir}`, pytest);
    if (!pytest && files.includes('manage.py')) add('test', 'python', ` ${inDir(dir, 'manage.py')} test`, 'manage.py');
  }
  for (const dir of ids.has('go') ? manifestDirs(root, ['go.mod']) : []) {
    const go = dir ? `go -C ${dir}` : 'go';
    out.push({ check: 'vet', command: `${go} vet ./...`, source: inDir(dir, 'go.mod') }, { check: 'test', command: `${go} test ./...`, source: inDir(dir, 'go.mod') });
    const linter = !dir && filesIn(root).find((name) => /^\.golangci\.(?:ya?ml|toml|json)$/.test(name));
    if (linter) out.push({ check: 'lint', command: 'golangci-lint run', source: linter });
  }
  for (const dir of ids.has('rust') ? manifestDirs(root, ['Cargo.toml']) : []) {
    const at = dir ? ` --manifest-path ${dir}/Cargo.toml` : '';
    for (const [check, sub] of [['typecheck', 'check'], ['lint', 'clippy'], ['test', 'test']]) out.push({ check, command: `cargo ${sub}${at}`, source: inDir(dir, 'Cargo.toml') });
  }
  return out;
};

const run = (pm, script) => (pm === 'npm' ? `npm run ${script}` : `${pm} ${script}`);

export const detectValidation = (root, pkg, techs) => {
  const ids = new Set(techs.map((tech) => tech.id));
  const pm = packageManager(root) ?? 'npm';
  const commands = [];
  const scripts = pkg?.scripts ?? {};
  const exec = execForm(root);
  if (ids.has('nx')) {
    const nx = readJson(join(root, 'nx.json')) ?? {};
    const targets = new Set();
    for (const plugin of nx.plugins ?? []) {
      const name = typeof plugin === 'string' ? plugin : plugin.plugin;
      const options = typeof plugin === 'string' ? {} : plugin.options ?? {};
      const target = NX_PLUGIN_TARGETS[name];
      if (!target || target === 'e2e') continue;
      targets.add(options[`${target}TargetName`] ?? options.targetName ?? target);
    }
    for (const target of Object.keys(nx.targetDefaults ?? {})) {
      if (['typecheck', 'lint', 'test'].includes(target)) targets.add(target);
    }
    if (targets.size) {
      commands.push({
        check: [...targets].join(' + '),
        command: `${exec} nx run-many -t ${[...targets].join(' ')}`,
        scoped: `${exec} nx run-many -t ${[...targets].join(' ')} -p <project>`,
        source: 'nx.json plugins',
      });
    }
  } else if (ids.has('turborepo')) {
    const turbo = readJson(join(root, 'turbo.json')) ?? {};
    const tasks = Object.keys(turbo.tasks ?? turbo.pipeline ?? {}).filter((task) =>
      ['typecheck', 'check-types', 'lint', 'test'].includes(task),
    );
    if (tasks.length) {
      commands.push({ check: tasks.join(' + '), command: `${exec} turbo run ${tasks.join(' ')}`, source: 'turbo.json' });
    }
  }
  if (!commands.length) {
    for (const [check, ...forms] of CHECK_SCRIPTS) {
      const script = forms.map((re) => Object.keys(scripts).find((name) => re.test(name))).find(Boolean);
      if (script) commands.push({ check, command: run(pm, script), source: `package.json scripts.${script}` });
    }
    if (ids.has('typescript') && !commands.some((item) => item.check === 'typecheck')) {
      commands.unshift({ check: 'typecheck', command: `${exec} ${depsOf(pkg)['vue-tsc'] ? 'vue-tsc' : 'tsc'} --noEmit`, source: 'tsconfig.json (no script)' });
    }
  }
  commands.push(...languageChecks(root, ids));
  return commands;
};

// ── CI and git hooks ────────────────────────────────────────────────────────────────────────────────────────

// A command as it may be shown: the values of secret-looking assignments, flags and URLs are cut.
const mask = (text) =>
  text
    .replace(/\b(\w*(?:TOKEN|KEY|SECRET|PASSW(?:OR)?D|CREDENTIALS?)\w*=)(?:"[^"]*"|'[^']*'|[^\s"']+)/gi, '$1…')
    .replace(/(--?(?:token|password|api-?key|secret|auth)[= ])(?:"[^"]*"|'[^']*'|[^\s"']+)/gi, '$1…')
    .replace(/(:\/\/)[^\s/@]+@/g, '$1…@');

// The single commands of a shell text with the folder each runs in ('' is the root).
const shellCommands = (text, dir = '') => {
  let at = dir;
  return String(text ?? '')
    .replace(/\\\n\s*/g, ' ')
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .flatMap((line) => splitLine(line))
    .flatMap((command) => {
      const cd = /^cd\s+(["']?)([^\s"']+)\1$/.exec(command);
      if (cd) at = posix.normalize(posix.join(at || '.', cd[2])).replace(/^\.$/, '');
      return cd ? [] : [{ command: mask(command), dir: at }];
    });
};

const scriptsIn = (root) => (cwd) => readJson(join(cwd, 'package.json'))?.scripts ?? readJson(join(root, 'package.json'))?.scripts ?? {};

// What a command checks or does, by the tool it calls and by the name of a script or target.
const TOOL_KINDS = [
  ['typecheck', /^(?:tsc|vue-tsc|svelte-check|mypy|pyright|go (?:-C \S+ )?vet|cargo check|next typegen)\b/],
  ['lint', /^(?:eslint|oxlint|biome (?:check|lint|ci)|stylelint|ruff(?! format)|flake8|pylint|golangci-lint|cargo clippy|rubocop|swiftlint|ktlint|next lint|ng lint)\b/],
  ['format', /^(?:prettier|ruff format|black|gofmt|cargo fmt|biome (?:check|format|ci)|dprint)\b/],
  ['test', /^(?:jest|vitest|mocha|ava|pytest|tox|python3? (?:-m (?:pytest|unittest)|(?:\S*\/)?manage\.py test)|go (?:-C \S+ )?test|cargo (?:test|nextest)|node .*--test\b|bun test|react-scripts test|ng test|rspec|phpunit|dotnet test)(?=\s|$)/],
  ['build', /^(?:vite build|next build|webpack|rollup|tsup|esbuild|go build|cargo build|ng build)\b/],
];
const NAME_KINDS = [
  ['e2e', /(?:^|[:_.-])e2e(?:[:_.-]|$)/i],
  ['typecheck', /^(?:typecheck|type-check|check-types|check:types|types|tsc)(?:[:_.-]|$)/],
  ['lint', /^lint(?:[:_.-]|$)/],
  ['format', /^(?:format|fmt|prettier)(?:[:_.-]|$)/],
  ['test', /^tests?(?:[:_.-]|$)/],
  ['build', /^build(?:[:_.-]|$)/],
];
const CHECK_KINDS = new Set(['typecheck', 'lint', 'format', 'test', 'e2e']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const TASK_RUNNERS = new Set(['nx', 'turbo', 'make', 'just', 'task', 'lerna', 'moon']);
const WRAPPED = new Set([...PACKAGE_MANAGERS, 'npx', 'nx', 'turbo', 'jest', 'vitest', 'tsc', 'eslint', 'playwright', 'cypress']);

const nameKinds = (name) => {
  const kinds = NAME_KINDS.filter(([, re]) => re.test(name)).map(([kind]) => kind);
  return kinds.includes('e2e') ? ['e2e'] : kinds;
};

// The kinds of one shell line, package scripts followed into their bodies: typecheck, lint, format, test, e2e,
// build, deploy, release (an app build, store or registry release).
export const kindsOf = (root, line, dir = '', depth = 0) => {
  const kinds = new Set();
  const scripts = scriptsIn(root);
  for (const call of calls(line, join(root, dir))) {
    const heavy = runKind(call, scripts);
    if (heavy === 'build') kinds.add('release');
    else if (heavy === 'e2e' || heavy === 'deploy') kinds.add(heavy);
    const text = [call.program, ...call.args].join(' ').replace(/^(?:uv|poetry|pdm|pipenv) run (?:-\S+ )*/, '');
    for (const [kind, re] of TOOL_KINDS) if (re.test(text)) kinds.add(kind);
    const names = call.args.filter((arg) => !arg.startsWith('-')).flatMap((arg) => arg.split(',')).map((arg) => (call.program === 'nx' && arg.includes(':') ? arg.split(':')[1] : arg));
    // A wrapper (a queue, dotenv) in front of the command it runs.
    const tail = call.args.findIndex((arg) => WRAPPED.has(arg));
    if (tail > 0 && !PACKAGE_MANAGERS.has(call.program) && depth < 3) for (const kind of kindsOf(root, call.args.slice(tail).join(' '), relative(root, call.cwd), depth + 1)) kinds.add(kind);
    if (TASK_RUNNERS.has(call.program)) for (const name of names) for (const kind of nameKinds(name)) kinds.add(kind);
    if (!PACKAGE_MANAGERS.has(call.program) || ['install', 'i', 'ci', 'add', 'publish'].includes(names[0])) continue;
    const own = scripts(call.cwd);
    const name = names.find((item) => !['run', 'run-script', 'exec', 'workspace'].includes(item) && (own[item] !== undefined || nameKinds(item).length));
    if (!name) continue;
    const inner = depth < 3 && typeof own[name] === 'string' ? kindsOf(root, own[name], relative(root, call.cwd), depth + 1) : [];
    for (const kind of [...nameKinds(name), ...inner]) kinds.add(kind);
  }
  if (kinds.has('e2e') && !/\b(?:jest|vitest|unit)\b/.test(line)) kinds.delete('test');
  return [...kinds];
};

const environmentOf = (value) => {
  const name = isMap(value) ? value.name : value;
  return typeof name === 'string' && name && !/[$]/.test(name) ? name : undefined;
};

const GITLAB_KEYWORDS = new Set(['default', 'variables', 'stages', 'workflow', 'include', 'image', 'services', 'cache', 'before_script', 'after_script', 'pages:deploy']);

// The jobs of GitHub workflows and .gitlab-ci.yml:
// [{ file, job, environment?, commands: [{ command, dir }], uses: [action without its version] }].
export const readCi = (root) => {
  const jobs = [];
  for (const name of filesIn(join(root, '.github/workflows')).filter((item) => /\.ya?ml$/.test(item))) {
    const path = `.github/workflows/${name}`;
    const doc = parseYaml(readText(root, path));
    for (const [job, body] of Object.entries(isMap(doc.jobs) ? doc.jobs : {})) {
      if (!isMap(body)) continue;
      const steps = asList(body.steps).filter(isMap);
      const base = body.defaults?.run?.['working-directory'] ?? doc.defaults?.run?.['working-directory'] ?? '';
      jobs.push({
        file: path,
        job,
        environment: environmentOf(body.environment),
        commands: steps.flatMap((step) => shellCommands(step.run, String(step['working-directory'] ?? base).replace(/^\.\/?/, ''))),
        uses: [body.uses, ...steps.map((step) => step.uses)].filter((item) => typeof item === 'string').map((item) => item.replace(/@[^@]*$/, '')),
      });
    }
  }
  const doc = parseYaml(readText(root, '.gitlab-ci.yml'));
  for (const [job, body] of Object.entries(isMap(doc) ? doc : {})) {
    if (!isMap(body) || GITLAB_KEYWORDS.has(job) || !body.script) continue;
    const script = [body.before_script, body.script].flatMap(asList).join('\n');
    jobs.push({ file: '.gitlab-ci.yml', job, environment: environmentOf(body.environment), commands: shellCommands(script), uses: [] });
  }
  return jobs;
};

const GIT_HOOKS = ['pre-commit', 'commit-msg', 'pre-push'];

// The commands of the git hooks: husky, simple-git-hooks, lefthook, pre-commit and lint-staged (hook
// 'lint-staged', with the glob each command takes). A lint-staged config in JavaScript is named without commands.
export const readGitHooks = (root, pkg) => {
  const out = [];
  const add = (hook, text, file, more = {}) => {
    for (const item of shellCommands(text)) if (!/^(?:\.|source|export|set|echo|exit|if|then|fi|else|\[)(?:\s|$)/.test(item.command)) out.push({ hook, ...item, file, ...more });
  };
  for (const hook of GIT_HOOKS) {
    add(hook, readText(root, `.husky/${hook}`), `.husky/${hook}`);
    add(hook, pkg?.husky?.hooks?.[hook], 'package.json');
    add(hook, pkg?.['simple-git-hooks']?.[hook], 'package.json');
  }
  for (const file of ['lefthook.yml', '.lefthook.yml', 'lefthook.yaml', '.lefthook.yaml']) {
    const doc = parseYaml(readText(root, file));
    for (const hook of GIT_HOOKS) {
      const jobs = [...Object.values(isMap(doc[hook]?.commands) ? doc[hook].commands : {}), ...asList(doc[hook]?.jobs)].filter(isMap);
      for (const job of jobs) add(hook, job.run, file, job.glob ? { files: asList(job.glob).join(', ') } : {});
    }
  }
  for (const repo of asList(parseYaml(readText(root, '.pre-commit-config.yaml')).repos).filter(isMap)) {
    for (const item of asList(repo.hooks).filter(isMap)) if (item.id) add('pre-commit', `pre-commit run ${item.id}`, '.pre-commit-config.yaml');
  }
  const names = filesIn(root).filter((name) => /^(?:\.lintstagedrc(?:\..+)?|lint-staged\.config\.\w+)$/.test(name));
  const plain = names.find((name) => /^\.lintstagedrc(?:\.json|\.ya?ml)?$/.test(name));
  const staged = pkg?.['lint-staged'] ?? (plain && (readJsonText(root, plain) ?? parseYaml(readText(root, plain))));
  if (isMap(staged)) for (const [files, commands] of Object.entries(staged)) for (const command of asList(commands)) add('lint-staged', command, pkg?.['lint-staged'] ? 'package.json' : plain, { files });
  else if (names.length) out.push({ hook: 'lint-staged', command: null, dir: '', file: names[0] });
  return out;
};

// ── What the project checks ─────────────────────────────────────────────────────────────────────────────────

const SLOW_SUITE = /\b(?:slow|integration|emulators?)\b/i;
const PARTIAL = /--changed|--onlyChanged|--findRelatedTests|\brelated\b|\baffected\b|--since\b|\.\.\.\[|\blint-staged\b/;
const ONE_CALL = ['validate', 'verify', 'check', 'ci'];

// The script that runs the project's checks in one call; one that wraps a single tool is that check, not this.
const findOneCall = (root, pkg) => {
  const pm = packageManager(root) ?? 'npm';
  for (const name of ONE_CALL.flatMap((base) => [base, `${base}:all`])) {
    const body = pkg?.scripts?.[name];
    if (!body) continue;
    const covers = kindsOf(root, body);
    if (covers.some((kind) => ['deploy', 'release'].includes(kind))) continue;
    // A script of the project's own hides what it covers.
    const own = /(?:^|\s)(?:\.\/)?[\w@./-]+\.(?:[cm]?[jt]s|sh|py)(?=\s|$)/.test(body) && !covers.length;
    const several = covers.length > 1 && (splitLine(body).length > 1 || covers.some((kind) => !['lint', 'format'].includes(kind)));
    if (own || several) return { command: run(pm, name), script: name, covers, source: `package.json scripts.${name}` };
  }
  for (const file of ['Makefile', 'makefile', 'justfile']) {
    const text = readText(root, file);
    const name = ONE_CALL.find((item) => new RegExp(`^${item}\\s*:(?!=)`, 'm').test(text));
    if (name) return { command: `${file === 'justfile' ? 'just' : 'make'} ${name}`, script: name, covers: [], source: file };
  }
  return null;
};

// The related-tests form of each package's runner; <files> stands for paths relative to its folder.
const relatedTests = (root, dirs) => {
  const exec = execForm(root);
  return dirs.flatMap((dir) => {
    const own = readJson(join(root, dir, 'package.json'));
    const bodies = Object.entries(own?.scripts ?? {}).filter(([name]) => /^test(?:[:_-]unit)?$/.test(name));
    const config = filesIn(join(root, dir)).find((name) => /^(?:jest|vitest)\.config\.\w+$/.test(name));
    const [name, body] = bodies.find(([, text]) => /(?:^|[\s/])(?:jest|vitest|react-scripts test)(?=\s|$)/.test(text)) ?? [];
    const runner = /(?:^|[\s/])(vitest|jest|react-scripts)(?=\s|$)/.exec(body ?? '')?.[1] ?? config?.split('.')[0];
    if (!runner) return [];
    const form = { vitest: 'vitest related <files> --run', jest: 'jest --findRelatedTests <files>', 'react-scripts': 'react-scripts test --watchAll=false --findRelatedTests <files>' }[runner];
    return [{ dir, runner, command: `${exec} ${form}`, source: body ? `${inDir(dir, 'package.json')} scripts.${name}` : inDir(dir, config) }];
  });
};

// The scripts and task-runner targets of each workspace.
const workspaceChecks = (root, workspaces) =>
  workspaces.flatMap((dir) => {
    const pkg = readJson(join(root, dir, 'package.json'));
    const project = readJson(join(root, dir, 'project.json'));
    const scripts = Object.entries(pkg?.scripts ?? {})
      .map(([name, body]) => ({ name, kinds: [...new Set([...nameKinds(name), ...kindsOf(root, String(body), dir)])] }))
      .filter((item) => item.kinds.some((kind) => CHECK_KINDS.has(kind)));
    const targets = Object.keys({ ...pkg?.nx?.targets, ...project?.targets }).sort();
    if (!scripts.length && !targets.length) return [];
    const source = [scripts.length || pkg?.nx?.targets ? 'package.json' : null, project?.targets ? 'project.json' : null].filter(Boolean).map((name) => inDir(dir, name));
    return [{ dir, name: project?.name ?? pkg?.name ?? basename(dir), scripts, targets, source }];
  });

// What the project really checks, beyond detectValidation's root commands:
// { oneCall: { command, script, covers, source } | null,
//   ci, hooks: [{ command, dir, kinds, file, job? | hook?, files? }] (checks only; a hook's other commands too),
//   workspaces: [{ dir, name, scripts: [{ name, kinds }], targets, source: [file] }],
//   tasks: { names, source } | null (turbo.json or nx.json targetDefaults),
//   related: [{ dir, runner, command with <files>, source }],
//   fullSuites: { ci, prePush: [{ command, dir, kinds, slow, file }] } (whole test runs, slow and e2e suites) }.
export const detectChecks = (root, pkg, workspaces, ci = readCi(root)) => {
  const seen = (item) => `${item.hook ?? ''} ${item.dir} ${item.command} ${item.files ?? ''}`;
  const ciChecks = uniqueBy(
    ci.flatMap(({ file, job, commands }) => commands.map((item) => ({ ...item, kinds: kindsOf(root, item.command, item.dir), file, job }))),
    seen,
  ).filter((item) => item.kinds.some((kind) => CHECK_KINDS.has(kind)));
  const hooks = uniqueBy(readGitHooks(root, pkg), seen).map((item) => ({ ...item, kinds: item.command ? kindsOf(root, item.command, item.dir) : [] }));
  const suites = (items) =>
    items.flatMap(({ command, dir, kinds, file }) => {
      const name = calls(command ?? '', join(root, dir))[0]?.args.find((arg) => scriptsIn(root)(join(root, dir))[arg]);
      const body = name ? scriptsIn(root)(join(root, dir))[name] : '';
      const slow = kinds.includes('e2e') || SLOW_SUITE.test(`${command} ${body}`);
      return (kinds.includes('test') || slow) && !PARTIAL.test(`${command} ${body}`) ? [{ command, dir, kinds, slow, file }] : [];
    });
  const turbo = readJsonText(root, 'turbo.json');
  const defaults = readJsonText(root, 'nx.json')?.targetDefaults;
  const tasks = turbo ? { names: Object.keys(turbo.tasks ?? turbo.pipeline ?? {}), source: 'turbo.json' } : defaults ? { names: Object.keys(defaults), source: 'nx.json targetDefaults' } : null;
  return {
    oneCall: findOneCall(root, pkg),
    ci: ciChecks,
    hooks,
    workspaces: workspaceChecks(root, workspaces),
    tasks,
    related: relatedTests(root, ['', ...workspaces]),
    fullSuites: { ci: suites(ciChecks), prePush: suites(hooks.filter((item) => item.hook === 'pre-push')) },
  };
};

// ── E2E ─────────────────────────────────────────────────────────────────────────────────────────────────────

const E2E_CONFIG = /^(playwright|cypress)(?:[.-][\w.-]+)?\.(?:[cm]?[jt]s|json)$|^\.(detox)rc(?:\.\w+)?$/;
const RUNNER_FILE = /^(?:run|runner|run-?e2e|e2e)\.(?:[cm]?[jt]s|sh|py)$/i;
const E2E_PLATFORM = /(?:^|[:_.-])(web|ios|android|mobile|desktop|electron|api)(?:[:_.-]|$)/i;

const runFile = (path) => `${/\.sh$/.test(path) ? 'bash' : /\.py$/.test(path) ? 'python3' : /ts$/.test(path) ? 'npx tsx' : 'node'} ${path}`;

const e2eDirsOf = (root, workspaces) => {
  const found = ['e2e', '*-e2e', 'apps/*-e2e', 'packages/*-e2e', 'libs/*-e2e', 'tests/e2e', 'test/e2e'].flatMap((pattern) => matchPath(root, pattern)).filter(isDir);
  return [...new Set([...found.map((dir) => relative(root, dir)), ...workspaces.filter((dir) => /(?:^|-)e2e(?:-|$)/.test(basename(dir)))])].sort();
};

const flowDirOf = (root, dir) => ['.maestro', 'maestro'].map((name) => inDir(dir, name)).find((path) => isDir(join(root, path)));

// The platforms a folder's suite runs on, by its configs, flow folders and platform-named folders.
const e2ePlatforms = (root, dir) => {
  const names = filesIn(join(root, dir));
  const flows = flowDirOf(root, dir);
  const inside = [...names, ...(flows ? filesIn(join(root, flows)) : [])];
  const out = ['web', 'ios', 'android', 'desktop', 'api'].filter((name) => inside.includes(name));
  if (names.some((name) => /^(?:playwright|cypress)/.test(name)) && !out.includes('web')) out.unshift('web');
  if ((flows || names.some((name) => name.startsWith('.detoxrc'))) && !out.some((name) => ['ios', 'android'].includes(name))) out.push('mobile');
  return out;
};

const workspaceScript = (root, dir, pkg, script, known) => {
  const pm = packageManager(root) ?? 'npm';
  if (!known || !pkg.name) return pm === 'npm' || !known ? `npm --prefix ${dir} run ${script}` : `${pm} --cwd ${dir} run ${script}`;
  return { pnpm: `pnpm --filter ${pkg.name} run ${script}`, yarn: `yarn workspace ${pkg.name} run ${script}`, bun: `bun run --filter ${pkg.name} ${script}` }[pm] ?? `npm run ${script} -w ${dir}`;
};

// The targets of an e2e project that run a suite, as Nx takes them: one entry each.
const E2E_TARGET = /^(?:(?:test[:_-])?e2e(?:[:_-](?!ui$|open$|debug$|build$|lint$)[\w-]+)?|web|ios|android|mobile|desktop|electron|api)$/;
const targetEntries = (root, dir) => {
  const pkg = readJson(join(root, dir, 'package.json'));
  const project = readJson(join(root, dir, 'project.json'));
  return [['project.json', project?.targets], ['package.json', pkg?.nx?.targets]].flatMap(([file, targets]) =>
    Object.entries(targets ?? {}).filter(([target, body]) => E2E_TARGET.test(target) && (body?.executor || body?.command)).map(([target, body]) => {
      const name = project?.name ?? pkg?.name ?? basename(dir);
      const platform = E2E_PLATFORM.exec(target)?.[1];
      const tool = /\b(playwright|cypress|maestro|detox)\b/.exec(JSON.stringify(body))?.[1] ?? 'script';
      return { dir, platforms: platform ? [platform] : e2ePlatforms(root, dir), command: `${execForm(root)} nx run ${name}:${target}`, source: `${inDir(dir, file)} targets.${target}`, target: `${name}:${target}`, runner: tool };
    }),
  );
};

// The entry of one e2e folder: its own runner script, else a package script, else the tool on its config.
// own: false for a workspace that is no e2e folder, where a file called run or a script called start is another's.
const folderEntry = (root, dir, workspaces, own = true) => {
  const names = filesIn(join(root, dir));
  const pkg = readJson(join(root, dir, 'package.json')) ?? {};
  const base = { dir, platforms: e2ePlatforms(root, dir) };
  const runner = own && names.find((name) => RUNNER_FILE.test(name));
  if (runner) return { ...base, command: runFile(inDir(dir, runner)), source: inDir(dir, runner), file: inDir(dir, runner), runner: 'custom' };
  const script = ['e2e', 'test:e2e', 'e2e:run', ...(own ? ['test', 'start'] : [])].find((name) => pkg.scripts?.[name] && kindsOf(root, pkg.scripts[name], dir).includes('e2e'));
  if (script) {
    const tool = /\b(playwright|cypress|maestro|detox)\b/.exec(pkg.scripts[script])?.[1] ?? 'script';
    return { ...base, command: workspaceScript(root, dir, pkg, script, workspaces.includes(dir)), source: `${dir}/package.json scripts.${script}`, script, runner: tool };
  }
  const config = names.find((name) => E2E_CONFIG.test(name));
  const tool = config && (E2E_CONFIG.exec(config)[1] ?? 'detox');
  if (tool === 'playwright') return { ...base, command: `${execForm(root)} playwright test -c ${inDir(dir, config)}`, source: inDir(dir, config), runner: tool };
  if (tool === 'cypress') return { ...base, command: `${execForm(root)} cypress run --project ${dir}`, source: inDir(dir, config), runner: tool };
  const flows = flowDirOf(root, dir);
  return flows ? { ...base, command: `maestro test ${flows}`, source: `${flows}/ (Maestro flows)`, runner: 'maestro' } : null;
};

// How the e2e suite runs, one row per entry: { command, scoped?, source, dir, platforms, runner, script?, file? }.
// The project's own runner script comes first and stands for the tool it drives; then an nx target, the e2e
// scripts (one per platform), the e2e folders, and last the tool's own command.
export const detectE2E = (root, pkg, techs, workspaces = findWorkspaces(root, pkg)) => {
  const ids = new Set(techs.map((tech) => tech.id));
  const pm = packageManager(root) ?? 'npm';
  const exec = execForm(root);
  const folders = e2eDirsOf(root, workspaces).flatMap((dir) => {
    const entry = folderEntry(root, dir, workspaces);
    const targets = ids.has('nx') && entry?.runner !== 'custom' && !entry?.script ? targetEntries(root, dir) : [];
    return targets.length ? targets : entry ?? [];
  });
  const custom = folders.filter((entry) => entry.runner === 'custom');
  const commands = [...custom];
  const here = { dir: '', platforms: e2ePlatforms(root, '') };
  if (ids.has('nx') && !custom.length) {
    const nx = readJson(join(root, 'nx.json')) ?? {};
    const plugin = (nx.plugins ?? []).find((item) => (typeof item === 'string' ? item : item.plugin) === '@nx/playwright/plugin');
    if (plugin) {
      const target = (typeof plugin === 'string' ? {} : plugin.options ?? {}).targetName ?? 'e2e';
      commands.push({ command: `${exec} nx run-many -t ${target}`, scoped: `${exec} nx run <project>:${target}`, source: 'nx.json @nx/playwright/plugin', ...here, platforms: ['web'], runner: 'playwright' });
    }
  }
  for (const [script, body] of Object.entries(pkg?.scripts ?? {})) {
    const platform = /^(?:test[:_-])?e2e[:_-]/.test(script) && E2E_PLATFORM.exec(script)?.[1].toLowerCase();
    if (!platform && !/^(e2e|test:e2e|e2e:run|test-e2e)$/.test(script)) continue;
    if (/[:_-](?:ui|open|debug|headed|report|codegen|install|build|lint|typecheck)$/.test(script)) continue;
    const tool = /\b(playwright|cypress|maestro|detox)\b/.exec(body)?.[1] ?? 'script';
    const platforms = platform ? [platform] : here.platforms.length ? here.platforms : ['playwright', 'cypress'].includes(tool) ? ['web'] : [];
    commands.push({ command: run(pm, script), source: `package.json scripts.${script}`, ...here, platforms, script, runner: tool });
  }
  // A folder's own command is the way in only when nothing at the root starts the suite.
  if (!commands.length) commands.push(...folders);
  // Else the suite an app or package keeps beside its own code.
  if (!commands.length) commands.push(...workspaces.map((dir) => folderEntry(root, dir, workspaces, false)).filter(Boolean));
  if (!commands.length) {
    if (ids.has('playwright')) commands.push({ command: `${exec} playwright test`, source: '@playwright/test (no script)', ...here, platforms: ['web'], runner: 'playwright' });
    if (ids.has('cypress')) commands.push({ command: `${exec} cypress run`, source: 'cypress (no script)', ...here, platforms: ['web'], runner: 'cypress' });
    if (ids.has('maestro')) {
      const dir = ['.maestro', 'maestro'].find((name) => isDir(join(root, name)));
      commands.push({ command: `maestro test ${dir ?? '.maestro'}`, source: `${dir ?? '.maestro'}/ (Maestro flows)`, ...here, runner: 'maestro' });
    }
  }
  return commands;
};

const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

// The bracketed value that starts at an index, strings respected; '' when it never closes.
const balanced = (text, start) => {
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) quote = null;
    } else if ('"\'`'.includes(char)) quote = char;
    else if ('[{('.includes(char)) depth += 1;
    else if (']})'.includes(char) && (depth -= 1) === 0) return text.slice(start, i + 1);
  }
  return '';
};

// The objects of a config key written as a literal: `key: { … }` or `key: [{ … }, …]`.
const literalObjects = (text, key) => {
  const at = new RegExp(`\\b${key}\\s*:[^\\[{\\n]*(?=[\\[{])`).exec(text);
  if (!at) return [];
  const value = balanced(text, at.index + at[0].length);
  if (value.startsWith('{')) return [value];
  const out = [];
  for (let i = 1; i < value.length; i += 1) {
    if (value[i] !== '{') continue;
    const item = balanced(value, i);
    if (!item) break;
    out.push(item);
    i += item.length;
  }
  return out;
};

const literal = (text, key) => new RegExp(`\\b${key}\\s*:\\s*(?:(['"\`])((?:(?!\\1).)*)\\1|(\\d+))`).exec(text)?.slice(2).find(Boolean);

const TAG_LITERAL = /\btags?\s*:\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/g;
const TITLE_TAG = /\b(?:test|it|describe|context)(?:\.\w+)*\(\s*(['"`])((?:(?!\1).)*)\1/g;
// A tag that names a depth of the suite; the rest name an area or a case.
const LEVEL_TAG = /^(?:l\d|p\d|level-?\d|smoke|sanity|critical|core|regression|nightly|slow|fast|full|edge|e2e|happy-?path)$/i;
const SHOWN_AREAS = 10;
const EMULATOR_SETTINGS = new Set(['ui', 'hub', 'logging', 'singleProjectMode']);

// What stack.md needs around the entries:
// { projects: [{ name, source }] (Playwright), levels: [{ tag, runner, files, source: folder }] (tags that name a
//   depth), areas: the same rows for the most used other tags,
//   needs: [{ kind: 'server' | 'url' | 'emulator', name?, command?, url?, port?, source }] }.
export const detectE2EFacts = (root, tree = readTree(root)) => {
  const projects = [];
  const needs = [];
  const tags = new Map();
  const count = (found, runner, source) => {
    for (const tag of new Set(found)) {
      const key = `${runner} ${source} ${tag}`;
      if (!tags.has(key)) tags.set(key, { tag, runner, files: 0, source });
      tags.get(key).files += 1;
    }
  };
  const suites = [];
  for (const path of tree.files.filter((file) => /^(?:playwright|cypress)(?:[.-][\w.-]+)?\.(?:[cm]?[jt]s|json)$/.test(posix.basename(file)) && /config|^cypress\.json$/.test(posix.basename(file)))) {
    const text = withoutComments(readText(root, path));
    const runner = posix.basename(path).startsWith('playwright') ? 'playwright' : 'cypress';
    suites.push({ runner, dir: posix.dirname(path) });
    for (const item of literalObjects(text, 'projects')) {
      const name = literal(item, 'name');
      if (name) projects.push({ name, source: path });
    }
    for (const item of literalObjects(text, 'webServer')) {
      const port = literal(item, 'port');
      needs.push({ kind: 'server', command: mask(literal(item, 'command') ?? '') || undefined, url: literal(item, 'url'), port: port && Number(port), source: path });
    }
    const url = literal(text, 'baseURL') ?? literal(text, 'baseUrl');
    if (url && !needs.some((item) => item.source === path)) needs.push({ kind: 'url', url: mask(url), source: path });
  }
  for (const path of tree.files) {
    const dir = posix.dirname(path);
    if (/\.(?:spec|test|cy|e2e)\.[cm]?[jt]sx?$/.test(path)) {
      const suite = suites.filter((item) => item.dir === '.' || path.startsWith(`${item.dir}/`)).sort((a, b) => b.dir.length - a.dir.length)[0];
      if (!suite) continue;
      const text = readText(root, path);
      const found = [...text.matchAll(TAG_LITERAL)].flatMap((match) => [...match[1].matchAll(/['"]@?([\w:-]+)['"]/g)].map((tag) => tag[1]));
      const titled = [...text.matchAll(TITLE_TAG)].flatMap((match) => [...match[2].matchAll(/(?:^|\s)@([\w:-]+)/g)].map((tag) => tag[1]));
      count([...found, ...titled], suite.runner, suite.dir);
    } else if (/\.ya?ml$/.test(path) && /(?:^|\/)\.?(?:maestro|flows|[\w-]*e2e)\//.test(path)) {
      const text = readText(root, path);
      const header = /^---\s*$/m.test(text) ? text.slice(0, text.search(/^---\s*$/m)) : '';
      if (/^(?:appId|url)\s*:/m.test(header)) count(asList(parseYaml(header).tags).map(String), 'maestro', /^(.*?\.?maestro)(?:\/|$)/.exec(dir)?.[1] ?? dir);
    } else if (posix.basename(path) === 'firebase.json') {
      for (const [name, value] of Object.entries(readJsonText(root, path)?.emulators ?? {})) {
        if (!EMULATOR_SETTINGS.has(name)) needs.push({ kind: 'emulator', name, port: value?.port, source: path });
      }
    }
  }
  const rows = [...tags.values()].sort((a, b) => b.files - a.files || a.tag.localeCompare(b.tag));
  return { projects, levels: rows.filter((row) => LEVEL_TAG.test(row.tag)), areas: rows.filter((row) => !LEVEL_TAG.test(row.tag)).slice(0, SHOWN_AREAS), needs };
};

// ── Localization ────────────────────────────────────────────────────────────────────────────────────────────

const I18N_LIBRARIES = [
  'i18next', 'react-i18next', 'next-i18next', 'next-intl', 'use-intl', 'react-intl', '@formatjs/intl', '@lingui/core', '@lingui/react', 'vue-i18n', '@nuxtjs/i18n',
  'svelte-i18n', '@inlang/paraglide-js', '@ngx-translate/core', '@angular/localize', '@jsverse/transloco', 'typesafe-i18n', 'rosetta', 'node-polyglot', 'i18n-js',
  'expo-localization', 'react-native-localize', 'gt-next', 'gt-react', '@tolgee/react', '@tolgee/web',
];
const LOCALE_DIR = /^(?:_?locales?|i18n|l10n|intl|messages|langs?|languages|translations?)$/i;
const LOCALE_FILE = /\.(?:json5?|ya?ml|[cm]?[jt]s|po|arb|properties|xlf|xliff|ftl|php|resx|toml)$/;
const NOT_SHIPPED = /(?:^|\/)(?:fixtures?|__fixtures__|__mocks__|__tests__|tests?|e2e|[\w-]+-e2e)\//;
const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });

// A language code (en, pt-BR, zh_Hans, pt-rBR) in one form, or undefined for any other word.
const languageOf = (word) => {
  if (!/^(?:[a-z]{2}|fil|yue|haw|ckb)(?:[-_](?:r?[A-Za-z]{2}|[A-Z][a-z]{3}|\d{3}))*$/.test(word)) return undefined;
  const code = word.replaceAll('_', '-').replace(/-r(?=[A-Z]{2}$)/, '-');
  try {
    return languageNames.of(code.split('-')[0]) && Intl.getCanonicalLocales(code)[0];
  } catch {
    return undefined;
  }
};

// The language a translation file belongs to and its path with <lang> in the code's place; the files of a language's
// folder, at any depth, are one shape.
const localeFile = (path) => {
  const parts = path.split('/');
  const name = parts.at(-1);
  const native = parts.findIndex((part) => /\.lproj$/.test(part) || /^values(?:-|$)/.test(part));
  if (native !== -1 && /\.(?:strings|stringsdict|xml)$/.test(name)) {
    const word = parts[native].replace(/\.lproj$|^values-?/g, '');
    if (parts[native] !== 'values' && word !== 'Base' && !languageOf(word)) return undefined;
    if (/\.xml$/.test(name) && !/strings/.test(name)) return undefined;
    const shape = [...parts.slice(0, native), parts[native].endsWith('.lproj') ? '<lang>.lproj' : 'values-<lang>', ...parts.slice(native + 1)].join('/');
    return { language: languageOf(word), folder: parts.slice(0, native).join('/') || '.', shape };
  }
  const at = parts.findIndex((part) => LOCALE_DIR.test(part));
  if (!LOCALE_FILE.test(name) || /\.(?:test|spec|d)\.[cm]?[jt]s$/.test(name)) return undefined;
  const stem = name.slice(0, name.length - extname(name).length);
  if (at !== -1 && at < parts.length - 1) {
    const own = parts.findIndex((part, i) => i > at && i < parts.length - 1 && languageOf(part));
    if (own !== -1) return { language: languageOf(parts[own]), folder: parts.slice(0, own).join('/'), shape: [...parts.slice(0, own), '<lang>', `**/*${extname(name)}`].join('/') };
    if (languageOf(stem)) return { language: languageOf(stem), folder: parts.slice(0, -1).join('/'), shape: [...parts.slice(0, -1), `<lang>${extname(name)}`].join('/') };
  }
  // messages.fr.xlf, app_en.arb, messages_de.properties; elsewhere only a dot sets the code apart.
  const tail = /\.(?:arb|properties|xlf|xliff|resx|po)$/.test(name) ? /^(.+?)([._])([a-z]{2,3}(?:[-_]\w{2,4})?)$/ : at !== -1 ? /^(.+)(\.)([a-z]{2,3}(?:[-_]\w{2,4})?)$/ : null;
  const suffix = tail?.exec(stem);
  const language = suffix && languageOf(suffix[3]);
  return language ? { language, folder: parts.slice(0, -1).join('/') || '.', shape: [...parts.slice(0, -1), `${suffix[1]}${suffix[2]}<lang>${extname(name)}`].join('/') } : undefined;
};

// A test that compares the languages with each other, by its name.
const LOCALE_TEST = /(?:^|\/)(?:(?:locales?|i18n|translations?|messages|dictionar(?:y|ies))(?:[-_.]?(?:keys|files|parity|coverage))?|[\w-]*(?:locale|translation)[\w-]*parity)\.(?:test|spec)\.[cm]?[jt]sx?$/i;
// Folders of tools and notes, not of the product; Storybook's own is read.
const DOT_DIR = /(?:^|\/)\.(?!storybook|rnstorybook)[^/]+\//;

// Where a source language is written down, the most telling key first.
const SOURCE_KEYS = [
  /\b(?:sourceLocale|sourceLanguage|baseLocale|SOURCE_(?:LOCALE|LANG(?:UAGE)?)|BASE_LOCALE)\b/,
  /\b(?:defaultLocale|defaultLanguage|default_locale|DEFAULT_(?:LOCALE|LANG(?:UAGE)?))\b/,
  /\b(?:fallbackLng|fallbackLocale|fallbackLanguage|FALLBACK_(?:LOCALE|LANG(?:UAGE)?|LNG))\b/,
  /\bdevelopmentRegion\b/,
];
const SOURCE_FILE = /(?:^|\/)(?:[^/]*(?:i18n|intl|locale|language|lingui)[^/]*\.(?:[cm]?[jt]sx?|json)|(?:next|nuxt|astro|vite)\.config\.\w+|angular\.json|project\.pbxproj|project\.inlang\/settings\.json|manifest\.json)$/i;

const sourceLanguages = (root, tree) => {
  const found = [];
  for (const path of tree.files) {
    if (NOT_SHIPPED.test(path) || (DOT_DIR.test(path) && !path.includes('.inlang/'))) continue;
    if (posix.basename(path) === 'l10n.yaml') {
      const language = languageOf(/template-arb-file:\s*\S*?_(\w+)\.arb/.exec(readText(root, path))?.[1] ?? '');
      if (language) found.push({ rank: 0, language, source: path });
      continue;
    }
    const parts = path.split('/').slice(0, -1);
    if (!SOURCE_FILE.test(path) && !(parts.some((part) => LOCALE_DIR.test(part)) && /\.[cm]?[jt]sx?$/.test(path) && !localeFile(path))) continue;
    const text = readText(root, path);
    SOURCE_KEYS.forEach((key, rank) => {
      const word = new RegExp(`${key.source}["']?(?:\\s*:\\s*[\\w.<>\\[\\]]+(?=\\s*=))?\\s*[:=]\\s*\\[?\\s*["'\`]?([A-Za-z]{2,3}(?:[-_][A-Za-z]{2,4})?)\\b`).exec(text)?.[1];
      const language = word && languageOf(word);
      if (language) found.push({ rank, language, source: path });
    });
  }
  return found.sort((a, b) => a.rank - b.rank);
};

// { libraries: [{ name, version, source }], folders: [{ path, languages, shape: 'locales/<lang>/**/*.json', keys?:
//   'nested' | 'flat' (JSON), files }], languages, sourceLanguage: { language, source } | null (null: ask),
//   tests: [the locale tests' paths] }, or null for a project with none of it.
export const detectI18n = (root, packages, tree = readTree(root)) => {
  const libraries = dependencyRows(packages, I18N_LIBRARIES);
  const folders = new Map();
  for (const path of tree.files) {
    if (NOT_SHIPPED.test(path) || DOT_DIR.test(path)) continue;
    const add = (language, folder, shape) => {
      if (!folders.has(shape)) folders.set(shape, { path: folder, languages: new Set(), shape, files: 0, first: path, unnamed: false });
      const row = folders.get(shape);
      row.files += 1;
      if (language) row.languages.add(language);
      else row.unnamed = true;
    };
    if (path.endsWith('.xcstrings')) {
      const catalogFile = readJsonText(root, path);
      const codes = new Set([catalogFile?.sourceLanguage, ...Object.values(catalogFile?.strings ?? {}).flatMap((item) => Object.keys(item?.localizations ?? {}))].filter(Boolean));
      for (const code of codes) add(languageOf(code), posix.dirname(path), path);
      continue;
    }
    const item = localeFile(path);
    if (item) add(item.language, item.folder, item.shape);
  }
  const rows = [...folders.values()]
    .filter((row) => row.languages.size)
    .map(({ first, unnamed, ...row }) => {
      const json = first.endsWith('.json') && readJsonText(root, first);
      const keys = isMap(json) ? (Object.values(json).some(isMap) ? 'nested' : 'flat') : undefined;
      return { ...row, languages: [...row.languages].sort(), ...(keys && { keys }), ...(unnamed && { unnamed }) };
    });
  if (!libraries.length && !rows.length) return null;
  const languages = [...new Set(rows.flatMap((row) => row.languages))].sort();
  const catalogSource = tree.files.filter((path) => path.endsWith('.xcstrings')).map((path) => ({ language: languageOf(readJsonText(root, path)?.sourceLanguage ?? ''), source: path })).find((item) => item.language);
  const named = [...(catalogSource ? [{ rank: 0, ...catalogSource }] : []), ...sourceLanguages(root, tree)].sort((a, b) => a.rank - b.rank);
  const best = named.filter((item) => item.rank === named[0].rank);
  const agreed = new Set(best.map((item) => item.language)).size === 1;
  const only = languages.length === 1 && !named.length ? { language: languages[0], source: rows[0].path } : null;
  return {
    libraries,
    folders: rows.map(({ unnamed, ...row }) => row),
    languages,
    sourceLanguage: agreed ? { language: best[0].language, source: best[0].source } : only,
    tests: tree.files.filter((path) => !DOT_DIR.test(path) && LOCALE_TEST.test(path)),
  };
};

// ── Design source ───────────────────────────────────────────────────────────────────────────────────────────

const ICON_LIBRARIES =
  /^(?:lucide(?:-[\w-]+)?|@lucide\/[\w-]+|@heroicons\/[\w-]+|react-icons|@phosphor-icons\/[\w-]+|phosphor-react(?:-native)?|@tabler\/icons[\w-]*|@fortawesome\/(?!fontawesome-svg-core)[\w-]+|@mui\/icons-material|@ant-design\/icons|@radix-ui\/react-icons|@expo\/vector-icons|react-native-vector-icons|@react-native-vector-icons\/[\w-]+|@iconify\/[\w-]+|@carbon\/icons-react|bootstrap-icons|material-(?:icons|symbols)|@primer\/octicons-react|(?:react-)?feather(?:-icons)?|ionicons|@hugeicons\/[\w-]+|expo-symbols)$/;
const UI_LIBRARIES =
  /^(?:@mui\/material|@chakra-ui\/react|antd|@mantine\/core|tamagui|@radix-ui\/themes|nativewind|react-native-paper|react-native-unistyles|vuetify|primevue|primereact|quasar|element-plus|@angular\/material|daisyui|bootstrap|@fluentui\/react-components|@pandacss\/dev|@vanilla-extract\/css|styled-components|@emotion\/react|unocss|@headlessui\/\w+|@shopify\/restyle|@gluestack-ui\/\w+)$/;
const TOKEN_CONFIG = /^(tailwind|tamagui|panda|uno|unocss|unistyles|gluestack-ui)\.config\.[cm]?[jt]sx?$/;
const TOKEN_NAME = /^(?:design-?)?(?:tokens?|themes?|palette)$/i;
const TOKEN_WORDS = /colou?rs?\b|spacing|radius|radii|fontSize|typography|palette/i;
const UI_FILE = /\.(?:[jt]sx|vue|svelte|astro)$/;
const MIN_CSS_TOKENS = 8;

const dependencyRows = (packages, wanted) => {
  const has = Array.isArray(wanted) ? (name) => wanted.includes(name) : (name) => wanted.test(name);
  const rows = packages.flatMap(({ dir, pkg }) => Object.entries(depsOf(pkg)).filter(([name]) => has(name)).map(([name, range]) => ({ name, version: cleanVersion(range), source: inDir(dir, 'package.json') })));
  return uniqueBy(rows, (row) => row.name);
};

// { tokens: [{ path, kind: 'config' | 'theme' | 'css', tool?, count? }], libraries, icons: [{ name, version,
//   source }], iconFolders, storybook: { source } | null, sharedUi: [{ path, files }] (the likeliest first),
//   figma: [{ url, source }] }.
export const detectDesign = (root, packages, tree = readTree(root)) => {
  const shipped = tree.files.filter((path) => !NOT_SHIPPED.test(path) && !DOT_DIR.test(path));
  const tokens = [];
  const themed = new Set();
  for (const path of shipped) {
    const name = posix.basename(path);
    const tool = TOKEN_CONFIG.exec(name)?.[1];
    if (tool) tokens.push({ path, kind: 'config', tool });
    else if (name === 'components.json' && /"(?:tailwind|aliases)"/.test(readText(root, path))) tokens.push({ path, kind: 'config', tool: 'shadcn' });
    else if (/\.(?:css|scss|less)$/.test(name)) {
      const text = readText(root, path);
      const count = new Set([...text.matchAll(/(?:^|[\s;{])(--[\w-]+)\s*:/g)].map((match) => match[1])).size;
      const tailwind = /@theme\b|@import\s+["']tailwindcss/.test(text);
      if (count >= MIN_CSS_TOKENS || tailwind) tokens.push({ path, kind: 'css', count, ...(tailwind && { tool: 'tailwind' }) });
    } else if (/\.(?:[cm]?[jt]sx?|json)$/.test(name) && !/\.(?:test|spec|stories|d)\./.test(name)) {
      const parts = path.split('/').slice(0, -1);
      const at = parts.findIndex((part) => TOKEN_NAME.test(part));
      const own = at !== -1 ? parts.slice(0, at + 1).join('/') : TOKEN_NAME.test(name.split('.')[0]) ? path : null;
      if (!own || themed.has(own) || !TOKEN_WORDS.test(readText(root, path))) continue;
      themed.add(own);
      tokens.push({ path: own, kind: 'theme' });
    }
  }
  const storybook = shipped.find((path) => /(?:^|\/)\.(?:storybook|rnstorybook)\/main\.\w+$/.test(path));
  const roots = new Set(['', '.', 'src', 'app', 'lib', 'libs', 'packages', 'shared', 'common', 'core']);
  const shared = new Map();
  for (const path of shipped.filter((file) => UI_FILE.test(file) && !/\.(?:test|spec|stories)\./.test(file))) {
    const parts = path.split('/').slice(0, -1);
    const at = parts.findIndex((part, i) => SHARED_UI.has(part) && roots.has(parts[i - 1] ?? ''));
    if (at === -1) continue;
    const dir = parts.slice(0, at + 1).join('/');
    shared.set(dir, (shared.get(dir) ?? 0) + 1);
  }
  const figma = tree.files
    .filter((path) => /\.mdx?$/.test(path) || posix.basename(path) === 'figma.config.json')
    .flatMap((path) => [...readText(root, path).matchAll(/https:\/\/(?:www\.)?figma\.com\/(?:file|design|proto|board|make)\/[\w-]+(?:\/[\w%.-]+)?/g)].map((match) => ({ url: match[0], source: path })));
  const inPackages = (dir) => (/^(?:libs|packages)\//.test(dir) ? 0 : 1);
  const order = ['config', 'theme', 'css'];
  return {
    tokens: tokens.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (b.count ?? 0) - (a.count ?? 0)),
    libraries: dependencyRows(packages, UI_LIBRARIES),
    icons: dependencyRows(packages, ICON_LIBRARIES),
    iconFolders: [...tree.dirs.keys()].filter((dir) => posix.basename(dir) === 'icons' && !DOT_DIR.test(`${dir}/`) && !NOT_SHIPPED.test(`${dir}/`)).sort(),
    storybook: storybook ? { source: storybook } : null,
    sharedUi: [...shared].map(([path, files]) => ({ path, files })).sort((a, b) => inPackages(a.path) - inPackages(b.path) || b.files - a.files).slice(0, 5),
    figma: uniqueBy(figma, (item) => item.url),
  };
};

// ── Releases and environments ───────────────────────────────────────────────────────────────────────────────

// The deploy tools by the files that set them up: [tool, file at the root or in a workspace, command to guard].
// The command is a regular expression's source; null: nothing on the command line deploys it.
const DEPLOY_TOOLS = [
  ['firebase', /^firebase\.json$/, '^(?:firebase|firebase-tools)\\s.*\\bdeploy\\b'],
  ['vercel', /^vercel\.(?:json|ts)$/, '^vercel\\b.*--prod'],
  ['netlify', /^netlify\.toml$/, '^(?:netlify|ntl|netlify-cli)\\s+deploy\\b.*--prod'],
  ['wrangler', /^wrangler\.(?:toml|jsonc?)$/, '^wrangler\\s.*\\b(?:deploy|publish)\\b'],
  ['fly', /^fly\.toml$/, '^(?:fly|flyctl)\\s+deploy\\b'],
  ['serverless', /^serverless\.(?:ya?ml|[jt]s|json)$/, '^(?:serverless|sls)\\s+(?:deploy|remove)\\b'],
  ['terraform', /\.tf$/, '^(?:terraform|tofu)\\s.*\\b(?:apply|destroy)\\b'],
  ['pulumi', /^Pulumi\.ya?ml$/, '^pulumi\\s+(?:up|update|destroy)\\b'],
  ['cdk', /^cdk\.json$/, '^cdk\\s+(?:deploy|destroy)\\b'],
  ['sst', /^sst\.config\.\w+$/, '^sst\\s+(?:deploy|remove)\\b'],
  ['sam', /^samconfig\.toml$/, '^sam\\s+(?:deploy|delete|sync)\\b'],
  ['helm', /^Chart\.yaml$/, '^helm\\s.*\\b(?:install|upgrade|uninstall)\\b'],
  ['render', /^render\.yaml$/, null],
  ['railway', /^railway\.(?:json|toml)$/, '^railway\\s+(?:up|deploy|redeploy)\\b'],
  ['app-engine', /^app\.ya?ml$/, '^gcloud\\s.*\\bdeploy\\b'],
  ['heroku', /^Procfile$/, '^heroku\\s+(?:container:release|releases:rollback|run)\\b'],
  ['supabase', /^supabase\/config\.toml$/, '^supabase\\s+(?:db\\s+(?:push|reset)|functions\\s+deploy|migration\\s+up)\\b'],
];
const STORES = [
  ['eas', /^eas\.json$/, '^(?:eas|eas-cli)\\s+(?:build|submit|update|deploy)\\b'],
  ['fastlane', /^fastlane\/Fastfile$/, '^fastlane\\b'],
  ['store-metadata', /^store\.config\.(?:json|[jt]s)$/, null],
  ['electron-builder', /^electron-builder\.(?:ya?ml|json5?|toml|[jt]s)$/, '^electron-builder\\b.*(?:--publish|-p)\\b'],
  ['snap', /^snap(?:craft\.yaml|\/snapcraft\.yaml)$/, '^snapcraft\\s+(?:upload|release|push)\\b'],
];
// Python tools are also started through their environment (`uv run alembic …`, `python -m alembic …`).
const PYTHON_RUN = '(?:(?:uv|poetry|pdm|pipenv)\\s+run\\s+)?(?:python3?\\s+-m\\s+)?';
const MIGRATIONS = [
  ['prisma', /^(.*?prisma\/migrations)\//, '^prisma\\s+(?:migrate\\s+(?:dev|deploy|reset)|db\\s+push)\\b'],
  ['supabase', /^(.*?supabase\/migrations)\//, null],
  ['drizzle', /^(.*?drizzle(?:\/migrations)?)\/(?:meta\/|\d+_[^/]+\.sql$)/, '^drizzle-kit\\s+(?:push|migrate|drop)\\b'],
  ['alembic', /^(.*?alembic\/versions)\//, `^${PYTHON_RUN}alembic\\s+(?:upgrade|downgrade)\\b`],
  ['rails', /^(.*?db\/migrate)\//, '^(?:rails|rake)\\s+db:(?:migrate|rollback|reset|drop)'],
  ['flyway', /^(.*?db\/migration)\/V[^/]+\.sql$/, '^flyway\\b.*\\b(?:migrate|clean)\\b'],
  ['migrations', /^((?:.*\/)?migrations)\/[^/]+(?:\/[^/]+)?\.(?:sql|py|[cm]?[jt]s|go|rb)$/, `^${PYTHON_RUN}(?:knex|typeorm|sequelize|dbmate|goose|migrate|python3?\\s+(?:\\S*/)?manage\\.py)\\s.*\\b(?:migrate|up|down|latest|rollback|migration:run)`],
];
const VERSIONING = [
  ['changesets', /^\.changeset\/config\.json$/],
  ['release-please', /^(?:\.github\/)?\.?release-please-(?:config|manifest)\.json$/],
  ['semantic-release', /^(?:\.releaserc(?:\.\w+)?|release\.config\.\w+)$/],
  ['goreleaser', /^\.goreleaser\.ya?ml$/],
  ['changelog', /^CHANGELOG\.md$/i],
];
const DEPLOY_ACTION = /deploy|publish|release|vercel-action|wrangler-action|changesets\/action|flyctl|upload-(?:google-play|testflight)|testflight/i;
const NOT_DEPLOY_ACTION = /upload-artifact|download-artifact|setup-|upload-pages-artifact/i;
const LIVE_NAME = /^(?:prod|production|live|release)$/i;

// A row of a [name, pattern, command] table for each file (relative to the root or a workspace) it matches.
const toolRows = (table, tree, workspaces) => {
  const local = (path) => {
    const dir = workspaces.filter((item) => path.startsWith(`${item}/`)).sort((a, b) => b.length - a.length)[0];
    return dir ? path.slice(dir.length + 1) : path;
  };
  return uniqueBy(tree.files.filter((path) => !NOT_SHIPPED.test(path)).flatMap((path) => table.filter(([, re]) => re.test(local(path))).map(([tool, , guard]) => ({ tool, source: path, guard }))), (row) => `${row.tool} ${posix.dirname(row.source)}`);
};

// Names only: an env file is listed, never opened.
// { environments: [{ name, project?, source }], envFiles: [path], deployTools, stores: [{ tool, source }],
//   deployJobs: [{ file, job, environment?, by: the command or action }], ciFiles: [glob], migrations: [{ tool, path }],
//   versioning: [{ tool, source }], published: [{ name, source }], live: { likely, signals: [text] } }.
export const detectRelease = (root, packages, workspaces, tree = readTree(root), ci = readCi(root)) => {
  const environments = [];
  for (const path of tree.files) {
    const name = posix.basename(path);
    if (name === '.firebaserc') for (const [alias, project] of Object.entries(readJsonText(root, path)?.projects ?? {})) environments.push({ name: alias, project, source: path });
    else if (name === 'eas.json') for (const profile of Object.keys(readJsonText(root, path)?.build ?? {})) environments.push({ name: profile, source: path });
    else if (/^wrangler\.jsonc?$/.test(name)) for (const env of Object.keys(readJsonText(root, path)?.env ?? {})) environments.push({ name: env, source: path });
    else if (name === 'wrangler.toml') for (const match of readText(root, path).matchAll(/^\[env\.([\w-]+)\]/gm)) environments.push({ name: match[1], source: path });
  }
  const deployJobs = ci.flatMap(({ file, job, environment, commands, uses }) => {
    const command = commands.find((item) => kindsOf(root, item.command, item.dir).some((kind) => ['deploy', 'release'].includes(kind)));
    const action = uses.find((item) => DEPLOY_ACTION.test(item) && !NOT_DEPLOY_ACTION.test(item));
    if (environment) environments.push({ name: environment, source: file });
    return command || action || /^(?:deploy|release|publish)/i.test(job) ? [{ file, job, ...(environment && { environment }), by: command?.command ?? action ?? 'the job name' }] : [];
  });
  const envFiles = ['', ...workspaces].flatMap((dir) => filesIn(join(root, dir)).filter((name) => /^\.env(?:\.|$)/.test(name) && !isDir(join(root, dir, name))).map((name) => inDir(dir, name)));
  // Alembic keeps its versions where alembic.ini says.
  const alembic = tree.files.filter((path) => posix.basename(path) === 'alembic.ini').flatMap((path) => {
    const own = /^\s*script_location\s*=\s*(?:%\(here\)s\/)?([^\s%:]+)\s*$/m.exec(readText(root, path))?.[1];
    const dir = own && posix.normalize(inDir(posix.dirname(path), own));
    return dir && isDir(join(root, dir)) ? [dir] : [];
  });
  const migrations = uniqueBy(
    tree.files.filter((path) => !NOT_SHIPPED.test(path)).flatMap((path) => {
      const home = alembic.find((dir) => path.startsWith(`${dir}/`));
      if (home) return [{ tool: 'alembic', path: `${home}/versions` }];
      const row = MIGRATIONS.find(([, re]) => re.test(path));
      return row ? [{ tool: row[0], path: row[1].exec(path)[1], guard: row[2] }] : [];
    }),
    (row) => row.path,
  );
  const plain = (rows) => rows.map(({ guard, ...row }) => row);
  const versioning = plain(toolRows(VERSIONING, tree, []));
  const release = dependencyRows(packages, ['semantic-release', 'release-it', 'standard-version', 'lerna']).map((row) => ({ tool: row.name, source: row.source }));
  const published = packages.filter(({ pkg }) => pkg.name && pkg.private !== true && (pkg.private === false || pkg.publishConfig)).map(({ dir, pkg }) => ({ name: pkg.name, source: inDir(dir, 'package.json') }));
  const stores = toolRows(STORES, tree, workspaces);
  const named = uniqueBy(environments, (item) => `${item.name} ${item.source}`);
  const signals = [
    ...deployJobs.map((item) => `CI job ${item.job} deploys (${item.file})`),
    ...named.filter((item) => LIVE_NAME.test(item.name)).map((item) => `environment ${item.name} (${item.source})`),
    ...published.map((item) => `package ${item.name} is published (${item.source})`),
    ...stores.filter((item) => item.tool === 'fastlane' || item.tool === 'store-metadata').map((item) => `store release config (${item.source})`),
  ];
  return {
    environments: named,
    envFiles,
    deployTools: plain(toolRows(DEPLOY_TOOLS, tree, workspaces)),
    stores: plain(stores),
    deployJobs,
    ciFiles: ['.github/workflows/**', '.gitlab-ci.yml'].filter((glob) => existsSync(join(root, glob.replace('/**', '')))),
    migrations: plain(migrations),
    versioning: uniqueBy([...versioning, ...release], (item) => item.tool),
    published,
    live: { likely: signals.length > 0, signals },
  };
};

// ── Pins ────────────────────────────────────────────────────────────────────────────────────────────────────

const EXACT = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;

const flatOverrides = (value, prefix = []) =>
  Object.entries(isMap(value) ? value : {}).flatMap(([name, item]) => {
    const path = name === '.' ? prefix : [...prefix, name];
    return isMap(item) ? flatOverrides(item, path) : [{ name: path.join(' > '), version: String(item) }];
  });

// `left-pad+1.3.0.patch` (patch-package, ++ for a nested one), `@scope__name@1.0.0.patch` (pnpm, bun),
// `left-pad-npm-1.3.0-hash.patch` (yarn) → { name, version }.
const patchTarget = (file) => {
  const stem = file.replace(/\.patch$/, '').split('++').at(-1);
  const plus = /^(@[^+]+\+)?([^+]+)\+([^+]+)/.exec(stem);
  if (plus) return { name: `${(plus[1] ?? '').replace('+', '/')}${plus[2]}`, version: plus[3] };
  const yarn = /^(.+?)-npm-(\d[\w.]*)-/.exec(stem);
  const [, name, version] = yarn ?? /^(@?[^@]+)(?:@(.+))?$/.exec(stem) ?? [null, stem];
  return { name: name.replace('__', '/').replace(yarn ? /^(@[^-/]+)-/ : /$^/, '$1/'), version };
};

// { overrides: [{ name, version, source }], patches: [{ name, version?, source: the patch file }],
//   exact: [{ name, version, source }], saveExact } (saveExact: most dependencies are exact, a policy and not a
// list of pins, so exact stays empty).
export const detectPins = (root, packages) => {
  const pnpm = parseYaml(readText(root, 'pnpm-workspace.yaml'));
  const overrides = [
    ...packages.flatMap(({ dir, pkg }) =>
      [['overrides', pkg.overrides], ['resolutions', pkg.resolutions], ['pnpm.overrides', pkg.pnpm?.overrides]].flatMap(([field, value]) => flatOverrides(value).map((row) => ({ ...row, source: `${inDir(dir, 'package.json')} ${field}` }))),
    ),
    ...flatOverrides(pnpm.overrides).map((row) => ({ ...row, source: 'pnpm-workspace.yaml overrides' })),
  ].filter((row) => !row.version.startsWith('patch:'));
  const patches = ['patches', '.yarn/patches'].flatMap((dir) => filesIn(join(root, dir)).filter((name) => name.endsWith('.patch')).map((name) => ({ ...patchTarget(name), source: `${dir}/${name}` })));
  const all = packages.flatMap(({ dir, pkg }) => Object.entries({ ...pkg.devDependencies, ...pkg.dependencies }).map(([name, version]) => ({ name, version, source: inDir(dir, 'package.json') })));
  const exact = uniqueBy(all.filter((row) => EXACT.test(row.version)), (row) => `${row.name} ${row.version}`);
  const registry = all.filter((row) => /^[~^]?\d/.test(row.version)).length;
  const saveExact = /^\s*save-exact\s*=\s*true/m.test(readText(root, '.npmrc')) || (registry >= 8 && all.filter((row) => EXACT.test(row.version)).length > registry / 2);
  return { overrides, patches, exact: saveExact ? [] : exact, saveExact };
};

// ── Guard seeds ─────────────────────────────────────────────────────────────────────────────────────────────

const literalPattern = (text) => text.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');

// The command pattern of one e2e entry, matched as guard.mjs matches: on the command without its npx or `pnpm exec`; yarn stays.
const e2ePattern = (entry) => {
  const command = entry.command.replace(/^(?:npx|pnpm exec|yarn|bunx)\s+/, '');
  if (entry.target) return `^(?:yarn\\s+)?nx\\s(?:.*\\s)?${literalPattern(entry.target)}(?=[\\s:]|$)`;
  if (entry.file) return `^(?:node|tsx|ts-node|bun|deno|bash|sh|zsh|python3?)\\s(?!.*--check).*${literalPattern(entry.file)}(?=\\s|$)`;
  if (entry.script) {
    const where = entry.dir ? `(?=.*${literalPattern(basename(entry.dir))}(?:\\s|$))` : '';
    return `^(?:npm|pnpm|yarn|bun)\\s${where}(?:.*\\s)?${literalPattern(entry.script)}(?=\\s|$)`;
  }
  const target = /^nx run-many -t (\S+)/.exec(command)?.[1];
  if (target) return `^(?:yarn\\s+)?nx\\s.*(?:^|[\\s:,])${literalPattern(target)}(?=[\\s:,]|$)`;
  const [program, sub] = command.split(' ');
  return `^(?:yarn\\s+)?${literalPattern(program)}\\s+${literalPattern(sub)}\\b`;
};

// What asks first in this project, as `guards.ask` and `guards.files` of config.json take it: the e2e entries, the
// deploy, store and migration commands of the tools it is set up with (a --dry-run passes), its env files, CI
// files and migrations. { ask: [{ pattern, reason }], files: [glob] }.
export const detectGuardSeeds = ({ e2e, release }) => {
  const guardOf = (table, tool) => table.find(([name]) => name === tool)?.[2];
  const rows = [
    ...e2e.map((entry) => ({ pattern: e2ePattern(entry), reason: `starts the e2e suite (${entry.source})` })),
    ...release.deployTools.map((item) => ({ pattern: guardOf(DEPLOY_TOOLS, item.tool), reason: `deploys with ${item.tool} (${item.source})` })),
    ...release.stores.map((item) => ({ pattern: guardOf(STORES, item.tool), reason: `builds or releases with ${item.tool} (${item.source})` })),
    ...release.migrations.map((item) => ({ pattern: guardOf(MIGRATIONS, item.tool), reason: `changes a database (${item.path})` })),
  ].filter((row) => row.pattern);
  const ask = uniqueBy(rows, (row) => row.pattern).map((row) => ({ ...row, pattern: row.reason.startsWith('starts') ? row.pattern : `^(?!.*--dry-run)${row.pattern.slice(1)}` }));
  const ci = [...new Set(release.ciFiles)];
  const files = [...(release.envFiles.length ? ['.env*'] : []), ...ci, ...release.migrations.map((item) => `${item.path}/**`)];
  return { ask, files: [...new Set(files)] };
};

// The project's name in the manifest of its language, for one without a package.json.
const manifestName = (root) => {
  const pyproject = readText(root, 'pyproject.toml');
  const module = /^module\s+(\S+)/m.exec(readText(root, 'go.mod'))?.[1];
  return tomlValue(pyproject, 'project', 'name') ?? tomlValue(pyproject, 'tool.poetry', 'name') ?? module?.replace(/\/v\d+$/, '').split('/').at(-1) ?? tomlValue(readText(root, 'Cargo.toml'), 'package', 'name');
};

// The source folders of one that only wrap others: a Python package alone under src, Go's cmd, internal and pkg.
const unwrapped = (root, dirs, go) =>
  dirs.flatMap((dir) => {
    const wraps = (dirs.length === 1 && existsSync(join(root, dir, '__init__.py'))) || (go && /^(?:cmd|internal|pkg)$/.test(basename(dir)));
    const inside = wraps ? listDirs(join(root, dir)).map((name) => join(dir, name)) : [];
    return inside.length ? inside : [dir];
  });

// The folders a project map lists: each workspace (or the root) with its source folders one level down.
export const detectFolders = (root, workspaces, pkg) => {
  const units = workspaces.length ? workspaces : [''];
  return units.map((dir) => {
    const own = readJson(join(root, dir, 'package.json'));
    const src = ['src', 'app', 'lib'].find((name) => isDir(join(root, dir, name)));
    return {
      path: dir || '.',
      name: own?.name ?? (dir ? basename(dir) : pkg?.name ?? manifestName(root) ?? basename(root)),
      description: own?.description ?? '',
      children: unwrapped(root, listDirs(join(root, dir, src ?? '')).map((name) => join(dir, src ?? '', name)), existsSync(join(root, dir, 'go.mod'))).slice(0, 20),
    };
  });
};

const names = (dir, filter = () => true) =>
  isDir(dir) ? readdirSync(dir).filter((name) => !name.startsWith('.') && filter(name)).sort() : [];

// The Claude setup the project already has. hecpack never changes it; the preview names what overlaps.
export const detectClaude = (root) => {
  const claudeMd = ['CLAUDE.md', '.claude/CLAUDE.md'].filter((file) => existsSync(join(root, file)));
  const settings = ['.claude/settings.json', '.claude/settings.local.json']
    .map((file) => ({ file, json: readJson(join(root, file)) }))
    .filter(({ json }) => json);
  const hookEvents = [...new Set(settings.flatMap(({ json }) => Object.keys(json.hooks ?? {})))];
  const enabledPlugins = Object.fromEntries(
    settings.flatMap(({ json }) => Object.entries(json.enabledPlugins ?? {})),
  );
  return {
    claudeMd,
    agents: names(join(root, '.claude/agents'), (name) => name.endsWith('.md')).map((name) => name.slice(0, -3)),
    skills: names(join(root, '.claude/skills')),
    rules: names(join(root, '.claude/rules')),
    hookEvents,
    enabledPlugins,
    mcp: Object.keys(readJson(join(root, '.mcp.json'))?.mcpServers ?? {}),
    hecpack: existsSync(join(root, '.claude/hecpack/config.json')),
  };
};

const TEST_NAME = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export const detect = (root, catalog) => {
  const pkg = readJson(join(root, 'package.json'));
  const workspaces = findWorkspaces(root, pkg);
  const techs = detectTechs(root, workspaces, catalog);
  const packages = ['', ...workspaces].map((dir) => ({ dir, pkg: readJson(join(root, dir, 'package.json')) })).filter((item) => item.pkg);
  const tree = readTree(root);
  const ci = readCi(root);
  const e2e = detectE2E(root, pkg, techs, workspaces);
  const release = detectRelease(root, packages, workspaces, tree, ci);
  return {
    root,
    name: pkg?.name ?? manifestName(root) ?? basename(root),
    packageManager: packageManager(root),
    workspaces,
    techs,
    validation: detectValidation(root, pkg, techs),
    checks: detectChecks(root, pkg, workspaces, ci),
    e2e,
    e2eFacts: detectE2EFacts(root, tree),
    i18n: detectI18n(root, packages, tree),
    design: detectDesign(root, packages, tree),
    release,
    hasTests: tree.files.some((path) => TEST_NAME.test(path) || OTHER_TEST.test(path)),
    pins: detectPins(root, packages),
    guardSeeds: detectGuardSeeds({ e2e, release }),
    folders: detectFolders(root, workspaces, pkg),
    claude: detectClaude(root),
    docs: findDocs(root, workspaces),
    layout: readLayout(root, workspaces),
  };
};

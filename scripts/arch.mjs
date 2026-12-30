#!/usr/bin/env node
// /hecpack:arch: the project's import graph against its architecture rules, with the project's own
// TypeScript as the parser. Read-only, except --adopt after the user accepted architecture.md.
//
//   node arch.mjs [--project <dir>]               the audit summary as JSON (rules from architecture.md,
//                                                 else inferred from folder names, with the proposed block)
//   node arch.mjs --check [<file> …]              the rule breaks and signals, of the given files only when
//                                                 named; exit 1 when an error is left
//   node arch.mjs --check --changed [<path> …]    of git's uncommitted files (under the paths given)
//   node arch.mjs --check --diff <range> [<path> …]   of a git range's files: main, a..b, a...b
//   node arch.mjs --check --fast <file> …         only the rules a file answers by itself, its imports and its folder,
//                                                 while editing; goes with --changed and --diff too
//   node arch.mjs --adopt                         loads .claude/hecpack/architecture.md with the code rules
//                                                 through the context map
//
// The project is the git work tree of the working directory (or --project); paths are relative to the
// working directory. What each file holds is kept between runs, by content, in --out <dir> (the plugin's data
// folder; without it CLAUDE_PLUGIN_DATA or a temporary folder).

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { audit } from './lib/arch/audit.mjs';
import { createFacts } from './lib/arch/cache.mjs';
import { readChanges } from './lib/arch/changes.mjs';
import { buildGraph } from './lib/arch/graph.mjs';
import { factsOf } from './lib/arch/facts.mjs';
import { check, fileTier, inferRules, proposeLimits, readRules, SEVERITY } from './lib/arch/rules.mjs';
import { hasContracts } from './lib/arch/moduleContract.mjs';
import { createProjectChecks } from './lib/arch/project.mjs';
import { signals } from './lib/arch/signals.mjs';
import { CODE_FILE, createSources } from './lib/code/source.mjs';
import { readTree } from './lib/code/tree.mjs';
import { loadTypeScript, ts, TYPESCRIPT_MISSING } from './lib/code/typescript.mjs';
import { findWorkspaces, readJson } from './lib/detect.mjs';
import { findDocs } from './lib/docs.mjs';
import { readLayout } from './lib/layout.mjs';
import { jsonEdited, stampJson } from './lib/plan.mjs';

export const ARCHITECTURE = '.claude/hecpack/architecture.md';
const CHECK_LIMIT = 40;
// Before any rules are accepted the contracts of the feature notes are held all the same.
const ONLY_CONTRACTS = Object.fromEntries(Object.keys(SEVERITY).map((rule) => [rule, rule === 'module-contract']));

const workTree = (cwd) => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};

export const parseOptions = (argv, workingDir = process.cwd()) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      check: { type: 'boolean', default: false },
      changed: { type: 'boolean', default: false },
      diff: { type: 'string' },
      fast: { type: 'boolean', default: false },
      adopt: { type: 'boolean', default: false },
      project: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (values.changed && values.diff !== undefined) throw new Error('give either --changed or --diff');
  if ((values.changed || values.diff !== undefined) && !values.check) throw new Error('--changed and --diff go with --check');
  if (values.fast && !(values.check && (positionals.length || values.changed || values.diff !== undefined))) {
    throw new Error('--fast goes with --check and the files to check, or --changed or --diff');
  }
  const cwd = realpathSync(workingDir);
  const root = realpathSync(resolve(cwd, values.project ?? workTree(cwd) ?? cwd));
  const paths = positionals.map((path) => relative(root, resolve(cwd, path)).split('\\').join('/'));
  const range = values.changed ? 'HEAD' : values.diff;
  return { root, mode: values.adopt ? 'adopt' : values.check ? 'check' : 'audit', paths, range, fast: values.fast, out: values.out && resolve(cwd, values.out) };
};

const hasCode = (tree) => tree.files.some((path) => CODE_FILE.test(path));
const NO_CODE = 'the import-graph rules read only JavaScript and TypeScript, and this project has none; only locale-parity and doc-paths apply';

const open = (root) => {
  const workspaces = findWorkspaces(root, readJson(join(root, 'package.json')));
  const layout = readLayout(root, workspaces);
  return { root, workspaces, layout, tree: readTree(root) };
};

const load = (base, out) => {
  const { root, layout, tree } = base;
  const source = createSources(root);
  const { facts, save, parsed } = createFacts({ root, source, dir: out });
  const graph = buildGraph({ root, layout, tree, source, imports: (path) => facts(path).imports });
  return { ...base, graph, facts, save, parsed };
};

// The file tier reads the named files and what they lead to; the kept facts stay as they are, since a save writes
// only what a run read.
const loadFiles = (base, paths) => {
  const { root, layout, tree } = base;
  const source = createSources(root);
  const kept = new Map();
  const facts = (path) => {
    if (!kept.has(path)) kept.set(path, factsOf(source(path)));
    return kept.get(path);
  };
  const graph = buildGraph({ root, layout, tree, source, imports: (path) => facts(path).imports, only: new Set(paths) });
  return { ...base, graph, facts, save: () => {}, parsed: () => kept.size };
};

// The architecture docs the project already keeps, for the model to read before judging.
const architectureDocs = (root, workspaces) => {
  const docs = findDocs(root, workspaces).filter((doc) => doc.kind !== 'agent' && doc.kind !== 'skill');
  const named = docs.filter((doc) => /architect|structure|layer|project-map|boundar/i.test(doc.path));
  return named.slice(0, 4).map((doc) => `${doc.path} (${doc.lines} lines)`);
};

export const runAudit = (root, { out } = {}) => {
  const started = Date.now();
  const base = open(root);
  if (!hasCode(base.tree)) {
    const breaks = {};
    for (const { rule, file, line, target, note } of createProjectChecks(base).run({ rules: readRules(root) ?? {} })) {
      const row = (breaks[rule] ??= { count: 0, top: [] });
      row.count += 1;
      if (row.top.length < 10) row.top.push(`${line ? `${file}:${line}` : file}${target ? ` → ${target}` : ''} (${note})`);
    }
    return { note: NO_CODE, breaks, docs: architectureDocs(root, base.workspaces) };
  }
  if (!(ts ?? loadTypeScript(root))) throw new Error(TYPESCRIPT_MISSING);
  const project = load(base, out);
  const { workspaces, layout, tree, graph } = project;
  const accepted = readRules(root);
  const limits = proposeLimits(graph);
  const rules = accepted ?? { ...inferRules(layout, tree, graph), limits };
  const summary = audit({ graph, layout, rules, source: accepted ? ARCHITECTURE : 'inferred from folder names', signals: [...signals({ ...project, rules }), ...createProjectChecks(project).run({ ...project, rules })] });
  project.save();
  return {
    ...summary,
    docs: [...(existsSync(join(root, '.claude/hecpack/project-map.md')) ? ['.claude/hecpack/project-map.md'] : []), ...architectureDocs(root, workspaces)],
    ...(accepted ? (accepted.limits ? {} : { proposedLimits: limits }) : { proposedRules: rules }),
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
};

// → { exitCode, lines, parsed }: one line per break, errors first; parsed counts the files read anew. range: the
// files git shows as changed since it, under paths when given; else paths, or the whole project. Without a
// TypeScript to parse with only the translations and the docs are checked, and a line says so. fast: the file tier.
// Without accepted rules only module-contract runs, on the layers the folder names give, where a note holds a contract.
export const runCheck = (root, paths, { range, out, fast = false } = {}) => {
  const written = readRules(root);
  if (!written && (fast || !hasContracts(root))) return { exitCode: 0, lines: [`arch: no rules yet (${ARCHITECTURE}); /hecpack:arch proposes them`] };
  const changes = readChanges(root, { range, paths });
  if (range && !changes) throw new Error('--changed and --diff need a git work tree; name the files instead');
  const base = open(root);
  const checks = createProjectChecks(base);
  const touched = range ? changes.files.filter((path) => CODE_FILE.test(path) || checks.concerns(path)) : paths.length ? paths : undefined;
  const gone = touched ? [...new Set([...paths, ...(changes?.net.keys() ?? [])])].filter((path) => !existsSync(join(root, path))) : [];
  if (touched && !touched.length && !gone.length) return { exitCode: 0, lines: ['arch: no changed code files'] };
  const code = hasCode(base.tree);
  const project = code && (ts ?? loadTypeScript(root)) ? (fast ? loadFiles(base, touched) : load(base, out)) : null;
  if (!written && !project) return { exitCode: 0, lines: [`arch: the contracts of the feature notes were not checked: ${code ? TYPESCRIPT_MISSING : NO_CODE}`] };
  const accepted = !written ? { ...inferRules(base.layout, base.tree, project.graph), rules: ONLY_CONTRACTS } : fast ? fileTier(written) : written;
  const found = [
    ...(project && written ? [...check(project.graph, accepted, { paths: touched }), ...signals({ ...project, rules: accepted, paths: touched, changes, growth: !!range })] : []),
    ...checks.run({ ...project, rules: accepted, paths: touched, gone }),
  ].sort(
    (a, b) => (SEVERITY[a.rule] === SEVERITY[b.rule] ? 0 : SEVERITY[a.rule] === 'error' ? -1 : 1),
  );
  project?.save();
  const errors = found.filter((item) => SEVERITY[item.rule] === 'error').length;
  const lines = found
    .slice(0, CHECK_LIMIT)
    .map((item) => `${SEVERITY[item.rule]} ${item.rule}: ${item.line ? `${item.file}:${item.line}` : item.file}${item.target ? ` → ${item.target}` : ''} (${item.note})`);
  if (found.length > CHECK_LIMIT) lines.push(`… and ${found.length - CHECK_LIMIT} more`);
  lines.push(`arch: ${errors} errors, ${found.length - errors} warnings, ${touched ? `${touched.length} files checked` : project ? `${project.graph.nodes.size} files` : 'the whole project'}`);
  if (!code) lines.push(`arch: ${NO_CODE}`);
  else if (!project) lines.push(`arch: only locale-parity${fast ? '' : ' and doc-paths'} ran; the other rules: ${TYPESCRIPT_MISSING}`);
  if (!written) lines.push(`arch: no rules yet (${ARCHITECTURE}): only the contracts of the feature notes were checked`);
  if (fast) lines.push('arch: --fast left out cycles, callers, unused exports, indexes and docs; the check without it holds them');
  return { exitCode: errors ? 1 : 0, lines, parsed: project?.parsed() ?? 0 };
};

// architecture.md joins the code sessions and the agents that write or review code in the context map, after stack.md.
export const runAdopt = (root) => {
  if (!existsSync(join(root, ARCHITECTURE))) return { exitCode: 2, lines: [`arch: ${ARCHITECTURE} is not written yet`] };
  const file = join(root, '.claude/hecpack/context-map.json');
  if (!existsSync(file)) return { exitCode: 0, lines: [`arch: no context map; ${ARCHITECTURE} loads once /hecpack:init has set the project up`] };
  const text = readFileSync(file, 'utf8');
  const map = JSON.parse(text);
  const lists = [
    ...['code', 'small'].map((type) => map.types?.[type]),
    ...['hecpack:builder', 'hecpack:reviewer', 'hecpack:slice-reviewer'].map((agent) => map.agents?.[agent]),
  ].filter(Array.isArray);
  let added = 0;
  for (const list of lists) {
    if (list.includes(ARCHITECTURE)) continue;
    const at = list.indexOf('.claude/hecpack/stack.md');
    list.splice(at < 0 ? list.length : at + 1, 0, ARCHITECTURE);
    added += 1;
  }
  // A map nobody edited stays a generated one, which the next /hecpack:init may refresh.
  if (added) writeFileSync(file, jsonEdited(text) ? `${JSON.stringify(map, null, 2)}\n` : stampJson(map));
  return { exitCode: 0, lines: [added ? `arch: ${ARCHITECTURE} added to ${added} lists of the context map` : `arch: ${ARCHITECTURE} is already in the context map`] };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`arch: ${error.message}`);
    process.exit(2);
  }
  if (options.mode === 'adopt') {
    const { exitCode, lines } = runAdopt(options.root);
    console.log(lines.join('\n'));
    process.exit(exitCode);
  }
  try {
    if (options.mode === 'check') {
      const { exitCode, lines } = runCheck(options.root, options.paths, options);
      console.log(lines.join('\n'));
      process.exitCode = exitCode;
    } else {
      console.log(JSON.stringify(runAudit(options.root, options), null, 1));
    }
  } catch (error) {
    console.error(`arch: ${error.message}`);
    process.exitCode = 2;
  }
}

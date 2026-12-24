#!/usr/bin/env node
// /hecpack:init: sets a project up at one level. Without --write it only prints the plan (each file with its
// action and diff), so the skill can show it and ask; with --write it writes the files.
//
//   node init.mjs --project <dir> --level lite|standard|deep [--techs id,id] [--rules path,path]
//                 [--modules queue,claims] [--without designer,e2e-runner] [--budget full|balanced|light] [--fable] [--code-mode] [--panes]
//                 [--lang <code>]
//                 [--live no|clients|server|both] [--design <text>|none] [--verify <text>]
//                 [--source-language <code>] [--keywords "design=word,word;coord=word"] [--write] [--force] [--json]
//
// What is left out comes from the config an earlier run wrote. --live: what is out and has to keep working (writes
// release.md); --design: where approved design lives, none for no source; --verify: how the user checks a change;
// --source-language: the language the texts are written in first, when the code does not say; --keywords: the
// user's own words that load a type of the context map.
// --rules: documents for the context hook. One that does not exist yet is planned as written by the skill, and an
// error with --write; one Claude Code loads by itself (CLAUDE.md, .claude/rules/ without paths) is dropped with a note.
// --modules: turns on the parts for several sessions in one folder (`modules` in config.json turns them off).
// --budget: which models the agents run on, by the user's plan (AGENT_MODEL in lib/plan.mjs).
// --fable: the account has Fable, so the thinker, slice-reviewer and design lead run on it; full budget only.
// --code-mode: the user said yes to Code Mode: its env key goes into .claude/settings.local.json.
// --panes: standard and deep: the coding and reviewing roles run as Code Mode panes in herdr or tmux.
//
// Writing rules: a new file is created; CLAUDE.md gets its hecpack section added or replaced and nothing
// else in it changes. stack.md, project-map.md and release.md are merged by section: an edited or hand-written
// section stays, the rest is refreshed. config.json and context-map.json are written again until the user edits
// them, then kept unless --force; the backlog lists are kept even with --force.
// In a git repository that does not ignore tmp/ (handoff notes, review bundles, module state) .gitignore gets that
// one line at its end.
// Settings and permissions are never written: they come from the user's own environment. The one exception is
// the Code Mode env key in .claude/settings.local.json with --code-mode, merged into what is there.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentIds, BUDGETS, guardsText, LEVELS, LIVE_ANSWERS, loadedByClaudeCode, MODULES, plan } from './lib/plan.mjs';
import { analyze, checkTechs, drift, driftText, projectReader } from './lib/setup.mjs';

const list = (value) => String(value).split(',').map((item) => item.trim()).filter(Boolean);

// "design=entwurf,layout;coord=koordinator" → { design: [...], coord: [...] }
const wordLists = (value) =>
  Object.fromEntries(String(value).split(';').filter((part) => part.trim()).map((part) => {
    const [type, words] = part.split('=');
    if (!words) throw new Error(`--keywords takes type=word,word: ${part.trim()}`);
    return [type.trim(), list(words)];
  }));

export const parseArgs = (argv) => {
  const args = { level: undefined, lang: undefined, write: false, force: false, json: false, fable: false, codeMode: false, panes: false, techs: undefined, rules: [], modules: [], without: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (['--write', '--force', '--json', '--fable', '--panes'].includes(arg)) args[arg.slice(2)] = true;
    else if (arg === '--code-mode') args.codeMode = true;
    else if (arg.startsWith('--')) {
      const [, key, inline] = /^--([^=]+)(?:=([\s\S]*))?$/.exec(arg) ?? [null, arg.slice(2)];
      args[key] = inline ?? argv[++i];
    } else if (LEVELS.includes(arg)) args.level = arg;
  }
  if (args.level && !LEVELS.includes(args.level)) throw new Error(`--level must be one of ${LEVELS.join(', ')}`);
  if (args.live !== undefined && !LIVE_ANSWERS.includes(args.live)) throw new Error(`--live must be one of ${LIVE_ANSWERS.join(', ')}, not «${args.live}»`);
  if (args.budget !== undefined && !BUDGETS.includes(args.budget)) throw new Error(`--budget must be one of ${BUDGETS.join(', ')}, not «${args.budget}»`);
  args.sourceLanguage = args['source-language'];
  delete args['source-language'];
  if (args.sourceLanguage !== undefined && !/^[a-z]{2,3}(?:[-_][a-z\d]{2,8})*$/i.test(args.sourceLanguage)) throw new Error(`--source-language takes a language code such as en, de or pt-BR, not «${args.sourceLanguage}»`);
  if (args.keywords !== undefined) args.keywords = wordLists(args.keywords);
  if (args.techs !== undefined) args.techs = list(args.techs);
  args.rules = Array.isArray(args.rules) ? args.rules : list(args.rules);
  args.modules = Array.isArray(args.modules) ? args.modules : list(args.modules);
  args.without = agentIds(Array.isArray(args.without) ? args.without : list(args.without));
  return args;
};

const diffText = (path, before, after) => {
  const dir = join(resolve(process.env.TMPDIR ?? '/tmp'), 'hecpack-init-diff');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${process.pid}-${path.replace(/[^\w.-]/g, '_')}`);
  writeFileSync(file, after);
  const result = spawnSync('diff', ['-u', '--label', `a/${path}`, '--label', `b/${path}`, before ?? '/dev/null', file], { encoding: 'utf8' });
  return result.status > 1 ? '' : result.stdout;
};

// The .gitignore row of the plan, null outside git or when the repository's own rules cover tmp/ already.
const ignoreTmp = (root, readProject) => {
  const { status } = spawnSync('git', ['-c', 'core.excludesFile=/dev/null', 'check-ignore', '-q', 'tmp/handoff/note.md'], { cwd: root, stdio: 'ignore' });
  if (status !== 1) return null;
  const path = '.gitignore';
  const before = readProject(path);
  const eol = before?.includes('\r\n') ? '\r\n' : '\n';
  const content = `${before ?? ''}${before && !before.endsWith('\n') ? eol : ''}tmp/${eol}`;
  return { path, content, id: 'gitignore', note: 'add tmp/ to .gitignore: handoff notes, review bundles and module state live there', action: before === undefined ? 'create' : 'update', locked: false };
};

export const init = (args) => {
  const analysis = analyze(args);
  const { root, detection, sources, saved } = analysis;
  checkTechs(detection, args.techs);
  const level = args.level ?? (LEVELS.includes(saved.level) ? saved.level : analysis.recommended.level);
  const readProject = projectReader(root);
  const rules = args.rules.map((rule) => relative(root, resolve(root, rule)).split(sep).join('/'));
  const rulesLoaded = (rules.length ? rules : saved.rules ?? []).filter((rule) => loadedByClaudeCode(rule, readProject));
  const rulesToWrite = rules.filter((rule) => !rulesLoaded.includes(rule) && !existsSync(join(root, rule)));
  if (args.write && rulesToWrite.length) throw new Error(`rule file not found: ${rulesToWrite.join(', ')}; write it before the run with --write`);
  const date = (args.date ?? new Date().toISOString()).slice(0, 10);
  const { live, design, verify, sourceLanguage, keywords, force } = args;
  const ignore = ignoreTmp(root, readProject);
  const files = [...plan({
    detection, sources, level, language: args.lang, techIds: args.techs, rules, modules: args.modules, without: args.without, budget: args.budget, fable: args.fable, codeMode: args.codeMode, panes: args.panes, live, design, verify, sourceLanguage, keywords, force, readProject, date,
  }), ...(ignore ? [ignore] : [])].map((file) => {
    const before = readProject(file.path);
    return {
      ...file,
      diff: file.action === 'same' ? '' : diffText(file.path, before === undefined ? undefined : join(root, file.path), file.content),
      result: file.action === 'same' ? 'same' : file.locked ? 'kept' : args.write ? 'written' : file.action,
    };
  });
  if (args.write) {
    for (const file of files) {
      if (file.result !== 'written') continue;
      const target = join(root, file.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.content);
    }
  }
  const planned = JSON.parse(files.find((file) => file.id === 'config').content);
  return {
    root,
    level,
    recommended: analysis.recommended,
    techs: planned.techs,
    rules: planned.rules,
    rulesToWrite,
    rulesLoaded,
    modules: MODULES.filter((id) => planned.modules?.[id]),
    without: planned.without ?? [],
    budget: planned.budget,
    fable: planned.fable,
    codeMode: args.codeMode,
    panes: planned.panes,
    live: planned.answers?.live,
    guards: planned.guards,
    written: args.write,
    // Before: what this run refreshes. After: what is left, in sections and files kept as edited.
    drift: args.write ? drift(root, detection) : analysis.drift,
    files: files.map(({ content, ...rest }) => rest),
  };
};

export const summary = (result) => {
  const lines = [
    `hecpack ${result.written ? 'set up' : 'plan for'} ${result.root} at the ${result.level} level${result.level === result.recommended.level ? ' (recommended)' : ` (recommended: ${result.recommended.level})`}.`,
  ];
  for (const file of result.files) {
    const counts = file.result === 'same' ? '' : ` (+${(file.diff.match(/^\+[^+]/gm) ?? []).length}/-${(file.diff.match(/^-[^-]/gm) ?? []).length})`;
    lines.push(`- ${file.result}: ${file.path}${counts}; ${file.note}`);
  }
  for (const rule of result.rulesToWrite) lines.push(`- to be written by the skill: ${rule}; loaded with the code rules, and needed before --write`);
  if (result.rulesLoaded.length) lines.push(`Left out of the context map, since Claude Code loads them by itself: ${result.rulesLoaded.join(', ')}.`);
  const kept = result.files.filter((file) => file.result === 'kept');
  if (kept.length) lines.push(`Kept as they are (edited since generation; --force overwrites all but the backlog lists): ${kept.map((file) => file.path).join(', ')}.`);
  for (const file of result.files) {
    if (file.keptSections) lines.push(`Sections of ${file.path} kept as edited, though the project now reads differently (--force overwrites): ${file.keptSections.join(', ')}.`);
  }
  lines.push(`Agent models: the ${result.budget} budget${result.fable ? ', with Fable' : ''}.${result.modules.length ? ` Modules on: ${result.modules.join(', ')}.` : ''}${result.panes ? ' Panes on.' : ''}`);
  const guards = guardsText(result.guards);
  if (guards) lines.push(`Guards in config.json, beside the built-in ones: ${guards}.`);
  if (result.drift.length) lines.push(driftText(result.drift));
  if (!result.written) lines.push('Nothing was written: run again with --write to apply.');
  return lines.join('\n');
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = init(args);
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(summary(result));
      if (!args.write) for (const file of result.files) if (file.diff) console.log(`\n${file.diff}`);
    }
  } catch (error) {
    console.error(`hecpack init: ${error.message}`);
    process.exit(1);
  }
}

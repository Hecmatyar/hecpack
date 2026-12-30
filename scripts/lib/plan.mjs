// What /init would write into a project for one level, as file contents. Nothing here touches the disk:
// the preview writes these into its own folder, /init into the project.

import { createHash } from 'node:crypto';
import { EN, fill } from './i18n.mjs';
import { describeLayout } from './layout.mjs';
import { available } from './sources.mjs';

export const LEVELS = ['lite', 'standard', 'deep'];

// The page strings (scripts/i18n/en.json) are the one source of these texts, so a translation covers them.
export const LEVEL_INFO = EN.preview.info;
const NOTES = EN.preview.notes;

const HOME = '.claude/hecpack';
const RELEASE = `${HOME}/release.md`;
const PATTERNS_INDEX = `${HOME}/patterns/README.md`;
const core = (file) => `hecpack:core/${file}`;

// ── What is generated and what the user edited ──────────────────────────────────────────────────────────────

const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

// A generated section carries `<!-- hecpack:<hash> -->` under its heading: the hash of its text without that line
// and without blank lines (a formatter moves those). `loose` also leaves the descriptions of folder lines out: they
// are filled in by hand and carried over, so they are no edit.
const MARK = /^<!-- hecpack:([0-9a-f]{12}) -->[ \t]*\n?/m;
const FOLDER_LINE = /^(- `[^`\n]+`:)[ \t]*(.*)$/gm;
const sectionHash = (text, loose) => hashOf((loose ? text.replace(FOLDER_LINE, '$1') : text).replace(MARK, '').replace(/[ \t]+$/gm, '').replace(/\n{2,}/g, '\n').trim());

const splitSections = (text) => {
  const [head, ...rest] = text.split(/^(?=## )/m);
  return { head: head.trimEnd(), sections: rest.map((part) => ({ title: /^## (.*)/.exec(part)[1].trim(), text: part.trimEnd() })) };
};
const joinSections = ({ head, sections }) => `${[head, ...sections.map((item) => item.text)].filter(Boolean).join('\n\n')}\n`;

export const markSections = (text, { loose = false } = {}) => {
  const { head, sections } = splitSections(text);
  return joinSections({ head, sections: sections.map((item) => ({ ...item, text: item.text.replace(/\n|$/, `\n<!-- hecpack:${sectionHash(item.text, loose)} -->\n`) })) });
};

// A generated file over the one in the project: a section that still matches its hash is replaced (or dropped when
// nothing generates it any more), an edited or hand-written one stays where it is, a new one goes after the section
// it follows in the generated file. → { text, kept: titles of the sections whose generated text was not taken }
export const mergeSections = (before, after, { loose = false } = {}) => {
  const old = splitSections(before.replaceAll('\r\n', '\n'));
  const fresh = splitSections(after);
  const next = new Map(fresh.sections.map((item) => [item.title, item]));
  const kept = [];
  const sections = old.sections.flatMap((item) => {
    const own = next.get(item.title);
    if (MARK.exec(item.text)?.[1] === sectionHash(item.text, loose)) return own ? [own] : [];
    if (own && sectionHash(own.text, loose) !== sectionHash(item.text, loose)) kept.push(item.title);
    return [item];
  });
  fresh.sections.forEach((item, at) => {
    if (sections.some((other) => other.title === item.title)) return;
    const earlier = fresh.sections.slice(0, at).map((other) => other.title);
    const place = sections.findLastIndex((other) => earlier.includes(other.title));
    // Without one of its neighbours it goes to the end, after what the user wrote.
    sections.splice(place === -1 ? sections.length : place + 1, 0, item);
  });
  // The generated preamble takes the new date only when something under it changed.
  const undated = (head) => head.replace(/\d{4}-\d\d-\d\d/g, '');
  const changed = sections.length !== old.sections.length || sections.some((item, at) => item.text !== old.sections[at].text);
  const text = joinSections({ head: !old.head || (changed && undated(old.head) === undated(fresh.head)) ? fresh.head : old.head, sections });
  return { text: before.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text, kept };
};

// The titles of the sections whose text differs between two versions of a file, blank lines and the preamble aside.
export const changedSections = (before, after) => {
  const [old, fresh] = [before, after].map((text) => new Map(splitSections(text.replaceAll('\r\n', '\n')).sections.map((item) => [item.title, sectionHash(item.text)])));
  return [...new Set([...old.keys(), ...fresh.keys()])].filter((title) => old.get(title) !== fresh.get(title));
};

// A generated JSON file carries the hash of its other keys in `$hash`, whatever the formatting.
export const stampJson = ({ $hash, ...value }) => `${JSON.stringify({ ...value, $hash: hashOf(JSON.stringify(value)) }, null, 2)}\n`;
export const jsonEdited = (text) => {
  try {
    const { $hash, ...value } = JSON.parse(text);
    return $hash !== hashOf(JSON.stringify(value));
  } catch {
    return true;
  }
};

// The hecpack agents a level gets, by stack. Lite: the checker (the session codes itself). Standard and deep:
// the builder plans and codes, the reviewer reviews M tasks, the thinker finds causes and fits new features,
// the slice-reviewer serves /hecpack:slice-review; the design lead and the designer when the stack has a UI
// technology, the e2e runner when it has an e2e suite. `without` leaves the
// optional ones out when the user keeps another plugin's agent or skill for that job (the audit finds those);
// leaving the designer out leaves the design lead with it, since it only writes specs for the designer.
export const OPTIONAL_AGENTS = ['hecpack:designer', 'hecpack:e2e-runner'];
export const LEFT_OUT_WITH = { 'hecpack:designer': ['hecpack:design-lead'] };

export const agentIds = (names = []) => {
  const ids = names.map((name) => (name.startsWith('hecpack:') ? name : `hecpack:${name}`));
  const wrong = ids.filter((id) => !OPTIONAL_AGENTS.includes(id));
  if (wrong.length) throw new Error(`only ${OPTIONAL_AGENTS.join(' and ')} can be left out, not ${wrong.join(', ')}`);
  return ids;
};

const leftOut = (without) => without.flatMap((id) => [id, ...(LEFT_OUT_WITH[id] ?? [])]);

export const agentsFor = (level, techs, without = []) => {
  const agents = ['hecpack:checker'];
  if (level === 'lite') return agents;
  agents.push('hecpack:builder', 'hecpack:reviewer', 'hecpack:thinker', 'hecpack:slice-reviewer');
  if (techs.some((tech) => tech.covers.includes('ui'))) agents.push('hecpack:design-lead', 'hecpack:designer');
  if (techs.some((tech) => tech.covers.includes('e2e'))) agents.push('hecpack:e2e-runner');
  const out = leftOut(without);
  return agents.filter((agent) => !out.includes(agent));
};

const contextMap = ({ level, rules = [], agentList = ['hecpack:checker'], architecture = false, ui = false, release = false, words = {}, panes = false }) => {
  // The accepted architecture (/hecpack:arch) rides with the stack wherever code is written or reviewed.
  const stack = `${HOME}/stack.md`;
  const arch = architecture ? [`${HOME}/architecture.md`] : [];
  const map = `${HOME}/project-map.md`;
  // The code rules: with the UI ones when the stack has a UI. A live project's release rules and facts go to the
  // same readers and to the session that orchestrates them.
  const code = [core('code.md'), ...(ui ? [core('ui.md')] : [])];
  const live = release ? [core('release.md'), RELEASE] : [];
  const lite = level === 'lite';
  // Lite: the session codes, so it carries the code rules. Above it the session orchestrates: it gets the
  // whole workflow, and the code rules go to the agents that write, plan or review code.
  const types = {
    q: [core('session.md'), stack],
    docs: [core('session.md')],
    code: lite
      ? [core('session.md'), `${core('workflow.md')}#Triage`, ...code, stack, ...arch, ...live, ...rules]
      : [core('session.md'), core('workflow.md'), stack, ...arch, ...live, map, ...rules],
  };
  const tags = { q: 'q', docs: 'docs', code: 'code', s: 'code', m: 'code' };
  // Above lite an [S] prompt is a small change the session makes itself (workflow.md § Small tasks): the
  // orchestrating set plus the code rules the builder would have had.
  if (!lite) {
    types.small = [core('session.md'), core('workflow.md'), ...code, stack, ...arch, ...live, map, ...rules];
    tags.s = 'small';
  }
  const keywords = {};
  if (agentList.includes('hecpack:designer')) {
    types.design = [core('session.md'), `${core('workflow.md')}#Design`, stack, ...rules];
    tags.design = 'design';
    keywords.design = ['design', 'mockup'];
  }
  // An e2e task is a code task: the code set already holds the workflow's § E2E and the stack's e2e commands.
  if (agentList.includes('hecpack:e2e-runner')) tags.e2e = 'code';
  // Above lite a code session takes the coordinator role itself when no platform coordinator runs and
  // splitting pays, and may run as a chain of chats; deep adds audit fix batches and the explicit [coord] session.
  if (!lite) {
    types.small.push(`${core('coordination.md')}#Chain of chats`);
    types.code.push(`${core('coordination.md')}#Chain of chats`, `${core('coordination.md')}#Sub-sessions and the coordinator`);
  }
  if (level === 'deep') types.code.push(`${core('coordination.md')}#Audit fix batches`);
  if (level === 'deep') {
    types.coord = [core('session.md'), core('workflow.md'), core('coordination.md'), stack, map];
    tags.coord = 'coord';
    keywords.coord = ['coordinate', 'coordinator', 'sub-sessions'];
  }
  // Panes (`panes` in the config): the sessions that orchestrate learn how to run the roles in Code Mode.
  if (panes && !lite) for (const type of ['code', 'small', 'coord']) types[type]?.push(core('panes.md'));
  // The user's words for a type, in their language (config.json `keywords`).
  for (const [type, own] of Object.entries(words)) {
    if (types[type]) keywords[type] = [...new Set([...(keywords[type] ?? []), ...own])];
  }
  const search = `${core('session.md')}#Search and reading`;
  const codeRules = [...code, search, stack, ...arch, ...live, ...(lite ? [] : [map]), ...rules];
  const agents = {
    'hecpack:checker': [stack],
    // Claude Code's own agents: whatever they write follows the code rules; Explore only locates code.
    'general-purpose': [...code, search, stack, ...live, ...(lite ? [] : [map])],
    Plan: [...code, search, stack, ...live, ...(lite ? [] : [map])],
    Explore: [search, stack, ...(lite ? [] : [map])],
  };
  for (const agent of ['hecpack:builder', 'hecpack:reviewer', 'hecpack:slice-reviewer']) {
    if (agentList.includes(agent)) agents[agent] = codeRules;
  }
  // The index of the pattern docs: sessions create it as they go, so it is listed before it exists and the hook
  // skips it until then.
  for (const agent of ['hecpack:builder', 'hecpack:reviewer']) {
    if (agentList.includes(agent)) agents[agent] = [...codeRules, PATTERNS_INDEX];
  }
  if (agentList.includes('hecpack:thinker')) agents['hecpack:thinker'] = [search, stack, map];
  if (agentList.includes('hecpack:design-lead')) agents['hecpack:design-lead'] = [stack, map, ...rules];
  if (agentList.includes('hecpack:designer')) agents['hecpack:designer'] = [stack, map, ...rules];
  if (agentList.includes('hecpack:e2e-runner')) agents['hecpack:e2e-runner'] = [`${stack}#E2E`];
  return {
    $comment: 'Generated by hecpack. Files injected by its context hook: per prompt type (a tag like [S], [M], [q], [docs] picks it; untagged prompts get `untagged`) and per agent. `hecpack:` paths live in the plugin, the rest in this project; add your own rule files to the lists.',
    limit: 10000,
    untagged: 'code',
    tags,
    keywords,
    types,
    agents,
  };
};

// Model and effort per agent, by alias (never a pinned id), one column per budget (`budget` in the config, asked
// at /init). An agent file's frontmatter holds its `full` column; below it a call names its row's model and effort,
// and the agent-model hook says which. `risky` is the second choice, for a large or risky task (workflow.md § Models).
export const BUDGETS = ['full', 'balanced', 'light'];
const HAIKU = { model: 'haiku' };
const SONNET = { model: 'sonnet' };
const SONNET_HIGH = { model: 'sonnet', effort: 'high' };
const OPUS_HIGH = { model: 'opus', effort: 'high' };
const OPUS_XHIGH = { model: 'opus', effort: 'xhigh' };
const BUILDER_EFFORTS = ['high', 'xhigh'];
const AGENT_MODEL = {
  'hecpack:checker': { full: SONNET, balanced: HAIKU, light: HAIKU },
  // high by default; xhigh for a large or risky task, picked by the call's effort.
  'hecpack:builder': { full: { ...OPUS_HIGH, efforts: BUILDER_EFFORTS }, balanced: { ...SONNET_HIGH, risky: OPUS_XHIGH }, light: { ...SONNET_HIGH, efforts: BUILDER_EFFORTS } },
  'hecpack:reviewer': { full: OPUS_XHIGH, balanced: OPUS_HIGH, light: SONNET_HIGH },
  'hecpack:thinker': { full: OPUS_XHIGH, balanced: OPUS_HIGH, light: SONNET_HIGH },
  'hecpack:slice-reviewer': { full: OPUS_XHIGH, balanced: OPUS_HIGH, light: SONNET_HIGH },
  'hecpack:design-lead': { full: OPUS_XHIGH, balanced: OPUS_HIGH, light: SONNET_HIGH },
  'hecpack:designer': { full: { model: 'opus', models: ['opus', 'sonnet'] }, balanced: SONNET, light: SONNET },
  'hecpack:e2e-runner': { full: SONNET, balanced: HAIKU, light: HAIKU },
};
// With Fable on the account (`fable` in the config, at the full budget only) these run on it, falling back to
// their `full` column while its limit is out.
export const FABLE_AGENTS = ['hecpack:thinker', 'hecpack:slice-reviewer', 'hecpack:design-lead'];

export const modelRow = (agent, { budget = 'full', fable = false } = {}) => {
  const row = AGENT_MODEL[agent][budget];
  return fable && FABLE_AGENTS.includes(agent) ? { model: 'fable', fallback: row } : row;
};

// Context thresholds, and the builder's call limits. A value up to 1 is a share of the point where Claude Code
// compacts the context (compactionPoint in scripts/hooks/context-size.mjs), so a threshold fires before the
// compaction on any model; a larger one is tokens, the user's own override. A project may add `window`, its
// auto-compact window in tokens, when the hooks cannot know it (set with /autocompact, or a gateway's model).
// On a 1M model with the default compaction (about 367k): 231k, 184k, 202k, 184k, 184k and 301k.
export const THRESHOLDS = {
  freshSession: 0.63,
  coordinatorClear: 0.5,
  builderFollowUp: 0.55,
  // The go-ahead on a PLAN codes its first piece in the same builder up to here: where the SPLIT check also asks
  // whether one piece still fits before the checkpoint.
  builderPlan: 0.5,
  builderSplitCalls: 50,
  builderPartialCalls: 80,
  // The agent-context hook tells a subagent its real context at these: the builder's SPLIT check before its
  // first edit, and every agent's checkpoint (PARTIAL, or a report with what it has) before auto-compaction.
  builderSplit: 0.5,
  agentCheckpoint: 0.82,
};

// The guard hook (scripts/hooks/guard.mjs), each on unless the config sets it to false: userRuns asks before an
// e2e run, an app build or release, a deploy or migration, a simulator or emulator boot and a dependency change; manifests asks
// before an edit of a manifest, lockfile or native project file (a version bump passes); readOnlyAgents keeps
// the reviewing agents from writing in the project; destructiveGit asks before git that can discard uncommitted
// work (stash, reset, checkout, clean, rebase, a forced delete) and refuses it to a subagent.
// `ask` ({ pattern, reason } rows for commands) and `files` (globs) are the project's own lists, seeded in a new
// config from what detection found (guardSeeds) and the user's from then on.
export const GUARDS = { userRuns: true, manifests: true, readOnlyAgents: true, destructiveGit: true, ask: [], files: [] };

// The parts for parallel sessions in one folder (scripts/hooks/queue.mjs and claims.mjs), off until `init --modules`
// or the user turns one on; `queueLanes` ({ pattern, lane } rows) are the project's own lanes beside checks, e2e and build.
export const MODULES = Object.keys(EN.preview.moduleInfo);
const MODULE_DEFAULTS = { ...Object.fromEntries(MODULES.map((id) => [id, false])), queueLanes: [] };

// The config the project has, {} without one: what an earlier run chose and the user changed since. A run without
// an answer takes it from here.
export const savedSetup = (readProject) => {
  try {
    return JSON.parse(readProject(`${HOME}/config.json`) ?? '{}') ?? {};
  } catch {
    return {};
  }
};

// Claude Code loads these by itself, so the context hook must not load them again: the project's CLAUDE.md files
// and the files of .claude/rules/ without `paths`.
export const loadedByClaudeCode = (path, readProject) => {
  if (['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'].includes(path)) return true;
  if (!/^\.claude\/rules\/.*\.md$/.test(path)) return false;
  const text = readProject(path);
  return text !== undefined && !/^paths:/m.test(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '');
};

export const BACKLOG_DIR = `${HOME}/backlog/`;

const config = ({ level, language, techs, rules = [], agentList, without = [], budget = 'full', fable = false, format = false, panes = false, guards = GUARDS, modules = MODULE_DEFAULTS, techsLeftOut = [], answers = {}, keywords = {} }) => ({
  $comment: 'Generated by hecpack. level and language are yours to change. budget: the column of the model table agentModels was written from (full, balanced or light; /hecpack:init --budget changes it). fable: the account has Fable (while its limit is out, the Fable agents are called without a model override and run on their fallback; no edit needed). agentModels: the model and effort an Agent call may pick per agent (the agent-model hook enforces it; `fallback` is the model a Fable agent runs on while Fable is out, `risky` the one for a large or risky task). thresholds: context sizes, up to 1 a share of the point where the context is compacted, above 1 tokens (freshSession: a session proposes a fresh one; coordinatorClear: a coordinator asks to clear its context, a sub-session finishes its part; builderFollowUp and builderPlan: a follow-up or the go-ahead on a plan goes to a fresh builder past them; builderSplit and agentCheckpoint: an agent hears its context) and the builder\'s call limits; add window, in tokens, when you set the auto-compact window with /autocompact or run a model behind a gateway. contextReminders: remind a session past freshSession, and one that started agents or sessions past coordinatorClear, and tell it the builder thresholds in tokens. guards: the hooks that ask before what only you start or approve (userRuns, manifests) or before git that can discard uncommitted work (destructiveGit; refused to a subagent), and keep the reviewing and design agents read-only (readOnlyAgents); false turns one off; ask: this project\'s own commands to ask before, [{ "pattern": "<regex>", "reason": "<why>" }]; files: globs of files whose edit asks first (.env*, .github/workflows/**). modules: for several sessions in one folder; queue: checks, e2e runs and builds wait for their lane, one at a time (queueLanes: your own lanes, [{ "pattern": "<regex>", "lane": "<name>" }], lane none leaves a command out); claims: an edit of a file another session claimed is refused. format: run the project\'s own formatters on each edited file and eslint --fix at the end of a turn. panes: the builder, reviewer, thinker, slice-reviewer and design-lead run as separate Code Mode sessions in herdr or tmux (context-map.json loads core/panes.md for them); panePermissionMode: the permission mode those start in (auto by default). without: the hecpack agents this project leaves to another plugin. techsLeftOut: found, but not wanted in stack.md. answers: what /init asked (live, design, where \"none\" is no approved source, verify, sourceLanguage); the next run takes them from here. keywords: your own words that load a type of the context map, { "design": ["entwurf"] }. $hash tells an edited file from a generated one: an edited one is kept by the next /init.',
  level,
  language,
  budget,
  fable,
  thresholds: THRESHOLDS,
  contextReminders: level !== 'lite',
  guards,
  modules,
  format,
  panes: panes && level !== 'lite',
  paths: { backlog: BACKLOG_DIR },
  agentModels: Object.fromEntries(agentList.map((agent) => [agent, modelRow(agent, { budget, fable })])),
  ...(without.length ? { without: leftOut(without) } : {}),
  techs: techs.map((tech) => tech.id),
  ...(techsLeftOut.length ? { techsLeftOut } : {}),
  rules,
  ...(Object.keys(answers).length ? { answers } : {}),
  keywords,
});

// The backlog (session.md § Backlog owns its rules): the README says what each file is; the lists start empty
// and are the user's from then on, so even --force never overwrites them. A new project gets no improvements.md; one an
// earlier version wrote is never touched, and the README goes on naming it while it is there.
const backlogFiles = ({ improvements }) => [
  {
    name: 'README.md',
    keep: false,
    content: [
      '# Backlog',
      '',
      'What is known but not done yet, in git; every session reads these files and appends only what it cannot fix now: a finding is fixed in the task that finds it.',
      '',
      ...(improvements ? ['- `improvements.md`: «could be better» and «could be simpler» in code, tools and tests; it only shrinks (no new entries: a task does what it finds or asks).'] : []),
      '- `tech-debt.md`: what a task could not fix now: deferred fixes, known gaps, workarounds, version-blocked bumps, items waiting on an account or a deploy.',
      '- `checks.md`: manual checks only you can make (a device, an account, a look), with the exact steps and what should happen; deleted once you confirm one or a passing e2e covers it.',
      '- `plans.md`: plans written and not carried out yet, a link to each.',
      '',
      "When to write, the line format of each file and when an item is deleted are hecpack's rules (`core/session.md` § Backlog), loaded into every session. You run refactoring and debt sessions from these files.",
      '',
    ].join('\n'),
  },
  { name: 'tech-debt.md', keep: true, content: '# Tech debt\n' },
  { name: 'checks.md', keep: true, content: '# Checks\n' },
  { name: 'plans.md', keep: true, content: '# Plans\n' },
];

// The level to propose: deep for a monorepo with several workspaces (long tasks, parallel sessions pay off),
// standard when there is a real stack to keep in shape, lite for a small project with no tests yet.
export const recommendLevel = (detection) => {
  const ids = new Set(detection.techs.map((tech) => tech.id));
  const monorepo = ['nx', 'turborepo', 'pnpm-workspaces'].some((id) => ids.has(id)) || detection.workspaces.length >= 3;
  if (monorepo) return { level: 'deep', reason: 'a monorepo with several workspaces: long tasks and parallel sessions pay off' };
  const tests = detection.hasTests || ['jest', 'vitest', 'pytest', 'playwright', 'cypress', 'maestro'].some((id) => ids.has(id));
  if (detection.techs.length >= 3 || tests) return { level: 'standard', reason: `a real stack${tests ? ' with tests' : ''}: the builder with its review and the project map pay off` };
  return { level: 'lite', reason: 'a small project: rules, triage and checks are enough to start' };
};

// Code Mode (Claude Code's experimental REPL: reads, checks and edits run as one script that prints only what
// the next step needs) is turned on by an environment variable of the claude process, which a plugin cannot
// set. On the user's yes at /init (`--code-mode`) it goes into the project's local settings, the user's own
// file that is not committed: only that key is added, everything else in the file is kept. The one exception to
// «hecpack never writes settings»; no permission or git policy is ever written.
export const CODE_MODE_SETTINGS = '.claude/settings.local.json';
export const CODE_MODE_ENV = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';

export const withCodeMode = (text) => {
  let settings = {};
  if (text !== undefined && text.trim()) {
    try {
      settings = JSON.parse(text);
    } catch {
      throw new Error(`${CODE_MODE_SETTINGS} is not valid JSON; fix it or run without --code-mode`);
    }
  }
  return `${JSON.stringify({ ...settings, env: { ...(settings.env ?? {}), [CODE_MODE_ENV]: '1' } }, null, 2)}\n`;
};

// A project linted or formatted by one of these gets `format: true`: the format hook then runs its own
// formatters on each edited file (only those it configures, as /hecpack:move does).
const FORMAT_TECHS = ['eslint', 'biome', 'prettier'];

const SOURCE_LINE = {
  pack: (source) => `hecpack pack ${source.id}`,
  plugin: (source) => `plugin ${source.id}${source.enabled ? ' (on)' : ''}`,
  docs: () => 'context7',
  'local-skill': (source) => `local skill ${source.id}/SKILL.md`,
};

const code = (text) => `\`${text}\``;
const upTo = (items, limit) => (items.length > limit ? [...items.slice(0, limit), `${items.length - limit} more`] : items).join(', ');
const unique = (items) => [...new Set(items)];
const groupBy = (items, keyOf) => {
  const groups = new Map();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return [...groups];
};

// `validate.mjs` takes every bullet of § Validation for a command to run on each change, and one with a word like
// these for a slow suite: so only the root's checks are bullets, and a source that would mark one is left out.
const SLOW_WORD = /\b(?:slow|integration|emulators?)\b/i;
const STATIC_KINDS = ['typecheck', 'lint', 'format', 'test'];
const kindsOfCheck = (check) => check.split(' + ').map((name) => ({ vet: 'typecheck', 'check-types': 'typecheck' })[name] ?? name);

const validationLines = ({ validation, checks }) => {
  const lines = [];
  const where = (item) => (item.job ? `CI job ${item.job} in ${item.file}` : `${item.hook} in ${item.file}`);
  const elsewhere = [...(checks?.ci ?? []), ...(checks?.hooks ?? [])];
  for (const item of validation) {
    const kinds = kindsOfCheck(item.check);
    const also = unique(elsewhere.filter((row) => row.kinds.some((kind) => kinds.includes(kind))).map(where)).filter((text) => !SLOW_WORD.test(text));
    lines.push(`- ${item.check}: ${code(item.command)}${item.scoped ? `; one project: ${code(item.scoped)}` : ''} (from ${item.source}${also.length ? `; also ${upTo(also, 3)}` : ''}).`);
  }
  if (!validation.length) lines.push('- No validation commands found. Add the typecheck, lint and test commands here.');
  if (!checks) return lines;
  const covered = new Set(validation.flatMap((item) => kindsOfCheck(item.check)));
  const inDir = (item) => (item.dir ? ` in ${code(item.dir)}` : '');
  const others = elsewhere.filter((item) => item.command && item.kinds.some((kind) => STATIC_KINDS.includes(kind)) && !item.kinds.some((kind) => covered.has(kind)));
  if (others.length) lines.push('', `Checked beside these: ${upTo(unique(others.map((item) => `${code(item.command)}${inDir(item)} (${where(item)})`)), 6)}.`);
  const own = checks.workspaces
    .map((item) => ({ dir: item.dir, names: unique([...item.scripts.map((script) => script.name), ...item.targets]) }))
    .filter((item) => item.names.length);
  if (own.length) lines.push('', `Scripts and targets of the workspaces: ${groupBy(own, (item) => upTo(item.names, 8)).map(([names, rows]) => `${upTo(rows.map((row) => code(row.dir)), 8)} (${names})`).join('; ')}.`);
  if (checks.oneCall) lines.push('', `All checks in one call, for a full run and not for every change: ${code(checks.oneCall.command)}${checks.oneCall.covers.length ? ` (${checks.oneCall.covers.join(', ')})` : ''}, from ${checks.oneCall.source}.`);
  if (checks.related.length) {
    const forms = groupBy(checks.related, (item) => item.command).map(([command, rows]) => `${code(command)} in ${upTo(rows.map((row) => (row.dir ? code(row.dir) : 'the root')), 10)}`);
    lines.push('', `Only the tests that reach a change: ${forms.join('; ')}; the paths are relative to that folder.`);
  }
  const full = [...checks.fullSuites.prePush.map((item) => ({ ...item, when: 'pre-push' })), ...checks.fullSuites.ci.map((item) => ({ ...item, when: 'CI' }))];
  if (full.length) {
    lines.push('', `Whole and slow suites already run elsewhere, so a task leaves them there and its report names them as not run: ${upTo(unique(full.map((item) => `${code(item.command)}${inDir(item)} (${item.when}, ${item.file}${item.slow ? ', slow' : ''})`)), 6)}.`);
  }
  return lines;
};

const NEEDS = {
  server: (item) => `${item.command ? `the server ${code(item.command)}` : 'a server'}${item.url ? ` at ${item.url}` : item.port ? ` on port ${item.port}` : ''}, set in ${item.source}`,
  url: (item) => `the app at ${item.url} (${item.source})`,
};

const e2eLines = ({ e2e, e2eFacts }) => {
  const lines = [...e2e]
    .sort((a, b) => (b.runner === 'custom') - (a.runner === 'custom'))
    .map((item) => `- ${code(item.command)}${item.platforms?.length ? `, ${item.platforms.join(' and ')}` : ''}${item.scoped ? `; one project: ${code(item.scoped)}` : ''} (from ${item.source}).`);
  if (!e2eFacts) return lines;
  const tagged = (rows) => groupBy(rows, (item) => `${item.runner}, ${item.source}`).map(([from, items]) => `${items.map((item) => item.tag).sort().join(', ')} (${from})`).join('; ');
  if (e2eFacts.levels.length) lines.push(`- Levels by tag: ${tagged(e2eFacts.levels)}.`);
  if (e2eFacts.areas.length) lines.push(`- Most used area tags: ${tagged(e2eFacts.areas)}.`);
  for (const [source, items] of groupBy(e2eFacts.projects, (item) => item.source)) lines.push(`- Projects: ${upTo(items.map((item) => item.name), 10)} (${source}).`);
  const emulators = groupBy(e2eFacts.needs.filter((item) => item.kind === 'emulator'), (item) => item.source)
    .map(([source, items]) => `the emulators ${items.map((item) => `${item.name}${item.port ? ` ${item.port}` : ''}`).join(', ')} (${source})`);
  const needs = [...e2eFacts.needs.filter((item) => NEEDS[item.kind]).map((item) => NEEDS[item.kind](item)), ...emulators];
  if (needs.length) lines.push(`- What must be up: ${needs.join('; ')}.`);
  return lines;
};

const versioned = (item) => `${item.name}${item.version ? ` ${item.version}` : ''} (${item.source})`;

const localizationLines = (i18n, answer) => {
  const answered = answer && `- Source language: ${answer} (the user's answer).`;
  if (!i18n) return answered ? [answered] : [];
  const lines = [];
  if (i18n.libraries.length) lines.push(`- Library: ${i18n.libraries.map(versioned).join(', ')}.`);
  for (const [languages, rows] of groupBy(i18n.folders, (item) => item.languages.join(', '))) {
    lines.push(`- Texts: ${upTo(rows.map((row) => `${code(row.shape)}${row.keys ? ` (${row.keys} keys)` : ''}`), 6)}; languages: ${languages}.`);
  }
  if (answered) lines.push(answered);
  else lines.push(i18n.sourceLanguage ? `- Source language: ${i18n.sourceLanguage.language} (${i18n.sourceLanguage.source}).` : '- Source language: the code does not say; ask the user once and write it here.');
  lines.push(i18n.tests.length ? `- The languages are compared by ${upTo(i18n.tests.map(code), 3)}: run it after a text change.` : '- No test compares the languages: check by hand that a new key is in every one.');
  return lines;
};

const designLines = (design, home, lead) => {
  const lines = [];
  if (design?.tokens.length) lines.push(`- Tokens: ${upTo(design.tokens.map((item) => `${code(item.path)} (${item.tool ? `${item.tool} ` : ''}${{ config: 'config', theme: 'theme code', css: 'CSS variables' }[item.kind]})`), 6)}.`);
  if (design?.libraries.length) lines.push(`- UI library: ${design.libraries.map(versioned).join(', ')}.`);
  if (design?.icons.length || design?.iconFolders.length) lines.push(`- Icons: ${upTo([...design.icons.map(versioned), ...design.iconFolders.map(code)], 6)}.`);
  if (design?.sharedUi.length) lines.push(`- Shared UI: ${design.sharedUi.map((item) => code(item.path)).join(', ')}.`);
  if (design?.storybook) lines.push(`- Storybook: ${code(design.storybook.source)}.`);
  if (design?.figma.length) lines.push(`- Figma: ${upTo(design.figma.map((item) => `${item.url} (${item.source})`), 5)}.`);
  if (home === 'none') lines.push(`- No approved design source${lead ? ': the design-lead proposes one' : ''}.`);
  else if (home) lines.push(`- Approved design lives in: ${home}.`);
  else if (lines.length) lines.push('- Approved design: its home is not named yet; /hecpack:init asks for it, or write it here.');
  return lines;
};

const pinLines = (pins) => {
  if (!pins) return [];
  const row = (item) => `${item.name}${item.version ? ` ${item.version}` : ''}`;
  const bySource = (items) => groupBy(items, (item) => item.source).map(([source, rows]) => `${upTo(rows.map(row), 15)} (${source})`).join('; ');
  const lines = [];
  if (pins.overrides.length) lines.push(`- Overrides: ${bySource(pins.overrides)}.`);
  if (pins.patches.length) lines.push(`- Patched packages: ${upTo(pins.patches.map((item) => `${row(item)} (${code(item.source)})`), 10)}.`);
  if (pins.exact.length) lines.push(`- Exact versions: ${bySource(pins.exact)}.`);
  if (pins.saveExact) lines.push('- Every dependency is saved with its exact version (the policy here, not a list of pins).');
  return lines.length ? ['These move only on purpose: a task that changes one names the reason, and a patch is made again for the new version.', '', ...lines] : [];
};

// Whether a project without an e2e suite has a UI worth one, and the tools for its platforms.
const NATIVE = ['expo', 'react-native', 'swift'];
export const e2eAdvice = (techs) => {
  const native = techs.some((tech) => NATIVE.includes(tech.id));
  const web = techs.some((tech) => tech.covers.includes('ui') && (native ? ['next', 'vite', 'vue', 'nuxt', 'svelte', 'sveltekit', 'angular', 'astro', 'solid'].includes(tech.id) : true));
  return { ui: web || native, tools: web && native ? 'Playwright for web, Maestro for mobile' : native ? 'Maestro' : 'Playwright' };
};

const stackMd = ({ detection, techs, sources, date, rules = [], answers = {}, agentList = [] }) => {
  const byTech = Object.fromEntries(sources.map((item) => [item.tech, item.sources]));
  const js = detection.techs.some((tech) => ['typescript', 'javascript'].includes(tech.id));
  const context7 = sources.some((item) => item.sources.some((source) => source.kind === 'docs' && available(source)));
  const lines = [
    '# Stack',
    '',
    `Generated by hecpack on ${date} from the project's files. Keep it current: a task that changes the stack updates this file. The next /hecpack:init refreshes the sections nobody edited; facts of your own go into a section of their own.`,
    '',
    '## Technologies',
    '',
    ...techs.map((tech) => {
      const list = (byTech[tech.id] ?? []).filter(available).map((source) => SOURCE_LINE[source.kind](source));
      return `- ${tech.label}${tech.version ? ` ${tech.version}` : ''} (${tech.kind}).${list.length ? ` Sources: ${list.join('; ')}.` : ''}`;
    }),
    '',
    '## Validation',
    '',
    ...validationLines(detection),
  ];
  const section = (title, body) => {
    if (body.length) lines.push('', `## ${title}`, '', ...body);
  };
  if (detection.validation.length) {
    lines.push('', 'Run the narrowest command that covers the changed files (only the tests the change reaches, where the runner can pick them); the whole suite only when the change touches what tests share (the runner\'s config, test setup, a global mock, a dependency).');
  }
  lines.push('', '## E2E', '');
  if (detection.e2e.length) {
    lines.push(...e2eLines(detection), '', `E2E runs on the user's request${agentList.includes('hecpack:e2e-runner') ? ', in the `hecpack:e2e-runner` agent (its own context, a short failure report)' : ''}. A new screen or main action gets its smoke check in the same task; a change to UI text or test ids updates the tests of that area.`);
  } else {
    const { ui, tools } = e2eAdvice(techs);
    lines.push(
      ui
        ? `- No e2e suite found. Worth adding when the UI stabilizes: ${tools}; a smoke level first (every screen opens, every main action once), deeper levels on request. Add the command here; the next /hecpack:init finds the suite${agentList.includes('hecpack:builder') ? ' and adds the agent that runs it' : ''}.`
        : '- No e2e suite found; none needed for a project without UI unless it serves an API worth a contract test.',
    );
  }
  section('Localization', localizationLines(detection.i18n, answers.sourceLanguage));
  section('Design', designLines(detection.design, answers.design, agentList.includes('hecpack:design-lead')));
  section('Pins', pinLines(detection.pins));
  if (answers.verify) section('Verification', [`How the user checks a change: ${answers.verify}.`]);
  if (detection.layout && js) lines.push('', ...describeLayout(detection.layout));
  lines.push(
    '',
    '## Docs',
    '',
    `The installed versions above may be newer than your knowledge. For a library API, ${context7
      ? `check the docs of that version (context7: resolve-library-id, then query-docs) or the installed package's source${js ? ' in `node_modules`' : ''}; never memory.`
      : `read the source and types of the installed version${js ? ' (`node_modules/<package>` for npm packages)' : ''}; never memory. The context7 MCP server is not set up; adding it gives the current docs.`}`,
  );
  if (rules.length) {
    lines.push('', '## Project rules', '', 'Rule files of this project the context hook also loads for code tasks, the builder and the reviewer (listed in `context-map.json`):', '');
    for (const rule of rules) lines.push(`- \`${rule}\``);
  }
  const gaps = techs.filter((tech) => (byTech[tech.id] ?? []).some((source) => source.kind === 'local-skill' && !available(source)));
  if (gaps.length) {
    lines.push('', '## Gaps', '', 'No rules yet for these; until a skill (`.claude/skills/<technology>/SKILL.md`) covers them, follow the existing code in the same area:', '');
    for (const tech of gaps) lines.push(`- ${tech.label}: ${tech.covers.filter((slot) => slot !== 'docs' && slot !== 'validation').join(', ')}.`);
  }
  return `${lines.join('\n')}\n`;
};

// Folder descriptions already written are carried over.
const projectMapMd = ({ detection, date, before = '' }) => {
  const written = new Map([...before.replaceAll('\r\n', '\n').matchAll(FOLDER_LINE)].map(([, head, text]) => [head, text.trim()]));
  const lines = [
    '# Project map',
    '',
    `Generated by hecpack on ${date}. One line per folder: what lives there and what must not. Fill in the empty descriptions; a task that adds, renames or removes a folder listed here updates this file.`,
  ];
  for (const unit of detection.folders) {
    lines.push('', `## ${unit.path} (${unit.name})`, '');
    if (unit.description) lines.push(unit.description, '');
    if (!unit.children.length) lines.push('- (no subfolders)');
    for (const child of unit.children) lines.push(`- \`${child}\`: ${written.get(`- \`${child}\`:`) ?? ''}`.trimEnd());
  }
  return `${lines.join('\n')}\n`;
};

// ── release.md ──────────────────────────────────────────────────────────────────────────────────────────────

const LIVE = {
  clients: ['Clients already out: every version a user has installed or open, or a consumer depends on, keeps working.'],
  server: ['A server with production data: what is stored stays readable, and running clients keep their API.'],
};
LIVE.both = [...LIVE.clients, ...LIVE.server];
export const LIVE_ANSWERS = ['no', ...Object.keys(LIVE)];

const VERSIONING = {
  changesets: 'a change that ships adds a changeset; the tool bumps the versions',
  'release-please': 'versions and changelog come from the commit messages; never bumped by hand',
  'semantic-release': 'versions come from the commit messages; never bumped by hand',
  goreleaser: 'a version is a git tag, set by the user',
  changelog: 'a change that ships adds its line',
};

const releaseMd = ({ release, live, date }) => {
  const from = (item) => `${item.tool} (${item.source})`;
  const { environments, envFiles, deployTools, stores, deployJobs, migrations, versioning, published } = release;
  const lines = [
    '# Release',
    '',
    `Generated by hecpack on ${date}: the facts behind its release rules. A task that ships a release, adds an environment or changes a deploy updates this file; the next /hecpack:init refreshes the sections nobody edited.`,
    '',
    '## What is live',
    '',
    ...LIVE[live].map((text) => `- ${text}`),
  ];
  if (published.length) lines.push(`- Published packages: ${upTo(published.map((item) => `${item.name} (${item.source})`), 10)}.`);
  if (stores.length) lines.push(`- App builds and stores: ${stores.map(from).join(', ')}.`);
  lines.push('', '## Environments', '');
  for (const [source, items] of groupBy(environments, (item) => item.source)) lines.push(`- ${items.map((item) => item.name).join(', ')} (${source}).`);
  if (envFiles.length) lines.push(`- Env files, whose values never go into a reply, a report or a doc: ${upTo(envFiles.map(code), 12)}.`);
  if (!environments.length) lines.push('- No environment is named in the project files; add their names here, never their values.');
  lines.push('- An agent may touch: none. Name an environment here to allow it.');
  lines.push('', '## Deploys', '', 'Every deploy, release and migration of a live environment is started by the user; the report lists the steps a change needs, in the order below.', '');
  if (deployTools.length) lines.push(`- Deploy tools: ${deployTools.map(from).join(', ')}.`);
  if (migrations.length) lines.push(`- Migrations: ${migrations.map((item) => (item.tool === 'migrations' ? code(item.path) : `${item.tool} in ${code(item.path)}`)).join(', ')}.`);
  for (const item of deployJobs) lines.push(`- CI deploys: job ${item.job}${item.environment ? ` to ${item.environment}` : ''} (${item.file}), by ${code(item.by)}.`);
  if (!deployTools.length && !migrations.length && !deployJobs.length) lines.push('- No deploy tool found; write how it is deployed here.');
  const deployables = deployTools.length + stores.length + published.length + (migrations.length ? 1 : 0);
  if (deployables > 1) lines.push('- Order: first what only widens on the data side (access rules, indexes, migrations), then the server code, then the clients. What narrows goes last, once no supported client needs it.');
  lines.push('', '## Versions', '');
  for (const item of versioning) lines.push(`- ${from(item)}${VERSIONING[item.tool] ? `: ${VERSIONING[item.tool]}` : ''}.`);
  if (stores.length) lines.push('- Store versions and build numbers move with a release, by the user.');
  if (!versioning.length && !stores.length) lines.push('- No versioning tool found: the user moves versions.');
  return `${lines.join('\n')}\n`;
};

// What a new config.json asks before, in one phrase; '' when detection found nothing of the project's own.
export const guardsText = ({ ask, files }) =>
  [ask.length && `asks before what ${ask.map((item) => item.reason).join('; ')}`, files.length && `asks before an edit of ${files.join(', ')}`].filter(Boolean).join(', and ');

export const CLAUDE_SECTION_HEADING = '## hecpack';

const claudeSection = (level) =>
  [
    CLAUDE_SECTION_HEADING,
    '',
    `This project uses the hecpack plugin at the ${level} level. Its rules load automatically through its hooks from \`${HOME}/context-map.json\`; the project's own specifics (stack, validation, folders) live in \`${HOME}/\`. Keep them there rather than in this file.`,
    '',
    '### Compact instructions',
    '',
    "When compacting, keep: the user's task in their words and every decision or correction they made (with the options they rejected); the triage class, the builder's behavior list and plan, and the departures from it with their reasons; the files changed so far and what is left; open questions to the user; the validation status (what passed, what failed with its error line); the ids of subagents still to continue (the builder, the reviewer, the thinker, the design lead) and of background sessions; the paths of this task's briefs and reports in `tmp/handoff/`. Drop file contents, search output and full logs: they are read again from disk.",
    '',
  ].join('\n');

const withSection = (text, section) => {
  const start = text.indexOf(`\n${CLAUDE_SECTION_HEADING}\n`);
  if (start === -1) return `${text.replace(/\n*$/, '\n')}\n${section}`;
  const end = text.indexOf('\n## ', start + 1);
  return `${text.slice(0, start + 1)}${section}${end === -1 ? '' : text.slice(end)}`;
};

export const warnings = (claude) => {
  const out = [];
  const contextHooks = claude.hookEvents.filter((event) => ['UserPromptSubmit', 'SubagentStart', 'SessionStart'].includes(event));
  if (contextHooks.length) {
    const values = { events: contextHooks.join(', ') };
    out.push({ id: 'hooks', values, text: fill(EN.preview.warn.hooks, values) });
  }
  const clash = claude.agents.filter((name) => ['builder', 'reviewer', 'thinker', 'checker'].includes(name));
  if (clash.length) {
    const values = { names: clash.join(', ') };
    out.push({ id: 'agents', values, text: fill(EN.preview.warn.agents, values) });
  }
  if (claude.hecpack) out.push({ id: 'existing', values: {}, text: EN.preview.warn.existing });
  return out;
};

// readProject(path) returns the project's current text of a file, or undefined. `rules` are the project's own
// rule files to load with the core (paths relative to the root); `modules` the MODULES to turn on. `live`,
// `design` (where approved design lives, or `none`), `sourceLanguage` (of the texts), `verify` (how the user checks a change) and `keywords` are /init's answers.
// What is not given comes from the config an earlier run left. A row's `locked` is true for a file that stays as the
// user has it, `keptSections` names the edited sections of a merged one; `force` writes both anew.
export const plan = ({ detection, sources, level, language, techIds, rules = [], modules = [], without = [], budget, fable = false, codeMode = false, panes = false, live, design, verify, sourceLanguage, keywords = {}, force = false, readProject, date }) => {
  for (const id of modules) if (!MODULES.includes(id)) throw new Error(`unknown module: ${id} (known: ${MODULES.join(', ')})`);
  const exists = (path) => readProject(path) !== undefined;
  const saved = savedSetup(readProject);
  const techsLeftOut = techIds ? detection.techs.map((tech) => tech.id).filter((id) => !techIds.includes(id)) : saved.techsLeftOut ?? [];
  if (!rules.length) rules = (saved.rules ?? []).filter(exists);
  rules = rules.filter((path) => !loadedByClaudeCode(path, readProject));
  if (!without.length) without = (saved.without ?? []).filter((id) => OPTIONAL_AGENTS.includes(id));
  budget ??= BUDGETS.includes(saved.budget) ? saved.budget : 'full';
  if (fable && budget !== 'full') throw new Error(`Fable goes with the full budget, not ${budget}`);
  fable = budget === 'full' && (fable || saved.fable === true);
  panes ||= saved.panes === true;
  language ??= saved.language ?? 'en';
  const line = (text) => text.replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  if (design && /^none$/i.test(line(design))) design = 'none';
  const given = Object.entries({ live, design, verify, sourceLanguage }).filter(([, value]) => value);
  const answers = { ...saved.answers, ...Object.fromEntries(given.map(([key, value]) => [key, line(value)])) };
  const words = { ...saved.keywords, ...keywords };
  const guards = { ...GUARDS, ...detection.guardSeeds, ...saved.guards };
  const turnedOn = { ...MODULE_DEFAULTS, ...saved.modules, ...Object.fromEntries(modules.map((id) => [id, true])) };
  const techs = detection.techs.filter((tech) => !techsLeftOut.includes(tech.id));
  const chosen = sources.filter((item) => techs.some((tech) => tech.id === item.tech));
  const claudeMd = detection.claude.claudeMd[0] ?? 'CLAUDE.md';
  const agentList = agentsFor(level, techs, without);
  const released = LIVE[answers.live] !== undefined;
  const merged = (path, text, more) => {
    const marked = markSections(text, more);
    const before = readProject(path);
    if (before === undefined || force) return { path, content: marked };
    const { text: content, kept } = mergeSections(before, marked, more);
    return { path, content, ...(kept.length && { keptSections: kept }) };
  };
  const files = [
    {
      path: `${HOME}/config.json`,
      content: stampJson(config({ level, language, techs, rules, agentList, budget, fable, panes, guards, modules: turnedOn, format: techs.some((tech) => FORMAT_TECHS.includes(tech.id)), without: without.filter((id) => agentsFor(level, techs).includes(id)), techsLeftOut, answers, keywords: words })),
      id: 'config',
      note: NOTES.config,
    },
    {
      path: `${HOME}/context-map.json`,
      content: stampJson(contextMap({
        level, rules, agentList, words, panes, architecture: exists(`${HOME}/architecture.md`), ui: techs.some((tech) => tech.covers.includes('ui')),
        // The file this run writes counts like one on disk; a «no» leaves an old file unread.
        release: released || (answers.live !== 'no' && exists(RELEASE)),
      })),
      id: 'contextMap',
      note: NOTES.contextMap,
    },
    { ...merged(`${HOME}/stack.md`, stackMd({ detection, techs, sources: chosen, date, rules, answers, agentList })), id: 'stack', note: NOTES.stack },
    ...(level === 'lite' ? [] : [{ ...merged(`${HOME}/project-map.md`, projectMapMd({ detection, date, before: readProject(`${HOME}/project-map.md`) }), { loose: true }), id: 'projectMap', note: NOTES.projectMap }]),
    ...(released ? [{ ...merged(RELEASE, releaseMd({ release: detection.release, live: answers.live, date })), id: 'release', note: NOTES.release }] : []),
    ...(level === 'lite' ? [] : backlogFiles({ improvements: exists(`${BACKLOG_DIR}improvements.md`) }).map((file) => ({ path: `${BACKLOG_DIR}${file.name}`, content: file.content, keep: file.keep, id: 'backlog', note: NOTES.backlog }))),
    { path: claudeMd, content: withSection(readProject(claudeMd) ?? '', claudeSection(level)), id: 'claudeMd', note: NOTES.claudeMd },
    ...(codeMode ? [{ path: CODE_MODE_SETTINGS, content: withCodeMode(readProject(CODE_MODE_SETTINGS)), id: 'codeMode', note: NOTES.codeMode }] : []),
  ];
  return files.map((file) => {
    const before = readProject(file.path);
    const action = before === undefined ? 'create' : before === file.content ? 'same' : 'update';
    const json = file.id === 'config' || file.id === 'contextMap';
    const edited = json ? jsonEdited(before) : file.id === 'backlog';
    return { ...file, action, locked: action === 'update' && (file.keep || (edited && !force)) };
  });
};

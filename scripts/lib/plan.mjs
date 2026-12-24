// What /init would write into a project for one level, as file contents. Nothing here touches the disk:
// the preview writes these into its own folder, /init into the project.

import { EN, fill } from './i18n.mjs';
import { describeLayout } from './layout.mjs';

export const LEVELS = ['lite', 'standard', 'deep'];

// The page strings (scripts/i18n/en.json) are the one source of these texts, so a translation covers them.
export const LEVEL_INFO = EN.preview.info;
const NOTES = EN.preview.notes;

const HOME = '.claude/hecpack';
const core = (file) => `hecpack:core/${file}`;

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

const contextMap = (level, rules = [], agentList = ['hecpack:checker'], architecture = false, panes = false) => {
  // The accepted architecture (/hecpack:arch) rides with the stack wherever code is written or reviewed.
  const stack = `${HOME}/stack.md`;
  const arch = architecture ? [`${HOME}/architecture.md`] : [];
  const map = `${HOME}/project-map.md`;
  const lite = level === 'lite';
  // Lite: the session codes, so it carries the code rules. Above it the session orchestrates: it gets the
  // whole workflow, and the code rules go to the agents that write, plan or review code.
  const types = {
    q: [core('session.md'), stack],
    docs: [core('session.md')],
    code: lite
      ? [core('session.md'), `${core('workflow.md')}#Triage`, core('code.md'), stack, ...arch, ...rules]
      : [core('session.md'), core('workflow.md'), stack, ...arch, map, ...rules],
  };
  const tags = { q: 'q', docs: 'docs', code: 'code', s: 'code', m: 'code' };
  // Above lite an [S] prompt is a small change the session makes itself (workflow.md § Small tasks): the
  // orchestrating set plus the code rules the builder would have had.
  if (!lite) {
    types.small = [core('session.md'), core('workflow.md'), core('code.md'), stack, ...arch, map, ...rules];
    tags.s = 'small';
  }
  const keywords = {};
  if (agentList.includes('hecpack:designer')) {
    types.design = [core('session.md'), `${core('workflow.md')}#Design`, stack, ...rules];
    tags.design = 'design';
    keywords.design = ['design', 'mockup', 'дизайн', 'макет'];
  }
  // An e2e task is a code task: the code set already holds the workflow's § E2E and the stack's e2e commands.
  if (agentList.includes('hecpack:e2e-runner')) tags.e2e = 'code';
  // Above lite a code session takes the coordinator role itself when no platform coordinator runs and
  // splitting pays; deep adds the chain of chats, audit fix batches and the explicit [coord] session.
  if (level === 'deep') types.code.push(`${core('coordination.md')}#Chain of chats`, `${core('coordination.md')}#Audit fix batches`);
  if (!lite) types.code.push(`${core('coordination.md')}#Sub-sessions and the coordinator`);
  if (level === 'deep') {
    types.coord = [core('session.md'), core('workflow.md'), core('coordination.md'), stack, map];
    tags.coord = 'coord';
    keywords.coord = ['coordinate', 'coordinator', 'sub-sessions'];
  }
  // Panes (`panes` in the config): the sessions that orchestrate learn how to run the roles in Code Mode.
  if (panes && !lite) for (const type of ['code', 'small', 'coord']) types[type]?.push(core('panes.md'));
  const search = `${core('session.md')}#Search and reading`;
  const codeRules = [core('code.md'), stack, ...arch, ...(lite ? [] : [map]), ...rules];
  const agents = {
    'hecpack:checker': [stack],
    // Claude Code's own agents: whatever they write follows the code rules; Explore only locates code.
    'general-purpose': [core('code.md'), search, stack, ...(lite ? [] : [map])],
    Plan: [core('code.md'), search, stack, ...(lite ? [] : [map])],
    Explore: [search, stack, ...(lite ? [] : [map])],
  };
  for (const agent of ['hecpack:builder', 'hecpack:reviewer', 'hecpack:slice-reviewer']) {
    if (agentList.includes(agent)) agents[agent] = codeRules;
  }
  if (agentList.includes('hecpack:thinker')) agents['hecpack:thinker'] = [stack, map];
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

// Model and effort per agent, by alias (never a pinned id). With Fable on the account (`fable` in the config,
// asked at /init) the thinker, slice-reviewer and design lead run on it, falling back to Opus at
// xhigh while its limit is out; without it they run on that fallback.
const AGENT_MODEL = {
  'hecpack:checker': { model: 'sonnet' },
  // high by default; xhigh for a large or risky task (workflow.md § Models), picked by the call's effort.
  'hecpack:builder': { model: 'opus', effort: 'high', efforts: ['high', 'xhigh'] },
  'hecpack:reviewer': { model: 'opus', effort: 'xhigh' },
  'hecpack:thinker': { model: 'opus', effort: 'xhigh' },
  'hecpack:slice-reviewer': { model: 'opus', effort: 'xhigh' },
  'hecpack:design-lead': { model: 'opus', effort: 'xhigh' },
  'hecpack:designer': { model: 'opus', models: ['opus', 'sonnet'] },
  'hecpack:e2e-runner': { model: 'sonnet' },
};
export const FABLE_AGENTS = ['hecpack:thinker', 'hecpack:slice-reviewer', 'hecpack:design-lead'];
const FABLE_FALLBACK = { model: 'opus', effort: 'xhigh' };

const modelRow = (agent, fable) => (fable && FABLE_AGENTS.includes(agent) ? { model: 'fable', fallback: FABLE_FALLBACK } : AGENT_MODEL[agent]);

// The defaults the builder and the session read; freshSession also drives the context-size hook (re-armed
// once the context falls back under about 150k).
export const THRESHOLDS = {
  freshSession: 230000,
  coordinatorClear: 180000,
  builderFollowUp: 200000,
  builderPlan: 150000,
  builderSplitCalls: 50,
  builderPartialCalls: 80,
  // The agent-context hook tells a subagent its real context at these: the builder's SPLIT check before its
  // first edit, and every agent's checkpoint (PARTIAL, or a report with what it has) before auto-compaction.
  builderSplit: 180000,
  agentCheckpoint: 300000,
};

// The guard hooks (hooks/guard-*.mjs), each on unless the config sets it to false: userRuns asks before an
// e2e run, an app build or release, a simulator or emulator boot and a dependency change; manifests asks
// before an edit of a manifest, lockfile or native project file (a version bump passes); readOnlyAgents keeps
// the reviewing agents from writing in the project.
export const GUARDS = { userRuns: true, manifests: true, readOnlyAgents: true };

export const BACKLOG_DIR = `${HOME}/backlog/`;

const config = ({ level, language, techs, rules = [], agentList, without = [], fable = false, format = false, panes = false }) => ({
  $comment: 'Generated by hecpack. level and language are yours to change. fable: the account has Fable (while its limit is out, the Fable agents are called without a model override and run on their fallback; no edit needed). agentModels: the model and effort an Agent call may pick per agent (the agent-model hook enforces it; `fallback` is the model a Fable agent runs on while Fable is out). thresholds: context sizes in tokens (freshSession: a session proposes a fresh one; coordinatorClear: a coordinator asks to clear its context, a sub-session finishes its part; builderFollowUp and builderPlan: a follow-up goes to a fresh builder past them) and the builder\'s call limits. contextReminders: remind once, at a prompt past freshSession, to continue in a fresh session. guards: the hooks that ask before what only you start or approve (userRuns, manifests) and keep the reviewing agents read-only; false turns one off. format: run the project\'s own formatters on each edited file and eslint --fix at the end of a turn. panes: the builder, reviewer, thinker, slice-reviewer and design-lead run as separate Code Mode sessions in herdr or tmux (context-map.json loads core/panes.md for them); panePermissionMode: the permission mode those start in (auto by default). without: the hecpack agents this project leaves to another plugin.',
  level,
  language,
  fable,
  thresholds: THRESHOLDS,
  contextReminders: level === 'deep',
  guards: GUARDS,
  format,
  panes: panes && level !== 'lite',
  paths: { backlog: BACKLOG_DIR },
  agentModels: Object.fromEntries(agentList.map((agent) => [agent, modelRow(agent, fable)])),
  ...(without.length ? { without: leftOut(without) } : {}),
  techs: techs.map((tech) => tech.id),
  rules,
});

// The backlog (session.md § Backlog owns its rules): the README says what each file is; the lists start empty
// and are the user's from then on, so even --force never overwrites them.
const BACKLOG_FILES = [
  {
    name: 'README.md',
    keep: false,
    content: [
      '# Backlog',
      '',
      'What is known but not done yet, in git; every session reads these files and appends only what it cannot fix now: a finding is fixed in the task that finds it.',
      '',
      '- `improvements.md`: «could be better» and «could be simpler» in code, tools and tests; it only shrinks (no new entries: a task does what it finds or asks).',
      '- `tech-debt.md`: what a task could not fix now: deferred fixes, known gaps, workarounds, version-blocked bumps, items waiting on an account or a deploy.',
      '- `plans.md`: plans written and not carried out yet, a link to each.',
      '',
      "When to write, the line format of each file and when an item is deleted are hecpack's rules (`core/session.md` § Backlog), loaded into every session. You run refactoring and debt sessions from these files.",
      '',
    ].join('\n'),
  },
  { name: 'improvements.md', keep: true, content: '# Improvements\n' },
  { name: 'tech-debt.md', keep: true, content: '# Tech debt\n' },
  { name: 'plans.md', keep: true, content: '# Plans\n' },
];

// The level to propose: deep for a monorepo with several workspaces (long tasks, parallel sessions pay off),
// standard when there is a real stack to keep in shape, lite for a small project with no tests yet.
export const recommendLevel = (detection) => {
  const ids = new Set(detection.techs.map((tech) => tech.id));
  const monorepo = ['nx', 'turborepo', 'pnpm-workspaces'].some((id) => ids.has(id)) || detection.workspaces.length >= 3;
  if (monorepo) return { level: 'deep', reason: 'a monorepo with several workspaces: long tasks and parallel sessions pay off' };
  const tests = ['jest', 'vitest', 'playwright', 'cypress', 'maestro'].some((id) => ids.has(id));
  if (detection.techs.length >= 3 || tests) return { level: 'standard', reason: 'a real stack with tests: the builder with its review and the project map pay off' };
  return { level: 'lite', reason: 'a small project: rules, triage and checks are enough to start' };
};

// Optional modules on top of a level, each one file the user may or may not want. None yet: hecpack never
// touches permissions or git policy, those come from the user's own environment.
export const MODULES = {};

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
  pack: (source) => `hecpack pack ${source.id} (${source.status})`,
  plugin: (source) => `plugin ${source.id}${source.enabled ? ' (on)' : ''}`,
  docs: (source) => `context7${source.enabled ? '' : ' (not set up)'}`,
  'local-skill': (source) => `local skill ${source.id}/SKILL.md (to write)`,
};

const stackMd = ({ detection, techs, sources, date, rules = [] }) => {
  const byTech = Object.fromEntries(sources.map((item) => [item.tech, item.sources]));
  const lines = [
    '# Stack',
    '',
    `Generated by hecpack on ${date} from the project's manifests. Keep it current: a task that changes the stack updates this file.`,
    '',
    '## Technologies',
    '',
    ...techs.map((tech) => {
      const list = (byTech[tech.id] ?? []).map((source) => SOURCE_LINE[source.kind](source));
      return `- ${tech.label}${tech.version ? ` ${tech.version}` : ''} (${tech.kind}). Sources: ${list.join('; ') || 'none'}.`;
    }),
    '',
    '## Validation',
    '',
  ];
  if (detection.validation.length) {
    for (const item of detection.validation) {
      lines.push(`- ${item.check}: \`${item.command}\`${item.scoped ? `; one project: \`${item.scoped}\`` : ''} (from ${item.source}).`);
    }
    lines.push('', 'Run the narrowest command that covers the changed files; the full run before a task is reported done.');
  } else {
    lines.push('- No validation commands found. Add the typecheck, lint and test commands here.');
  }
  lines.push('', '## E2E', '');
  if (detection.e2e.length) {
    for (const item of detection.e2e) {
      lines.push(`- \`${item.command}\`${item.scoped ? `; one project: \`${item.scoped}\`` : ''} (from ${item.source}).`);
    }
    lines.push('', 'E2E runs on the user\'s request, in the `hecpack:e2e-runner` agent (its own context, a short failure report). A new screen or main action gets its smoke check in the same task; a change to UI text or test ids updates the tests of that area.');
  } else {
    const ui = techs.some((tech) => tech.covers.includes('ui') || tech.covers.includes('platform'));
    lines.push(
      ui
        ? '- No e2e suite found. Worth adding when the UI stabilizes: Playwright for web, Maestro for mobile; a smoke level first (every screen opens, every main action once), deeper levels on request. Add the command here and `hecpack:e2e-runner` will run it.'
        : '- No e2e suite found; none needed for a project without UI unless it serves an API worth a contract test.',
    );
  }
  if (detection.layout) lines.push('', ...describeLayout(detection.layout));
  lines.push(
    '',
    '## Docs',
    '',
    'The installed versions above may be newer than your knowledge. For a library API, check the docs of that version (context7: resolve-library-id, then query-docs) or the package source in `node_modules`; never memory.',
  );
  if (rules.length) {
    lines.push('', '## Project rules', '', 'Rule files of this project the context hook also loads for code tasks, the builder and the reviewer (listed in `context-map.json`):', '');
    for (const rule of rules) lines.push(`- \`${rule}\``);
  }
  const gaps = techs.filter((tech) => (byTech[tech.id] ?? []).some((source) => source.kind === 'local-skill'));
  if (gaps.length) {
    lines.push('', '## Gaps', '', 'No rules yet for these; until a skill covers them, follow the existing code in the same area:', '');
    for (const tech of gaps) lines.push(`- ${tech.label}: ${tech.covers.filter((slot) => slot !== 'docs' && slot !== 'validation').join(', ')}.`);
  }
  return `${lines.join('\n')}\n`;
};

const projectMapMd = ({ detection, date }) => {
  const lines = [
    '# Project map',
    '',
    `Generated by hecpack on ${date}. One line per folder: what lives there and what must not. Fill in the empty descriptions; a task that adds, renames or removes a folder listed here updates this file.`,
  ];
  for (const unit of detection.folders) {
    lines.push('', `## ${unit.path} (${unit.name})`, '');
    if (unit.description) lines.push(unit.description, '');
    if (!unit.children.length) lines.push('- (no subfolders)');
    for (const child of unit.children) lines.push(`- \`${child}\`: `);
  }
  return `${lines.join('\n')}\n`;
};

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
// rule files to load with the core (paths relative to the root); `modules` the optional MODULES to add.
export const plan = ({ detection, sources, level, language = 'en', techIds, rules = [], modules = [], without = [], fable = false, codeMode = false, panes = false, readProject, date }) => {
  for (const id of modules) if (!MODULES[id]) throw new Error(`unknown module: ${id} (known: ${Object.keys(MODULES).join(', ')})`);
  const techs = techIds ? detection.techs.filter((tech) => techIds.includes(tech.id)) : detection.techs;
  const chosen = sources.filter((item) => techs.some((tech) => tech.id === item.tech));
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const claudeMd = detection.claude.claudeMd[0] ?? 'CLAUDE.md';
  const agentList = agentsFor(level, techs, without);
  const files = [
    { path: `${HOME}/config.json`, content: json(config({ level, language, techs, rules, agentList, fable, panes, format: techs.some((tech) => FORMAT_TECHS.includes(tech.id)), without: without.filter((id) => agentsFor(level, techs).includes(id)) })), id: 'config', note: NOTES.config },
    { path: `${HOME}/context-map.json`, content: json(contextMap(level, rules, agentList, readProject(`${HOME}/architecture.md`) !== undefined, panes)), id: 'contextMap', note: NOTES.contextMap },
    { path: `${HOME}/stack.md`, content: stackMd({ detection, techs, sources: chosen, date, rules }), id: 'stack', note: NOTES.stack },
    ...(level === 'lite' ? [] : [{ path: `${HOME}/project-map.md`, content: projectMapMd({ detection, date }), id: 'projectMap', note: NOTES.projectMap }]),
    ...(level === 'lite' ? [] : BACKLOG_FILES.map((file) => ({ path: `${BACKLOG_DIR}${file.name}`, content: file.content, keep: file.keep, id: 'backlog', note: NOTES.backlog }))),
    { path: claudeMd, content: withSection(readProject(claudeMd) ?? '', claudeSection(level)), id: 'claudeMd', note: NOTES.claudeMd },
    ...(codeMode ? [{ path: CODE_MODE_SETTINGS, content: withCodeMode(readProject(CODE_MODE_SETTINGS)), id: 'codeMode', note: NOTES.codeMode }] : []),
  ];
  return files.map((file) => {
    const before = readProject(file.path);
    return { ...file, action: before === undefined ? 'create' : before === file.content ? 'same' : 'update' };
  });
};

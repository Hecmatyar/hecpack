// The rule documents a project already has for its agents and contributors: instruction files (CLAUDE.md,
// AGENTS.md, Cursor and Copilot rules), the rule and doc folders under .claude/, and the contributor docs
// whose name says they hold conventions. Read-only: paths, size, headings and the hecpack topics each one
// touches, so /init and /preview can go through them and say what to carry over and what conflicts. A large
// repo has more than one run can read: the most useful kinds come first and the rest is counted, never silent.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

const INSTRUCTION_FILES = [
  'CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'GEMINI.md', '.cursorrules',
  '.github/copilot-instructions.md', '.windsurfrules', 'CONTRIBUTING.md', '.github/CONTRIBUTING.md',
];
const RULE_DIRS = ['.claude/rules', '.claude/docs', '.cursor/rules', '.agents/rules', 'docs/agents', 'docs/ai'];
const DOC_DIRS = ['docs', 'doc', '.github'];
const DOC_NAME = /contribut|convention|guideline|pattern|recipe|architect|style|workflow|rules|agents|principle|coding|standard|review|testing|process|handbook/i;
export const MAX_DOCS = 60;
const MAX_DEPTH = 4;
// Generated output, vendored code and archives.
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', 'tmp', '__pycache__', 'generated', 'vendor', 'archive', 'archives', 'archived']);

// What a document is worth to /init, most useful first; the cut takes from the end.
const RANKS = ['instructions', 'rule folders', 'rules and recipes', 'topic docs', 'specs, plans and notes'];
const [INSTRUCTIONS, RULE_FOLDER, RECIPE, TOPIC, RECORD] = RANKS.keys();
const RECIPE_WORD = /^(rules?|patterns?|recipes?|guides?|guidelines?|conventions?|principles?|standards?|styleguide|handbook|architecture|contribut(e|ing))$/i;
const RECORD_WORD = /^(specs?|proposals?|rfcs?|adrs?|decisions?|drafts?|plans?|planning|roadmaps?|backlogs?|todos?|notes?|meetings?|journals?|logs?|changelogs?|changes|history|releases?|reports?|handoffs?|mockups?|canvas(es)?)$/i;
const DATED = /(^|\D)(19|20)\d{2}[-_.]?(0[1-9]|1[0-2])(\D|[0-3]\d(\D|$)|$)/;

// hecpack core topics; a doc that touches one may agree with, add to or contradict the core rule for it.
export const TOPICS = {
  language: ['language', 'english', 'russian', 'reply in', 'replies', 'язык', 'по-русски', 'на русском'],
  triage: ['triage', 'size the task', 'task size', 'small task', 'estimate', 'триаж', 'оценка задачи'],
  review: ['review', 'reviewer', 'architect', 'code review', 'approve', 'ревью', 'архитектор'],
  validation: ['typecheck', 'lint', 'eslint', 'tests', 'test suite', 'npm test', 'yarn test', 'pnpm test', 'validation', 'ci', 'проверки', 'тесты'],
  testing: ['unit test', 'tests next to', 'test coverage', 'tdd', 'assert', 'jest', 'vitest', 'pytest'],
  git: ['commit', 'branch', 'pull request', 'push', 'rebase', 'git ', 'коммит', 'ветка'],
  dependencies: ['dependency', 'dependencies', 'package.json', 'install', 'зависимост'],
  structure: ['folder', 'directory', 'layer', 'module', 'import', 'structure', 'папк', 'слой', 'структур'],
  docs: ['docs', 'documentation', 'readme', 'keep current', 'документац'],
  agents: ['subagent', 'agent', 'model', 'opus', 'sonnet', 'haiku', 'агент', 'модел'],
  context: ['context', 'compact', 'handoff', 'session', 'memory', 'контекст', 'сессия'],
  reports: ['report', 'summary', 'progress', 'verbose', 'concise', 'отчёт', 'отчет', 'кратко'],
  style: ['naming', 'format', 'prettier', 'indent', 'semicolon', 'style guide', 'именован', 'форматир'],
  errors: ['error handling', 'errors', 'toast', 'logging', 'console.error', 'exception', 'ошибк'],
  ui: ['design system', 'design token', 'spacing', 'icons', 'localization', 'i18n', 'translation', 'дизайн', 'отступ', 'локализац'],
};

const isDir = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const walk = (dir, depth, out) => {
  if (depth > MAX_DEPTH || !isDir(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name) || (name.startsWith('.') && depth > 0)) continue;
    const path = join(dir, name);
    if (isDir(path)) walk(path, depth + 1, out);
    else if (/\.(md|mdc|txt)$/i.test(name)) out.push(path);
  }
};

const headingsOf = (text) =>
  [...text.matchAll(/^#{1,3}\s+(.+?)\s*$/gm)].map(([, heading]) => heading).slice(0, 12);

export const topicsOf = (text) => {
  const lower = text.toLowerCase();
  return Object.entries(TOPICS)
    .filter(([, words]) => words.some((word) => lower.includes(word)))
    .map(([topic]) => topic);
};

const kindOf = (path) => {
  if (/(^|\/)(CLAUDE|CLAUDE\.local|AGENTS|GEMINI)\.md$/.test(path) || /cursorrules|windsurfrules|copilot-instructions/.test(path)) return 'instructions';
  if (/\.claude\/agents\//.test(path)) return 'agent';
  if (/\.claude\/skills\//.test(path)) return 'skill';
  if (/\.claude\/(rules|docs)\/|\.cursor\/rules\//.test(path)) return 'rules';
  return 'doc';
};

// The rank a file or folder name marks, if any: "design-proposals" is a record, "api-conventions.md" a recipe.
const markOf = (name) => {
  const words = name.replace(/\.(md|mdc|txt)$/i, '').split(/[^\p{L}\p{N}]+/u);
  if (words.some((word) => RECORD_WORD.test(word))) return RECORD;
  return words.some((word) => RECIPE_WORD.test(word)) ? RECIPE : undefined;
};

// The nearest folder that marks a kind decides (a recipe about notes stays a recipe), then the file's own name.
const rankOf = (path) => {
  const kind = kindOf(path);
  if (kind === 'instructions') return INSTRUCTIONS;
  if (/(^|\/)\.(claude|cursor|agents)\/rules\//.test(path)) return RULE_FOLDER;
  if (kind === 'agent' || kind === 'skill') return TOPIC;
  const name = basename(path);
  if (DATED.test(name)) return RECORD;
  const folders = dirname(path).split('/').reverse();
  return [...folders, name].map(markOf).find((rank) => rank !== undefined) ?? TOPIC;
};

// Every rule document's path, ranked; the order inside a rank is the order of the folders above.
const listDocs = (root, workspaces) => {
  const seen = new Set();
  const files = [];
  const add = (path) => {
    const rel = relative(root, path);
    if (seen.has(rel) || !existsSync(path) || isDir(path)) return;
    seen.add(rel);
    files.push(path);
  };
  for (const dir of ['', ...workspaces]) for (const file of INSTRUCTION_FILES) add(join(root, dir, file));
  // Shallow files first: a folder's own session.md or workflow.md matters more than a pattern three levels down.
  const byDepth = (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b);
  for (const dir of RULE_DIRS) {
    const found = [];
    walk(join(root, dir), 0, found);
    found.sort(byDepth).forEach(add);
  }
  const agents = join(root, '.claude/agents');
  if (isDir(agents)) for (const name of readdirSync(agents).sort()) if (name.endsWith('.md')) add(join(agents, name));
  const skills = join(root, '.claude/skills');
  if (isDir(skills)) for (const name of readdirSync(skills).sort()) add(join(skills, name, 'SKILL.md'));
  for (const dir of DOC_DIRS) {
    const found = [];
    walk(join(root, dir), 0, found);
    found.filter((path) => DOC_NAME.test(relative(root, path))).forEach(add);
  }
  return files
    .map((path) => relative(root, path))
    .map((path) => ({ path, rank: rankOf(path) }))
    .sort((a, b) => a.rank - b.rank);
};

const countBy = (items, keyOf) => {
  const counts = {};
  for (const item of items) counts[keyOf(item)] = (counts[keyOf(item)] ?? 0) + 1;
  return counts;
};

// What the limit left out: { count, kinds: { kind: n }, folders: { folder: n } }.
export const droppedDocs = (root, workspaces = []) => {
  const rest = listDocs(root, workspaces).slice(MAX_DOCS);
  return { count: rest.length, kinds: countBy(rest, (doc) => RANKS[doc.rank]), folders: countBy(rest, (doc) => dirname(doc.path)) };
};

// The first MAX_DOCS rule documents by rank, read.
export const findDocs = (root, workspaces = []) =>
  listDocs(root, workspaces).slice(0, MAX_DOCS).map(({ path: rel }) => {
    const text = readFileSync(join(root, rel), 'utf8');
    return {
      path: rel,
      kind: kindOf(rel),
      bytes: Buffer.byteLength(text),
      lines: text.split('\n').length,
      headings: headingsOf(text),
      topics: topicsOf(text),
    };
  });

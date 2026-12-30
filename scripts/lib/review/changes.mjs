// The uncommitted changes as a review reads them: the changed paths, the lines each file gained and lost, and the
// features they belong to.

import { execFileSync } from 'node:child_process';
import { HANDOFF, isTest, skipped } from './project.mjs';

export const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock|go\.sum|Podfile\.lock|pubspec\.lock)$/;
// What a review never reads, whatever changed there: tests and e2e, lockfiles, notes and build output.
export const isReviewed = (path) => !isTest(path) && !LOCKFILE.test(path) && !path.startsWith(`${HANDOFF.split('/')[0]}/`) && !skipped(path);

const git = (root, args) =>
  execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const tryGit = (root, args) => {
  try {
    return git(root, args).trim();
  } catch {
    return null;
  }
};

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

// git diff -U0 → per path { added, changed: Set of its lines, removed: Map the line they stood before → [the lines lost] }.
export const diffMarks = (diff) => {
  const files = new Map();
  let added = false;
  let file = null;
  let lost = null;
  let left = 0;
  for (const line of diff.split('\n')) {
    if (left > 0 && line.startsWith('-')) {
      lost.push(line.slice(1));
      left -= 1;
    } else if (line.startsWith('diff --git ')) {
      added = false;
      file = null;
    } else if (!file && line.startsWith('new file mode')) {
      added = true;
    } else if (!file && line.startsWith('+++ b/')) {
      file = { added, changed: new Set(), removed: new Map() };
      files.set(line.slice(6).replace(/\t$/, ''), file);
    } else if (file && HUNK.test(line)) {
      const [, removed = '1', start, count = '1'] = HUNK.exec(line);
      left = Number(removed);
      lost = [];
      // With nothing put in their place git names the line before them.
      if (left) file.removed.set(Number(start) + (Number(count) === 0 ? 1 : 0), lost);
      for (let i = 0; i < Number(count); i += 1) file.changed.add(Number(start) + i);
    }
  }
  return files;
};

// The uncommitted changes against HEAD → { base, paths, marks }, or null outside git.
export const readChanges = (root) => {
  if (tryGit(root, ['rev-parse', '--is-inside-work-tree']) !== 'true') return null;
  const base = tryGit(root, ['rev-parse', '--short', '--verify', 'HEAD']);
  const list = (args) => git(root, args).split('\0').filter(Boolean);
  // Before the first commit every file is new.
  const fresh = list(['ls-files', '-z', '--others', '--exclude-standard', ...(base ? [] : ['--cached'])]);
  const diff = ['diff', '--no-color', '--no-ext-diff', '--no-renames', '--relative'];
  const marks = base ? diffMarks(git(root, [...diff, '-U0', '--src-prefix=a/', '--dst-prefix=b/', 'HEAD'])) : new Map();
  for (const path of fresh) marks.set(path, { added: true, changed: new Set(), removed: new Map() });
  const paths = [...new Set([...fresh, ...(base ? list([...diff, '--name-only', '-z', 'HEAD']) : [])])].sort();
  return { base: base ?? 'no commit yet', paths, marks };
};

// The changed paths by feature → { features: [key], other, tests }; lockfiles, tmp/ and build output are dropped.
export const groupChanges = (project, paths) => {
  const features = new Set();
  const other = [];
  const tests = [];
  for (const path of paths) {
    if (isTest(path) && !skipped(path)) tests.push(path);
    if (!isReviewed(path)) continue;
    const note = project.notes.find((item) => item.file === path);
    const owners = note ? [note.key] : project.ownersOf(path);
    for (const key of owners) features.add(key);
    if (!owners.length) other.push(path);
  }
  return { features: [...features].sort(), other, tests };
};

// What git says changed: the files, their changed lines, and the net lines of each. A range that ends at the
// working tree (HEAD, a branch, a commit) takes in the untracked files; a..b and a...b are commits only.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { within } from '../layout.mjs';

const run = (root, args, input) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, input, stdio: ['pipe', 'pipe', 'ignore'] });

const attempt = (...args) => {
  try {
    return run(...args);
  } catch {
    return null;
  }
};

const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/;

// → { files, lines: Map path → Set of line numbers, or null for all of a new file, net: Map path → added minus
// deleted }; null when the folder is in no git work tree. paths: only what is in them.
export const readChanges = (root, { range = 'HEAD', paths = [] } = {}) => {
  if (attempt(root, ['rev-parse', '--is-inside-work-tree']) === null) return null;
  if (range.startsWith('-')) throw new Error(`not a git range: ${range}`);
  // Before the first commit everything is new.
  const base = range === 'HEAD' && attempt(root, ['rev-parse', '--verify', 'HEAD']) === null ? run(root, ['hash-object', '-t', 'tree', '--stdin'], '').trim() : range;
  const inScope = (path) => !paths.length || paths.some((dir) => dir === '.' || dir === '' || within(path, dir));
  const diff = (...args) => attempt(root, ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-color', '--relative', ...args, base, '--']);
  const stat = diff('--numstat', '--no-renames', '-z');
  if (stat === null) throw new Error(`git cannot read the range ${range}`);
  const net = new Map();
  for (const field of stat.split('\0').filter(Boolean)) {
    const [added, deleted, ...rest] = field.split('\t');
    const path = rest.join('\t');
    if (inScope(path)) net.set(path, added === '-' ? 0 : added - deleted);
  }
  const lines = changedLines(diff('-U0', '-M', '--no-prefix') ?? '', inScope);
  if (!range.includes('..')) {
    for (const path of run(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')) {
      if (!path || !inScope(path) || !existsSync(join(root, path))) continue;
      lines.set(path, null);
      net.set(path, readFileSync(join(root, path), 'utf8').split('\n').length - 1);
    }
  }
  return { files: [...net.keys()].filter((path) => existsSync(join(root, path))).sort(), lines, net };
};

const changedLines = (diff, inScope) => {
  const changed = new Map();
  let current = null;
  let header = false;
  for (const text of diff.split('\n')) {
    if (text.startsWith('diff --git ')) {
      header = true;
    } else if (header && text.startsWith('+++ ')) {
      const path = text.slice(4).replace(/\t$/, '');
      current = path !== '/dev/null' && inScope(path) ? new Set() : null;
      if (current) changed.set(path, current);
    } else if (text.startsWith('@@')) {
      header = false;
      const hunk = current && HUNK.exec(text);
      if (!hunk) continue;
      for (let i = 0; i < Number(hunk[2] ?? 1); i += 1) current.add(Number(hunk[1]) + i);
    }
  }
  return changed;
};

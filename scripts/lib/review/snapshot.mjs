// The files a builder is about to edit as they stand before it, and what changed in them since: uncommitted work has no commit
// to compare with.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { Refused } from './stage.mjs';

const slashed = (path) => path.replaceAll('\\', '/');
const inside = (root, path) => {
  const own = slashed(relative(root, isAbsolute(path) ? path : join(root, path)));
  if (own === '..' || own.startsWith('../') || isAbsolute(own)) throw new Refused(`${path} is outside the project`);
  return own;
};

// The files of a folder, by their paths in it; Node 20.0 has no parentPath yet.
const filesIn = (folder, below = '') =>
  readdirSync(join(folder, below), { withFileTypes: true }).flatMap((entry) => {
    const path = below ? `${below}/${entry.name}` : entry.name;
    return entry.isDirectory() ? filesIn(folder, path) : entry.isFile() ? [path] : [];
  });

// A unified diff under the file's own path, '' for one left as it was; a side that is not there is an empty one.
const diffOf = (path, before, now, empty) => {
  const [from, to] = [before, now].map((file) => (existsSync(file) ? file : empty));
  const { status, stdout, stderr } = spawnSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '--', from, to], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (status !== 0 && status !== 1) throw new Error(`git diff ${path}: ${stderr.trim()}`);
  if (!stdout) return '';
  const at = stdout.search(/^(?:@@|Binary files)/m);
  return `--- ${from === empty ? '/dev/null' : `a/${path}`}\n+++ ${to === empty ? '/dev/null' : `b/${path}`}\n${at < 0 ? '' : stdout.slice(at)}`;
};

// Copies the files that exist into the folder, each under its path; one taken again would hold the builder's edits.
const take = (root, folder, files) => {
  if (existsSync(join(root, folder))) throw new Refused(`the snapshot is there: ${folder}`);
  const there = files.filter((path) => existsSync(join(root, path)));
  mkdirSync(join(root, folder), { recursive: true });
  for (const path of there) {
    mkdirSync(dirname(join(root, folder, path)), { recursive: true });
    cpSync(join(root, path), join(root, folder, path));
  }
  return `${there.length} of ${files.length} files in ${folder}`;
};

const keepDiff = (root, folder, files) => {
  const own = join(root, folder);
  if (!existsSync(own)) throw new Refused(`no snapshot: ${folder}`);
  const lost = files.filter((path) => !existsSync(join(root, path)));
  if (lost.length) throw new Refused(`no file: ${lost.join(', ')}`);
  const temp = mkdtempSync(join(tmpdir(), 'hecpack-diff-'));
  try {
    const empty = join(temp, 'empty');
    writeFileSync(empty, '');
    const all = [...new Set([...filesIn(own), ...files])].sort();
    const changes = all.map((path) => diffOf(path, join(own, path), join(root, path), empty)).filter(Boolean);
    writeFileSync(`${own}.diff`, changes.join(''));
    return `${changes.length} of ${all.length} files changed: ${folder}.diff`;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};

// diff: writes <folder>.diff, the snapshot against the tree; files then: what the builder made besides, new in the diff.
export const snapshot = (root, { folder: given, files: named = [], diff = false }) => {
  const folder = inside(root, given).replace(/\/+$/, '');
  const files = [...new Set(named.map((path) => inside(root, path)))];
  if (!diff && !files.length) throw new Refused('snapshot <folder> --file <path>… or --diff');
  const stray = files.find((path) => statSync(join(root, path), { throwIfNoEntry: false })?.isDirectory());
  if (stray) throw new Refused(`${stray} is a folder: name its files`);
  return diff ? keepDiff(root, folder, files) : take(root, folder, files);
};

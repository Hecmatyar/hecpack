// The facts of every file kept between runs, keyed by the file's content: a run parses only what changed. The
// store sits in the plugin's data folder, one file per project, never in the project.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { ts } from '../code/typescript.mjs';
import { factsOf } from './facts.mjs';

const hashOf = (...parts) => parts.reduce((hash, part) => hash.update(part), createHash('sha1')).digest('hex');

const defaultStore = () => join(process.env.CLAUDE_PLUGIN_DATA ?? join(tmpdir(), 'hecpack-data'), 'arch');

// → { facts(path), save(), parsed() }: parsed counts the files this run had to read anew.
export const createFacts = ({ root, source, dir = defaultStore() }) => {
  // The code that computes the facts and the parser: a change to either drops every entry.
  const version = hashOf(ts.version, ...['./facts.mjs', './literals.mjs', '../code/source.mjs'].map((path) => readFileSync(new URL(path, import.meta.url))));
  const file = join(dir, `${basename(root)}-${hashOf(root).slice(0, 12)}.json`);
  const stored = readStored(file);
  const known = new Map(stored?.version === version ? Object.entries(stored.entries) : []);
  const entries = new Map();
  let parsed = 0;
  const facts = (path) => {
    if (!entries.has(path)) {
      const hash = hashOf(path, '\0', readFileSync(join(root, path)));
      const kept = known.get(path);
      if (kept?.[0] !== hash) parsed += 1;
      entries.set(path, kept?.[0] === hash ? kept : [hash, factsOf(source(path))]);
    }
    return entries.get(path)[1];
  };
  const save = () => {
    if (!parsed && entries.size === known.size) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version, entries: Object.fromEntries(entries) }));
      renameSync(temporary, file);
    } catch {
      // The store only saves time.
    }
  };
  return { facts, save, parsed: () => parsed };
};

const readStored = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

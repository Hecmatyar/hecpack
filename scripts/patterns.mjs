#!/usr/bin/env node
// /hecpack:patterns: per-folder recipes drafted from the project's own code, kept as path-scoped rules in
// .claude/rules/hecpack/<role>.md that Claude Code loads when a session or a subagent reads or edits a file
// they match. The script finds the folders and the files to read; the model writes the recipes.
//
//   node patterns.mjs [--project <dir>] [--refresh <role>]
//       the role folders worth a recipe as JSON (globs, file counts, representative files, the state of each
//       recipe: missing, generated or edited); writes nothing. --refresh lists that role alone, even with one file
//   node patterns.mjs [--project <dir>] [--refresh <role>] --write --drafts <file.json> [--force]
//       writes one recipe per draft ({"<role>": "<markdown>"} or {"<role>": {"body": "…", "paths": […]}}),
//       after the user's yes; without --drafts they are read from stdin; a recipe edited since it was generated is kept unless --force

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findRoles, writeRecipes } from './lib/patterns.mjs';

export const parseOptions = (argv) => {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: 'string' },
      refresh: { type: 'string' },
      drafts: { type: 'string' },
      write: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
    },
  });
  if (values.drafts !== undefined && !values.write) throw new Error('--drafts goes with --write');
  return { root: resolve(values.project ?? process.cwd()), refresh: values.refresh, draftsFile: values.drafts && resolve(values.drafts), write: values.write, force: values.force };
};

export const readDrafts = (file) => {
  const text = readFileSync(file ?? 0, 'utf8');
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`the drafts in ${file ?? 'stdin'} are not valid JSON: ${error.message}`);
  }
};

// drafts: the parsed drafts of --write. date: for the generated mark (today by default).
export const run = ({ root, refresh, write = false, force = false, drafts, date = new Date().toISOString() }) => {
  const listing = findRoles(root, { only: refresh });
  if (!write) return listing;
  return { root, written: writeRecipes({ root, listing, drafts, force, date: date.slice(0, 10) }) };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseOptions(process.argv.slice(2));
    const drafts = options.write ? readDrafts(options.draftsFile) : undefined;
    console.log(JSON.stringify(run({ ...options, drafts }), null, 2));
  } catch (error) {
    console.error(`hecpack patterns: ${error.message}`);
    process.exit(1);
  }
}

#!/usr/bin/env node
// /hecpack:patterns: per-folder recipes drafted from the project's own code, kept as path-scoped rules in
// .claude/rules/hecpack/<role>.md that Claude Code loads when a session or a subagent reads or edits a file
// they match. The script finds the folders and the files to read; the model writes the recipes.
//
//   node patterns.mjs [--project <dir>] [--refresh <role>]
//       the role folders worth a recipe as JSON (globs, file counts, representative files, the state of each
//       recipe: missing, generated or edited); writes nothing
//   node patterns.mjs [--project <dir>] [--refresh <role>] --write [--force] < drafts.json
//       writes one recipe per draft ({"<role>": "<markdown>"} or {"<role>": {"body": "…", "paths": […]}}),
//       after the user's yes; a recipe edited since it was generated is kept unless --force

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
      write: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
    },
  });
  return { root: resolve(values.project ?? process.cwd()), refresh: values.refresh, write: values.write, force: values.force };
};

// drafts: the parsed stdin of --write. date: for the generated mark (today by default).
export const run = ({ root, refresh, write = false, force = false, drafts, date = new Date().toISOString() }) => {
  const listing = findRoles(root, { only: refresh });
  if (!write) return listing;
  return { root, written: writeRecipes({ root, listing, drafts, force, date: date.slice(0, 10) }) };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseOptions(process.argv.slice(2));
    const drafts = options.write ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
    console.log(JSON.stringify(run({ ...options, drafts }), null, 2));
  } catch (error) {
    console.error(`hecpack patterns: ${error.message}`);
    process.exit(1);
  }
}

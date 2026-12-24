#!/usr/bin/env node
// PostToolUse (Edit, Write, MultiEdit) and Stop, where `format` is true in .claude/hecpack/config.json: the
// project's own formatters keep every edited file in its style, so no review round is spent on formatting.
// After an edit, prettier or biome (whichever the project configures, as /hecpack:move picks them) formats
// that file at once; the file goes on the session's list, and at the end of the turn (Stop) eslint --fix runs
// once over the listed script files, then the list is cleared. Only files inside the project with an extension
// the formatter reads. It prints nothing and never blocks: a formatter that fails is skipped.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configured, FORMATTERS } from '../lib/move/apply.mjs';
import { stateDir } from './handoff.mjs';

const FORMATTED = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.json', '.jsonc', '.css', '.scss', '.less', '.html', '.vue', '.svelte', '.astro', '.md', '.mdx', '.yaml', '.yml', '.graphql']);
const LINTED = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte', '.astro']);

const binary = (root, tool) => join(root, 'node_modules/.bin', tool + (process.platform === 'win32' ? '.cmd' : ''));

// The formatter tools of this project for each step: `edit` (per file) and `turn` (at the end of the turn).
export const formatters = (root) => {
  const ready = FORMATTERS.filter((formatter) => existsSync(binary(root, formatter.tool)) && configured(root, formatter));
  return { edit: ready.filter((formatter) => formatter.tool !== 'eslint'), turn: ready.filter((formatter) => formatter.tool === 'eslint') };
};

const run = (root, formatter, paths) =>
  spawnSync(binary(root, formatter.tool), [...formatter.args, ...paths], { cwd: root, stdio: 'ignore', timeout: 60000, shell: process.platform === 'win32' });

const listFile = (session) => join(stateDir(), `${session}.edited`);

const main = () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  const file = join(root, '.claude/hecpack/config.json');
  if (!existsSync(file) || JSON.parse(readFileSync(file, 'utf8')).format !== true) return;
  const session = String(input.session_id ?? '');
  if (!/^[\w-]+$/.test(session)) return;
  const tools = formatters(root);
  if (input.hook_event_name === 'Stop' || input.hook_event_name === 'SubagentStop') {
    const list = listFile(session);
    if (!existsSync(list)) return;
    const paths = [...new Set(readFileSync(list, 'utf8').split('\n').filter((path) => path && existsSync(join(root, path))))];
    rmSync(list, { force: true });
    if (paths.length) for (const formatter of tools.turn) run(root, formatter, paths);
    return;
  }
  const target = input.tool_input?.file_path;
  if (typeof target !== 'string') return;
  const path = relative(root, isAbsolute(target) ? target : join(root, target));
  if (path.startsWith('..') || path.split(/[\\/]/).includes('node_modules') || !existsSync(join(root, path))) return;
  const ext = extname(path).toLowerCase();
  if (FORMATTED.has(ext)) for (const formatter of tools.edit) run(root, formatter, [path]);
  if (LINTED.has(ext) && tools.turn.length) {
    mkdirSync(stateDir(), { recursive: true });
    appendFileSync(listFile(session), `${path}\n`);
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`hecpack format hook: ${error.message}`);
  }
}

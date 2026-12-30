#!/usr/bin/env node
// A stand-in for `claude` in tests/delegate.test.mjs: a prompt in a terminal that runs hecpack's real hooks from
// hooks/hooks.json, as Claude Code does, and writes a transcript. A prompt with ASK shows a permission dialog
// first; INTERIM ends the turn with no status word; SILENT with no reply at all; CRASH ends the process.
// FAKE_CLAUDE_MODE: no-code-mode (no banner), no-plugin (no hooks), trust (a dialog before the session starts).

import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const plugin = fileURLToPath(new URL('../..', import.meta.url));
const mode = process.env.FAKE_CLAUDE_MODE;
const argv = process.argv.slice(2);
const session = argv[argv.indexOf('--session-id') + 1];
const root = process.cwd();
const transcript = join(process.env.CLAUDE_CONFIG_DIR, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`);
mkdirSync(dirname(transcript), { recursive: true });
const { hooks } = JSON.parse(readFileSync(join(plugin, 'hooks/hooks.json'), 'utf8'));
const env = { ...process.env, CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PROJECT_DIR: root };

const fire = (event, fields = {}) => {
  if (mode === 'no-plugin') return '';
  const input = JSON.stringify({ hook_event_name: event, session_id: session, transcript_path: transcript, cwd: root, ...fields });
  return (hooks[event] ?? [])
    .flatMap((group) => group.hooks)
    .filter(({ command }) => !command.includes('usage-sync'))
    .map(({ command }) => spawnSync(command, { shell: true, input, env, encoding: 'utf8' }).stdout)
    .filter(Boolean)
    .map((out) => JSON.parse(out).hookSpecificOutput.additionalContext ?? '')
    .join('\n');
};
const record = (entry) => appendFileSync(transcript, `${JSON.stringify({ uuid: randomUUID(), ...entry })}\n`);
const say = (text) => process.stdout.write(`${text}\r\n`);
const box = () => process.stdout.write('❯ ');

let input = '';
let onKey;
const dialog = (question) =>
  new Promise((done) => {
    say(`\r\n${question}\r\n ❯ 1. Yes\r\n   2. No (esc)`);
    onKey = (key) => {
      if (key !== '\r' && key !== '\x1b') return;
      onKey = undefined;
      process.stdout.write('\x1b[2J\x1b[H');
      done(key === '\r');
    };
  });

const turn = async (prompt) => {
  const rules = fire('UserPromptSubmit', { prompt });
  record({ type: 'user', origin: { kind: 'user' }, message: { role: 'user', content: prompt } });
  if (prompt.includes('CRASH')) process.exit(1);
  await new Promise((done) => setTimeout(done, 300));
  if (prompt.includes('ASK')) {
    const rule = '╌'.repeat(40);
    fire('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm run build' } });
    fire('Notification', { notification_type: 'permission_prompt' });
    // A refused call ends the turn with a record of its own and no Stop, as Escape does in Claude Code.
    if (!(await dialog(` Bash command\r\n${rule}\r\n npm run build\r\n${rule}\r\n Do you want to proceed?`))) {
      record({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } });
      return box();
    }
  }
  record({ type: 'assistant', message: { id: randomUUID(), model: 'fake', content: [{ type: 'tool_use', name: 'REPL', input: {} }], usage: { input_tokens: 1000 } } });
  fire('PostToolBatch');
  const big = Number(prompt.match(/CONTEXT=(\d+)/)?.[1] ?? 42000);
  const files = [...rules.matchAll(/^=== (.+) ===$/gm)].map((match) => match[1]).join(' ');
  const report = prompt.includes('INTERIM') ? 'Still running the tests.' : `DONE lines=${prompt.split('\n').length} first=${prompt.split('\n')[0]}\nrules=${files}\nargs=${argv.join(' ')}`;
  if (!prompt.includes('SILENT')) record({ type: 'assistant', message: { id: randomUUID(), model: 'fake', content: [{ type: 'text', text: report }], usage: { input_tokens: 2, cache_read_input_tokens: big } } });
  fire('Stop');
  say('done');
  box();
};

process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  if (onKey) return onKey(chunk);
  input += chunk;
  // Enter submits only outside a bracketed paste.
  const text = input.replaceAll(/\x1b\[20[01]~/g, '');
  if (!input.endsWith('\r') || (input.includes('\x1b[200~') && !input.includes('\x1b[201~'))) return undefined;
  input = '';
  say('');
  return turn(text.slice(0, -1).replaceAll('\r', '\n'));
});
// Bracketed paste on, as Claude Code's prompt asks the terminal.
process.stdout.write('\x1b[?2004h');
if (mode === 'trust') await dialog('Do you trust the files in this folder?');
if (mode !== 'no-code-mode') say('⚠ Code Mode (experimental) is on');
fire('SessionStart', { source: 'startup' });
box();

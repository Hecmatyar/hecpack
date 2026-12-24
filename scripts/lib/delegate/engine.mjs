// What panes run in: herdr when it is installed (it knows by itself whether an agent works, waits for an answer
// or is done, and shows every pane in one window), else tmux, else nothing (the roles run as subagents).

import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

// Where installers put a binary that a desktop app's short PATH may miss.
const EXTRA = ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin'), join(homedir(), '.cargo/bin')];

export const findBinary = (name, { path = process.env.PATH ?? '', extra = EXTRA } = {}) => {
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const dir of [...path.split(delimiter), ...extra]) {
    for (const file of names) {
      try {
        accessSync(join(dir, file), constants.X_OK);
        if (dir) return join(dir, file);
      } catch {
        // Not here.
      }
    }
  }
  return null;
};

export const HERDR_INSTALL = {
  site: 'https://herdr.dev',
  command:
    process.platform === 'win32'
      ? 'powershell -ExecutionPolicy Bypass -c "irm https://herdr.dev/install.ps1 | iex"'
      : process.platform === 'darwin'
        ? 'brew install herdr'
        : 'curl -fsSL https://herdr.dev/install.sh | sh',
};

/** { engine: 'herdr' | 'tmux' | null, herdr, tmux, install }: the paths found, and herdr's install when missing. */
export const findEngine = (options) => {
  const herdr = findBinary('herdr', options);
  const tmux = process.platform === 'win32' ? null : findBinary('tmux', options);
  return { engine: herdr ? 'herdr' : tmux ? 'tmux' : null, herdr, tmux, ...(herdr ? {} : { install: HERDR_INSTALL }) };
};

// Variables of the session that runs delegate.mjs: inherited by a pane's `claude`, they would tie it to that
// session or make it refuse to start inside another one. Sign-in and provider variables stay.
const OWN = [
  'CLAUDECODE', 'CLAUDE_PROJECT_DIR', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA', 'CLAUDE_ENV_FILE', 'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_SSE_PORT', 'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN', 'TMUX', 'TMUX_PANE', 'HERDR_PANE_ID',
];
export const cleanEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([name]) => !OWN.includes(name)));

/** An engine's error; `code` says which. */
export class EngineError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** What the pane-state hook last wrote for a pane: { state, transcript, prompts }, or undefined before its first event. */
export const hookFile = ({ root, session }) => join(root, 'tmp/delegate', `${session}.state.json`);
export const hookState = (pane) => (existsSync(hookFile(pane)) ? JSON.parse(readFileSync(hookFile(pane), 'utf8')) : undefined);

// A Claude Code dialog is a numbered list with one option highlighted, in the place of the input line: so the
// last `❯` on the screen (an earlier one is a prompt that was sent).
export const asksOnScreen = (text) => /^\s*❯\s*\d+\.\s/.test(text.split('\n').findLast((line) => /^\s*❯/.test(line)) ?? '');

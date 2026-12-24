// Panes in tmux: one window per pane in the session `hecpack-<project>` of hecpack's own tmux server
// (`tmux -L hecpack`), so the user's tmux and its config are never touched. What a pane is doing comes from
// hecpack's pane-state hook (tmp/delegate/<session>.state.json); its screen is read only for a question.

import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { asksOnScreen, cleanEnv, EngineError, hookState, sleep } from './engine.mjs';

const SUBMIT_MS = 30000;

export const tmuxEngine = ({ binary, socket = process.env.HECPACK_TMUX_SOCKET ?? 'hecpack' }) => {
  const tmux = (args, input) => {
    const call = spawnSync(binary, ['-L', socket, ...args], { encoding: 'utf8', input, env: cleanEnv(), maxBuffer: 32 * 1024 * 1024 });
    if (call.error) throw new EngineError('spawn_failed', call.error.message);
    if (call.status !== 0) throw new EngineError('tmux_failed', (call.stderr || call.stdout).trim() || `exit ${call.status}`);
    return call.stdout;
  };
  const quote = (word) => `'${String(word).replaceAll("'", `'\\''`)}'`;
  const alive = (pane) => {
    try {
      return tmux(['display-message', '-p', '-t', pane, '#{pane_id} #{pane_dead}']).trim() === `${pane} 0`;
    } catch {
      return false;
    }
  };
  const screen = (pane) => tmux(['capture-pane', '-p', '-t', pane]);
  const sessionName = (root) => `hecpack-${basename(root).replace(/[^\w-]/g, '-')}`;

  const status = async (state) => {
    if (!alive(state.pane)) return 'gone';
    const seen = hookState(state)?.state;
    // The hook hears of a question a few seconds late, and of a question before the first prompt never.
    if (seen !== 'idle' && asksOnScreen(screen(state.pane))) return 'blocked';
    // A question answered in the pane itself: no dialog on screen any more, so the turn goes on.
    if (seen === 'blocked') return 'working';
    return seen ?? 'starting';
  };

  return {
    name: 'tmux',
    look: (root) => `tmux -L ${socket} attach -t ${sessionName(root)}`,
    screen,
    status,
    open: async ({ root, title, env, command }) => {
      const session = sessionName(root);
      const line = ['env', ...Object.entries(env).map(([name, value]) => `${name}=${value}`), ...command].map(quote).join(' ');
      const place = ['-d', '-P', '-F', '#{pane_id}', '-n', title, '-c', root];
      let exists = true;
      try {
        tmux(['has-session', '-t', `=${session}`]);
      } catch {
        exists = false;
      }
      const pane = (exists ? tmux(['new-window', ...place, '-t', `=${session}:`, line]) : tmux(['new-session', ...place, '-s', session, '-x', '200', '-y', '50', line])).trim();
      // A pane whose claude ends stays on screen, so its last words can be read; `close` ends it. A window
      // that is gone already ended at once.
      try {
        tmux(['set-option', '-w', '-t', pane, 'remain-on-exit', 'on']);
      } catch {
        throw new EngineError('agent_exited', `${command[0]} ended at once`);
      }
      return pane;
    },
    ready: async (state, ms) => {
      for (const until = Date.now() + ms; Date.now() < until; await sleep(500)) {
        const now = await status(state);
        if (now === 'idle') return 'ready';
        if (now === 'blocked') return 'blocked';
        if (now === 'gone') return 'stuck';
      }
      return 'stuck';
    },
    // Pasted as one bracketed paste, so newlines do not submit it; Enter goes in once the paste is on screen, and
    // again while the pane has not taken it.
    prompt: async (state, text) => {
      const before = hookState(state)?.prompts ?? 0;
      tmux(['load-buffer', '-b', 'hecpack', '-'], text);
      tmux(['paste-buffer', '-d', '-p', '-r', '-b', 'hecpack', '-t', state.pane]);
      const until = Date.now() + SUBMIT_MS;
      for (let step = 0; Date.now() < until; step += 1) {
        await sleep(500);
        if ((hookState(state)?.prompts ?? 0) > before) return;
        if (step % 6 === 0) tmux(['send-keys', '-t', state.pane, 'Enter']);
      }
      throw new EngineError('prompt_not_taken', `the pane did not take the prompt in ${SUBMIT_MS / 1000}s`);
    },
    key: async (state, key) => tmux(['send-keys', '-t', state.pane, key === 'enter' ? 'Enter' : 'Escape']),
    close: async ({ pane }) => {
      try {
        tmux(['kill-pane', '-t', pane]);
      } catch {
        // Gone already.
      }
    },
  };
};

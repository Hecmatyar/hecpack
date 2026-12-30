// Panes in herdr (https://herdr.dev): one tab per pane in the workspace named after the project. herdr itself says
// whether an agent is idle, working or blocked. Its CLI prints JSON; prompts go through its socket API, so a text
// arrives as it is, whatever it starts with. A server that is down is started once, in the background.

import { spawn, spawnSync } from 'node:child_process';
import { createConnection } from 'node:net';
import { basename } from 'node:path';
import { asksOnScreen, cleanEnv, EngineError, hookState, sleep } from './engine.mjs';

const PROMPT_MS = 30000;
const SERVER_MS = 15000;
// How long a new pane's shell may take to its prompt: herdr refuses to start an agent there until then.
const SHELL_MS = 30000;
const DOWN = 'server_not_running';

export const herdrEngine = ({ binary }) => {
  const once = (args) => {
    const call = spawnSync(binary, args, { encoding: 'utf8', env: cleanEnv(), maxBuffer: 32 * 1024 * 1024 });
    if (call.error) throw new EngineError('spawn_failed', call.error.message);
    const output = call.status === 0 ? call.stdout : call.stderr || call.stdout;
    let reply;
    try {
      reply = JSON.parse(output);
    } catch {
      // A screen read prints the screen as it is.
      if (call.status === 0) return { text: output };
      throw new EngineError('bad_output', output.trim() || `exit ${call.status}`);
    }
    if (reply.error) throw new EngineError(reply.error.code, reply.error.message);
    return reply.result ?? reply;
  };
  const startServer = async () => {
    spawn(binary, ['server'], { detached: true, stdio: 'ignore', env: cleanEnv() }).unref();
    for (const until = Date.now() + SERVER_MS; Date.now() < until; await sleep(300)) {
      if (/status: running/.test(spawnSync(binary, ['status', 'server'], { encoding: 'utf8', env: cleanEnv() }).stdout)) return;
    }
    throw new EngineError(DOWN, `herdr's server did not come up in ${SERVER_MS / 1000}s; open herdr once and try again`);
  };
  const herdr = async (args) => {
    try {
      return once(args);
    } catch (error) {
      if (error.code !== DOWN) throw error;
      await startServer();
      return once(args);
    }
  };
  const socketPath = async () => {
    if (process.env.HERDR_SOCKET_PATH) return process.env.HERDR_SOCKET_PATH;
    const name = process.env.HERDR_SESSION;
    const session = (await herdr(['session', 'list', '--json'])).sessions.find((each) => (name ? each.name === name : each.default));
    if (!session) throw new EngineError('no_session', `no herdr session ${name ?? '(default)'}`);
    return session.socket_path;
  };
  const api = async (method, params) => {
    const socket = await socketPath();
    const line = await new Promise((done, fail) => {
      const client = createConnection(socket);
      let data = '';
      client.setEncoding('utf8');
      client.on('connect', () => client.write(`${JSON.stringify({ id: `hecpack:${method}`, method, params })}\n`));
      client.on('data', (chunk) => {
        data += chunk;
        if (!data.includes('\n')) return;
        client.end();
        done(data.slice(0, data.indexOf('\n')));
      });
      client.on('error', (error) => fail(new EngineError(DOWN, error.message)));
      client.on('close', () => fail(new EngineError('no_reply', `${method}: closed with no reply`)));
    });
    const reply = JSON.parse(line);
    if (reply.error) throw new EngineError(reply.error.code, reply.error.message);
    return reply.result;
  };

  const screen = async (pane) => (await herdr(['pane', 'read', pane, '--source', 'visible'])).text;

  const startAgent = async (args) => {
    for (const until = Date.now() + SHELL_MS; ; await sleep(500)) {
      try {
        return await herdr(args);
      } catch (error) {
        if (error.code !== 'agent_pane_busy' || Date.now() >= until) throw error;
      }
    }
  };

  const status = async (state) => {
    try {
      const now = (await herdr(['agent', 'get', state.pane])).agent?.agent_status ?? 'unknown';
      if (now !== 'idle' && now !== 'done') return now;
      // herdr takes a dialog it does not know for an idle prompt.
      return hookState(state)?.state !== 'idle' && asksOnScreen(await screen(state.pane)) ? 'blocked' : 'idle';
    } catch (error) {
      if (/not_found|no_agent|not_an_agent/.test(error.code)) return 'gone';
      throw error;
    }
  };

  return {
    name: 'herdr',
    look: (_root, pane) => `herdr agent attach ${pane}`,
    status,
    screen,
    open: async ({ root, title, env }) => {
      const label = basename(root);
      const place = ['--cwd', root, ...Object.entries(env).flatMap(([name, value]) => ['--env', `${name}=${value}`]), '--no-focus'];
      const workspace = (await herdr(['workspace', 'list'])).workspaces.find((each) => each.label === label);
      let pane;
      if (workspace) pane = (await herdr(['tab', 'create', '--workspace', workspace.workspace_id, '--label', title, ...place])).root_pane.pane_id;
      else {
        const created = await herdr(['workspace', 'create', '--label', label, ...place]);
        await herdr(['tab', 'rename', created.tab.tab_id, title]);
        pane = created.root_pane.pane_id;
      }
      await herdr(['pane', 'rename', pane, title]);
      return pane;
    },
    // herdr starts the agent itself in the pane's shell and says when it can take a prompt.
    ready: async (state, ms, command) => {
      const { pane, role, task, session } = state;
      const name = `${`${role}-${task}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 27)}-${session.slice(0, 4)}`;
      try {
        await startAgent(['agent', 'start', name, '--kind', 'claude', '--pane', pane, '--timeout', String(ms), '--', ...command.slice(1)]);
        return (await status(state)) === 'blocked' ? 'blocked' : 'ready';
      } catch (error) {
        if (error.code === 'agent_not_ready') return 'blocked';
        if (error.code === 'timeout') return 'stuck';
        throw error;
      }
    },
    prompt: async (state, text) => {
      try {
        await api('agent.prompt', { target: state.pane, text, wait: { until: ['working', 'blocked'], timeout_ms: PROMPT_MS } });
      } catch (error) {
        // A turn over before herdr looked was still submitted; a late timeout can come after the text went in,
        // and a retry would send it twice.
        if (error.code === 'agent_prompt_stalled') return;
        if (error.code === 'timeout' && ['working', 'blocked'].includes(await status(state))) return;
        throw error;
      }
    },
    key: async ({ pane }, key) => herdr(['agent', 'send-keys', pane, key === 'enter' ? 'enter' : 'esc']),
    close: async ({ pane }) => {
      try {
        await herdr(['pane', 'close', pane]);
      } catch (error) {
        if (!/not_found/.test(error.code)) throw error;
      }
    },
  };
};

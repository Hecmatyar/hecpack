// What a role's pane starts with beside its model. The roles that only read start without the skill list and the MCP
// servers, which they never use. A read-only role (hooks/guard.mjs) also gets a settings file whose deny rules keep
// Claude Code's own tools, Bash redirects and copies included, from the project, but for the role's own output; the guard
// hook judges the same writes, and the git and shell ones these rules do not read.

import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OWN, READ_ONLY } from '../../hooks/guard.mjs';

const LEAN = new Set(['reviewer', 'slice-reviewer', 'thinker']);

const entriesOf = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};

/**
 * The whole project; with an output folder every entry beside each folder on the way to it, since a folder cannot be
 * carved out of a denied one, and the root's files made later. Paths are absolute (`//`): a relative one matches at any
 * depth, inside the output folder too.
 */
export const denyRules = (root, own) => {
  if (!own) return [`Edit(/${root}/**)`];
  const steps = own.split('/').filter(Boolean);
  const beside = steps.flatMap((step, depth) => {
    const dir = join(root, ...steps.slice(0, depth));
    return entriesOf(dir).filter(({ name }) => name !== step).map((entry) => `Edit(/${join(dir, entry.name)}${entry.isDirectory() ? '/**' : ''})`);
  });
  return [...beside, `Edit(/${root}/*.*)`];
};

export const settingsFile = ({ root, session }) => join(root, 'tmp/delegate', `${session}.settings.json`);

/** The arguments; writes the settings file they name. */
export const startArgs = ({ root, role, session }, config = {}) => {
  const lean = LEAN.has(role) ? ['--disable-slash-commands', '--strict-mcp-config'] : [];
  const agent = `hecpack:${role}`;
  if (!READ_ONLY.has(agent) || config.guards?.readOnlyAgents === false) return lean;
  const file = settingsFile({ root, session });
  // An output folder with a * in it (a slice review's run folder) is for subagents: a pane's report is its last message.
  const deny = denyRules(root, OWN[agent]?.find((dir) => !dir.includes('*')));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ permissions: { deny } }, null, 2)}\n`);
  return [...lean, '--settings', file];
};

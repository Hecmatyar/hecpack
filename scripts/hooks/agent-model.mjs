#!/usr/bin/env node
// PreToolUse (Agent): an Agent call must fit the agent's row in `agentModels` of the project's
// .claude/hecpack/config.json: the model it runs on (the call's `model`, else the agent file's) is the row's
// `model`, one of its `models`, its Fable `fallback` or its `risky` choice; the effort (the call's `effort`, else the agent
// file's) is one the row names for that model (`efforts`, else `effort`). A Fable row takes either `model: "fable"` or its fallback,
// the agent file's Opus at xhigh, so a session whose Fable limit is out switches by dropping the override,
// with no config edit; with `fable: false` in the config only the fallback is allowed. Below the
// `full` budget the rows differ from the agent files, so a call without overrides is refused with the model and
// effort to pass. Agents without a row
// are free, and so is a hecpack agent this version no longer ships (an older config may still list one, such
// as hecpack:architect; Claude Code reports the unknown agent itself). A hecpack agent the project left
// out (`without`, chosen at /init when another plugin does that job) is refused, and so is a design brief
// (`[design]` first) to a general-purpose agent where the project has the design agents. A pane (role.mjs) is a
// role itself and starts none of the roles.
// A project without the config is not set up by hecpack: the hook stays silent.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PANE_ROLES, paneAgent } from './role.mjs';

export const CONFIG = '.claude/hecpack/config.json';
const PLUGIN_ROOT = resolve(process.env.CLAUDE_PLUGIN_ROOT ?? fileURLToPath(new URL('../..', import.meta.url)));

const GENERIC = new Set([undefined, '', 'general-purpose', 'claude', 'Plan', 'Explore']);
// A sub-session's brief starts with its tag (workflow.md § Triage); keywords are not counted here, they would
// refuse briefs about design docs and tools.
const DESIGN_TAG = /^\s*\[design\]/i;
const DESIGN_AGENTS = ['hecpack:design-lead', 'hecpack:designer'];

// `claude-opus-5-5` counts as `opus`: rows hold aliases only.
const family = (model) => String(model).replace(/^claude-([a-z]+)-.*$/, '$1');

const agentFile = (type) => typeof type === 'string' && type.startsWith('hecpack:') && join(PLUGIN_ROOT, 'agents', `${type.slice('hecpack:'.length)}.md`);

// A `hecpack:` agent whose file this plugin version does not have.
export const retired = (type) => Boolean(agentFile(type)) && !existsSync(agentFile(type));

// The model and effort an agent file sets in its frontmatter (hecpack agents only); {} when unknown.
export const agentDefaults = (type) => {
  const file = agentFile(type);
  if (!file || !existsSync(file)) return {};
  const head = readFileSync(file, 'utf8').split(/^---$/m)[1] ?? '';
  const field = (name) => head.match(new RegExp(`^${name}:\\s*(\\S+)`, 'm'))?.[1];
  return { model: field('model'), effort: field('effort') };
};

const describe = (option) => `${option.model}${option.efforts ? ` at effort ${option.efforts.join(' or ')}` : ''}`;

export const modelReason = ({ agentModels, fable, budget = 'full' } = {}, type, call = {}, own = {}) => {
  // A fork always inherits the session's model and ignores `model`.
  if (type === 'fork') return false;
  const row = agentModels?.[type];
  if (!row) return false;
  const main = [row.model, ...(row.models ?? [])].filter((model, index, all) => all.indexOf(model) === index);
  // The row's own model takes any of `efforts` (the builder: high, or xhigh for a risky task), else its
  // `effort`; the agent file's effort is always one of them, so a config written by an older hecpack, whose row
  // still names the old default, never refuses a call that takes the file's default. Not below the full budget,
  // whose rows are lower than the files on purpose.
  const efforts = (model) => (model === row.model && (row.efforts || row.effort) ? [...new Set([...(row.efforts ?? [row.effort]), ...(budget === 'full' && own.effort && family(own.model ?? row.model) === model ? [own.effort] : [])])] : undefined);
  const others = [row.fallback, row.risky].filter(Boolean).map((item) => ({ model: item.model, efforts: item.effort ? [item.effort] : undefined }));
  let options = [...main.map((model) => ({ model, efforts: efforts(model) })), ...others];
  if (fable === false) options = options.filter((option) => option.model !== 'fable');
  if (!options.length) return false;
  const where = `agentModels in ${CONFIG}`;
  const fitting = (model) => options.find((item) => item.model === family(model ?? row.model));
  const fits = (option, effort) => Boolean(option) && (!option.efforts || option.efforts.includes(effort));
  // Dropping the override helps only when the agent file's own choice is allowed.
  const fix = (name) =>
    fits(fitting(own.model), own.effort)
      ? `change or drop the ${name} override`
      : `pass ${options.map((item) => `model: "${item.model}"${item.efforts ? ` with effort: "${item.efforts[0]}"` : ''}`).join(', or ')}`;
  const option = fitting(call.model ?? own.model);
  if (!option) return `${type} runs on ${options.map(describe).join(' or ')} (${where}); ${fix('model')}.`;
  if (!fits(option, call.effort ?? own.effort)) {
    return `${type} on ${option.model} runs at effort ${option.efforts.join(' or ')} (${where}); ${fix('effort')}.`;
  }
  return false;
};

export const withoutReason = (without, type) =>
  Array.isArray(without) && without.includes(type) && `${type} is left out in this project (without in ${CONFIG}): another plugin's agent or skill does this job here.`;

export const paneReason = (pane, type) =>
  Boolean(pane) && PANE_ROLES.some((role) => type === `hecpack:${role}`) && `You are a pane that plays ${pane}: roles are started by the orchestrator, never from a pane (hecpack core/worker.md). Do the work yourself, or end your turn with what you need.`;

export const designReason = (agentModels, type, prompt) =>
  GENERIC.has(type) &&
  DESIGN_TAG.test(String(prompt ?? '')) &&
  DESIGN_AGENTS.some((agent) => agentModels?.[agent]) &&
  'Design work runs in its own agents (hecpack workflow.md § Design): ideas, revisions and the build spec in subagent_type "hecpack:design-lead", boards and mockups from the spec in subagent_type "hecpack:designer" (with model "sonnet" for a mechanical pass).';

const main = () => {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  const file = join(root, CONFIG);
  if (!existsSync(file)) return;
  const config = JSON.parse(readFileSync(file, 'utf8'));
  const { subagent_type: type, model, effort, prompt } = input.tool_input ?? {};
  if (retired(type)) return;
  const reason =
    paneReason(paneAgent(), type) ||
    withoutReason(config.without, type) ||
    designReason(config.agentModels, type, prompt) ||
    modelReason(config, type, { model, effort }, agentDefaults(type));
  if (!reason) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    }),
  );
};

// A hook failure never blocks the call: report to stderr and exit 0.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`hecpack agent-model hook: ${error.message}`);
  }
}

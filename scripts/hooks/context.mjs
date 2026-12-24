#!/usr/bin/env node
// UserPromptSubmit / SubagentStart / SessionStart: injects the mandatory rules listed in the project's
// .claude/hecpack/context-map.json. A tag in the prompt ([S], [M], [code], [coord], [q], ...) or a subagent's
// name picks the files; an untagged prompt gets the default type plus types whose keywords it contains.
// One hook output is capped at 10,000 chars, so the files are packed into parts and the hook is registered
// once per part (`--part N`, HOOK_PARTS times in hooks/hooks.json); each part computes the layout itself, so
// the parallel processes never race. The order they arrive in is not ours, so each part says its number and that
// it may come out of order. A part with nothing to carry prints nothing.
// In a pane (role.mjs) the first prompt gets the role instead: its agent file, core/worker.md and the rule set
// of that agent; tags and keywords in a brief change nothing there.
// A project without the context map is not set up by hecpack: the hook stays silent.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { paneAgent } from './role.mjs';

export const PLUGIN_ROOT = resolve(
  process.env.CLAUDE_PLUGIN_ROOT ??
    fileURLToPath(new URL('../..', import.meta.url)),
);
export const MANIFEST = '.claude/hecpack/context-map.json';
// How many times hooks/hooks.json registers the hook per event: up to 14 × ~9.8k chars of rules.
export const HOOK_PARTS = 14;
// Files the map may name before the project has them (or after it dropped them): skipped without a word. Any
// other missing file is a failure the agent hears of.
export const OPTIONAL = new Set([
  '.claude/hecpack/release.md',
  '.claude/hecpack/patterns/README.md',
]);
// Room a part may leave empty to end at a `## ` heading instead of between two list items.
const HEADING_SLACK = 600;
const PLUGIN_PREFIX = 'hecpack:';
const CONTINUED = ' (continued)';
// Another session's state files older than a week are removed when any session starts.
const STALE_MS = 7 * 24 * 60 * 60 * 1000;

export const readManifest = (root) =>
  JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'));

// Types the prompt asks for: tags first; without a tag the default type and every type whose keyword
// appears as a whole word (a word is bounded by anything but a letter or digit, so Cyrillic works).
export const promptTypes = (prompt, manifest) => {
  const types = [];
  for (const [, tag] of prompt.matchAll(/\[([a-z0-9-]+)\]/gi)) {
    const type = manifest.tags[tag.toLowerCase()];
    if (type && !types.includes(type)) types.push(type);
  }
  if (types.length) return types;
  const text = prompt.toLowerCase();
  const byWord = Object.entries(manifest.keywords ?? {})
    .filter(([, words]) => words.some((word) => hasWord(text, word)))
    .map(([type]) => type);
  return [
    manifest.untagged,
    ...byWord.filter((type) => type !== manifest.untagged),
  ];
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const hasWord = (text, word) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(word.toLowerCase())}(?![\\p{L}\\p{N}])`,
    'u',
  ).test(text);

// Output parts: the files of the types in order, without repeats and without the `skip` ones. The text flows:
// a file starts in the room the one before left, and one that does not fit goes on in the next part.
export const planParts = ({ manifest, specs, skip = [], root }) => {
  const size = manifest.limit - 200;
  const parts = [];
  let part = '';
  for (const spec of new Set(specs)) {
    if (skip.includes(spec)) continue;
    if (OPTIONAL.has(spec) && !existsSync(resolveSpecPath(root, spec))) continue;
    let rest = readSpec(root, spec).trim();
    let head = `=== ${spec} ===\n`;
    while (rest) {
      const start = `${part && '\n'}${head}`;
      const room = size - part.length - start.length - 1;
      let at = rest.length <= room ? rest.length : cutAt(rest, room);
      // A block longer than a whole part is cut at a line end.
      if (at <= 0 && !part) at = rest.lastIndexOf('\n', room);
      if (at > 0) {
        part += `${start}${rest.slice(0, at).trim()}\n`;
        rest = rest.slice(at).trim();
        head = `=== ${spec}${CONTINUED} ===\n`;
      } else if (!part) {
        throw new Error(`${spec}: a line over ${room} chars has no place to split`);
      }
      if (rest) {
        parts.push(part);
        part = '';
      }
    }
  }
  if (part) parts.push(part);
  return parts;
};

// The text of part `part` (from 1) of `count` registered parts; what did not fit is named in the last one.
export const renderPart = ({ parts, part, count, label }) => {
  const text = parts[part - 1];
  if (text === undefined || part > count) return '';
  const total = Math.min(parts.length, count);
  const order = total > 1 ? '; parts may arrive in any order, read them by number' : '';
  const head = `Project rules auto-loaded for ${label} (part ${part} of ${total}${order}), binding like CLAUDE.md:\n\n`;
  const rest =
    part === count && parts.length > count
      ? `\nMore mandatory rules did not fit the hook parts; read them now: ${parts
          .slice(count)
          .flatMap((extra) => [...extra.matchAll(/^=== (.+) ===$/gm)])
          .map(([, name]) => name.replace(CONTINUED, ''))
          .filter((name, index, names) => names.indexOf(name) === index)
          .join(', ')}\n`
      : '';
  return head + text + rest;
};

// What a pane playing `agent` gets, once per session and again after a compaction.
export const paneSpecs = (agent, manifest) => [
  `${PLUGIN_PREFIX}agents/${agent.slice(PLUGIN_PREFIX.length)}.md`,
  `${PLUGIN_PREFIX}core/worker.md`,
  ...(manifest.agents?.[agent] ?? []),
];

export const specsOf = (types, table) =>
  types.flatMap((type) => table[type] ?? []);

// `hecpack:` paths resolve in the plugin, others in the project; `path#Heading` keeps one `## Heading`
// section; a trailing `~top` keeps only unindented lines (a list's top level). `${CLAUDE_PLUGIN_ROOT}` in the
// text becomes the plugin's path, as Claude Code does in agent and skill files, so the rules can name the
// plugin's scripts as plain commands.
export const resolveSpecPath = (root, path) =>
  path.startsWith(PLUGIN_PREFIX)
    ? join(PLUGIN_ROOT, path.slice(PLUGIN_PREFIX.length))
    : join(root, path);

const readSpec = (root, spec) => {
  const top = spec.endsWith('~top');
  const [path, heading] = (top ? spec.slice(0, -'~top'.length) : spec).split(
    '#',
  );
  let text = readFileSync(resolveSpecPath(root, path), 'utf8').replaceAll(
    '${CLAUDE_PLUGIN_ROOT}',
    PLUGIN_ROOT,
  );
  // An agent file goes to a pane as text: its frontmatter is for Claude Code.
  if (path.startsWith(`${PLUGIN_PREFIX}agents/`)) text = text.replace(/^---\n[\s\S]*?\n---\n/, '');
  if (heading) {
    const start = text.indexOf(`\n## ${heading}\n`);
    if (start === -1) throw new Error(`${spec}: no "## ${heading}" section`);
    const end = text.indexOf('\n## ', start + 1);
    text = text.slice(start + 1, end === -1 ? undefined : end);
  }
  return top
    ? text
        .split('\n')
        .filter((line) => !/^\s/.test(line))
        .join('\n')
    : text;
};

// Where a text longer than the room is cut: the last list item or paragraph that fits, or the last `## `
// heading when it is close to it; never right after a heading, away from its text. 0: nothing fits.
const cutAt = (text, room) => {
  if (room <= 0) return 0;
  const fits = text.slice(0, room + 1);
  const heading = Math.max(fits.lastIndexOf('\n## '), 0);
  let item = Math.max(fits.lastIndexOf('\n- '), fits.lastIndexOf('\n\n'), 0);
  const before = fits.slice(0, item).trimEnd();
  const lastLine = before.lastIndexOf('\n') + 1;
  if (/^#+ /.test(before.slice(lastLine))) item = Math.max(lastLine - 1, 0);
  return heading && item - heading < HEADING_SLACK ? heading : item;
};

const stateDir = (root) =>
  join(
    tmpdir(),
    'hecpack-context',
    createHash('sha1').update(root).digest('hex').slice(0, 12),
  );

const stateFile = (root, session, part) =>
  join(stateDir(root), `${session}.part${part}.json`);

const readDone = (root, session, part) => {
  const file = stateFile(root, session, part);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).types : [];
};

let input;

const main = () => {
  input = JSON.parse(readFileSync(0, 'utf8'));
  const root = resolve(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? '.');
  if (!existsSync(join(root, MANIFEST))) return;
  const event = input.hook_event_name;
  const session = String(input.session_id ?? 'unknown').replace(/[^\w-]/g, '');

  // After a compaction or clear the injected rules are gone with the history: the next prompt injects them again.
  if (event === 'SessionStart') {
    const dir = stateDir(root);
    if (!existsSync(dir)) return;
    const stale = Date.now() - STALE_MS;
    for (const name of readdirSync(dir)) {
      const file = join(dir, name);
      if (name.startsWith(`${session}.part`) || statSync(file).mtimeMs < stale)
        rmSync(file);
    }
    return;
  }

  const part = Number(process.argv[process.argv.indexOf('--part') + 1]);
  const manifest = readManifest(root);
  let parts;
  let label;
  let count;
  if (event === 'SubagentStart') {
    const specs = manifest.agents?.[input.agent_type];
    if (!specs) return;
    parts = planParts({ manifest, specs, root });
    label = `the ${input.agent_type} agent`;
    count = HOOK_PARTS;
  } else if (event === 'UserPromptSubmit') {
    const done = readDone(root, session, part);
    const agent = paneAgent();
    const table = agent ? { [agent]: paneSpecs(agent, manifest) } : manifest.types;
    const types = (agent ? [agent] : promptTypes(String(input.prompt ?? ''), manifest)).filter(
      (type) => !done.includes(type),
    );
    if (!types.length) return;
    parts = planParts({
      manifest,
      specs: specsOf(types, table),
      skip: specsOf(done, table),
      root,
    });
    label = agent ? `this pane, which plays ${agent}` : `${types.join(' + ')} work`;
    count = HOOK_PARTS;
    mkdirSync(stateDir(root), { recursive: true });
    writeFileSync(
      stateFile(root, session, part),
      JSON.stringify({ types: [...done, ...types] }),
    );
  } else {
    return;
  }

  const text = renderPart({ parts, part, count, label });
  if (!text) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: event, additionalContext: text },
    }),
  );
};

// A failure never blocks the prompt or the agent, but never passes silently either: the first part tells
// the agent the rules did not load and names the files to read.
export const failureNotice = (message) =>
  `Mandatory project context failed to load (${message}). Before any work, read ${MANIFEST} and the files it lists for this task.`;

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    console.error(`hecpack context hook: ${error.message}`);
    const event = input?.hook_event_name;
    const part = Number(process.argv[process.argv.indexOf('--part') + 1]);
    if (
      (event === 'UserPromptSubmit' || event === 'SubagentStart') &&
      part === 1
    ) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: event,
            additionalContext: failureNotice(error.message),
          },
        }),
      );
    }
  }
}

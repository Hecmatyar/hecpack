// What /preview, /init and the scan share: reading the project, finding the sources, recommending a level
// Nothing here writes.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detect, readJson as tryJson } from './detect.mjs';
import { droppedDocs } from './docs.mjs';
import { summarizeLayout } from './layout.mjs';
import { agentsFor, changedSections, jsonEdited, LEVELS, plan, recommendLevel, savedSetup, warnings } from './plan.mjs';
import { audit } from './audit.mjs';
import { findBinary, findEngine } from './delegate/engine.mjs';
import { available, findSources, readEnabled } from './sources.mjs';
import { parseStack } from './validate.mjs';

export const PLUGIN_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const pluginVersion = () => readJson(join(PLUGIN_ROOT, '.claude-plugin/plugin.json')).version;

export const projectReader = (root) => (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : undefined);

// `- React Native 0.86.1 (framework).` of stack.md § Technologies, with or without its sources → the technology it
// names (the longest label wins) and the version written there.
const TECH_LINE = /^- (.+?) \([^()]*\)\.(?= Sources: |[ \t]*\r?$)/gm;
const TECH_SECTION = /^## Technologies[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m;
const writtenTechs = (text, techs) => {
  const labels = [...techs].sort((a, b) => b.label.length - a.label.length);
  return [...(TECH_SECTION.exec(text)?.[1] ?? '').matchAll(TECH_LINE)].map(([, head]) => {
    const tech = labels.find(({ label }) => head === label || (head.startsWith(`${label} `) && !head.slice(label.length + 1).includes(' ')));
    return { head, tech, version: tech && (head.slice(tech.label.length + 1) || undefined) };
  });
};

// A package script or a script file a command starts that is not there any more; null when it is there, or when the
// command starts something else.
const goneScript = (root, command) => {
  const file = /^(?:node|bash|sh|python3?|npx tsx)\s+([\w@./-]+\.\w+)(?=\s|$)/.exec(command)?.[1];
  if (file) return existsSync(join(root, file)) ? null : file;
  const [, pm, run, name] = /^(npm|pnpm|yarn|bun)\s+(run\s+)?([\w:.-]+)(?=\s|$)/.exec(command) ?? [];
  const pkg = tryJson(join(root, 'package.json'));
  if (!name || !pkg || pkg.scripts?.[name]) return null;
  // Without `run` npm takes only its own commands and the others any program as well.
  if (!run && !(pm === 'npm' ? name === 'test' : /^(?:typecheck|type-check|check-types|types|lint|test)$/.test(name))) return null;
  return !run && pm !== 'npm' && existsSync(join(root, 'node_modules/.bin', name)) ? null : `script ${name}`;
};

// The parts of the generated files nobody edited (their hash marks tell) that /init would write differently now:
// the plugin's templates changed since, or facts of the project. What hangs on the machine (installed plugins, env
// files git ignores) is found by planning for another machine too, and left out: a teammate's setup is no drift.
const staleParts = (root, detection, saved) => {
  const read = projectReader(root);
  const { packs } = readJson(join(PLUGIN_ROOT, 'catalog/packs.json'));
  const files = (facts, sources) => plan({ detection: facts, sources, level: saved.level, readProject: read, date: new Date().toISOString().slice(0, 10) });
  const { release } = detection;
  const elsewhere = files(
    { ...detection, release: { ...release, envFiles: release.envFiles.length ? [] : ['.env'] } },
    findSources({ techs: detection.techs, packs, enabled: new Set(['context7']), mcp: ['context7'], exists: () => true }),
  );
  return files(detection, findSources({ techs: detection.techs, packs })).flatMap(({ id, path, content, action, locked }, at) => {
    if (action !== 'update' || locked) return [];
    const name = path.split('/').at(-1);
    const before = read(path);
    if (id === 'config' || id === 'contextMap') {
      const same = jsonEdited(before) || JSON.stringify(JSON.parse(before)) === JSON.stringify(JSON.parse(content));
      return same ? [] : [{ file: name, text: `${name} would be written differently now` }];
    }
    if (!['stack', 'projectMap', 'release'].includes(id)) return [];
    const local = changedSections(content, elsewhere[at].content);
    return changedSections(before, content).filter((title) => !local.includes(title)).map((title) => ({ file: name, text: `${name} § ${title} would be written differently now` }));
  });
};

// What the generated files say that is not so any more: [{ kind: 'version' | 'technology' | 'folder' | 'command' |
// 'section', file, text }], [] without a setup. A section is named only in a file with nothing more exact to say.
// It takes a whole detection (under a second in a large monorepo); a caller that has one passes it.
export const drift = (root, detection) => {
  const read = projectReader(root);
  const [stack, map] = ['stack.md', 'project-map.md'].map((name) => read(`.claude/hecpack/${name}`));
  if (stack === undefined && map === undefined) return [];
  const out = [];
  const add = (kind, file, text) => out.push({ kind, file: `.claude/hecpack/${file}`, text });
  const catalog = readJson(join(PLUGIN_ROOT, 'catalog/technologies.json'));
  detection ??= detect(root, catalog);
  const saved = savedSetup(read);
  if (stack !== undefined) {
    const { techs } = detection;
    const written = writtenTechs(stack, catalog.technologies);
    const leftOut = saved.techsLeftOut ?? [];
    for (const { head, tech, version } of written) {
      if (!tech) continue;
      const now = techs.find((item) => item.id === tech.id);
      if (!now) add('technology', 'stack.md', `${head} is not in the project any more`);
      else if (version && now.version && version !== now.version) add('version', 'stack.md', `${tech.label} is ${now.version}, stack.md says ${version}`);
    }
    if (written.length) {
      for (const tech of techs) {
        if (!leftOut.includes(tech.id) && !written.some((item) => item.tech?.id === tech.id)) add('technology', 'stack.md', `${tech.label} is new`);
      }
    }
    for (const { command } of parseStack(stack)) {
      const gone = goneScript(root, command);
      if (gone) add('command', 'stack.md', `\`${command}\`: ${gone} is gone`);
    }
  }
  if (map !== undefined) {
    const folders = detection.folders.flatMap((unit) => unit.children);
    const listed = [...map.matchAll(/^- `([^`\n]+)`:/gm)].map((match) => match[1]);
    for (const path of listed) if (!existsSync(join(root, path))) add('folder', 'project-map.md', `${path} is gone`);
    for (const path of folders) if (!map.includes(`\`${path}\``)) add('folder', 'project-map.md', `${path} is not listed`);
  }
  if (LEVELS.includes(saved.level)) {
    const named = new Set(out.map((item) => item.file));
    for (const { file, text } of staleParts(root, detection, saved)) if (!named.has(`.claude/hecpack/${file}`)) add('section', file, text);
  }
  return out;
};

const KINDS = { version: ['version', 'versions'], technology: ['technology', 'technologies'], folder: ['folder', 'folders'], command: ['command', 'commands'], section: ['generated part', 'generated parts'] };

// One line of counts for the session start; '' without any.
export const driftLine = (items) => {
  if (!items.length) return '';
  const files = [...new Set(items.map((item) => item.file.split('/').at(-1)))];
  const counts = Object.entries(KINDS).flatMap(([kind, [one, many]]) => {
    const n = items.filter((item) => item.kind === kind).length;
    return n ? [`${n} ${n === 1 ? one : many}`] : [];
  });
  return `hecpack: ${files.join(', ')} ${files.length === 1 ? 'is' : 'are'} behind: ${counts.join(', ')}; /hecpack:init refreshes ${files.length === 1 ? 'it' : 'them'}.`;
};

// A line or two of it for people; '' without any.
const SHOWN_DRIFT = 8;
export const driftText = (items) =>
  items.length ? `Out of date: ${items.slice(0, SHOWN_DRIFT).map((item) => item.text).join('; ')}${items.length > SHOWN_DRIFT ? `; ${items.length - SHOWN_DRIFT} more` : ''}.` : '';

export const analyze = ({ project, claudeHome, level }) => {
  const root = resolve(project ?? process.cwd());
  const catalog = readJson(join(PLUGIN_ROOT, 'catalog/technologies.json'));
  const { packs } = readJson(join(PLUGIN_ROOT, 'catalog/packs.json'));
  const detection = detect(root, catalog);
  const enabled = readEnabled(claudeHome, detection.claude.enabledPlugins);
  const sources = findSources({ techs: detection.techs, packs, enabled, mcp: detection.claude.mcp, exists: (path) => existsSync(join(root, path)) });
  const bySource = Object.fromEntries(sources.map((item) => [item.tech, item.sources]));
  const recommended = recommendLevel(detection);
  return {
    root,
    detection,
    saved: savedSetup(projectReader(root)),
    drift: drift(root, detection),
    docsDropped: droppedDocs(root, detection.workspaces),
    sources,
    bySource,
    recommended,
    // What is installed around the project, against what hecpack would add at the chosen (else the
    // recommended) level, before anything is left out.
    audit: audit({ root, claudeHome, pluginRoot: PLUGIN_ROOT, agentList: agentsFor(level ?? recommended.level, detection.techs) }),
    warnings: warnings(detection.claude),
  };
};

export const checkTechs = (detection, techIds) => {
  const unknown = (techIds ?? []).filter((id) => !detection.techs.some((tech) => tech.id === id));
  if (unknown.length) throw new Error(`not found in this project: ${unknown.join(', ')}`);
};

const panesHere = () => {
  const { engine, install } = findEngine();
  return { engine, claude: findBinary('claude') !== null, ...(install ? { install } : {}) };
};

// The compact JSON the skills read before they ask the user anything.
export const scanSummary = (analysis) => {
  const { detection, bySource, recommended, warnings: warn, audit: installed } = analysis;
  return {
    hecpack: pluginVersion(),
    project: { name: detection.name, root: analysis.root, packageManager: detection.packageManager, workspaces: detection.workspaces },
    techs: detection.techs.map((tech) => ({
      id: tech.id,
      label: tech.label,
      kind: tech.kind,
      version: tech.version,
      // Only what is there now; [] leaves the technology to the project's own code and docs.
      sources: (bySource[tech.id] ?? []).filter(available).map((source) => `${source.kind}:${source.id}${source.enabled ? ' (on)' : ''}`),
    })),
    validation: detection.validation.map((item) => item.command),
    recommended,
    // Signals for the question «Is this live?», and what a new config.json asks before.
    live: detection.release.live,
    guards: { ask: detection.guardSeeds.ask.map((item) => item.reason), files: detection.guardSeeds.files },
    design: { tokens: detection.design.tokens.map((item) => item.path), figma: detection.design.figma.map((item) => item.url) },
    sourceLanguage: analysis.saved.answers?.sourceLanguage ?? (detection.i18n && (detection.i18n.sourceLanguage?.language ?? 'unclear')),
    answers: analysis.saved.answers,
    budget: analysis.saved.budget,
    modules: analysis.saved.modules,
    drift: analysis.drift,
    claude: detection.claude,
    docs: detection.docs,
    docsDropped: analysis.docsDropped,
    layout: summarizeLayout(detection.layout),
    audit: installed,
    // What Code Mode panes could run in on this machine; `install` is there when herdr is not.
    panes: panesHere(),
    warnings: warn,
  };
};

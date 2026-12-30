// token-literals: a component that writes a colour out by hand, or a spacing in pixels when the project has a
// spacing scale, although its package has design tokens. Off by itself in a project with no token source.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EMBEDDED_FILE } from '../code/source.mjs';
import { detectDesign, readJson } from '../detect.mjs';
import { within } from '../layout.mjs';
import { cssLiteralsOf } from './literals.mjs';

// Their configs start from a spacing scale of their own.
const SCALE_TOOLS = new Set(['tailwind', 'shadcn', 'uno', 'unocss', 'panda']);
const SCALE = /spac(?:e|es|ing)\b|gutter/i;
// Generated code, and folders of tools and notes.
const NOT_PRODUCT = /(?:^|\/)(?:__generated__|generated|\.[^/]+)\/|\.(?:gen|generated)\./;
const SHOWN = 3;

export const tokenLiterals = ({ root, layout, tree, graph, facts, covered }) => {
  const nodes = [...graph.nodes.values()].filter((node) => node.ui && covered(node.path));
  if (!nodes.length) return [];
  const packages = layout.packages.map(({ dir }) => ({ dir: dir === '.' ? '' : dir, pkg: readJson(join(root, dir, 'package.json')) })).filter((item) => item.pkg);
  const { tokens, iconFolders } = detectDesign(root, packages, tree);
  if (!tokens.length) return [];
  const sources = tokens.map(({ path, tool }) => ({ path, project: layout.projectOf(path), scale: SCALE_TOOLS.has(tool) || hasScale(root, tree, path) }));
  const reaches = projectImports(graph, layout);
  return nodes.flatMap(({ path, project }) => {
    if (NOT_PRODUCT.test(path) || [...tokens.map((item) => item.path), ...iconFolders].some((own) => within(path, own))) return [];
    const mine = sources.filter((source) => source.project === '.' || source.project === project || reaches.get(project)?.has(source.project));
    if (!mine.length) return [];
    const scale = mine.some((source) => source.scale);
    const found = (EMBEDDED_FILE.test(path) ? styleBlocks(root, path) : facts(path).literals).filter(({ kind }) => kind === 'colour' || scale);
    if (!found.length) return [];
    const list = (kind, name) => {
      const items = found.filter((item) => item.kind === kind);
      const texts = [...new Set(items.map((item) => item.text))];
      return items.length ? [`${items.length} literal ${name}${items.length > 1 ? 's' : ''} (${texts.slice(0, SHOWN).join(', ')}${texts.length > SHOWN ? ', …' : ''})`] : [];
    };
    const line = Math.min(...found.map((item) => item.line));
    return [{ rule: 'token-literals', file: path, line, note: `${[...list('colour', 'colour'), ...list('spacing', 'spacing')].join(', ')}: use the tokens of ${mine.slice(0, 2).map((item) => item.path).join(' or ')}` }];
  });
};

const hasScale = (root, tree, path) => tree.files.some((file) => within(file, path) && SCALE.test(readFileSync(join(root, file), 'utf8')));

// The packages each package declares or imports from.
const projectImports = (graph, layout) => {
  const dirs = new Map(layout.packages.filter((item) => item.name).map((item) => [item.name, item.dir]));
  const found = new Map(layout.packages.map((item) => [item.dir, new Set([...(item.deps ?? [])].filter((name) => dirs.has(name)).map((name) => dirs.get(name)))]));
  for (const node of graph.nodes.values()) {
    for (const { target } of node.imports) {
      const other = graph.nodes.get(target).project;
      if (other === node.project) continue;
      if (!found.has(node.project)) found.set(node.project, new Set());
      found.get(node.project).add(other);
    }
  }
  return found;
};

const styleBlocks = (root, path) => {
  const text = readFileSync(join(root, path), 'utf8');
  return [...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].flatMap((block) => {
    const start = block.index + block[0].indexOf('>') + 1;
    return cssLiteralsOf(block[1]).map(({ kind, at, text: value }) => ({ kind, text: value, line: text.slice(0, start + at).split('\n').length }));
  });
};

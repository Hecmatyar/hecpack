// Signals beside the import rules, warnings only: blocks one caller could take in, deep hook chains, exports
// nobody imports, hand-written copies of a central helper, late markup, long or empty comments on changed lines,
// and tests that mock or grow too much. A signal is a question for the author, never a break by itself.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODE_FILE } from '../code/source.mjs';
import { isTest, platformOf } from './graph.mjs';
import { createNames } from './names.mjs';
import { compileRules, globRegExp } from './rules.mjs';

// Tools that import by name convention: an import list says nothing about who uses a file there.
const AUTO_IMPORT = ['nuxt', 'unplugin-auto-import', 'unplugin-vue-components'];
const SHARED_LAYER = new Set(['shared', 'core', 'common']);
const GENERATED = /(?:^|\/)(?:__generated__|generated)\/|\.(?:gen|generated)\./;
// Under this many lines the growth is a case or two, such as a bug's failing test.
const GROWTH_FLOOR = 50;

// paths: only the files a task touched. changes: git's (changes.mjs), for the comments; growth: also weigh the
// tests against the source. → [{ rule, file, line?, note, whole? }]
export const signals = ({ root, graph, layout, tree, facts, rules: rawRules, paths, changes, growth = false }) => {
  const rules = compileRules(rawRules);
  const only = paths ? new Set(paths) : null;
  const covered = (path) => !only || only.has(path);
  const files = tree.files.filter((path) => CODE_FILE.test(path) && !path.endsWith('.d.ts'));
  const scoped = files.filter(covered);
  const project = { root, graph, layout, tree, facts, files, scoped, covered, rules, changes };
  const byName = ['one-caller', 'hook-depth', 'stray-exports'].filter(rules.on);
  const names = byName.length ? createNames(project) : null;
  const listed = layout.packages.some((item) => AUTO_IMPORT.some((dep) => item.deps?.has(dep)));
  return [
    ...(rules.on('one-caller') && !listed ? oneCaller(project, names) : []),
    ...(rules.on('hook-depth') ? hookDepth(project, names) : []),
    ...(rules.on('stray-exports') && !listed ? strayExports(project, names) : []),
    ...centralHelpers(project),
    ...lateMarkup(project),
    ...(changes ? comments(project) : []),
    ...testShape(project),
    ...(changes && growth ? testGrowth(project) : []),
  ].filter(rules.counts);
};

// ── The simplest path ───────────────────────────────────────────────────────────────────────────────────────

// Skipped: a block of a platform pair, one the package hands out, one its own file uses, a context's reader, a
// persisted store, a caller in another package, layer or slice (the owner's API), and a move that would push
// the caller past the kit limits.
const oneCaller = ({ graph, layout, tree, facts, covered, rules }, names) => {
  const place = (path) => {
    const layer = rules.layerOf(path);
    return [graph.nodes.get(path).project, layer?.index, layer?.slice].join('\0');
  };
  const found = [];
  for (const node of graph.nodes.values()) {
    const { path } = node;
    if (!covered(path) || names.isRoot(path) || hasVariants(layout, tree, path)) continue;
    for (const block of facts(path).blocks) {
      if (!block.exported || block.usedInFile || block.ownContext || block.persisted) continue;
      const exported = facts(path).exports.filter((item) => item.local === block.name);
      if (exported.some((item) => names.isPublic(path, item.name))) continue;
      const callers = new Set(exported.flatMap((item) => [...names.callersOf(path, item.name)]));
      if (callers.size !== 1) continue;
      const [caller] = callers;
      if (place(caller) !== place(path)) continue;
      const user = graph.nodes.get(caller);
      const lines = user.lines + node.lines - facts(path).importLines;
      const imports = new Set([...user.imports, ...node.imports].map((item) => item.target).concat([...user.external, ...node.external]));
      imports.delete(path);
      if (lines > rules.limits.kitLines || imports.size > rules.limits.kitImports) continue;
      const advice = {
        hook: 'inline it there or keep it private in that file',
        wrapper: 'it only passes its props through, use the inner component there',
        store: 'plain state there does, unless it must outlive the component',
      }[block.kind];
      found.push({ rule: 'one-caller', file: path, line: block.line, note: `${block.name} (${block.kind}) has one caller, ${caller}: ${advice}` });
    }
  }
  return found;
};

const hasVariants = (layout, tree, path) => {
  if (!layout.platforms.length) return false;
  const base = (file) => file.replace(/\.[cm]?[jt]sx?$/, '').replace(new RegExp(`\\.(?:${layout.platforms.join('|')})$`), '');
  const slash = path.lastIndexOf('/');
  const dir = slash < 0 ? '.' : path.slice(0, slash);
  return !!platformOf(layout, path) || tree.dirs.get(dir).files.filter((file) => CODE_FILE.test(file) && base(file) === base(path.slice(slash + 1))).length > 1;
};

// The deepest chain from a hook no other hook calls. Under a hook of another layer the shared layers' hooks are
// no levels: everyone may call them.
const hookDepth = ({ graph, facts, covered, rules }, names) => {
  const hooks = new Map();
  for (const path of graph.nodes.keys()) {
    const shared = SHARED_LAYER.has(rules.layerOf(path)?.name);
    for (const block of facts(path).blocks) if (block.kind === 'hook') hooks.set(`${path}#${block.name}`, { ...block, path, shared });
  }
  for (const [key, hook] of hooks) {
    hook.callees = hook.calls
      .map((name) => names.local(hook.path, name))
      .map((item) => item && `${item.path}#${item.local}`)
      .filter((callee) => callee !== key && hooks.has(callee));
  }
  const inner = new Set([...hooks.values()].flatMap((hook) => hook.callees.filter((callee) => hooks.get(callee).shared === hook.shared)));
  const chains = new Map();
  const chainOf = (key, fromShared, open = new Set()) => {
    const id = `${fromShared}\0${key}`;
    if (chains.has(id)) return chains.get(id);
    const hook = hooks.get(key);
    if (open.has(key) || (hook.shared && !fromShared)) return [];
    open.add(key);
    let deepest = [];
    for (const callee of hook.callees) {
      const chain = chainOf(callee, fromShared, open);
      if (chain.length > deepest.length) deepest = chain;
    }
    open.delete(key);
    chains.set(id, [hook, ...deepest]);
    return chains.get(id);
  };
  const found = [];
  for (const [key, hook] of hooks) {
    if (inner.has(key)) continue;
    const chain = chainOf(key, hook.shared);
    if (chain.length <= rules.limits.hookDepth || !chain.some((item) => covered(item.path))) continue;
    found.push({ rule: 'hook-depth', file: hook.path, line: hook.line, note: `a chain of ${chain.length} hooks, ${chain.map((item) => item.name).join(' → ')} (limit ${rules.limits.hookDepth})` });
  }
  return found;
};

// Runtime names only: a type rides along with what it describes. Tests and stories count as users. whole: the
// entire file has no user.
const strayExports = ({ graph, layout, facts, covered }, names) => {
  const found = [];
  for (const { path } of graph.nodes.values()) {
    if (!covered(path) || names.isRoot(path) || platformOf(layout, path) || GENERATED.test(path)) continue;
    const own = facts(path).exports.filter((item) => !item.type && !item.from);
    const stray = own.filter((item) => !names.isUsed(path, item.name) && !names.isPublic(path, item.name));
    if (!stray.length) continue;
    const whole = stray.length === own.length && !names.isTouched(path);
    const list = `${stray.slice(0, 5).map((item) => item.name).join(', ')}${stray.length > 5 ? ` and ${stray.length - 5} more` : ''}`;
    found.push({ rule: 'stray-exports', file: path, line: stray[0].line, note: `${list}: imported by no file`, whole });
  }
  return found;
};

// ── One mechanism ───────────────────────────────────────────────────────────────────────────────────────────

// centralHelpers: [{ pattern: a regular expression over the code (comments left out), use: the helper with its
// file, why, except: [globs] }]. A file named in use is the helper's own.
const centralHelpers = ({ root, graph, facts, scoped, rules }) => {
  if (!rules.on('central-helpers') || !rules.centralHelpers?.length) return [];
  const rows = rules.centralHelpers.map(({ pattern, use, why, except = [] }) => {
    if (typeof pattern !== 'string' || !pattern || !use) throw new Error('a centralHelpers row needs a pattern and use');
    try {
      return { find: new RegExp(pattern, 'gm'), use, why, except: except.map(globRegExp) };
    } catch {
      throw new Error(`centralHelpers: not a regular expression: ${pattern}`);
    }
  });
  const found = [];
  for (const path of scoped) {
    if (!graph.nodes.has(path)) continue;
    const mine = rows.filter(({ use, except }) => !use.split(/[\s,;()`#]+/).includes(path) && !except.some((glob) => glob.test(path)));
    if (!mine.length) continue;
    const text = withoutComments(readFileSync(join(root, path), 'utf8'), facts(path).comments);
    for (const { find, use, why } of mine) {
      const hits = [...text.matchAll(find)];
      if (!hits.length) continue;
      const line = text.slice(0, hits[0].index).split('\n').length;
      found.push({ rule: 'central-helpers', file: path, line, note: `${hits.length > 1 ? `${hits.length} places: ` : ''}use ${use}${why ? `, ${why}` : ''}` });
    }
  }
  return found;
};

const withoutComments = (text, blocks) => {
  let out = '';
  let at = 0;
  for (const { pos, stop } of blocks) {
    out += text.slice(at, pos) + text.slice(pos, stop).replace(/[^\n]/g, ' ');
    at = stop;
  }
  return out + text.slice(at);
};

// ── Components, comments, tests ─────────────────────────────────────────────────────────────────────────────

const lateMarkup = ({ graph, facts, scoped, rules }) =>
  scoped.flatMap((path) => {
    const markup = graph.nodes.has(path) && facts(path).markup;
    if (!markup || markup.gap <= rules.limits.kitMarkupGap) return [];
    return [{ rule: 'kit-markup-late', file: path, line: markup.line, note: `${markup.name}: markup starts ${markup.gap} lines in (limit ${rules.limits.kitMarkupGap})` }];
  });

const comments = ({ facts, scoped, rules, changes }) =>
  scoped.flatMap((path) => {
    if (!changes.lines.has(path) || GENERATED.test(path)) return [];
    const lines = changes.lines.get(path);
    const touched = ({ start, end }) => !lines || [...Array(end - start + 1).keys()].some((i) => lines.has(start + i));
    return facts(path)
      .comments.filter(touched)
      .flatMap((block) => {
        const hit = (note) => [{ rule: 'comments', file: path, line: block.start, note }];
        if (block.count > rules.limits.commentLines) return hit(`${block.count} lines of comment (limit ${rules.limits.commentLines})`);
        return block.restates ? hit('says what the next line says') : [];
      });
  });

const testShape = ({ facts, scoped, layout, rules }) =>
  scoped.filter(isTest).flatMap((path) => {
    const { mocks, setup, lines } = facts(path);
    const { testMocks, testSetup } = rules.limits;
    const own = mocks.filter(({ specifier }) => specifier.startsWith('.') || layout.resolveAlias(path, specifier, () => true));
    const modules = new Set(own.map((item) => item.specifier)).size;
    return [
      ...(modules >= testMocks ? [{ rule: 'test-shape', file: path, line: own[0].line, note: `${modules} of the project's own modules mocked (flagged from ${testMocks})` }] : []),
      ...(setup > testSetup ? [{ rule: 'test-shape', file: path, note: `${setup} of ${lines} lines before the first test (limit ${testSetup})` }] : []),
    ];
  });

// Net lines, so a move nets out.
const testGrowth = ({ rules, changes }) => {
  const code = [...changes.net].filter(([path]) => CODE_FILE.test(path) && !path.endsWith('.d.ts'));
  const tests = code.filter(([path]) => isTest(path));
  const sum = (items) => items.reduce((total, [, net]) => total + net, 0);
  const test = sum(tests);
  const source = sum(code.filter(([path]) => !isTest(path)));
  if (test < GROWTH_FLOOR || test <= rules.limits.testGrowth * source) return [];
  const signed = (net) => (net < 0 ? `${net}` : `+${net}`);
  const [file, most] = tests.sort((a, b) => b[1] - a[1])[0];
  return [{ rule: 'test-growth', file, note: `tests ${signed(test)} lines, source ${signed(source)} (limit ${rules.limits.testGrowth}×); this file ${signed(most)} of ${tests.length} test files` }];
};

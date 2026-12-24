// doc-paths: a path in backticks in the project's agent docs (CLAUDE.md files, .claude/rules, .claude/hecpack and what
// the context map lists) names something that exists. A renamed folder leaves a stale name nothing else catches.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, posix } from 'node:path';
import { OPTIONAL, PLUGIN_ROOT } from '../../hooks/context.mjs';
import { readJson } from '../detect.mjs';

const DOC_DIRS = ['.claude/hecpack', '.claude/rules'];
const INSTRUCTIONS = /(?:^|\/)CLAUDE(?:\.local)?\.md$/;
const EXTENSION =
  /[\w\])-]\.(?:[cm]?[jt]sx?|vue|svelte|astro|json[c5]?|mdc?|mdx|css|s[ac]ss|less|html|svg|png|ya?ml|toml|sh|py|rb|go|rs|java|kts?|swift|sql|graphql|prisma|xml|rules)$/;
// Prose, a command, a glob, a variable, a URL, a namespaced name or an ellipsis; a scoped package, a flag, an
// absolute or home path, a bare suffix (.test.ts).
const NOT_PATH = /[\s|=,;"'*?{}<>$\\^%!&:…]|\(\)|(?:^|\/)\.{3}|\.{3}$|^[@~/-]|^#|^\.\w+\.\w+$/;
const PLACEHOLDER = /(?:^|\/)(?:foo|bar|baz|x{1,3}|name|example|your[\w-]*|my[A-Z-][\w-]*|path\/to)(?=[./-]|$)/i;
// Names of products, not of files.
const PRODUCT = /^(?:node|next|vue|nuxt|three|d3|express|ember|backbone|chart|day|moment|p5|react|solid|alpine|discord|socket|plotly|ink)\.js$/i;

const walk = (root, dir) =>
  existsSync(join(root, dir))
    ? readdirSync(join(root, dir), { withFileTypes: true }).flatMap((item) => (item.isDirectory() ? walk(root, `${dir}/${item.name}`) : [`${dir}/${item.name}`]))
    : [];

// Read from the disk where git may ignore them (.claude/hecpack kept private).
export const agentDocs = ({ root, tree }) => {
  const map = readJson(join(root, '.claude/hecpack/context-map.json'));
  const mapped = [...Object.values(map?.types ?? {}), ...Object.values(map?.agents ?? {})]
    .flat()
    .filter((item) => typeof item === 'string' && !item.startsWith('hecpack:'))
    .map((item) => item.replace(/#.*$/, ''));
  const all = [...tree.files.filter((path) => INSTRUCTIONS.test(path)), ...DOC_DIRS.flatMap((dir) => walk(root, dir)), ...mapped];
  return new Set(all.filter((path) => /\.mdc?$/.test(path) && existsSync(join(root, path))));
};

// The covered docs whole; in the others only what names a file the task deleted or moved away (gone).
export const docPaths = ({ root, layout, tree, covered, gone = [], rules }, docs) => {
  const read = [...docs].filter((doc) => gone.length || covered(doc));
  if (!read.length) return [];
  const find = createFinder({ root, layout, tree });
  const named = (path) => gone.some((file) => `/${file}`.endsWith(`/${path}`) || `/${withoutExtension(file)}`.endsWith(`/${path}`) || `/${file}`.includes(`/${path}/`));
  const missing = read.flatMap((doc) =>
    tokensOf(readFileSync(join(root, doc), 'utf8')).flatMap(({ token, line }) => {
      const path = token.replace(/^(?:\.\/)+/, '').replace(/\/$/, '');
      const lost = named(path);
      if (!(covered(doc) || lost) || !find.isPath(token, doc, lost) || find.exists(path, doc) || rules.allowed(doc, path)) return [];
      return [{ doc, line, token, path }];
    }),
  );
  const ignored = ignoredPaths(root, missing.map(({ path }) => path));
  return missing
    .filter(({ path }) => !ignored.has(path) && !OPTIONAL.has(path))
    .map(({ doc, line, token, path }) => {
      const moved = path.includes('/') ? tree.files.filter((file) => posix.basename(file) === posix.basename(path)) : [];
      return { rule: 'doc-paths', file: doc, line, note: `'${token}' does not exist${moved.length === 1 ? `, there is ${moved[0]}` : ''}` };
    });
};

// [{ token, line }] outside the fenced blocks, without an #anchor or a :line.
const tokensOf = (text) => {
  let fence = null;
  return text.split('\n').flatMap((row, i) => {
    const mark = /^\s*(```+|~~~+)/.exec(row)?.[1];
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence ? null : mark;
      return [];
    }
    if (fence) return [];
    return [...row.matchAll(/(?<!`)`([^`]+)`(?!`)/g)].map(([, token]) => ({ token: token.replace(/(?<=.)#.*$/, '').replace(/:\d+(?:[-:,]\d+)*$/, ''), line: i + 1 }));
  });
};

const withoutExtension = (path) => path.replace(/(?:\.(?:ios|android|native|web))?\.\w+$/, '');

const createFinder = ({ root, layout, tree }) => {
  const dirs = [...tree.dirs.keys()];
  const folderNames = new Set(dirs.map((dir) => posix.basename(dir)));
  const packages = new Set([...builtinModules, ...layout.packages.flatMap((item) => [item.name, ...item.deps])]);
  // Every tail of every path (Button.tsx, ui/Button.tsx, ui/Button), built only when a direct look finds nothing.
  let tails;
  const isTail = (path) => {
    if (!tails) {
      tails = new Set();
      const all = [...tree.files, ...tree.files.map(withoutExtension), ...dirs];
      // Docs often leave src out: features/cart for libs/features/src/cart.
      for (const item of [...all, ...all.filter((path) => path.includes('/src/')).map((path) => path.replace('/src/', '/'))]) {
        for (let at = 0; at >= 0; at = item.indexOf('/', at) + 1 || -1) tails.add(item.slice(at));
      }
    }
    return tails.has(path);
  };
  const bases = ['', ...layout.packages.filter((item) => item.dir !== '.').map((item) => item.dir), ...DOC_DIRS];
  return {
    // The generated docs also name hecpack's own files (core/session.md).
    exists: (path, doc) => existsSync(join(root, posix.dirname(doc), path)) || bases.some((base) => existsSync(join(root, base, path))) || existsSync(join(PLUGIN_ROOT, path)) || isTail(path.replace(/^(?:\.\.\/)+/, '')),
    // A slash alone also joins words (and/or, application/json, origin/main): without an extension the first
    // folder has to be one of the project's.
    isPath: (token, doc, lost) => {
      if (NOT_PATH.test(token) || PLACEHOLDER.test(token) || PRODUCT.test(token)) return false;
      if (!token.includes('/')) return EXTENSION.test(token) && !packages.has(token);
      const [first, second] = token.split('/');
      if (packages.has(first) || existsSync(join(root, 'node_modules', first)) || /\w\.(?:com|org|io|dev|net)$/.test(first)) return false;
      return lost || EXTENSION.test(token) || first === '..' || (first === '.' ? !!second : folderNames.has(first) || existsSync(join(root, first)));
    },
  };
};

// Build output and scratch folders come and go: what git ignores is no stale name.
const ignoredPaths = (root, paths) => {
  if (!paths.length) return new Set();
  try {
    const input = [...new Set(paths)].filter((path) => !path.startsWith('..')).flatMap((path) => [path, `${path}/`]).join('\0');
    const out = execFileSync('git', ['check-ignore', '--stdin', '-z', '--no-index'], { cwd: root, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'] });
    return new Set(out.split('\0').map((path) => path.replace(/\/$/, '')));
  } catch {
    // Nothing is ignored, or no git here.
    return new Set();
  }
};

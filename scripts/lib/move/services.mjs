// The project's TypeScript with its checker, for rename: a language service for every tsconfig that lists files, all
// answering for the same texts, which can be replaced in memory before anything is written. References between
// projects are left out and a workspace package resolves to its source (layout.mjs knows where that is), so a use in
// another package reaches the declaration.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join, posix, relative } from 'node:path';
import { createResolver } from '../arch/graph.mjs';
import { SCRIPT_FILE } from '../layout.mjs';
import { ts } from '../code/typescript.mjs';

const CONFIG = /^[jt]sconfig[\w.-]*\.json$/;

// → [{ config, options, files: Set of absolute paths }]. One whose files another of its folder also lists adds
// nothing (tsconfig.build.json). One that others extend and that names no files of its own is their base, not a
// project, though it lists all below it: a tsconfig.json keeps what no project lists, any other name nothing. Without
// any config the scripts are read together.
const readProjects = (root, tree) => {
  const found = [];
  const bases = new Map();
  for (const config of tree.files.filter((path) => CONFIG.test(posix.basename(path))).sort()) {
    const path = join(root, config);
    const { config: json, error } = ts.readConfigFile(path, ts.sys.readFile);
    if (error) continue;
    for (const base of [json.extends ?? []].flat()) {
      const target = posix.join(posix.dirname(config), base.endsWith('.json') ? base : `${base}.json`);
      if (base.startsWith('.')) bases.set(target, (bases.get(target) ?? false) || posix.dirname(target) !== posix.dirname(config));
    }
    const { fileNames, options } = ts.parseJsonConfigFileContent(json, ts.sys, dirname(path), undefined, path);
    if (fileNames.length) found.push({ config, options, open: !json.files && !json.include, files: new Set(fileNames.filter((file) => tree.fileSet.has(relative(root, file).split('\\').join('/')))) });
  }
  // bases: the config another extends → whether one of another folder does.
  const isBase = ({ config, open }) => open && bases.has(config) && (!/^[jt]sconfig\.json$/.test(posix.basename(config)) || bases.get(config));
  const listed = new Set(found.filter((project) => !isBase(project)).flatMap(({ files }) => [...files]));
  for (const project of found.filter(isBase)) project.files = new Set(/^[jt]sconfig\.json$/.test(posix.basename(project.config)) ? [...project.files].filter((file) => !listed.has(file)) : []);
  const beside = (a, b) => a !== b && posix.dirname(a.config) === posix.dirname(b.config) && [...a.files].every((file) => b.files.has(file)) && (a.files.size < b.files.size || a.config > b.config);
  const projects = found.filter((project) => project.files.size && !found.some((other) => beside(project, other)));
  if (projects.length || found.length) return projects;
  const options = { allowJs: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [] };
  return [{ config: 'the scripts (no tsconfig)', options, files: new Set(tree.files.filter((path) => SCRIPT_FILE.test(path)).map((path) => join(root, path))) }];
};

// root: a real path, since the services answer with real paths.
export const createServices = ({ root, layout, tree }) => {
  const disk = new Map();
  const edited = new Map();
  const textOf = (file) => {
    if (edited.has(file)) return edited.get(file).text;
    if (!disk.has(file)) disk.set(file, existsSync(file) ? readFileSync(file, 'utf8') : undefined);
    return disk.get(file);
  };
  const repoPath = (file) => relative(root, file).split('\\').join('/');
  const registry = ts.createDocumentRegistry(ts.sys.useCaseSensitiveFileNames, root);
  const resolver = createResolver({ layout, tree });

  // TypeScript's own answer, unless it finds nothing (a platform file without a base) or a package's build output.
  const resolveModule = (specifier, from, options, cache) => {
    const own = ts.resolveModuleName(specifier, from, options, ts.sys, cache).resolvedModule;
    const path = own && repoPath(own.resolvedFileName);
    if (own && (own.extension !== '.d.ts' || path.startsWith('../') || path.includes('node_modules/') || tree.fileSet.has(path))) return own;
    const { target } = resolver(repoPath(from), specifier);
    return target && SCRIPT_FILE.test(target) && !target.endsWith('.d.ts') ? { resolvedFileName: join(root, target), extension: extname(target), isExternalLibraryImport: false } : own;
  };

  const services = new Map();
  const service = (project) => {
    if (!services.has(project)) {
      const cache = ts.createModuleResolutionCache(root, (name) => name, project.options);
      const host = {
        getCompilationSettings: () => project.options,
        getScriptFileNames: () => [...project.files],
        getScriptVersion: (file) => String(edited.get(file)?.version ?? 0),
        getScriptSnapshot: (file) => (textOf(file) === undefined ? undefined : ts.ScriptSnapshot.fromString(textOf(file))),
        getCurrentDirectory: () => root,
        getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
        resolveModuleNameLiterals: (literals, from, _, options) => literals.map(({ text }) => ({ resolvedModule: resolveModule(text, from, options, cache) })),
        ...Object.fromEntries(['fileExists', 'readFile', 'readDirectory', 'directoryExists', 'getDirectories', 'realpath'].map((name) => [name, ts.sys[name]])),
        useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      };
      services.set(project, ts.createLanguageService(host, registry));
    }
    return services.get(project);
  };

  return {
    root,
    projects: readProjects(root, tree),
    textOf,
    repoPath,
    service,
    program: (project) => service(project).getProgram(),
    // Absolute path → its new text; the services answer for it from the next question on.
    setTexts: (texts) => {
      for (const [file, text] of texts) edited.set(file, { text, version: (edited.get(file)?.version ?? 0) + 1 });
    },
  };
};

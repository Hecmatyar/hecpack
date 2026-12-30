// A package whose importers read its build output is checked as it was last built: a change to its source that is not
// built yet passes or fails for the wrong reason. Judged by times, after the run, which may have built it.

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CODE_FILE } from '../code/source.mjs';
import { readJson } from '../detect.mjs';

const TEST_FILE = /\.(?:test|spec|stories)\.\w+$|(?:^|\/)__(?:tests|mocks)__\//;
const FIELDS = ['types', 'typings', 'exports', 'main', 'module'];

const stringsIn = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(stringsIn) : []);

// The folders a manifest's entries point into: ./dist/index.js → dist.
const outputsOf = (manifest) => {
  const folders = FIELDS.flatMap((field) => stringsIn(manifest[field])).map((path) => /^(?:\.\/)?([^/*]+)\//.exec(path)?.[1]);
  return [...new Set(folders)].filter((name) => name && name !== 'src');
};

const timeOf = (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

const newestIn = (dir) => {
  try {
    return Math.max(0, ...readdirSync(dir, { recursive: true }).map((name) => timeOf(join(dir, name))));
  } catch {
    return 0;
  }
};

// importers: readImporters' map, where such a package is one node, its folder with a slash. files: the change.
// → [{ dir, readers: the packages that import it, output, source: a changed file newer than it, built }]
export const staleBuilds = ({ root, layout, importers, files }) =>
  layout.packages.flatMap(({ dir }) => {
    const readers = [...new Set([...(importers?.get(`${dir}/`) ?? [])].map((path) => layout.projectOf(path)))].filter((other) => other !== dir);
    const sources = files.filter(({ path, deleted }) => !deleted && layout.projectOf(path) === dir && CODE_FILE.test(path) && !TEST_FILE.test(path) && !/\.config\.\w+$/.test(path));
    if (dir === '.' || !readers.length || !sources.length) return [];
    const outputs = outputsOf(readJson(join(root, dir, 'package.json')) ?? {});
    if (!outputs.length) return [];
    // An incremental build that changed no output still writes its .tsbuildinfo.
    const infos = readdirSync(join(root, dir)).filter((name) => name.endsWith('.tsbuildinfo'));
    const built = Math.max(...outputs.map((name) => newestIn(join(root, dir, name))), ...infos.map((name) => timeOf(join(root, dir, name))));
    const [newest] = sources.map(({ path }) => ({ path, time: timeOf(join(root, path)) })).sort((a, b) => b.time - a.time);
    return newest.time > built ? [{ dir, readers, output: `${dir}/${outputs[0]}`, source: newest.path, built: built > 0 }] : [];
  });

export const staleText = ({ dir, readers, output, source, built }) =>
  `OLD BUILD ${dir}: ${readers.join(', ')} read${readers.length > 1 ? '' : 's'} it from ${output}, ${built ? `built before ${source} changed` : 'which is not built'}, so nothing above says how they take the change: build ${dir} and run this again`;

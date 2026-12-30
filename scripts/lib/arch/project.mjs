// The checks that switch on by themselves when the project has the thing: translation files, agent docs, design
// tokens, platform variants, package entries. Each is a rule of the hecpack-arch block like the others.

import { agentDocs, docPaths } from './docPaths.mjs';
import { localeFiles, localeParity, localeSets } from './locales.mjs';
import { moduleContract } from './moduleContract.mjs';
import { deepImport, entryOnlyIndex, platformPairs } from './modules.mjs';
import { compileRules } from './rules.mjs';
import { tokenLiterals } from './tokens.mjs';

const CODE_RULES = { 'token-literals': tokenLiterals, 'platform-pairs': platformPairs, 'entry-only-index': entryOnlyIndex, 'deep-import': deepImport, 'module-contract': moduleContract };

// base: { root, layout, tree }. → { concerns(path): a doc or a translation file these checks read, run(options) }.
export const createProjectChecks = (base) => {
  const docs = agentDocs(base);
  let sets;
  const locales = () => (sets ??= localeSets(base));
  return {
    concerns: (path) => docs.has(path) || (/\.(?:json5?|ya?ml)$/.test(path) && localeFiles(locales()).has(path)),
    // paths: only the files a task touched; gone: the ones it deleted or moved away. Without graph and facts (no
    // TypeScript to parse with) only the text files are checked. → [{ rule, file, line?, target?, note }]
    run: ({ graph, facts, rules: rawRules, paths, gone = [] }) => {
      const rules = compileRules(rawRules);
      const only = paths ? new Set(paths) : null;
      const project = { ...base, graph, facts, rules, gone, covered: (path) => !only || only.has(path) };
      const texts = !only || gone.length || paths.some((path) => /\.(?:json5?|ya?ml)$/.test(path));
      return [
        ...(rules.on('locale-parity') && texts ? localeParity(project, locales()) : []),
        ...(rules.on('doc-paths') ? docPaths(project, docs) : []),
        ...(graph ? Object.entries(CODE_RULES).flatMap(([rule, find]) => (rules.on(rule) ? find(project) : [])) : []),
      ].filter(rules.counts);
    },
  };
};

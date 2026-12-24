#!/usr/bin/env node
// The translations of hecpack's pages, for the skills. Without --merge it prints, as JSON, what is still to
// translate into a language (key and English text); with --merge it reads {key: translation} from the JSON file
// --file names, checks every entry (a known key, the same {placeholders} as the English) and stores the good
// ones. A file it has read inside --dir is a draft and is removed, so the next one can be written anew.
//
//   node i18n.mjs --lang <code> --dir <data>/i18n [--pages preview,usage,context]
//   node i18n.mjs --lang <code> --dir <data>/i18n --merge --file <data>/i18n/draft.json

import { readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEnglish, merge, missing, normLang, PAGES } from './lib/i18n.mjs';

export const parseArgs = (argv) => {
  const args = { merge: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--merge') args.merge = true;
    else if (arg.startsWith('--')) {
      const [key, inline] = arg.slice(2).split('=');
      args[key] = inline ?? argv[++i];
    }
  }
  if (!args.dir) throw new Error('--dir is required');
  if (args.merge && !args.file) throw new Error('--merge needs --file <path>, a JSON file of {key: translation}');
  args.lang = normLang(args.lang);
  args.pages = args.pages ? String(args.pages).split(',').map((page) => page.trim()).filter(Boolean) : PAGES;
  const unknown = args.pages.filter((page) => !PAGES.includes(page));
  if (unknown.length) throw new Error(`unknown page: ${unknown.join(', ')} (known: ${PAGES.join(', ')})`);
  return args;
};

export const mergeFile = ({ dir, lang, file }) => {
  const path = resolve(file);
  if (path === join(resolve(dir), `${lang}.json`)) throw new Error('--file is the store itself; write the draft beside it, as draft.json');
  const result = merge({ dir: resolve(dir), lang, entries: JSON.parse(readFileSync(path, 'utf8')) });
  if (dirname(path) === resolve(dir)) rmSync(path);
  return result;
};

export const status = ({ dir, lang, pages = PAGES }) => {
  const todo = missing({ dir, lang, pages });
  return {
    lang,
    file: isEnglish(lang) ? undefined : join(resolve(dir), `${lang}.json`),
    missing: Object.fromEntries(todo.map((item) => [item.key, item.en])),
    plurals: [...new Set(todo.filter((item) => item.plural).map((item) => item.key.replace(/\.\w+$/, '')))],
    count: todo.length,
    note: todo.length
      ? 'Translate each value into the language, keeping every {placeholder} exactly and the product, command and file names as they are; the keys under each of `plurals` are the plural forms of one phrase, one per number category of the language (.one, .few, .many, .other as Intl.PluralRules names them). Write {key: translation} as JSON to a file and pass it with --merge --file <path>.'
      : 'Nothing to translate.',
  };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.merge) console.log(JSON.stringify(mergeFile(args), null, 2));
    else console.log(JSON.stringify(status({ dir: resolve(args.dir), lang: args.lang, pages: args.pages }), null, 2));
  } catch (error) {
    console.error(`hecpack i18n: ${error.message}`);
    process.exit(1);
  }
}

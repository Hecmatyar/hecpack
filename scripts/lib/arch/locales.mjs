// locale-parity: the JSON and YAML translation files of one set (locales/<lang>.json, locales/<lang>/**/*.json) hold
// the same keys with the same placeholders, and every plural has the forms its language needs.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectI18n, parseYaml, readJson } from '../detect.mjs';
import { parseJsonc } from '../layout.mjs';

const READABLE = /\.(?:json5?|ya?ml)$/;
const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'];
const PLURAL_KEY = new RegExp(`^(.+)_(ordinal_)?(${CATEGORIES.join('|')})$`);
// { message, description } of one text (Chrome extensions, FormatJS): the text is what is compared.
const MESSAGE_FIELDS = new Set(['message', 'defaultMessage', 'description', 'placeholders', 'context']);
const SHOWN = 5;

const isMap = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const canonical = (word) => {
  try {
    return Intl.getCanonicalLocales(word.replaceAll('_', '-').replace(/-r(?=[A-Z]{2}$)/, '-'))[0];
  } catch {
    return undefined;
  }
};
const listed = (items) => `${items.slice(0, SHOWN).join(', ')}${items.length > SHOWN ? ` and ${items.length - SHOWN} more` : ''}`;
const keys = (count) => `${count} key${count > 1 ? 's' : ''}`;

// → [{ source: the language the others are held to, files: Map name inside the language → Map language → path }]
export const localeSets = ({ root, layout, tree }) => {
  if (!tree.files.some((path) => READABLE.test(path) && /locale|i18n|l10n|intl|messages|lang|translation/i.test(path))) return [];
  const packages = layout.packages.map(({ dir }) => ({ dir: dir === '.' ? '' : dir, pkg: readJson(join(root, dir, 'package.json')) })).filter((item) => item.pkg);
  const i18n = detectI18n(root, packages, tree);
  return (i18n?.folders ?? [])
    .filter(({ shape, languages }) => READABLE.test(shape) && languages.length > 1)
    .map(({ shape, languages }) => {
      const pattern = new RegExp(`^${shape.replace(/[.+?^$()|[\]\\]/g, '\\$&').replace('<lang>', '([^/]+?)').replace('**/*', '(.+)')}$`);
      const files = new Map();
      for (const path of tree.files) {
        const [, word, name = ''] = pattern.exec(path) ?? [];
        const language = word && canonical(word);
        if (!languages.includes(language)) continue;
        if (!files.has(name)) files.set(name, new Map());
        files.get(name).set(language, path);
      }
      const named = i18n.sourceLanguage?.language;
      const source = [named, 'en'].find((language) => languages.includes(language)) ?? languages[0];
      return { source, languages, files };
    });
};

export const localeFiles = (sets) => new Set(sets.flatMap(({ files }) => [...files.values()].flatMap((byLanguage) => [...byLanguage.values()])));

// A set is checked whole when one of its files is covered, or was one of the deleted ones.
export const localeParity = ({ root, covered, gone = [] }, sets) =>
  sets.flatMap(({ source, languages, files }) => {
    const paths = [...files.values()].flatMap((byLanguage) => [...byLanguage.values()]);
    const folder = (path) => path.slice(0, path.lastIndexOf('/') + 1);
    if (!paths.some(covered) && !gone.some((path) => READABLE.test(path) && paths.some((own) => folder(own) === folder(path)))) return [];
    return [...files].flatMap(([name, byLanguage]) => fileParity({ root, source, languages, name, byLanguage }));
  });

// pt-BR beside pt, en-GB beside en: a regional file may hold only what differs.
const isPartial = (language, languages) => {
  const { language: base, script } = new Intl.Locale(language);
  return language !== base && !script && languages.includes(base);
};

const fileParity = ({ root, source, languages, name, byLanguage }) => {
  const found = [];
  const report = (file, note) => found.push({ rule: 'locale-parity', file, note });
  const raw = new Map();
  for (const [language, path] of byLanguage) {
    const texts = readTexts(root, path, language);
    if (texts.error) report(path, texts.error);
    else if (texts.map) raw.set(language, texts.map);
  }
  // A language with no such file; one whose file cannot be read is left out of the comparison.
  const absent = languages.filter((language) => !byLanguage.has(language) && !isPartial(language, languages));
  const [, sample] = byLanguage.has(source) ? [source, byLanguage.get(source)] : [...byLanguage][0];
  if (absent.length) report(sample, `no ${name || 'such'} file in ${absent.join(', ')}`);

  const all = groupPlurals(raw);
  const reference = all.get(source);
  for (const [language, entries] of all) {
    const path = byLanguage.get(language);
    const others = [...all].filter(([other]) => other !== language);
    if (language !== source && reference) {
      const extra = [...entries.keys()].filter((key) => !reference.has(key) && !coveredBySingle(key, reference, source));
      if (extra.length) report(path, `${keys(extra.length)} not in ${source}: ${listed(extra)}`);
    }
    if (!isPartial(language, languages)) {
      const wanted = language === source || !reference ? (reference ? [] : others.flatMap(([, own]) => [...own.keys()])) : [...reference.keys()];
      const missing = [...new Set(wanted)].filter((key) => !entries.has(key) && !coveredBySingle(key, entries, language));
      if (missing.length) report(path, `${keys(missing.length)} missing: ${listed(missing)}`);
    }
    const forms = [...entries].flatMap(([key, entry]) => {
      const lacks = lackingForms(language, entry);
      return lacks.length ? [`${key} (${lacks.join(', ')})`] : [];
    });
    if (forms.length) report(path, `plural forms ${language} needs are missing: ${listed(forms)}`);
    if (language === source || !reference) continue;
    const marks = [...entries].flatMap(([key, entry]) => {
      const theirs = reference.get(key);
      if (!theirs || !entry.text.trim() || !theirs.text.trim()) return [];
      const lacks = [...theirs.names].filter((mark) => !entry.names.has(mark));
      const extra = [...entry.names].filter((mark) => !theirs.names.has(mark));
      return lacks.length || extra.length ? [`${key} (${[lacks.length && `without ${lacks.join(' ')}`, extra.length && `${extra.join(' ')} not in ${source}`].filter(Boolean).join('; ')})`] : [];
    });
    if (marks.length) report(path, `placeholders differ: ${listed(marks)}`);
  }
  return found;
};

// ── Files ───────────────────────────────────────────────────────────────────────────────────────────────────

// → { map: Map key → text | { forms } }, { error }, or {} for YAML this reader does not follow (merges, inline maps).
const readTexts = (root, path, language) => {
  const text = readFileSync(join(root, path), 'utf8');
  let data;
  if (/\.ya?ml$/.test(path)) {
    if (/^\s*<<\s*:|:\s*\{(?!\{)[^}]*:/m.test(text)) return {};
    data = parseYaml(text);
    if (!Object.keys(data).length && /^\s*[^\s#-]/m.test(text)) return {};
  } else {
    try {
      data = text.trim() ? parseJsonc(text) : {};
    } catch (error) {
      return path.endsWith('.json5') ? {} : { error: `not valid JSON: ${error.message}` };
    }
  }
  if (!isMap(data)) return {};
  // en: { … }, the language as the only root key.
  const [only, ...rest] = Object.keys(data);
  if (only && !rest.length && isMap(data[only]) && canonical(only) === language) data = data[only];
  return { map: flatten(data, '', new Map()) };
};

const flatten = (data, prefix, out) => {
  for (const [name, value] of Object.entries(data)) {
    if (!prefix && /^[$@]/.test(name)) continue;
    const key = prefix ? `${prefix}.${name}` : name;
    if (!isMap(value)) {
      out.set(key, Array.isArray(value) ? value.map((item) => (isMap(item) ? JSON.stringify(Object.values(item)) : item)).join(' ') : String(value ?? ''));
      continue;
    }
    const names = Object.keys(value);
    const message = value.message ?? value.defaultMessage;
    if (typeof message === 'string' && names.length > 1 && names.every((item) => MESSAGE_FIELDS.has(item))) out.set(key, message);
    else if (names.includes('other') && names.every((item) => CATEGORIES.includes(item) && !isMap(value[item]))) out.set(key, { forms: value });
    else flatten(value, key, out);
  }
  return out;
};

// ── Plurals ─────────────────────────────────────────────────────────────────────────────────────────────────

const needed = new Map();
// The categories whole numbers fall in, and other, the fallback everywhere: es many (from a million) and
// cs many (fractions only) are not asked for.
const formsOf = (language, ordinal) => {
  const key = `${language} ${ordinal}`;
  if (!needed.has(key)) {
    const rules = new Intl.PluralRules(language, { type: ordinal ? 'ordinal' : 'cardinal' });
    const used = new Set(['other', ...Array.from({ length: 201 }, (_, number) => rules.select(number))]);
    needed.set(key, CATEGORIES.filter((category) => used.has(category)));
  }
  return needed.get(key);
};

const lackingForms = (language, { plurals }) => [
  ...new Set(plurals.flatMap(({ ordinal, forms }) => formsOf(language, ordinal).filter((form) => !forms.includes(form)))),
];

const PLURAL_MARK = ' (plural)';

// A language with one form for every number may keep the text under the plain key.
const coveredBySingle = (key, entries, language) => key.endsWith(PLURAL_MARK) && entries.has(key.slice(0, -PLURAL_MARK.length)) && formsOf(language, false).length === 1;

// raw: Map language → Map key → text. → the same with item_one, item_other as one entry, and what each text
// holds: { text, names: Set of placeholders, plurals: [{ ordinal, forms }] }.
const groupPlurals = (raw) => {
  const known = new Set([...raw.values()].flatMap((texts) => [...texts.keys()]));
  // step_one, step_two are plain keys unless some language has a step_other.
  const isPlural = (match) => !!match && known.has(`${match[1]}_${match[2] ?? ''}other`);
  // item_plural, item_0: the forms of i18next before version 21, by number.
  const isOld = (key) => {
    const [, base] = /^(.+)_(?:plural|\d)$/.exec(key) ?? [];
    return !!base && known.has(`${base}_plural`);
  };
  return new Map(
    [...raw].map(([language, texts]) => {
      const forms = new Map();
      const entries = new Map();
      const addForm = (key, ordinal, form, text) => {
        if (!forms.has(key)) forms.set(key, { ordinal, forms: {} });
        forms.get(key).forms[form] = String(text ?? '');
      };
      for (const [key, value] of texts) {
        const match = PLURAL_KEY.exec(key);
        if (typeof value === 'object') for (const [form, text] of Object.entries(value.forms)) addForm(key, false, form, text);
        else if (isPlural(match)) addForm(`${match[1]}${match[2] ? ' (ordinal)' : PLURAL_MARK}`, !!match[2], match[3], value);
        else if (!isOld(key)) entries.set(key, { text: value, ...readMessage(value) });
      }
      for (const [key, { ordinal, forms: texted }] of forms) {
        const read = Object.values(texted).map(readMessage);
        entries.set(key, {
          text: Object.values(texted).join(' '),
          names: new Set(read.flatMap(({ names }) => [...names])),
          plurals: [{ ordinal, forms: Object.keys(texted) }, ...read.flatMap(({ plurals }) => plurals)],
        });
      }
      return [language, entries];
    }),
  );
};

// ── Placeholders ────────────────────────────────────────────────────────────────────────────────────────────

const PRINTF = /%(?:\d+\$)?(\(\w+\))?(?:\.\d+)?l{0,2}([sdif@])(?!\w)/g;
const ARGUMENT = /^\s*(?:-\s*)?([\p{L}\w.$@-]*)\s*(?:,\s*(\w+)\s*(?:,([\s\S]*))?)?$/u;

// {{x}}, {x}, %{x}, %s, %d and %(x)s, and inside ICU plural and select branches.
const readMessage = (text) => {
  const names = new Set();
  const plurals = [];
  const scan = (part) => {
    for (let i = 0; i < part.length; i += 1) {
      if (part[i] !== '{') continue;
      const end = closing(part, i);
      if (end < 0) return;
      const double = part[i + 1] === '{' && part[end - 1] === '}';
      const [, name, type, rest] = ARGUMENT.exec(part.slice(i + (double ? 2 : 1), double ? end - 1 : end)) ?? [];
      if (name !== undefined) names.add(double ? `{{${name}}}` : `{${name}}`);
      if (/^(?:plural|selectordinal|select)$/.test(type ?? '') && rest) {
        const forms = branches(rest);
        // =0 and =1 name exact numbers beside the forms.
        if (type !== 'select') plurals.push({ ordinal: type === 'selectordinal', forms: forms.map(([form]) => form) });
        for (const [, inner] of forms) scan(inner);
      }
      i = end;
    }
  };
  scan(text);
  const seen = {};
  for (const [, name, letter] of text.replaceAll('%%', '').matchAll(PRINTF)) {
    const mark = `%${name ?? ''}${letter === 'i' ? 'd' : letter}`;
    seen[mark] = name ? 1 : (seen[mark] ?? 0) + 1;
    names.add(seen[mark] > 1 ? `${mark}×${seen[mark]}` : mark);
  }
  return { names, plurals };
};

const closing = (text, start) => {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}' && (depth -= 1) === 0) return i;
  }
  return -1;
};

// one {# item} other {# items} → [['one', '# item'], ['other', '# items']]
const branches = (text) => {
  const found = [];
  const head = /([=\w-]+)\s*\{/g;
  for (let match = head.exec(text); match; match = head.exec(text)) {
    const start = head.lastIndex - 1;
    const end = closing(text, start);
    if (end < 0) break;
    found.push([match[1], text.slice(start + 1, end)]);
    head.lastIndex = end + 1;
  }
  return found;
};

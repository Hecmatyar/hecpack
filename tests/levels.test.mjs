import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseOptions, run } from '../scripts/levels.mjs';
import { loadTypeScript } from '../scripts/lib/code/typescript.mjs';
import { lineChanges } from '../scripts/lib/review/levels-lines.mjs';
import { pathsText } from '../scripts/lib/review/levels.mjs';

const skip = !loadTypeScript(process.cwd()) && 'no TypeScript package to parse with (npm i -g typescript or HECPACK_TYPESCRIPT)';

const put = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    if (text === null) rmSync(join(root, path));
    else writeFileSync(join(root, path), text);
  }
};
const repo = (t, files) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'review-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  put(root, files);
  const call = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  call('init', '-q');
  call('add', '-A');
  call('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  return root;
};

const LIST = 'src/features/notes/list/NoteList.tsx';
const NOTES = 'src/features/notes/list/useNotes.ts';
const ROW = 'src/features/notes/row/NoteRow.tsx';
const SAVE = 'src/features/notes/editor/saveNote.ts';
const EDITOR = 'src/features/notes/editor/Editor.tsx';
const TYPES = 'src/entities/notes/types.ts';

// Notes in three modules over two layers, another feature that reads them, shared code, a schema, rules and a script.
const APP = {
  'package.json': JSON.stringify({ name: 'pad', dependencies: { react: '19.0.0', zustand: '5.0.0', '@prisma/client': '6.0.0' } }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
  [TYPES]: `export interface Note {
  id: string;
  title: string;
}
export interface RowLook {
  tone: string;
}
`,
  [NOTES]: `import { useEffect, useState } from 'react';
import type { Note } from '@/entities/notes/types';

const LIMIT = 20;
const isShown = (note: Note) => note.title.length > 0;

export const useNotes = (folder: string) => {
  const [notes, setNotes] = useState<Note[]>([]);
  useEffect(() => {
    fetch('/api/notes').then((answer) => answer.json()).then(setNotes);
  }, [folder]);
  return { notes: notes.filter(isShown).slice(0, LIMIT) };
};
`,
  [LIST]: `import { NoteRow } from '../row/NoteRow';
import { useNotes } from './useNotes';

export const NoteList = ({ folder }: { folder: string }) => {
  const { notes } = useNotes(folder);
  return (
    <ul className="list">
      {notes.map((note) => (
        <NoteRow key={note.id} note={note} onOpen={() => open(note.id)} />
      ))}
    </ul>
  );
};
`,
  [ROW]: `import type { Note } from '@/entities/notes/types';
import { format } from '@/shared/lib/format';

interface Props {
  note: Note;
  onOpen: () => void;
}

// One note.
export const NoteRow = ({ note, onOpen }: Props) => {
  const title = format(note.title);
  return (
    <li className="row" style={{ padding: 4 }}>
      <button onClick={onOpen}>{title}</button>
      <span>Open</span>
    </li>
  );
};
`,
  [SAVE]: `import type { Note } from '@/entities/notes/types';
import { format } from '@/shared/lib/format';

export const saveNote = async (note: Note) => {
  const title = format(note.title);
  await fetch('/api/notes', { method: 'POST', body: JSON.stringify({ ...note, title }) });
};

export const mergeNotes = (mine: Note, theirs: Note) => (mine.title ? mine : theirs);
`,
  [EDITOR]: `import { mergeNotes, saveNote } from './saveNote';

export const Editor = ({ mine, theirs }) => <form onSubmit={() => saveNote(mergeNotes(mine, theirs))} />;
`,
  'src/features/search/Search.tsx': `import { useNotes } from '../notes/list/useNotes';

export const Search = () => <p>{useNotes('all').notes.length}</p>;
`,
  'src/shared/lib/format.ts': 'export const format = (text: string) => text.trim();\nexport const upper = (text: string) => text.toUpperCase();\n',
  'src/shared/theme/tokens.ts': 'export const tokens = { red: "#f00" };\n',
  'prisma/schema.prisma': 'model Note {\n  id    Int\n  title String\n}\n\nmodel Tag {\n  id Int\n}\n',
  'src/features/notes/list/NoteList.test.tsx': 'export const one = 1;\n',
  'README.md': '# Pad\n',
};

const table = (root, ...argv) => run(parseOptions(argv, root));
const swap = (path, ...pairs) => ({ [path]: pairs.reduce((text, [from, to]) => (assert.ok(text.includes(from), from), text.replace(from, () => to)), APP[path]) });
// The printed lines of one module, its paths apart.
const moduleOf = (lines, name) => {
  const start = lines.findIndex((line) => line.startsWith(`  ${name} · `));
  if (start < 0) return null;
  const end = lines.findIndex((line, at) => at > start && !line.startsWith('    '));
  return lines.slice(start, end < 0 ? undefined : end).filter((line) => !line.startsWith('    paths: '));
};
const after = (t, files, name) => {
  const root = repo(t, APP);
  put(root, files);
  const { exitCode, lines } = table(root);
  assert.equal(exitCode, 0);
  return moduleOf(lines, name);
};

test('the table: size, features, modules, then what no feature takes and what is not read', { skip }, (t) => {
  const root = repo(t, APP);
  put(root, {
    ...swap(ROW, ['className="row"', 'className="row wide"']),
    ...swap('src/shared/lib/format.ts', ['trim', 'trimEnd']),
    'src/features/notes/list/NoteList.test.tsx': 'export const one = 2;\n',
    'README.md': '# Pad 2\n',
    '.claude/rules/a.md': 'x\n',
    'package-lock.json': '{}\n',
    'public/a.txt': 'x\n',
  });
  const { lines } = table(root, '--without', 'public');
  assert.match(lines[0], /^the change: 2 files, ~\d+ tokens · 1 feature · base [\da-f]+$/);
  assert.match(lines[1], /^notes · \w+ · change ~\d+ in 1 file · whole code ~\d+ · no contract$/);
  assert.match(lines[2], /^ {2}row · 0 simple · 1 file · ~\d+$/);
  assert.deepEqual(lines.slice(3), [
    `    paths: ${ROW}`,
    'other, no feature takes them (1 file):',
    '  src/shared: src/shared/lib/format.ts',
    'tests, not reviewed: 1 (src/features 1)',
    'dropped: package-lock.json',
    'out of scope: 3 paths (--without 1, .claude and docs 2)',
  ]);
});

// What stays 0: [what, the edit, the module].
for (const [what, files, name] of [
  ['a class, a style, a text and a comment', () => swap(ROW, ['"row"', '"wide"'], ['padding: 4', 'padding: 8'], ['Open<', 'Open it<'], ['One note', 'A note']), 'row'],
  ['a plain tag around the same parts', () => swap(ROW, ['<span>Open</span>', '<div><b>Open</b></div>']), 'row'],
  ['an import of a shared helper or style', () => swap(ROW, ["import { format } from '@/shared/lib/format';", "import { format, upper } from '@/shared/lib/format';\nimport { tokens } from '@/shared/theme/tokens';"], ['<li className="row"', '<li title={upper("a")} color={tokens.red} className="row"']), 'row'],
]) {
  test(`0 simple: ${what}`, { skip }, (t) => {
    const [first, ...rest] = after(t, files(), name);
    assert.match(first, / · 0 simple · /);
    assert.deepEqual(rest.filter((line) => !/only the body changed/.test(line)), []);
  });
}

test('0 simple with a doubt: a formula inside a function others take', { skip }, (t) => {
  assert.deepEqual(after(t, swap(NOTES, ['LIMIT = 20', 'LIMIT = 50']), 'list').slice(1), ['    in doubt: only the body changed: useNotes → @search']);
  assert.deepEqual(after(t, swap(ROW, ['"row"', '"wide"']), 'row').slice(1), [], 'a look is no doubt');
});

// What lifts a module: [level, what, the edit, the module, what the table says].
for (const [level, what, files, name, says] of [
  ['1 module', 'a parameter', () => swap(NOTES, ['(folder: string)', '(folder: string, sort?: string)']), 'list', /useNotes\.ts:7 signature of useNotes → @search/],
  ['1 module', 'what it returns', () => swap(NOTES, ['return { notes:', 'return { count: 1, notes:']), 'list', /signature of useNotes → @search/],
  ['1 module', 'a type its props name', () => swap(ROW, ['  onOpen: () => void;', '  onOpen: () => void;\n  isOpen?: boolean;']), 'row', /NoteRow\.tsx:4 Props in the signature of NoteRow → list/],
  ['1 module', 'when it fires', () => swap(NOTES, ['}, [folder]);', '}, [folder, notes.length]);']), 'list', /when useNotes fires \(useEffect \[folder,notes\.length\]\) → @search/],
  ['2 flow', 'a new write', () => swap(LIST, ['  return (', "  const drop = () => fetch('/api/notes/1', { method: 'DELETE' });\n  return ("]), 'list', /NoteList\.tsx:6 writes endpoint:\/api\/notes\/1 new/],
  ['2 flow', 'another payload of a write', () => swap(SAVE, ['{ ...note, title }', 'note']), 'editor', /saveNote\.ts:6 writes endpoint:\/api\/notes changed/],
  ['2 flow', 'a read of other data', () => swap(NOTES, ["'/api/notes'", "'/api/folders'"]), 'list', /reads endpoint:\/api\/folders new/],
  ['2 flow', 'a write gone', () => swap(SAVE, ["  await fetch('/api/notes', { method: 'POST', body: JSON.stringify({ ...note, title }) });\n", '']), 'editor', /saveNote\.ts writes endpoint:\/api\/notes gone/],
  ['2 flow', 'a merge', () => swap(SAVE, ['mine.title ? mine', 'mine.title && !theirs.title ? mine']), 'editor', /saveNote\.ts:9 mergeNotes changed/],
  ['2 flow', 'a link to another module that reaches data', () => swap(ROW, ["import { format }", "import { saveNote } from '../editor/saveNote';\nimport { format }"], ['onClick={onOpen}', 'onClick={() => saveNote(note)}']), 'row', /NoteRow\.tsx:2 link to editor new \(saveNote\)/],
  ['2 flow', 'a new store', () => ({ 'src/features/notes/list/draftStore.ts': "import { create } from 'zustand';\n\nexport const useDraft = create(() => ({ text: '' }));\n" }), 'list', /defines store:src\/features\/notes\/list\/draftStore\.ts#useDraft new/],
]) {
  test(`${level}: ${what}`, { skip }, (t) => {
    const lines = after(t, files(), name);
    assert.match(lines[0], new RegExp(` · ${level} · `), lines.join('\n'));
    assert.match(lines.join('\n'), says);
  });
}

test('2 flow: the shape of stored data, where it is declared and where a changed file names it', { skip }, (t) => {
  const root = repo(t, APP);
  put(root, { ...swap(TYPES, ['  title: string;', '  title: string;\n  pinned?: boolean;']), ...swap(ROW, ['"row"', '"wide"']) });
  const { lines } = table(root);
  assert.match(lines.join('\n'), /types\.ts:1 shape of Note: \+pinned/);
  assert.match(moduleOf(lines, 'row').join('\n'), /2 flow.*\n.*NoteRow\.tsx:1 names Note: \+pinned/);
  put(root, { ...swap(TYPES, ['  tone: string;', '  tone: string;\n  size: number;']), [ROW]: APP[ROW] });
  assert.doesNotMatch(table(root).lines.join('\n'), /shape of/, 'a type no call keeps is no stored shape');
});

test('2 flow: a validation schema, a table in code, a persisted store and access rules by name', { skip }, (t) => {
  const files = {
    'src/entities/notes/schema.ts': "import { z } from 'zod';\n\nexport const noteSchema = z.object({ id: z.string() });\n",
    'src/entities/notes/load.ts': "import { noteSchema } from './schema';\n\nexport const load = async () => noteSchema.parse(await (await fetch('/api/note')).json());\n",
    'src/entities/notes/table.ts': "import { pgTable, text } from 'drizzle-orm/pg-core';\n\nconst columns = { id: text('id') };\nexport const notes = pgTable('notes', columns);\n",
    'src/entities/notes/look.ts': "import { create } from 'zustand';\nimport { persist } from 'zustand/middleware';\n\nexport interface Look {\n  wide: boolean;\n}\nexport const useLook = create(persist<Look>(() => ({ wide: true }), { name: 'look' }));\n",
    'src/entities/notes/access.ts': "export const notePermissions = { editor: ['read'] };\nexport const SyncBadge = () => <b>{1 + 1}</b>;\n",
  };
  const root = repo(t, { ...APP, ...files });
  put(root, {
    'src/entities/notes/schema.ts': files['src/entities/notes/schema.ts'].replace('id: z.string()', 'id: z.string(), tag: z.string()'),
    'src/entities/notes/table.ts': files['src/entities/notes/table.ts'].replace("text('id')", "text('id').notNull()"),
    'src/entities/notes/look.ts': files['src/entities/notes/look.ts'].replace('wide: boolean;', 'wide: boolean;\n  dark?: boolean;'),
    'src/entities/notes/access.ts': files['src/entities/notes/access.ts'].replace("['read']", "['read', 'write']").replace('1 + 1', '1 + 2'),
  });
  const { lines } = table(root, '--doubts', 'notes');
  const found = lines.filter((line) => /^ {2}src/.test(line) && !/in doubt/.test(line)).map((line) => line.trim()).sort();
  assert.deepEqual(found, [
    'src/entities/notes/access.ts:1 notePermissions changed',
    'src/entities/notes/look.ts:4 shape of Look: +dark',
    'src/entities/notes/schema.ts:3 shape of noteSchema: +tag',
    'src/entities/notes/table.ts:4 shape of table:notes changed',
  ]);
});

test('what only moved inside the feature is nothing', { skip }, (t) => {
  const root = repo(t, APP);
  put(root, { [SAVE]: null, 'src/features/notes/editor/api/saveNote.ts': APP[SAVE], ...swap(EDITOR, ['./saveNote', './api/saveNote']) });
  assert.deepEqual(moduleOf(table(root).lines, 'editor').map((line) => line.replace(/ · ~.*/, '')), ['  editor · 0 simple · 3 files']);
});

test('the code around a write is a doubt, a new and a gone export too', { skip }, (t) => {
  const root = repo(t, APP);
  put(root, {
    ...swap(SAVE, ['format(note.title)', 'format(note.title) || "Untitled"']),
    ...swap(NOTES, ['export const useNotes', 'export const pageOf = () => LIMIT;\nexport const useNotes']),
    'src/features/search/Search.tsx': "import { pageOf } from '../notes/list/useNotes';\n\nexport const Search = () => <p>{pageOf()}</p>;\n",
  });
  const { lines } = table(root);
  assert.match(moduleOf(lines, 'editor').join('\n'), /in doubt: the code around a write changed: saveNote \(writes endpoint:\/api\/notes\)/);
  assert.match(moduleOf(lines, 'list').join('\n'), /in doubt: new export: pageOf → @search/);
  assert.equal(lines.at(-1), 'the lines a doubt stands on: levels.mjs --doubts <feature>[/<module>]…, with the same --without');
});

test('--doubts prints the changed lines whole, of the names it leans on too', { skip }, (t) => {
  const root = repo(t, APP);
  put(root, swap(NOTES, ['LIMIT = 20', 'LIMIT = 50'], ['.slice(0, LIMIT)', '.slice(1, LIMIT)']));
  const { exitCode, lines, errors } = table(root, '--doubts', 'notes/list');
  assert.deepEqual([exitCode, errors], [0, []]);
  assert.deepEqual(lines, [
    'notes/list · 0 simple',
    `  ${NOTES}:7 in doubt: only the body changed: useNotes → @search`,
    '          -    return { notes: notes.filter(isShown).slice(0, LIMIT) };',
    '       12 +    return { notes: notes.filter(isShown).slice(1, LIMIT) };',
    `    leans on LIMIT, ${NOTES}:4:`,
    '          -  const LIMIT = 20;',
    '        4 +  const LIMIT = 50;',
  ]);
  const wrong = table(root, '--doubts', 'notes/list', 'notes/none');
  assert.equal(wrong.exitCode, 2);
  assert.deepEqual(wrong.errors, ['no change in notes/none; there is: notes/list']);
  assert.deepEqual(wrong.lines, lines);
});

test('a schema and access rules no feature takes are flow by themselves', { skip }, (t) => {
  const root = repo(t, { ...APP, 'src/features/notes/list/tags.ts': "import { prisma } from '@/shared/lib/db';\n\nexport const tags = () => prisma.tag.findMany();\n", 'src/shared/lib/db.ts': "import { PrismaClient } from '@prisma/client';\n\nexport const prisma = new PrismaClient();\n", 'db.rules': 'service store {\n  match /notes/{id} {\n    allow read: if true;\n  }\n}\n' });
  put(root, { 'prisma/schema.prisma': APP['prisma/schema.prisma'].replace('model Tag {\n  id Int', '// Words.\nmodel Tag {\n  id Int\n  word String'), 'db.rules': 'service store {\n  match /notes/{id} {\n    allow read: if false;\n  }\n}\n' });
  const { lines } = table(root);
  const at = lines.indexOf('flow by itself, no feature takes it:');
  assert.deepEqual(lines.slice(at + 1, at + 3).sort(), ['  db.rules:2 access rules of /notes/{id} changed', '  prisma/schema.prisma:6 shape of Tag changed · used by notes']);
  put(root, { 'prisma/schema.prisma': `// A comment.\n${APP['prisma/schema.prisma']}` });
  assert.doesNotMatch(table(root).lines.join('\n'), /schema\.prisma:/, 'a comment is no shape');
});

test('another language gets its size and «judge by the diff»', { skip }, (t) => {
  const root = repo(t, { ...APP, 'src/features/notes/export/run.py': 'def run():\n    return 1\n' });
  put(root, { 'src/features/notes/export/run.py': 'def run():\n    return 2\n' });
  const { lines } = table(root);
  assert.match(moduleOf(lines, 'export').join('\n'), /export · judge by the diff · 1 file · ~\d+\n {4}in doubt: not read by the script: /);
  assert.deepEqual(table(root, '--doubts', 'notes/export').lines.slice(2), ['          -      return 1', '        2 +      return 2']);
});

test('markup of a single-file component is a doubt, its styles are not', { skip }, (t) => {
  const vue = (text, color) => `<script setup lang="ts">\nconst a = 1;\n</script>\n<template><p v-if="${text}">x</p></template>\n<style>p { color: ${color}; }</style>\n`;
  const root = repo(t, { ...APP, 'src/features/notes/row/Badge.vue': vue('a', 'red') });
  put(root, { 'src/features/notes/row/Badge.vue': vue('a', 'blue') });
  assert.equal(moduleOf(table(root).lines, 'row').length, 1);
  put(root, { 'src/features/notes/row/Badge.vue': vue('!a', 'red') });
  assert.match(moduleOf(table(root).lines, 'row').join('\n'), /in doubt: markup the script does not read/);
});

test('a project in a subfolder of the work tree is compared with its own HEAD', { skip }, (t) => {
  const root = repo(t, Object.fromEntries(Object.entries(APP).map(([path, text]) => [`web/${path}`, text])));
  put(join(root, 'web'), swap(ROW, ['"row"', '"wide"']));
  const { lines } = table(root, '--project', 'web');
  assert.match(moduleOf(lines, 'row')[0], /0 simple/);
  assert.equal(moduleOf(lines, 'row').length, 1);
});

test('a wrong argument, a glob of no file and no change are said', { skip }, (t) => {
  const root = repo(t, APP);
  assert.deepEqual(table(root).lines.map((line) => line.replace(/[\da-f]+$/, '')), ['the change: nothing against ']);
  assert.deepEqual([table(root, '--without', 'src/nope/**').exitCode, table(root, '--without', 'src/nope/**').errors], [2, ["--without 'src/nope/**' matches no file"]]);
  assert.throws(() => parseOptions(['notes'], root), /unexpected notes/);
  assert.throws(() => parseOptions(['--doubts'], root), /--doubts takes/);
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'plain-')));
  t.after(() => rmSync(plain, { recursive: true, force: true }));
  assert.equal(run({ root: plain }).exitCode, 2);
});

test('lines are compared as a diff does, paths are shortened by folder', () => {
  assert.deepEqual(lineChanges(['a', 'b', 'c'], ['a', 'x', 'c', 'd']).map(({ sign, at, text }) => `${sign}${at}${text}`), ['-1b', '+1x', '+3d']);
  assert.deepEqual(lineChanges(['a'], ['a']), []);
  assert.equal(pathsText(['src/a/x.ts', 'src/a/y.ts', 'src/b/z.ts', ...[1, 2, 3, 4].map((n) => `public/${n}.webp`)]), 'src/a/{x.ts, y.ts}, src/b/z.ts, public/4 *.webp');
});

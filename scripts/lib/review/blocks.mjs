// Files as blocks of a bundle: with line numbers and change marks, whole, as an outline, as a range of lines, or only
// the declarations around some lines.

import { extname } from 'node:path';

const DECLARATION = /^(?:export\b|module\.exports|(?:default\s+)?(?:async\s+)?function\b|(?:const|let|class|interface|type|enum)\s)|^\s*export let\s/;
const TYPE = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:interface|type)\s/;
const CALL = /(?<![\w$])(?:use(?:[A-Z]\w*)?|getState|subscribe\w*|onSnapshot|addEventListener|addListener|defineProps|defineEmits|watch(?:Effect)?|\$(?:props|state|derived|effect))\s*(?:<[^()]*>)?\s*\(/;
const CALL_LINES = 6;
// A declaration longer than this stands in a context as its head and the lines it is quoted for.
const WHOLE_LINES = 60;
const NEAR = 3;

export const linesOf = (text) => text.replace(/\n$/, '').split('\n');

// The line (index) where the bracket opened from `at` closes; `from` when it does not within `limit` lines.
const closes = (lines, from, at, [open, close], limit) => {
  let depth = 0;
  for (let i = from; i < Math.min(lines.length, from + limit); i += 1) {
    for (const char of i === from ? lines[i].slice(at) : lines[i]) {
      if (char === open) depth += 1;
      else if (char === close && depth > 0) {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
  }
  return from;
};

// The line numbers an outline keeps: the declarations with their props and parameters, the hooks and
// subscriptions with their arguments (a long call: its first and last line), the changed lines.
const outline = (lines, marks) => {
  const shown = new Set([...(marks?.changed ?? []), ...(marks?.removed.keys() ?? [])]);
  const keep = (from, to) => {
    for (let i = from; i <= to; i += 1) shown.add(i + 1);
  };
  lines.forEach((line, i) => {
    if (DECLARATION.test(line)) keep(i, TYPE.test(line) ? closes(lines, i, 0, '{}', 60) : line.includes('=>') || !line.includes('(') ? i : closes(lines, i, 0, '()', 40));
    const call = CALL.exec(line);
    if (!call) return;
    const end = closes(lines, i, call.index, '()', 80);
    if (end - i < CALL_LINES) keep(i, end);
    else shown.add(i + 1).add(end + 1);
  });
  return shown;
};

// The lines a form keeps; null when that is all of them.
export const shownLines = ({ text, marks, form }) => {
  if (form !== 'outline' || text.includes('\0')) return null;
  const lines = linesOf(text);
  const shown = outline(lines, marks);
  return lines.every((_, i) => shown.has(i + 1)) ? null : shown;
};

// A file as a block. form: whole or outline; range: [from, to], only these lines, said in its heading; keep: a Set of the
// lines shown; quote: the lost lines in their words, else their number; level: the heading's #; mark: a note after the path.
export const fileBlock = ({ path, text, marks, form = 'whole', range, keep, quote = false, level = 4, mark = '' }) => {
  const title = `${'#'.repeat(level)} ${path}`;
  const flags = `${mark}${marks?.added ? ' ⟨new⟩' : marks ? ' ⟨has changes⟩' : ''}`;
  if (text.includes('\0')) return `${title} ⟨binary⟩${flags}\n`;
  const lines = linesOf(text);
  const [from, to] = range ?? [1, lines.length];
  const shown = keep ?? shownLines({ text, marks, form });
  const body = [];
  const lose = (number) => {
    const lost = marks?.removed.get(number);
    // A replaced line is already marked as changed.
    if (lost && (quote || !marks.changed.has(number))) body.push(...(quote ? lost.map((line) => `     ⟨removed⟩ ${line}`) : [`    ⟨removed ${lost.length}⟩`]));
  };
  let gap = false;
  for (let number = from; number <= to; number += 1) {
    if (shown && !shown.has(number)) {
      gap = true;
      continue;
    }
    if (gap) body.push('    …');
    gap = false;
    lose(number);
    body.push(`${String(number).padStart(4)}${!marks?.added && marks?.changed.has(number) ? ' ⟨changed⟩' : ''} ${lines[number - 1]}`);
  }
  if (gap) body.push('    …');
  if (to === lines.length) lose(lines.length + 1);
  const fence = '`'.repeat(Math.max(3, ...[...body.join('\n').matchAll(/`{3,}/g)].map((match) => match[0].length + 1)));
  const said = range ? ` (lines ${from}–${to} of ${lines.length})` : shown && !keep ? ' (outline)' : '';
  return [`${title}${said}${flags}`, `${fence}${extname(path).slice(1)}`, ...body, fence, ''].join('\n');
};

// A file cut into ranges of lines that each stay under `room` characters: [[from, to]].
export const cutLines = (text, room) => {
  const lines = linesOf(text);
  const ranges = [];
  let from = 1;
  let size = 0;
  lines.forEach((line, i) => {
    const own = line.length + 20;
    if (size && size + own > room) {
      ranges.push([from, i]);
      from = i + 1;
      size = 0;
    }
    size += own;
  });
  return [...ranges, [from, lines.length]];
};

// The lines to show around the ones named: the top-level declaration each stands in, a long one by its head and the lines
// near; statements: [[from, to]] of the file, empty for one that is not parsed.
export const aroundLines = (text, named, statements) => {
  const total = linesOf(text).length;
  const keep = new Set();
  const add = (from, to) => {
    for (let line = Math.max(1, from); line <= Math.min(total, to); line += 1) keep.add(line);
  };
  for (const line of named) {
    const [from, to] = statements.find(([start, end]) => start <= line && line <= end) ?? [line - NEAR, line + NEAR];
    if (to - from < WHOLE_LINES) add(from, to);
    else {
      add(from, from + 1);
      add(Math.max(from, line - NEAR), Math.min(to, line + NEAR));
    }
  }
  return keep;
};

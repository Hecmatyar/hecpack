// What the reports of a slice review say, read from the shapes models really write. A brief (briefs.mjs) asks for these:
//
//   1. BUG (high) · `src/cart/total.ts:12` · what is wrong · the evidence · the fix · quick · clear
//      Plan: files: `src/cart/total.ts` · visible: no
//   Not reached: none         or a line each: - N1 · reading · what would settle it · rests: 1 · files: `src/cart/api.ts`
//
// and these pass too: 1) · **1.** · ### 1. with its body below · Finding 1: · a bullet · a table row, other separators, a
// severity in a part of its own, a mark before the size. What looks like a finding and is read as none is told, never
// dropped (unreadOf); a line of «Not reached» without a type is one for a reading. Questions: questions.mjs.

import { OTHER_CODE } from '../code/other.mjs';
import { CODE_FILE } from '../code/source.mjs';

export const CLASSES = ['BUG', 'FLOW', 'CONTRADICTION', 'DRIFT', 'DEBT'];
const ANY_CLASS = CLASSES.join('|');
const CLASS = new RegExp(String.raw`^\[?(${ANY_CLASS})\b`);
const LOOSE_CLASS = new RegExp(String.raw`^\[?(${ANY_CLASS})\]?(?:\s*\([^)]*\))?\s*(?:[·•|]|[—–-]\s)`, 'i');
// The kinds of a wrong link: a FLOW finding by another name.
const LINK = /^(?:private outside|direction|many levels|synced copy|blurred rule)\s*(?:[·•|(]|[—–-]\s)/i;

export const plain = (text) => text.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
export const cut = (line, room) => (line.length > room ? `${line.slice(0, room - 1)}…` : line);
const uniq = (items) => [...new Set(items)];

const classOf = (text) => {
  const head = plain(text);
  return CLASS.exec(head)?.[1] ?? LOOSE_CLASS.exec(head)?.[1].toUpperCase() ?? (LINK.test(head) ? 'FLOW' : '');
};

// ---- The items of a report ---------------------------------------------------------------------------

const NUMBERED = /^(#{1,6}[ \t]+|[-*+][ \t]+)?[*_`]*(?:finding[ \t]+)?#?(\d+)[*_`]*(?:[.):][*_`]*[ \t]+|[ \t]+[·•—–|-][ \t]+)(\S.*)$/i;
const BULLET = /^(#{1,6}|[-*+])[ \t]+(\S.*)$/;
const ROW = /^\|(.+)\|[ \t]*$/;
const FENCE = /^\s*(?:`{3}|~{3})/;
// What ends a finding though it stands right below it.
const SECTION = /^[\s#>*_`-]*(?:\d+\.\s*)?[*_`]*(?:(?:not reached|questions|contract|checked, fine)[*_`]*\s*(?:[:(]|$)|Q\d+\b)/i;
// A part of a finding that its writer put at the line's start.
const FIELD = /^[>*_`-]*[ \t]*[*_`]*(?:plan|fix|evidence|severity|size|mark|why|where|known)\b[*_`]*:/i;

const cellsOf = (line) => ROW.exec(line)?.[1].split(/(?<!\\)\|/).map((cell) => cell.trim());

// What a line opens: { kind, n, rest }, or null for a line that opens nothing.
const openingOf = (line) => {
  const cells = cellsOf(line);
  if (cells) {
    if (cells.every((cell) => /^:?-*:?$/.test(cell))) return null;
    const n = /^[*_`#]*(\d+)[*_`.)]*$/.exec(cells[0])?.[1];
    const own = n ? cells.slice(1) : cells;
    const at = own.slice(0, 3).findIndex((cell) => classOf(`${cell} · `));
    const row = at > 0 ? [own[at], ...own.slice(0, at), ...own.slice(at + 1)] : own;
    return { kind: 'row', n: n && Number(n), rest: row.filter(Boolean).join(' · ') };
  }
  const [, lead = '', n, text] = NUMBERED.exec(line) ?? [];
  if (n) return { kind: lead.startsWith('#') ? 'heading' : 'numbered', n: Number(n), rest: text };
  const [, mark, rest] = BULLET.exec(line) ?? [];
  if (mark) return { kind: mark.startsWith('#') ? 'heading' : 'bullet', rest };
  return /^[*_[`]*[A-Z]/.test(line) && LOOSE_CLASS.test(plain(line)) ? { kind: 'bare', rest: line } : null;
};

const isBody = (line, open, afterGap) => {
  if (!line.trim()) return true;
  if (SECTION.test(line)) return false;
  if (/^\s/.test(line) || open.kind === 'heading') return true;
  return open.kind !== 'row' && (!afterGap || FIELD.test(line));
};

// Every item at a line's start with what stands below it, a finding or not: [{ kind, n, class, lines, at: [line index] }].
const itemsOf = (text) => {
  const items = [];
  let isFenced = false;
  let open = null;
  let afterGap = false;
  text.split('\n').forEach((line, at) => {
    if (FENCE.test(line)) isFenced = !isFenced;
    else if (!isFenced) {
      const start = openingOf(line);
      const kind = start && classOf(start.rest);
      const isOwnPart = open?.class && start && !kind && !SECTION.test(line) && start.kind !== 'heading' && (open.kind === 'heading' || (open.n && start.kind === 'bullet' && (!afterGap || FIELD.test(line))));
      if (start && !isOwnPart) {
        open = { kind: start.kind, n: start.n, class: kind, lines: [start.rest], at: [at] };
        items.push(open);
      } else if (open && isBody(line, open, afterGap)) {
        open.lines.push(line);
        open.at.push(at);
      } else open = null;
      afterGap = !line.trim();
    }
  });
  return items;
};

// ---- Findings ----------------------------------------------------------------------------------------

const SIZE = /(?:^|[·•|—–;,(]|\bsize:)\s*[*_`]*(quick|large)\b[*_`]*(?:\s*\([^)\n]*\))?[.,;:)]*\s*(?=[·•|—–;,(]|$)/im;
const WORD = String.raw`[*_\x60]*(clear|disputed|settled|held)\b`;
const ENDS = String.raw`(?=[*_\x60]*\s*(?:[·•|—–.;,:()]|\d|$))`;
const AFTER = String.raw`[*_\x60:]*[ \t]*(.*)`;
// Right behind the size the word is the mark whatever follows it («· quick · clear once 3 is in»); elsewhere it stands alone.
const MARK_NEXT = new RegExp(String.raw`^[ \t]*(?:[·•|]\s*${WORD}|[—–;,/(]?\s*(?:mark:\s*)?${WORD}${ENDS})${AFTER}`, 'i');
const MARK = new RegExp(String.raw`(?:[·•|—–]|^[ \t]*-|\bmark:)\s*${WORD}${ENDS}${AFTER}`, 'im');

const DOCUMENT = /\.(?:json|ya?ml|toml|md|mdx|css|scss|less|html|sql|prisma|graphql|gql|proto|rules|sh|xml|env)$/;
const isFile = (path) => /^[\w@.+~$()[\]/-]+$/.test(path) && (CODE_FILE.test(path) || OTHER_CODE.test(path) || DOCUMENT.test(path) || /\/[\w.-]+\.\w{1,8}$/.test(path));
// A word as a path with its lines, '' when it is none: src/a.ts:12-14, total:24.
const pathOf = (word) => {
  const bare = word.replace(/^["'«]+|["'».:]+$/g, '');
  const path = bare.includes('(') ? bare : bare.replace(/\)+$/, '');
  const own = path.includes(')') ? path : path.replace(/^\(+/, '');
  const [, file, lines] = /^(.+?)(?::(\d[\d,:-]*))?$/.exec(own) ?? [];
  if (!file) return '';
  return isFile(file) || (lines && /^(?=.*[a-z])[\w@./-]+$/i.test(file)) ? own : '';
};
const wordsOf = (text) => text.replace(/[`*]/g, ' ').split(/[\s,;→]+/).filter(Boolean);
const pathsIn = (text) => wordsOf(text).map(pathOf).filter(Boolean);
const withoutLines = (path) => path.replace(/:\d.*$/, '');
// The files a text names, without their lines.
export const citedFiles = (text) => uniq(pathsIn(text).map(withoutLines)).filter(isFile);

const RANK = '(critical|high|medium|low)';
const RANK_IN_HEAD = new RegExp(String.raw`\b${RANK}\b`, 'i');
const RANK_NAMED = new RegExp(String.raw`\bseverity:? ${RANK}\b`, 'i');
const RANK_ALONE = new RegExp(String.raw` · ${RANK}(?=,| · |$)`, 'i');
// Among how many first parts of a finding its place stands, and the room of its gist.
const PLACED = 4;
const GIST = 80;

// A finding in the columns of an index: { severity (of a BUG), place, files, gist }.
const digestOf = (kind, body) => {
  const flat = body.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  const line = flat.includes(' · ') ? flat : flat.replace(/ (?:[|•—–]|--?) /g, ' · ').replace(/^(\S+(?: \([^)]*\))?): /, '$1 · ');
  const parts = line.split(' · ');
  const rank = RANK_IN_HEAD.exec(parts[0].slice(0, 60)) ?? RANK_NAMED.exec(line) ?? RANK_ALONE.exec(line);
  const at = parts.slice(0, PLACED).findIndex((part) => pathsIn(part).length);
  const paths = at < 0 ? [] : pathsIn(parts[at]);
  // Words beside the paths: that part tells what is wrong too.
  const beside = at < 0 ? '' : wordsOf(parts[at].replace(/`[^`]*`/g, ' ').replace(/ \([^()]*\)/g, ' ')).filter((word) => !pathOf(word) && !/^(?:and|with)$/.test(word)).join(' ');
  const from = at > 0 && /\p{L}{2}/u.test(beside) ? at : Math.max(at, 0) + 1;
  const end = parts.findIndex((part, index) => index > from && /^[*_`]*(?:quick|large)\b/i.test(part));
  return {
    severity: (kind === 'BUG' && rank?.[1].toLowerCase()) || '',
    place: paths[0] ?? pathsIn(line)[0] ?? '',
    files: uniq(paths.map(withoutLines)),
    gist: cut(plain(parts.slice(from, end < 0 ? undefined : end).join(' · ') || parts[0]), GIST),
  };
};

const KNOWN = /\bknown:\s*`?([^\s`]+:\d+)/i;

// → [{ n, class, text (whole), size: quick | large, mark: clear | disputed | settled | held, why (of held and disputed), severity, place,
// files, gist, known: the line of the debt record it is }] in order; size and mark undefined where the report gives none. settled: a point the user settled that the
// code does not hold yet; held: nobody fixes it and nobody asks.
export const findingsOf = (text) => {
  let last = 0;
  return itemsOf(text).flatMap(({ n, class: kind, lines }) => {
    if (!kind) return [];
    last = n ?? last + 1;
    const body = lines.join('\n').trim();
    const size = SIZE.exec(body);
    const tail = size ? body.slice(size.index + size[0].length) : '';
    const next = size && MARK_NEXT.exec(tail);
    const [, mark, after] = next ? [, next[1] ?? next[2], next[3]] : ((size && MARK.exec(tail)) ?? MARK.exec(body) ?? []);
    const word = mark?.toLowerCase();
    return [{ n: last, class: kind, text: body, size: size?.[1].toLowerCase(), mark: word, ...(/held|disputed/.test(word) && { why: plain(after).replace(/^[:·•|—–(]\s*|\)$/g, '') }), ...(KNOWN.test(body) && { known: KNOWN.exec(body)[1] }), ...digestOf(kind, body) }];
  });
};

const LOOKS = new RegExp(String.raw`^[\s#>|*_\x60-]*(?:(?:finding )?[A-Z]?\d+[.):]?)?[\s|:·*_\x60-]*(?:${ANY_CLASS})\b(?!\s*(?:\d+)?\s*(?:,|and\b|$))`);
const CHECKED = /^\W*(?:\d+\.)?\W*Checked, fine\b/i;

// The lines that look like a finding and stand in none: one that opens with a class, carries a size and a mark, or is a
// numbered item above «Checked, fine» that cites a file.
export const unreadOf = (text) => {
  const lines = text.split('\n');
  const items = itemsOf(text);
  const own = new Set(items.filter((item) => item.class).flatMap(({ at }) => at));
  const checked = lines.findIndex((line) => CHECKED.test(line));
  const end = checked < 0 ? lines.length : checked;
  const strays = new Set(items.filter(({ n, at, lines: [head] }) => n !== undefined && at[0] < end && head.includes(' · ') && !/ · `?(?:add|remove) /.test(head) && pathsIn(head).length).map(({ at }) => at[0]));
  return lines.filter((line, at) => !own.has(at) && !/^\W*(?:[\w./-]+ )?Q\d+/.test(line) && (strays.has(at) || LOOKS.test(line) || (SIZE.test(line) && MARK.test(line))));
};

// The numbers two findings of one report share.
export const repeatedIn = (findings) => uniq(findings.map(({ n }) => n).filter((n, at, all) => all.indexOf(n) !== at));

// ---- Not reached -------------------------------------------------------------------------------------

export const LEFT_TYPES = ['reading', 'device', 'run', 'user', 'feature'];
const LEFT_HEAD = /^[\s#>*_`-]*(?:\d+\.\s*)?[*_`]*not reached[*_`]*[ \t]*(?:\([^)]*\))?[ \t]*(?:[:—–-][ \t]*[*_`]*[ \t]*(.*)|)$/i;
const NOTHING = /^[\s>*_`(-]*(?:none|nothing|n\/a|no items?)\b/i;
const LEFT_TYPE = new RegExp(String.raw`^(?:type:\s*)?(${LEFT_TYPES.join('|')})\b(?::|\s*$)`, 'i');

const leftItem = (body, at) => {
  const [, id, rest = ''] = /^[\s*_`#]*(N\d+)[*_`]*\s*[·•|:.—–)-]*\s*([\s\S]*)$/.exec(body) ?? [, `N${at + 1}`, body];
  const [head, files = ''] = rest.split(/(?:^|[\s·•|;,(])files?:/i);
  const [what, rests = ''] = head.split(/(?:^|[\s·•|;,(])rests(?: on)?:?(?=\s)/i);
  const parts = what.split(/\s*[·•|]\s*/).map(plain).filter(Boolean);
  const typed = parts.slice(0, 2).findIndex((part) => LEFT_TYPE.test(part));
  const type = typed < 0 ? 'reading' : LEFT_TYPE.exec(parts[typed])[1].toLowerCase();
  const said = parts.map((part, index) => (index === typed ? part.replace(LEFT_TYPE, '').trim() : part)).filter(Boolean);
  return { id, type, settles: said.join(' · ').replace(/[\s·•|;,]+$/, ''), rests: plain(rests).replace(/^[·•|\s]+|[\s·•|;,]+$/g, ''), files: citedFiles(files || rest) };
};

// What a report did not reach → { isSaid, items: [{ id, type, settles, rests, files }] }. isSaid: the report has the section;
// type: reading for what a fresh reading settles, else what it needs.
export const notReachedOf = (text) => {
  const bodies = [];
  let isSaid = false;
  let isOpen = false;
  let last = null;
  let afterGap = false;
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      afterGap = true;
      continue;
    }
    const head = LEFT_HEAD.exec(line);
    if (FENCE.test(line)) last = null;
    else if (head) {
      [isSaid, isOpen, last] = [true, true, null];
      const inline = head[1]?.trim();
      if (inline && NOTHING.test(inline)) isOpen = false;
      else if (inline) last = bodies.push(inline) - 1;
    } else if (isOpen) {
      const row = cellsOf(line);
      const start = row ? row.filter(Boolean).join(' · ') : /^\s{0,3}(?:[-*+]|\d+[.)])[ \t]+(.*)$/.exec(line)?.[1] ?? (/^\s{0,3}[*_`]*N\d+\b/.test(line) ? line.trim() : undefined);
      if (/^#{1,6} /.test(line) || (!/^\s*[-*+] /.test(line) && SECTION.test(line))) isOpen = false;
      else if (row?.every((cell) => /^:?-*:?$/.test(cell)) || (row && /^(?:id|#)$/i.test(row[0]))) last = null;
      else if (start !== undefined) last = NOTHING.test(start) ? null : bodies.push(start) - 1;
      else if (last !== null && (!afterGap || /^\s/.test(line))) bodies[last] += ` ${line.trim()}`;
      else if (!NOTHING.test(line)) last = bodies.push(line.trim()) - 1;
    }
    afterGap = false;
  }
  const items = bodies.map(leftItem);
  // An id two items share would hide one of them.
  return { isSaid, items: items.map((item, at) => (items.findIndex(({ id }) => id === item.id) < at ? { ...item, id: `${item.id}.${at + 1}` } : item)) };
};

// ---- Status and what a builder names -------------------------------------------------------------------

const STATUS = /^[\s#>*_`-]*(?:\d+\.\s*)?[*_`]*(?:[Ss]tatus:\s*)?[*_`]*(DONE|PARTIAL|QUESTION|BLOCKED|PLAN|SPLIT|CLEAN|NEEDS_CHANGES)\b/;
// The line with the word a report opens with, among its first three: { word, line }; null for none.
export const statusOf = (text) => {
  const line = text.split('\n').filter((each) => each.trim()).slice(0, 3).find((each) => STATUS.test(each));
  return line ? { word: STATUS.exec(line)[1], line: plain(line).replace(/^[\s#>-]+/, '') } : null;
};

const LIST = String.raw`#?\d+(?:\s*[-–]\s*#?\d+)?(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*[/&]\s*)#?\d+(?:\s*[-–]\s*#?\d+)?)*`;
const RESULT = new RegExp(String.raw`^[ \t>*_\x60-]*(?:(?:items?|findings?)\s+)?(${LIST})[*_\x60]*[ \t]*[.:·—–)-][ \t]*[*_\x60]*(?:done|fixed|applied|dropped|rejected|skipped|already)\b`, 'i');
const numbersOf = (list) =>
  [...list.matchAll(/(\d+)(?:\s*[-–]\s*#?(\d+))?/g)].flatMap(([, from, to = from]) => (Number(to) - Number(from) > 99 ? [] : Array.from({ length: Math.max(1, to - from + 1) }, (_, at) => Number(from) + at)));

// The findings a builder's report names, by a reading and its numbers (read-1 3, 5 · read-1 #3 and 5 · read-1 3-5), or by
// the number alone before «done», «dropped» and the like: where the feature has one reading, or under a heading that names one.
// → Set of «<reading> <n>».
export const namedIn = (text, readings) => {
  const said = text.replace(/\*\*|`/g, '');
  const named = new Set();
  const nameOf = (name) => String.raw`(?<![\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\.md)?(?![\w-])`;
  for (const name of readings) for (const [, list] of said.matchAll(new RegExp(String.raw`${nameOf(name)}[:,]?\s*(?:[·#]\s*)?(?:(?:items?|findings?)\s+)?(${LIST})\b(?!\.\d|[:/]\d)`, 'gi'))) numbersOf(list).forEach((n) => named.add(`${name} ${n}`));
  let under = readings.length === 1 ? readings[0] : null;
  for (const line of said.split('\n')) {
    if (/^#{1,6} /.test(line)) under = readings.find((name) => new RegExp(nameOf(name)).test(line)) ?? (readings.length === 1 ? readings[0] : null);
    const list = RESULT.exec(line)?.[1];
    if (list && under) numbersOf(list).forEach((n) => named.add(`${under} ${n}`));
  }
  return named;
};

// Which features a slice review has read whole, which in part and which never, so that the user can name one of the last
// two. Nothing is stored: a feature is one of the project's (project.mjs), its last review the newest entry of history.md
// that read it whole (level feature, and not a folder of it alone); one with other entries only is partly read. The heads
// it reads are record.mjs's: «- <feature> · <date> · level <level> · …».

import { execFileSync } from 'node:child_process';
import { readChanges } from './changes.mjs';
import { groupBy, isTest, normalize, read, skipped } from './project.mjs';
import { HISTORY } from './record.mjs';
import { textIn } from './stage.mjs';
import { tokensOf, tokensText } from './tokens.mjs';

const HEAD = /^- (\S+) · (\d{4}-\d{2}-\d{2})(?: \([^)]*\))? · (?:level ([\w, ]+?) · )?/;

// history.md → Map feature key → { date, parts: null when it was read whole, else what of it: the levels and folders }.
export const reviewsIn = (history) => {
  const entries = history.split('\n').flatMap((line) => {
    const [, name, date, levels = 'feature'] = HEAD.exec(line) ?? [];
    if (!name) return [];
    const [feature, ...folder] = name.split('/');
    const isWhole = !folder.length && levels.split(', ').includes('feature');
    return [{ key: normalize(feature), date, parts: isWhole ? null : [levels, folder.join('/')].filter(Boolean).join(' of ') }];
  });
  return new Map(
    [...groupBy(entries, ({ key }) => key)].map(([key, own]) => {
      const whole = own.filter(({ parts }) => !parts);
      const date = (whole.length ? whole : own).map((entry) => entry.date).sort().at(-1);
      return [key, { date, parts: whole.length ? null : [...new Set(own.map(({ parts }) => parts))].join(', ') }];
    }),
  );
};

// date → the paths of the commits from that day on and the uncommitted ones; null outside git. The time is given: git reads
// a bare date as that day at this hour.
const changesSince = (root) => {
  const now = readChanges(root);
  const known = new Map();
  return (date) => {
    if (!now) return null;
    if (!known.has(date)) {
      const log = now.base === 'no commit yet' ? '' : execFileSync('git', ['-c', 'core.quotePath=false', 'log', `--since=${date}T00:00:00`, '--name-only', '--format=', '-z', '--relative'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
      known.set(date, new Set([...log.split('\0').map((path) => path.trim()).filter(Boolean), ...now.paths]));
    }
    return known.get(date);
  };
};

// → { units: [{ name, files, tokens, review: never | partly | <date>, parts, date, changed: files changed since or null }] never
// read first, the largest first, then the partly read, then the oldest; loose: [{ area, files }], code no feature takes }.
export const coverageOf = (project) => {
  const { root, nodes, labels, ownersOf } = project;
  const reviews = reviewsIn(textIn(root, HISTORY));
  const since = changesSince(root);
  const files = new Map([...labels.keys()].map((key) => [key, []]));
  const loose = new Map();
  for (const path of nodes.keys()) {
    if (isTest(path) || skipped(path)) continue;
    const owners = ownersOf(path);
    for (const key of owners) files.get(key)?.push(path);
    const area = path.split('/').slice(0, -1).slice(0, 2).join('/') || '.';
    if (!owners.length) loose.set(area, (loose.get(area) ?? 0) + 1);
  }
  const units = [...files].filter(([, own]) => own.length).map(([key, own]) => {
    const review = reviews.get(key);
    const changed = review && since(review.date);
    return {
      name: labels.get(key),
      files: own.length,
      tokens: own.reduce((sum, path) => sum + tokensOf(read(root, path)), 0),
      review: !review ? 'never' : review.parts ? 'partly' : review.date,
      parts: review?.parts ?? null,
      date: review?.date ?? null,
      changed: changed ? own.filter((path) => changed.has(path)).length : null,
    };
  });
  const orderOf = ({ review, date }) => (review === 'never' ? '0' : `${review === 'partly' ? 1 : 2}${date}`);
  units.sort((a, b) => orderOf(a).localeCompare(orderOf(b)) || b.tokens - a.tokens || a.name.localeCompare(b.name));
  return { units, loose: [...loose].map(([area, count]) => ({ area, files: count })).sort((a, b) => b.files - a.files) };
};

export const coverageLines = ({ units, loose }) => {
  const never = units.filter(({ review }) => review === 'never');
  const partly = units.filter(({ review }) => review === 'partly');
  const tokens = (own) => tokensText(own.reduce((sum, unit) => sum + unit.tokens, 0));
  return [
    ...units.map((unit) => [unit.name, `${unit.files} files, ~${tokensText(unit.tokens)} tokens`, unit.review === 'partly' ? `partly ${unit.date} (${unit.parts})` : unit.review, unit.changed !== null && `${unit.changed} changed since`].filter(Boolean).join(' · ')),
    `features: ${units.length} · never read: ${never.length} (~${tokens(never)} tokens) · partly: ${partly.length} (~${tokens(partly)} tokens)`,
    ...(loose.length ? ['code no feature takes:', ...loose.map(({ area, files }) => `  ${area} · ${files}`)] : []),
  ];
};

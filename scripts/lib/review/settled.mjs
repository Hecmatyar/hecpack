// What a reading has to know beside the code, so that nothing is found or asked twice: the user's answers and the twins
// (settled.md, held.md in .claude/hecpack/review/) and the lines of the tech debt that are the feature's.
//
//   # Settled
//   ## Every feature           a line for every brief
//   - 2026-01-31 · the app is not released yet, nothing protects an older build
//   ## Twins                   a copy and its original, files or folders: compared at every reading that opens one of them
//   - `apps/admin/src/price.ts` = `apps/shop/src/price.ts`
//   ## cart, orders            a feature's answers, the newest last; those of cart are cart/panel's too
//   - 2026-01-31 · the empty cart keeps its coupon (`src/cart/cartStore.ts`): stays («people come back to it»)

import { citedFiles, plain } from './reports.mjs';
import { matcherOf, normalize } from './project.mjs';

export const REVIEW = '.claude/hecpack/review';
export const SETTLED = `${REVIEW}/settled.md`;
export const HELD = `${REVIEW}/held.md`;

// The list items of a text, continued lines joined, each with its heading and line: [{ heading, line, text }].
const itemsOf = (text) => {
  const items = [];
  let heading = '';
  let isOpen = false;
  text.split('\n').forEach((line, at) => {
    const title = /^#{2,6}\s+(.+?)\s*$/.exec(line)?.[1];
    const item = /^[-*]\s+(.+)$/.exec(line)?.[1];
    if (title) heading = plain(title);
    if (item) items.push({ heading, line: at + 1, text: item.trim() });
    else if (isOpen && /^\s+\S/.test(line)) items.at(-1).text += ` ${line.trim()}`;
    isOpen = Boolean(item) || (isOpen && /^\s+\S/.test(line));
  });
  return items;
};

// The names a heading lists: «cart, orders» → their keys.
const keysOf = (heading) => heading.split(/\s*[,;&]\s*/).map(normalize).filter(Boolean);
const isFor = (heading, feature) => {
  const keys = keysOf(heading);
  return keys.includes(normalize(feature)) || keys.includes(normalize(feature.split('/')[0]));
};

const twinOf = ({ line, text }) => {
  const [, copy, original] = /^`?([^\s`]+)`?\s*=\s*`?([^\s`]+?)`?$/.exec(text) ?? [];
  if (!copy) throw new Error(`${SETTLED}:${line}: not «\`copy\` = \`original\`»: ${text}`);
  return { copy, original };
};

// settled.md → { lines: what is settled for the feature, every feature's first; twins: [{ copy, original }] with a side
// that holds one of the files }.
export const settledFor = (text, { feature, files }) => {
  const items = itemsOf(text);
  const isEvery = ({ heading }) => normalize(heading) === 'everyfeature';
  const isTwin = ({ heading }) => normalize(heading) === 'twins';
  return {
    lines: [...items.filter(isEvery), ...items.filter((item) => !isEvery(item) && !isTwin(item) && isFor(item.heading, feature))].map((item) => item.text),
    twins: items.filter(isTwin).map(twinOf).filter(({ copy, original }) => files.some(matcherOf([copy, original]))),
  };
};

// The lines of a record (tech-debt.md, held.md) that are the feature's: under its heading, with its name as their **AREA**,
// or naming one of its files: [«<path>:<line> · <text>»].
export const recordedFor = ({ path, text }, { feature, files }) =>
  itemsOf(text)
    .filter((item) => isFor(item.heading, feature) || isFor(/^\*\*(.+?)\*\*/.exec(item.text)?.[1] ?? '', feature) || citedFiles(item.text).some((cited) => files.some((file) => file === cited || file.endsWith(`/${cited}`))))
    .map((item) => `${path}:${item.line} · ${item.text}`);

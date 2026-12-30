// The lines a doubt stands on, whole: two versions of a declaration compared on their own, since a hunk of the file's diff
// may open in the declaration above, and one that moved to another file has no diff.

// Two lists of lines → [{ sign: '+' | '-', at: the index in its own list, text }], in the order they are read.
export const lineChanges = (was, is) => {
  let start = 0;
  while (start < was.length && start < is.length && was[start] === is[start]) start += 1;
  let end = 0;
  while (end < was.length - start && end < is.length - start && was[was.length - 1 - end] === is[is.length - 1 - end]) end += 1;
  const [a, b] = [was.slice(start, was.length - end), is.slice(start, is.length - end)];
  const lost = (at) => ({ sign: '-', at: start + at, text: a[at] });
  const come = (at) => ({ sign: '+', at: start + at, text: b[at] });
  // Past this a table of every pair costs more than the exact answer is worth: all of it is told as replaced.
  if (a.length * b.length > 4_000_000) return [...a.keys()].map(lost).concat([...b.keys()].map(come));
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const changes = [];
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) [i, j] = [i + 1, j + 1];
    else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) changes.push(lost(i++));
    else changes.push(come(j++));
  }
  return changes;
};

const numbered = (number, sign, text) => `    ${String(number).padStart(5)} ${sign}  ${text}`;
// from: the line of its file the new list starts at.
export const changedLines = (was, is, from = 1) => lineChanges(was, is).map(({ sign, at, text }) => numbered(sign === '+' ? from + at : '', sign, text));

const linesAt = (declaration) => (declaration ? declaration.file.text.split(/\r?\n/).slice(declaration.from - 1, declaration.to) : []);

// The changed lines of a declaration, then those of each name of its file it leans on. was, is: the declaration on each
// side, either may be absent. shown: what the module has printed, so that no line stands twice.
export const declarationLines = (sides, { was, is }, shown) => {
  const { name } = is ?? was;
  const both = [was, is];
  const names = new Set(both.flatMap((own, at) => (own ? sides[at].logicAt(own.path).namesOf(own.name) : [])));
  const found = [...names].flatMap((each) => {
    const [before, now] = both.map((own, at) => (each === name ? own : own && sides[at].declarationsOf(own.path).find((item) => item.name === each)));
    const lines = changedLines(linesAt(before), linesAt(now), now?.from);
    if (!lines.length) return [];
    const { path, from } = now ?? before;
    const key = `${path}#${each}`;
    const under = shown.get(key);
    if (under) return [`    ${each === name ? '' : `leans on ${each}: `}its lines stand above, under ${under}`];
    shown.set(key, name);
    return [...(each === name ? [] : [`    leans on ${each}, ${now ? `${path}:${from}` : path}${before && now ? '' : now ? ', new' : ', gone'}:`]), ...lines];
  });
  const moved = was && is && was.path !== is.path ? [`    moved from ${was.path}`] : [];
  return [...moved, ...(found.length ? found : ['    no line of it changed: a part it draws comes from another file'])];
};

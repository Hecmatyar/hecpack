// The questions the readings of a slice review ask and leave to others. A report asks one per line or says «Questions: none»;
// its ids are its own, so elsewhere a question goes by its report (read-1 Q2) and, in another feature's run, by that run's
// folder too (cart/read-1 Q2):
//
//   Q1 · contract · src/a.ts:3 → src/b.ts:8, what each side assumes       the answer is on the other side of a border
//   Q2 · whole · what only the whole feature shows
//   Q3 · feature:auth · what only that feature can answer
//   Q1 · decided · the owner and the fix        an answer, in whatever report; so also «· rejected · the reason» and
//   cart/read-1 Q3 · disputed · why, the options, the pick                 a disputed one stays open: it is the user's
//
// Open: a question no answer closes, and a line that opens with an id and is neither of the two.

const MARKS = '[*_`]*';
const LEAD = String.raw`^[ \t>*_\x60#-]*(?:\d+\.[ \t]+)?${MARKS}`;
const NAME = String.raw`(?:([\w./-]+?)(?:\.md)?${MARKS}[ \t:]+${MARKS})?`;
const IDS = String.raw`(Q\d+(?:[.-]\d+)*(?:${MARKS}(?:,|[ \t]+and)[ \t]*${MARKS}Q\d+(?:[.-]\d+)*)*)`;
const GAP = String.raw`${MARKS}[ \t]*(?:[·•|:]|[—–-](?=[ \t]))[ \t]*${MARKS}`;
const LINE = new RegExp(String.raw`${LEAD}${NAME}${IDS}${GAP}(.*)$`);
const NAMED = new RegExp(String.raw`${LEAD}${NAME}Q\d`);
const ASKS = /^(contract|whole|feature:[ \t]*[\w./-]*\w)[*_`]*[ \t]*(?:[·•|:]|[—–-](?=[ \t]))?[ \t]*(.*)$/i;
const ANSWERS = /^(decided|rejected|disputed)\b[*_`]*[ \t]*(?:[·•|:,]|[—–-](?=[ \t]))?[ \t]*(.*)$/i;

const linesOf = (text) => {
  let isFenced = false;
  return text.split('\n').flatMap((line) => {
    if (/^\s*(?:`{3}|~{3})/.test(line)) isFenced = !isFenced;
    if (isFenced || !NAMED.test(line)) return [];
    // A row of a table reads as a line of parts.
    const said = line.trim().replace(/^\||\|$/g, '').trim();
    const [, of, ids, rest] = LINE.exec(said) ?? [];
    const asked = ids && !of && ASKS.exec(rest);
    const answered = ids && !asked && ANSWERS.exec(rest);
    const [, status, words] = asked || answered || [];
    if (!status || (asked && !words)) return [{ kind: 'stray', line: said }];
    return ids.match(/Q\d+(?:[.-]\d+)*/g).map((id) => ({ kind: asked ? 'asked' : 'answered', of, id, status: status.toLowerCase().startsWith('feature') ? `feature:${status.slice(8).trim()}` : status.toLowerCase(), words: words.trim() }));
  });
};

// runs: [{ slug, reports: [{ name, text }] }], every run folder that may ask or answer → { of(slug) }: what the reports of one
// ask and leave open, { open: [{ id: «read-1 Q2», status, words, answer: the disputed one }], strays: [line] }, and
// answers(slug): [{ id, by, status, words }], what others said to its questions. An answer without a word closes nothing.
export const questionsOf = (runs) => {
  const lines = runs.flatMap(({ slug, reports }) => reports.flatMap(({ name, text }) => linesOf(text).map((item) => ({ ...item, slug, name }))));
  const answers = new Map();
  for (const { kind, slug, name, of, id, status, words } of lines) {
    if (kind !== 'answered' || !words) continue;
    // read-2 in a report is one of its own run.
    const report = !of ? `${slug}/${name}` : of.includes('/') ? of : `${slug}/${of}`;
    answers.set(`${report} ${id}`, { by: `${slug}/${name}`, status, words });
  }
  const own = (slug, kind) => lines.filter((line) => line.slug === slug && line.kind === kind);
  const withAnswer = (slug) => own(slug, 'asked').map(({ name, id, status, words }) => ({ id: `${name} ${id}`, status, words, answer: answers.get(`${slug}/${name} ${id}`) }));
  return {
    of: (slug) => ({
      open: withAnswer(slug).filter(({ answer }) => !answer || answer.status === 'disputed'),
      strays: own(slug, 'stray').map(({ name, line }) => `${name} · ${line}`),
    }),
    answers: (slug) => withAnswer(slug).flatMap(({ id, answer }) => (answer && !answer.by.startsWith(`${slug}/`) ? [{ id, ...answer }] : [])),
  };
};

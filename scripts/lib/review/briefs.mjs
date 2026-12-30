// Every text a slice review sends to a reading, as a pure function of what stage.mjs looked up. How to read and judge is
// the role's (agents/slice-reviewer.md); a text here says what this run adds and the shapes a script reads in the answer:
// a test holds each shown shape to its parser (reports.mjs, questions.mjs, contract.mjs).
//
// run: { feature, base, words (the user's, on the scope), level, whole (they named the feature), out: [glob], report (the
// file the answer goes to), inPane }. inPane: a pane cannot write, its last message is the report; else the reading writes it.

const LEVELS = {
  module: 'Level `module`, what other code relies on changed: judge these modules whole, then their borders and their callers, each caller by what it takes alone.',
  flow: 'Level `flow`, how the parts work together changed: judge these modules whole, then follow each piece of their data along its path, who writes, stores, sends, merges, deletes and reads it; a place outside them is judged by that data alone.',
  feature: 'Level `feature`: judge from the top, the contract, then the data flows, then, as a step of its own, the consumers and dependents, then the inside.',
};

const text = (...parts) => `${parts.filter(Boolean).join('\n\n')}\n`;
const code = (path) => (path.includes('`') ? path : `\`${path}\``);
const list = (lines) => lines.filter(Boolean).map((line) => `- ${line}`).join('\n');
const block = (title, lines, after) => lines?.length && [`## ${title}`, list(lines), after].filter(Boolean).join('\n\n');
const fence = (kind, body) => ['```' + kind, body.trim(), '```'].join('\n');

const head = (first, { base, words, level, whole, out = [], report }, lines) =>
  [
    first,
    ...lines,
    `Report: ${report}`,
    `Base: ${base}`,
    words && `Scope, in the user's words: «${words}».${out.length ? ` Left out (context, never judged): ${out.map(code).join(', ')}.` : ''}`,
    level && `${whole ? 'The whole feature, named by the user.' : 'The user picked these parts and their level, not where to look inside them.'} ${LEVELS[level]} Code nobody changed is judged like the rest.`,
    'Judge only what this brief names; other sessions may edit the tree meanwhile.',
  ]
    .filter(Boolean)
    .join('\n');

const readHead = (run, { modules, bundle, of }, lines, what = '') =>
  head(`READ ${run.feature}${modules ? ` · modules ${modules}` : ''}${what}`, run, [`Bundle: ${bundle}${of ? ` (${of})` : ''}`, ...lines]);

// ---- What is known already ---------------------------------------------------------------------------

const settledBlock = (settled) =>
  block(
    'Settled by the user: no finding, and never asked again',
    settled,
    'One of these the code does not hold yet, a fix they chose and nobody made, is a finding all the same: its mark is `settled` with the date of the answer (`· quick · settled 2026-01-31`). What they left, dropped or put off is none.',
  );
const debtsBlock = (debts) =>
  block(
    'On record as open: claims, to be checked against the code like a comment',
    debts,
    'Where a finding of yours is one of these, end it with `known: <file:line of the record>`; one the code no longer has goes under «Checked, fine».',
  );
const twinsBlock = (twins) =>
  block('Twins: a copy and its original', twins?.map(({ copy, original }) => `${code(copy)} = ${code(original)}`), 'Compare each pair: a difference with no reason in the code is a `DRIFT` finding that names both lines.');
const askedBlock = (asked) =>
  block(
    'Questions other features left for this one',
    asked?.map(({ id, words }) => `${id} · ${words}`),
    `Answer each by its whole id, a line under «Questions»: \`${asked?.[0]?.id ?? 'cart/read-1 Q2'} · decided · <the owner and the fix>\`, \`· disputed · <why, the options, your pick>\` or \`· rejected · <the file:line that answers it>\`.`,
  );

// ---- The list to walk --------------------------------------------------------------------------------

const DATA = 'each piece of data this code sends, receives, merges, deletes or saves × what can happen to it here (a refusal, a repeat, an older copy, a deletion, the return to the app, a second device)';
const WALK = {
  module: 'each contract line of the module, each link over its borders, each caller',
  flow: 'each contract line of these modules, each link over their borders, each place outside them on the path of their data, those the bundle only names too',
  feature: 'each contract line, each link the bundle lists, each data flow, each consumer and dependent',
};
const listBlock = (items) => `## Your list

After the bundle, before the first look-up, write down what you will walk: ${items}. Walk it in that order. Each item ends as a finding, or as an entry of «Checked, fine» with the \`file:line\` that settled it. With the last item the reading is done: write the report.

When the list is longer than one run takes, split it before you walk: its tail goes under «Not reached» at once, as \`reading\` items with their files, and a fresh reading walks it, so nothing is dropped.`;

const RARE = 'a BUG outside everyday use that a restart or the next load repairs, or that takes two rare things at once or a modified client, unless it stays broken after a restart, takes many records or files with it, or one person or file breaks it for everyone';
const BUGS_ONLY = `## What to look for

A second, independent reading: another one judges the structure of this code. You look for what goes wrong in it and where it is fragile, and for nothing else: no graph, note or questions, no FLOW, DRIFT or DEBT.

Go by the data, not by the files. List for yourself every piece of data this code sends, receives, merges, deletes or saves, then follow each from where it starts to where it ends, step by step, through the scope above:

- **sent**: what leaves, when, and what the app holds as true until the answer; a refusal, a lost answer, the same thing sent twice;
- **received and merged**: what wins over what, what a late, repeated or older message does, what a field nobody expected or a missing one does;
- **deleted**: everything that must go with it, what can bring it back, what still points at it;
- **saved on the device**: when it is written against when it is shown, what a start from an old or half-written copy does;
- **the return to the app**: what was under way when it went to the background or was closed, a second tab or window too;
- **two devices**, or two people, changing the same thing at once or one of them offline;
- **the server against the client**: what the client sends and the server's checks, access rules or schema refuse, what they let through and must not, what an older client still sends or reads.

Leave out an event this project does not have. At every step ask what the state is if it fails exactly here, and who puts it right. A path ends where the person sees the right thing, or where you can name the line that breaks it.

Do not hunt ${RARE}. One you meet anyway is a finding marked \`held: <why>\`.`;

// ---- The answer --------------------------------------------------------------------------------------

const answerBlock = ({ feature, report, inPane }, lines) =>
  block('Your answer', [
    inPane
      ? 'Your last message is the report, whole: a script takes it from there. Nothing stands before it.'
      : `Write the report, whole, into \`${report}\` with one Write; no other file. Then answer in five lines at most: its first line, the findings counted by class, how many are disputed, what was not reached.`,
    `Its first line is \`DONE · ${feature}\` or \`PARTIAL · ${feature}\`; \`PARTIAL\` only with a \`reading\` item under «Not reached».`,
    ...lines,
    'A script reads the shapes below: keep them, the separator ` · ` too.',
  ]);

const FINDING = `## A finding

${fence('', `
4. BUG (high) · \`src/cart/total.ts:12\` · <what is wrong> · <the evidence, the code line> · <the fix in one phrase> · quick · clear
   Plan: files: \`<path>\`, \`<path>\` (new), \`<old path>\` → \`<new path>\` · moves: \`<path>#<name>\` · visible: <no, or what a person sees change> · contract: <module> · <add or remove> <the line, by its kind> · text: «<the new text, whole>» · keep: <what the builder must not break>`)}

- **Class**: \`BUG (high|medium|low)\`, \`FLOW\` (a wrong link too: its kind first, then \`file:line → file:line\`), \`CONTRADICTION\` or \`DRIFT\` (the line of the other side beside the evidence), \`DEBT\`.
- **Size**: \`quick\`, or \`large\` when it goes across modules or needs a plan first.
- **Mark**: \`clear\` · \`disputed: <why> · <options> · <your pick>\`, the user is asked · \`settled <date>\`, they answered already · \`held: <why>\`, nobody's work, the user sees it.
- **Plan**, one indented line under each finding that is not held, so that the builder starts from your report without reading the code again: \`files\`, the code files the fix edits as far as you know them, no test and no e2e file, no search for callers: a script finds them from \`moves\`, each export that moves, is renamed or changes its signature, by the path and name it has today; \`contract\`, only the lines the fix moves; \`text\`, only for a fix that is a text. A part with nothing to say is left out, \`files\` and \`visible\` never.`;

const ACROSS = '`Q3 · feature:<name> · <what only that other feature can answer>`';
const QUESTIONS = `«Questions», a line each in this shape, numbered from Q1, or \`Questions: none\`; none stays in the prose: \`Q1 · contract · <both file:lines, what each side assumes>\` when the answer is on the other side of a border or in the module's other parts; \`Q2 · whole · <what only the whole feature can answer>\`; ${ACROSS}.`;
const QUESTIONS_ACROSS = `«Questions» for other features alone, the rest you settle here: a line each in this shape, numbered from Q1, or \`Questions: none\`: ${ACROSS}.`;

const CONTRACT = `feature shop
module cart
does what is in the cart and its total
holds src/entities/shop/basket/**
private src/entities/shop/cart/cartStore.ts#useCartStore
owns store:src/entities/shop/cart/cartStore.ts#useCartStore
module till
does the payment
reads endpoint:/api/pay
wrong depends @orders`;
const CONTRACT_LINE = 'a line each: `<module> · <add or remove> <the line> · <why>`, or `Contract: holds`';
const contractBlock = (what) => `## The contract

${what} The shape of a block, and the kinds of its lines:

${fence('contract', CONTRACT)}

A link the code has and must lose is a finding and has its line here: \`wrong depends <module, or @<feature>>\` or \`wrong reads <data>\`; a breach of \`private\` or \`owns\` needs the finding alone. \`reads\` only for a read the code does not show a script. A script writes the other links itself: never copy them from the bundle.`;

const NOT_REACHED = `## Not reached

The report ends with it. The normal end is the line \`Not reached: none\`. Else a line an item:

${fence('', `
Not reached:
- N1 · reading · whether a refusal frees the lock · rests: 4 · files: \`src/cart/api.ts\`, \`src/cart/lock.ts\`
- N2 · device · the price on a cold start, offline · rests: offer · holds one price`)}

An item is a judgement you did not make and what would settle it, not a file you did not open. \`rests\`: the finding, by its number, the contract line or the entry of your list that hangs on it. Its type: \`reading\` for the tail of a list too long for one run, with the \`files\` a fresh reading takes whole; else what it needs: \`device\`, \`run\` (a server, a test), \`user\` (their word), \`feature\` (another one's review).`;

// ---- The three passes --------------------------------------------------------------------------------

// One bundle. modules: what it holds, when others hold the rest; of: «1 of 3» then. contract: «accepted», «draft» or null, what
// the bundle shows; isReadTwice: a bugs-only reading takes the same bundle, the paths of the data are left to it; settled,
// debts: lines; twins: [{ copy, original }]; asked: [{ id, words }], questions other features left for this one.
export const readBrief = (run, { bundle, modules, of, contract, isReadTwice, settled, debts, twins, asked }) => {
  const isFeature = run.level === 'feature';
  return text(
    readHead(run, { bundle, modules, of }, [
      !modules && (isFeature ? 'The whole feature is in it: no other reading has its structure.' : 'Every part the user picked is in it: no other reading has them.'),
      !contract && `No contract is accepted: judge the modules as the bundle cuts them${isFeature ? '' : ', and write none, for at this level nobody reads the feature whole'}.`,
    ]),
    settledBlock(settled),
    debtsBlock(debts),
    twinsBlock(twins),
    askedBlock(asked),
    listBlock([WALK[run.level], run.level !== 'module' && !isReadTwice && DATA].filter(Boolean).join('; then ')),
    answerBlock(run, [
      `Then the graph in at most 8 lines (source → owner → readers → screens), the findings, ${contract || isFeature ? 'the contract, ' : ''}«Questions», «Checked, fine:» (an entry a line with its \`file:line\`), «Not reached». Every finding, a wrong link included, stands once under one numbering from 1, most severe first.`,
      modules ? QUESTIONS : QUESTIONS_ACROSS,
      'A bug in the client half of a server feature is a finding of this feature, never passed on.',
    ]),
    FINDING,
    contract
      ? contractBlock(`Only the lines of your modules that the contract you were given lacks, has wrong or must lose, ${CONTRACT_LINE}.`)
      : isFeature && contractBlock(`None is accepted yet: give the contract of ${modules ? 'your modules' : 'every module, one the bundle does not open too'}, as one block: full paths and exact names.${run.feature.includes('/') ? ' It goes into the note of the feature above this one, where a module in parentheses (`(entities)`) is refused: give that one its own name and `holds` lines.' : ''}`),
    NOT_REACHED,
  );
};

// The second, bugs-only reading of the same bundle, which knows nothing of the first.
export const bugsBrief = (run, { bundle, modules, of, contract, settled, debts }) =>
  text(
    readHead(run, { bundle, modules, of }, [], ' · bugs only'),
    BUGS_ONLY,
    settledBlock(settled),
    debtsBlock(debts),
    listBlock('each piece of data this code sends, receives, merges, deletes or saves × each of the events above that exists here'),
    answerBlock(run, [
      'Then the findings, numbered from 1, most severe first, «Checked, fine:» (the rest of your list, an entry a line: `<data> · <event> · <file:line>`), «Not reached».',
      contract && `The contract's lines that a bug of yours shows to be untrue, ${CONTRACT_LINE}. Look for no others: the first reading judges the contract.`,
    ]),
    FINDING,
    NOT_REACHED,
  );

// A fresh reading that goes on where a report stopped. from: that report's path, items: what it did not reach, as lines,
// next: the number its first finding takes.
export const continueBrief = (run, { from, items, next, settled }) =>
  text(
    head(`CONTINUE ${run.feature}`, run, [`The report you go on with: ${from} (read it first, whole; what it found and verified stands)`]),
    block('Not reached: take each of these, and only these', items, 'Read the files an item names, whole, and beyond them only the lines its answer needs. Open no bundle: that reading has judged the rest.'),
    settledBlock(settled),
    answerBlock(run, [
      `Then the findings these items lead to, numbered on from ${next}; none that the report has already. An item that holds is an entry of «Checked, fine:», with its \`file:line\`. Last «Not reached».`,
    ]),
    FINDING,
    NOT_REACHED,
  );

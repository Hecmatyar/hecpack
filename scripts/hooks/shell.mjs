// Reads a shell line: the programs it runs, for the hooks that judge a line (guard.mjs) and the queue's lanes
// (lib/queue.mjs). A word among another program's arguments, in single quotes, a comment or a here-document is text
// (`rg "npm publish"`, `git commit -m "$(cat <<'EOF' …)"`, `ssh host '…'`). What a line hands on to run is read too: `$(…)`
// and backticks, also in double quotes and in a here-document with a bare delimiter; `bash -c '…'`, `eval` and the
// other programs that take a command line (TAKES_LINES); what a shell reads from a here-document or a pipe; the
// command of `find -exec`. Not followed: a script file, and text that reaches a shell through another command.

import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';

const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;

// ── The commands of a line ──────────────────────────────────────────────────────────────────────────────────

// The word after << (quotes removed), whether its body is plain text, and where it ends.
const readDelimiter = (text, from) => {
  const dash = text[from] === '-';
  let at = dash ? from + 1 : from;
  while (text[at] === ' ' || text[at] === '\t') at += 1;
  const start = at;
  while (at < text.length && !/[\s;&|()<>]/.test(text[at])) at += 1;
  const raw = text.slice(start, at);
  return { delimiter: raw.replace(/['"\\]/g, ''), plain: /['"\\]/.test(raw), dash, end: at };
};

// Reads commands from `start` to the unquoted `close` (")" or a backtick) or the end: { commands, end }. A command is
// { text, words, writes (the targets of its output redirections), bodies (what it reads from here-documents and
// here-strings), inner (the commands of each substitution in it), piped }, or { group } for a subshell.
const scan = (text, start = 0, close = undefined) => {
  const commands = [];
  let at = start;
  let word;
  let target;
  let documents = [];
  let command;
  const fresh = () => {
    command = { from: undefined, words: [], writes: [], bodies: [], inner: [], piped: false };
  };
  fresh();
  const add = (part) => {
    command.from ??= at;
    word = (word ?? '') + part;
  };
  const endWord = () => {
    if (word === undefined) return;
    (target === 'write' ? command.writes : target === 'body' ? command.bodies : target ? [] : command.words).push(word);
    command.to = at;
    word = undefined;
    target = undefined;
  };
  const endCommand = (piped = false) => {
    endWord();
    target = undefined;
    if (command.from !== undefined || command.writes.length) commands.push(Object.assign(command, { piped, text: text.slice(command.from ?? at, command.to ?? at).trim() }));
    fresh();
  };
  // A substitution at `at`: its commands go to the command, its text into the word; `at` ends on its last character.
  const substitution = () => {
    const from = at;
    const arithmetic = text.startsWith('$((', at) ? text.indexOf('))', at) : -1;
    if (arithmetic !== -1) at = arithmetic + 1;
    else {
      const inner = text[at] === '$' ? scan(text, at + 2, ')') : scan(text, at + 1, '`');
      command.inner.push(inner.commands);
      at = Math.min(inner.end, text.length - 1);
    }
    return text.slice(from, at + 1);
  };
  const substitutes = () => text.startsWith('$(', at) || text[at] === '`';
  // The bodies that follow a newline, one per delimiter found; a << no such line follows opened none (a shift).
  const readBodies = () => {
    for (const { delimiter, plain, dash, owner } of documents) {
      const lines = text.slice(at).split('\n');
      const last = lines.findIndex((line) => (dash ? line.replace(/^\t+/, '') : line) === delimiter);
      if (last === -1) break;
      const body = lines.slice(0, last).join('\n');
      owner.bodies.push(body);
      if (!plain) owner.inner.push(...scan(`"${body.replaceAll('"', ' ')}"`).commands.flatMap((item) => item.inner));
      at += lines.slice(0, last + 1).join('\n').length + 1;
    }
    documents = [];
  };

  for (; at < text.length; at += 1) {
    const char = text[at];
    if (char === close) break;
    if (char === "'" || text.startsWith("$'", at)) {
      const escapes = char === '$';
      add('');
      for (at += escapes ? 2 : 1; at < text.length && text[at] !== "'"; at += 1) {
        if (escapes && text[at] === '\\') at += 1;
        add(text[at] ?? '');
      }
    } else if (char === '"') {
      add('');
      for (at += 1; at < text.length && text[at] !== '"'; at += 1) {
        if (text[at] === '\\') {
          at += 1;
          add('$`"\\'.includes(text[at]) ? text[at] : text[at] === '\n' ? '' : `\\${text[at] ?? ''}`);
        } else add(substitutes() ? substitution() : text[at]);
      }
    } else if (char === '\\') {
      at += 1;
      if (text[at] !== '\n') add(text[at] ?? '');
    } else if (substitutes()) {
      add('');
      add(substitution());
    } else if (char === '#' && word === undefined) {
      const end = text.indexOf('\n', at);
      at = (end === -1 ? text.length : end) - 1;
    } else if ((char === '<' || char === '>') && command.words[0] === '[[') {
      add(char);
    } else if (char === '<' || char === '>' || (char === '&' && text[at + 1] === '>')) {
      command.from ??= at;
      // The number before the operator is its descriptor (2>).
      if (/^\d+$/.test(word ?? '')) word = undefined;
      else endWord();
      if (char === '&') at += 1;
      if (text.startsWith('<<<', at)) {
        target = 'body';
        at += 2;
      } else if (text.startsWith('<<', at)) {
        const { end, ...document } = readDelimiter(text, at + 2);
        if (document.delimiter) documents.push({ ...document, owner: command });
        at = end - 1;
      } else if (text[at + 1] === '(') {
        const inner = scan(text, at + 2, ')');
        command.inner.push(inner.commands);
        add(`${text[at]}(…)`);
        at = inner.end;
      } else {
        target = char === '<' && text[at + 1] !== '>' ? 'read' : 'write';
        while ('>|'.includes(text[at + 1] ?? ' ')) at += 1;
        const descriptor = /^&[\d-]+/.exec(text.slice(at + 1, at + 6));
        if (descriptor) target = undefined;
        at += descriptor ? descriptor[0].length : text[at + 1] === '&' ? 1 : 0;
      }
    } else if (char === '\n') {
      endCommand();
      at += 1;
      readBodies();
      at -= 1;
    } else if (char === '(' && ASSIGNMENT.test(word ?? '') && word.endsWith('=')) {
      // An array: its words run nothing, the substitutions in it do.
      const list = scan(text, at + 1, ')');
      command.inner.push(...list.commands.flatMap((item) => item.inner ?? []));
      add('(…)');
      at = list.end;
    } else if (char === '(') {
      endCommand();
      const group = scan(text, at + 1, ')');
      commands.push({ group: group.commands });
      at = group.end;
    } else if (')}'.includes(char) && word === undefined && !command.words.length) {
      // The end of a block, or of a case pattern: a redirection after it is a command's of its own.
      command.from ??= at + 1;
    } else if (';|&)'.includes(char)) {
      endCommand(char === '|' && text[at + 1] !== '|' && text[at - 1] !== '|');
    } else if (/\s/.test(char)) endWord();
    else add(char);
  }
  endCommand();
  return { commands, end: at };
};

// ── The programs of a line ──────────────────────────────────────────────────────────────────────────────────

// Shell keywords a command can follow (`if a; then git …`, `{ git …; }`).
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{', 'function']);
const LOOPS = new Set(['while', 'until', 'for', 'select']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

// Programs that run the command after their options: the options that take a value, the words before the command.
const WRAPPERS = {
  __proto__: null,
  sudo: { valued: ['-u', '-g', '-h', '-p', '-C', '-r', '-t', '-U'] },
  env: { valued: ['-u', '--unset', '-C', '--chdir', '-P'] },
  time: { valued: ['-f', '--format', '-o', '--output'] },
  nice: { valued: ['-n', '--adjustment'] },
  timeout: { valued: ['-s', '--signal', '-k', '--kill-after'], operands: 1 },
  gtimeout: { valued: ['-s', '--signal', '-k', '--kill-after'], operands: 1 },
  stdbuf: { valued: ['-i', '-o', '-e'] },
  nohup: {},
  setsid: {},
  command: {},
  exec: { valued: ['-a'] },
  caffeinate: { valued: ['-t', '-w'] },
  xargs: { valued: ['-I', '-J', '-L', '-n', '-P', '-R', '-S', '-s', '-E', '-d', '-a'] },
  'cross-env': {},
  dotenv: { valued: ['-e', '-f', '-p', '-v', '-c'] },
};

const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const RUNNER_OPTIONS = { valued: ['-p', '--package'] };
// The subcommands of a package manager that run a command as npx does.
const EXEC = { __proto__: null, npm: ['exec', 'x'], pnpm: ['exec', 'dlx'], yarn: ['exec', 'dlx'], bun: ['x'], bundle: ['exec'] };

export const PACKAGE_MANAGERS = new Set(['npm', 'yarn', 'pnpm', 'bun']);
// Words of a package manager's call that take the next word as their value.
const MANAGER_VALUED = new Set(['-w', '--workspace', '-C', '--prefix', '-F', '--filter', '--filter-prod', '--dir', '--cwd', '--registry', '--cache', '--loglevel', '--omit', '--include', '--reporter', '--tag', 'workspace']);

// The words of a package manager's call that are no option and no option's value, each with its place: `npm -w app run
// ios` gives run and ios. What follows `--` is not its own.
export const managerWords = (args) => {
  const end = args.indexOf('--');
  const own = end === -1 ? args : args.slice(0, end);
  return own.flatMap((word, at) => (word.startsWith('-') || MANAGER_VALUED.has(word) || MANAGER_VALUED.has(own[at - 1]) ? [] : [{ word, at }]));
};

const afterOptions = (words, from, { valued = [], operands = 0 }) => {
  let at = from;
  for (; words[at]?.startsWith('-'); at += 1) {
    if (words[at] === '--') return at + 1 + operands;
    if (valued.includes(words[at])) at += 1;
  }
  return at + operands;
};

const positional = (args) => args.filter((arg) => !arg.startsWith('-'));

// The programs that run lines they take as arguments, each giving those lines. `undefined`: this call takes none.
const shellLine = (args) => {
  const at = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
  const line = at === -1 ? undefined : args.slice(at + 1).find((arg) => !arg.startsWith('-'));
  return line === undefined ? undefined : [line];
};
const TAKES_LINES = {
  __proto__: null,
  ...Object.fromEntries([...SHELLS].map((shell) => [shell, shellLine])),
  eval: (args) => [args.join(' ')],
  // Its `npm:dev` is short for `npm run dev`.
  concurrently: (args) => positional(args).map((line) => line.replace(/^(npm|yarn|pnpm|bun):/, '$1 run ')),
  firebase: (args) => (args.includes('emulators:exec') ? positional(args).slice(1) : undefined),
  'firebase-tools': (args) => TAKES_LINES.firebase(args),
  eas: (args) => (args[0] === 'env:exec' ? positional(args).slice(2) : undefined),
  'eas-cli': (args) => TAKES_LINES.eas(args),
  nx: (args) => (args[0] === 'exec' && args.includes('--') ? [args.slice(args.indexOf('--') + 1).join(' ')] : undefined),
};

const NODE_VALUED = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--input-type', '--env-file', '--title', '--test-reporter', '--test-reporter-destination', '--test-name-pattern']);
const NODE_NO_SCRIPT = new Set(['-e', '--eval', '-p', '--print', '-c', '--check']);

// Where node's script stands among its arguments, or -1 (inline code, a syntax check).
export const scriptAt = (args) => {
  for (let at = 0; at < args.length; at += 1) {
    if (NODE_NO_SCRIPT.has(args[at])) return -1;
    if (!args[at].startsWith('-')) return at;
    if (NODE_VALUED.has(args[at])) at += 1;
  }
  return -1;
};

// A program behind node or a package runner: { program, args }, or { line } for the text of `npx -c`.
const programOf = (words) => {
  let program = basename(words[0]);
  let args = words.slice(1);
  const exec = EXEC[program] && managerWords(args)[0];
  const runs = exec && EXEC[program].includes(exec.word);
  if (RUNNERS.has(program) || runs) {
    if (runs) args = args.slice(exec.at + 1);
    const call = args.findIndex((arg) => arg === '-c' || arg === '--call');
    if (call !== -1 && !args.slice(0, call).some((arg) => !arg.startsWith('-'))) return { line: args[call + 1] ?? '' };
    args = args.slice(afterOptions(args, 0, RUNNER_OPTIONS));
    if (!args.length) return undefined;
    program = basename(args[0]).replace(/(?<=.)@[^/]*$/, '');
    args = args.slice(1);
  }
  const at = program === 'node' ? scriptAt(args) : -1;
  const bin = at === -1 ? undefined : /(?:^|\/)node_modules\/(?:.*\/)?\.?bin\/([^/]+?)(?:\.[cm]?js)?$/.exec(args[at])?.[1];
  return bin ? { program: bin, args: args.slice(at + 1) } : { program, args };
};

// What a command prints into the shell it is piped into: its here-documents, and the words of echo and printf.
const printed = ({ words, bodies }) => [...bodies, ...(['echo', 'printf'].includes(basename(words[0] ?? '')) ? [words.slice(1).join(' '), ...words.slice(1).filter((word) => /\s/.test(word))] : [])];

// Every simple command that runs, in the order of the line: { program, args, cwd, words, bodies, writes, loop }. program
// is '' for a command of assignments, redirections or a block's end; words begin past assignments and wrappers, with
// the runner; `cd` and `pushd` move the folder the next commands run in; loop says it stands in a while, until or for.
export const everyCall = (line, cwd) => flat(scan(line).commands, cwd, 0);

const flat = (commands, cwd, outer) => {
  let folder = cwd;
  let loops = outer;
  return commands.flatMap((command, index) => {
    if (command.group) return flat(command.group, folder, loops);
    const { words: all, bodies, writes, inner } = command;
    let at = 0;
    while (at < all.length) {
      const wrapper = WRAPPERS[basename(all[at])];
      if (KEYWORDS.has(all[at])) {
        if (LOOPS.has(all[at])) loops += 1;
        at += 1;
      } else if (ASSIGNMENT.test(all[at])) at += 1;
      // `command -v x` only tells what x is.
      else if (wrapper && !(all[at] === 'command' && /^-\w*[vV]/.test(all[at + 1] ?? ''))) at = afterOptions(all, at + 1, wrapper);
      else break;
    }
    const words = all.slice(at);
    if (LOOPS.has(words[0])) loops += 1;
    if (words[0] === 'done') loops = Math.max(outer, loops - 1);
    const loop = loops > 0;
    const here = { cwd: folder, words, bodies, writes, loop };
    const nested = inner.flatMap((list) => flat(list, folder, loops));
    const read = (lines) => lines.flatMap((text) => flat(scan(text).commands, folder, loops));
    const { program, args, line } = (words.length && programOf(words)) || { program: '', args: [] };
    if (line !== undefined) return [{ ...here, program: '', args: [] }, ...nested, ...read([line])];
    if (program === 'cd' || program === 'pushd') {
      const [to] = positional(args);
      if (to && !to.includes('$')) folder = resolve(folder, to.replace(/^~(?=\/|$)/, homedir()));
      return [{ ...here, program: '', args: [] }, ...nested];
    }
    const own = [{ ...here, program, args }];
    const lines = TAKES_LINES[program]?.(args);
    const before = commands[index - 1];
    const fed = SHELLS.has(program) && !lines && !positional(args).length ? [...bodies, ...(before?.piped && !before.group ? printed(before) : [])] : [];
    // A shell given its lines is read as those lines.
    if (SHELLS.has(program) && (lines || fed.length)) own[0] = { ...own[0], program: '', args: [] };
    const found = program === 'find' ? execs(args).flatMap((list) => flat([{ words: list, bodies: [], writes: [], inner: [] }], folder, loops)) : [];
    return [...own, ...nested, ...found, ...read([...(lines ?? []), ...fed])];
  });
};

// The commands find runs for the files it finds.
const execs = (args) =>
  args.flatMap((arg, at) => {
    if (!/^-(exec|ok)(dir)?$/.test(arg)) return [];
    const end = args.findIndex((item, index) => index > at && (item === ';' || item === '+'));
    return [args.slice(at + 1, end === -1 ? undefined : end)];
  });

/** The programs a line runs, as { program, args, cwd, words, … } (everyCall). */
export const calls = (line, cwd) => everyCall(line, cwd).filter((call) => call.program);

/** The text of each simple command of a line, those of its substitutions and subshells among them. */
export const commands = (line) => {
  const texts = (list) => list.flatMap((command) => (command.group ? texts(command.group) : [command.text, ...command.inner.flatMap(texts)]));
  return texts(scan(line).commands).filter(Boolean);
};

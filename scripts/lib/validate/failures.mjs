// What failed in a check, read from its log: every failure with its file, its place and its cause, whatever tool the
// command ran. A tool is known by its output (tsc, eslint, stylelint, prettier, biome, jest, vitest, node --test,
// pytest, and any that prints path:line: message), and its own count of failures must match the ones read: a log not
// read to the end is never shown as if it were.

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
export const plain = (text) => text.replace(ANSI, '').replaceAll('\r', '');

const numberIn = (lines, pattern) => {
  const found = lines.flatMap((line) => pattern.exec(line)?.slice(1).filter(Boolean) ?? []);
  return found.length ? found.reduce((sum, item) => sum + Number(item), 0) : null;
};

// ── Parts of a log ──────────────────────────────────────────────────────────────────────────────────────────

// A runner over many packages prints several tools' outputs, each with paths from its own folder: Nx and npm print a
// header, turbo and pnpm a prefix on every line, Nx's summary the path of a task's log. dirOf: a package's folder by
// its name or folder. → { parts: [{ base, lines, task }], failed: the tasks Nx names, null for others, skipped }
const partsOf = (lines, { cwd, dirOf }) => {
  const parts = [{ base: cwd, lines: [], task: null }];
  const prefixed = new Map();
  const failed = [];
  let list = null;
  let skipped = false;
  const open = (name, task) => parts.push({ base: dirOf(name) ?? cwd, lines: [], task });
  for (const line of lines) {
    const nx = /^(?:::group::)?(✖\s+)?(?:>\s+)?nx run (\S+?):(\S+)/.exec(line);
    const npm = /^> (@?[^@\s]+)@\S* \S+/.exec(line);
    const prefix = /^(?:([@\w./-]+):[\w:.-]+: |([@\w./-]+) [\w:.-]+: |\[([@\w./-]+)\]: )(.*)$/.exec(line);
    const owner = prefix && dirOf(prefix[1] ?? prefix[2] ?? prefix[3]);
    if (nx) {
      list = null;
      if (nx[1]) failed.push(`${nx[2]}:${nx[3]}`);
      open(nx[2], `${nx[2]}:${nx[3]}`);
      continue;
    }
    const kept = /^\s+full log: (.+)$/.exec(line)?.[1];
    if (kept && parts.at(-1).task) {
      if (existsSync(kept)) parts.at(-1).lines.push(...plain(readFileSync(kept, 'utf8')).split('\n'));
      continue;
    }
    if (/^\s*(?:Tasks not run because|Tasks stopped before|Stopped before finishing)/.test(line) || /^\s*NX\s+\d+ tasks?: .*\b(?:skipped|stopped)\b/.test(line)) skipped = true;
    // Nx's own words after the tasks' output.
    if (/^\s*NX\s{2,}/.test(line)) parts.push({ base: cwd, lines: [], task: null });
    if (/^\s*Failed tasks:/.test(line)) list = failed;
    else if (list && /^\s*- (\S+:\S+)$/.test(line)) list.push(/- (\S+)/.exec(line)[1]);
    else if (npm && dirOf(npm[1]) !== undefined) open(npm[1], parts.at(-1).task);
    else if (owner !== undefined && owner !== null) {
      if (!prefixed.has(owner)) {
        prefixed.set(owner, { base: owner, lines: [], task: null });
        parts.push(prefixed.get(owner));
      }
      prefixed.get(owner).lines.push(prefix[4]);
    } else parts.at(-1).lines.push(line);
  }
  return { parts, failed: [...new Set(failed)], skipped };
};

// ── Types and lint ──────────────────────────────────────────────────────────────────────────────────────────

const TYPE_ERROR = /^\s*(\S.*?)(?::(\d+):(\d+) - |\((\d+),(\d+)\): )error TS(\d+): (.*)$/;
// A code frame's line or its underline: the source's words, not the error's.
const FRAME = /^\s*(?:>?\s*\d*\s*\||\d+\s|~+\s*$)/;

const types = (lines) => {
  const said = lines.filter((line) => /\berror TS\d+:/.test(line)).length;
  if (!said) return null;
  const errors = [];
  let open = null;
  for (const line of lines) {
    const match = TYPE_ERROR.exec(line);
    if (match) {
      open = { file: match[1], at: `${match[2] ?? match[4]}:${match[3] ?? match[5]}`, code: Number(match[6]), message: `TS${match[6]}: ${match[7]}`, detail: [] };
      errors.push(open);
    } else if (/^\S/.test(line) && !FRAME.test(line)) open = null;
    else if (open && line.trim() && !FRAME.test(line)) open.detail.push(line.trim());
  }
  const found = numberIn(lines, /^Found (\d+) errors?\b/);
  // The last line of an explanation is the property the types part at.
  return { errors: errors.map((error) => ({ ...error, show: error.detail.slice(-1) })), complete: said === errors.length && (found === null || found === errors.length) };
};

// eslint and stylelint print a file, then its problems. With --max-warnings the warnings are the failure.
const lint = (lines) => {
  const total = numberIn(lines, /^✖ \d+ problems? \((\d+) errors?/);
  if (total === null) return null;
  const strict = lines.some((line) => /too many warnings/.test(line));
  const errors = [];
  let file = null;
  for (const line of lines) {
    const match = /^\s+(\d+:\d+)\s+(error|warning|✖|⚠)\s+(.*)$/.exec(line);
    if (match && file) {
      if (strict || match[2] === 'error' || match[2] === '✖') errors.push({ file, at: match[1], message: match[3].replace(/\s{2,}/g, ' · '), detail: [] });
    } else if (/^\S.*\.\w+$/.test(line)) file = line;
  }
  const warnings = strict ? numberIn(lines, /^✖ \d+ problems? \(\d+ errors?, (\d+) warnings?/) : 0;
  return { errors, complete: errors.length === total + warnings };
};

const prettier = (lines) => {
  const errors = lines.flatMap((line) => {
    const broken = /^\[error\] (\S.*?): (\w*Error: .*?)(?: \((\d+:\d+)\))?$/.exec(line);
    if (broken) return [{ file: broken[1], at: broken[3] ?? '', message: broken[2], detail: [] }];
    const loose = /^\[warn\] (\S.*\.\w+)$/.exec(line);
    return loose ? [{ file: loose[1], at: '', message: 'not formatted (prettier)', detail: [], alone: true }] : [];
  });
  const totals = lines.map((line) => /^(?:\[\w+\] )?(?:Code style issues found|Error occurred when checking code style) in (?:the above file|(\d+) files)/.exec(line)).filter(Boolean);
  // With a file it could not read prettier counts only those.
  const counted = totals.some(([line]) => line.includes('Error occurred')) ? errors.filter((error) => !error.alone) : errors;
  return totals.length ? { errors, complete: counted.length === totals.reduce((sum, [, count]) => sum + Number(count ?? 1), 0) } : null;
};

const biome = (lines) => {
  const errors = [];
  let open = null;
  for (const line of lines) {
    const head = /^(\S+?)(?::(\d+:\d+))? ((?:lint|assist|format|check|parse|ci|organizeImports|suppressions)\S*)\s.*━/.exec(line);
    const cause = /^\s*[×✖] (.*)$/.exec(line)?.[1];
    if (head) open = { file: head[1], at: head[2] ?? '', message: head[3], detail: [], alone: head[3] === 'format' };
    else if (open && cause) {
      errors.push({ ...open, message: `${open.message}: ${cause}` });
      open = null;
    }
  }
  return errors.length ? { errors, complete: numberIn(lines, /^Found (\d+) errors?\./) === errors.length } : null;
};

// ── Tests ───────────────────────────────────────────────────────────────────────────────────────────────────

const SHOWN = 6;

// The lines that say why a test failed: up to the code frame or the stack.
const causeOf = (lines) => {
  const end = lines.findIndex((line) => /^\s*(?:at |❯ |>?\s*\d+\s*\|)/.test(line));
  return (end < 0 ? lines : lines.slice(0, end)).map((line) => line.trim()).filter((line) => line && !/^[{}]$/.test(line));
};

// A suite that did not load, by the error that stopped it: it may stand in another file.
const notLoaded = (suite, lines) => {
  const read = types(lines);
  if (read?.complete) return read.errors.map((error) => ({ ...error, suite }));
  for (const [i, line] of lines.entries()) {
    // Node's own: the place, the source line, then the error.
    const thrown = /^(?:file:\/\/)?(\/\S+\.\w+):(\d+)$/.exec(line);
    const said = thrown && lines.slice(i + 1, i + 7).map((next) => /^\w*Error(?: \[\w+\])?: .*/.exec(next)?.[0]).find(Boolean);
    if (said) return [{ file: thrown[1], at: thrown[2], message: said, detail: [], suite }];
    const syntax = /^\s*(?:Syntax)?Error: (\S.*?\.\w+): (.*?) \((\d+:\d+)\)$/.exec(line);
    if (syntax) return [{ file: syntax[1], at: syntax[3], message: `SyntaxError: ${syntax[2]}`, detail: [], suite }];
    const parse = /^\s*(\S.*?\.\w+):(\d+:\d+): ERROR: (.*)$/.exec(line);
    if (parse) return [{ file: parse[1], at: parse[2], message: `SyntaxError: ${parse[3]}`, detail: [], suite }];
    const missing = /^\s*(?:\w*Error(?: \[\w+\])?: )?((?:Cannot find (?:module|package) |Failed to resolve import )['"].+?['"]) (?:from|imported from) ['"]?(.+?)['"]?(?:\. Does the file exist\?)?$/.exec(line);
    if (missing) return [{ file: missing[2], at: '', message: missing[1], detail: [], suite }];
  }
  const cause = causeOf(lines);
  return [{ file: suite, at: '', message: `did not load: ${cause[0] ?? 'no cause given'}`, detail: cause, show: cause.slice(1, SHOWN), failedTest: true }];
};

const failedTest = (file, title, lines, at) => {
  const cause = causeOf(lines);
  return { file, at: at ?? '', message: title, detail: cause, show: cause.slice(0, SHOWN), failedTest: true };
};

const jest = (lines) => {
  const total = numberIn(lines, /^Test Suites: (\d+) failed/);
  if (!total) return null;
  const suites = new Map();
  let blocks = null;
  for (const line of lines) {
    const suite = /^\s*FAIL\s+(?:.*\s)?(\S+\.\w+)(?: \([\d.]+ m?s\))?$/.exec(line)?.[1];
    if (suite) {
      // A long run repeats its failed suites at the end.
      blocks = suites.has(suite) ? null : [];
      if (blocks) suites.set(suite, blocks);
    } else if (/^\s*PASS\s|^Test Suites: /.test(line)) blocks = null;
    else if (/^\s{2}● /.test(line)) blocks?.push([line.trim().slice(2)]);
    else blocks?.at(-1)?.push(line);
  }
  const errors = [...suites].flatMap(([suite, found]) => {
    const told = found.filter(([title]) => title !== 'Console');
    if (!told.length) return [failedTest(suite, 'failed', [])];
    return told.flatMap(([title, ...body]) => {
      if (title === 'Test suite failed to run') return notLoaded(suite, body);
      const line = body.map((text) => /^\s*>\s*(\d+)\s*\|/.exec(text)?.[1]).find(Boolean);
      return [failedTest(suite, title, body, line)];
    });
  });
  return { errors, complete: suites.size === total };
};

const vitest = (lines) => {
  const total = numberIn(lines, /^\s*Test Files\s+(\d+) failed/);
  if (!total) return null;
  const errors = [];
  let heads = [];
  let body = [];
  const close = () => {
    for (const { suite, title } of heads) {
      const at = body.map((line) => /^\s*❯ (\S+?):(\d+:\d+)/.exec(line)).find((match) => match && match[1].endsWith(suite))?.[2];
      errors.push(...(title ? [failedTest(suite, title, body, at)] : notLoaded(suite, body)));
    }
    heads = [];
    body = [];
  };
  for (const line of lines) {
    const head = /^\s*FAIL\s+(?:\|[^|]+\|\s+)?(\S+\.\w+)(?:\s+>\s+(.*)|\s+\[.*\])?$/.exec(line);
    if (head) {
      if (body.length) close();
      heads.push({ suite: head[1], title: head[2] });
    } else if (/^\s*⎯{3,}|^\s*Test Files\s/.test(line)) close();
    else if (heads.length) body.push(line);
  }
  const suites = new Set(errors.map((error) => error.suite ?? error.file));
  return { errors, complete: suites.size === total && !lines.some((line) => /^\s*Errors\s+\d+ error/.test(line)) };
};

// node --test: its spec reporter lists the failures at the end, without the parents of a failed subtest; the tap one
// (the default without a terminal before Node 23) gives each its block. A file that ended with no test to blame is
// «test failed», its cause among the lines above.
const nodeTest = (lines) => {
  const total = numberIn(lines, /^(?:ℹ|#) fail (\d+)$/);
  if (!total) return null;
  const found = [];
  const start = lines.findIndex((line) => /failing tests:/.test(line));
  if (start >= 0) {
    for (const line of lines.slice(start + 1)) {
      const at = /^test at (.+?):(\d+:\d+)$/.exec(line);
      if (at) found.push({ file: at[1], at: at[2], body: [] });
      else if (found.length && !found.at(-1).title && line.trim()) found.at(-1).title = line.replace(/^\s*✖ /, '').replace(/ \([\d.]+ms\)$/, '');
      else found.at(-1)?.body.push(line);
    }
  } else {
    let open = null;
    for (const line of lines) {
      const title = /^\s*not ok \d+ - (.*)$/.exec(line)?.[1];
      const at = /^\s*location: '(.+?):(\d+:\d+)'$/.exec(line);
      if (title !== undefined) found.push((open = { title, body: [], error: false }));
      else if (/^\s*\.\.\.$/.test(line)) open = null;
      else if (open && at) Object.assign(open, { file: at[1], at: at[2] });
      else if (open && /^\s*error: /.test(line)) {
        open.error = true;
        open.body.push(line.replace(/^\s*error: (?:\|-)?/, '').replace(/^'(.*)'$/, '$1'));
      } else if (open?.error && /^\s*[a-z]\w*: /i.test(line) && /^\s*(?:code|name|expected|actual|operator|stack): /.test(line)) open.error = false;
      else if (open?.error) open.body.push(line);
    }
  }
  const says = (item, pattern) => item.body.some((line) => pattern.test(line));
  const tests = found.filter((item) => !says(item, /^\s*'?\d+ subtests? failed'?$/));
  const silent = tests.filter((item) => item.file && says(item, /^\s*'?test failed'?$/));
  const output = (start >= 0 ? lines.slice(0, start) : lines).map((line) => line.replace(/^# /, ''));
  const errors = tests.filter((item) => item.file).flatMap((item) => (silent.includes(item) ? notLoaded(item.file, output) : [failedTest(item.file, item.title, item.body, item.at)]));
  const unexplained = silent.length > 1 || (silent.length && errors.some((error) => error.message.startsWith('did not load')));
  return { errors, complete: !unexplained && tests.every((item) => item.file) && (start >= 0 ? found.length > 0 : found.length === total) };
};

const pytest = (lines) => {
  const totals = lines.map((line) => /^=+ (.*) in [\d.]+s.*=+$/.exec(line)?.[1]).filter(Boolean);
  const total = numberIn(totals.flatMap((text) => text.split(', ')), /^(\d+) (?:failed|errors?)$/);
  if (!total) return null;
  const errors = lines.flatMap((line) => {
    const match = /^(?:FAILED|ERROR) (\S+?\.py)(?:::(\S+(?: \S+)*?))?(?: - (.*))?$/.exec(line);
    return match ? [{ file: match[1], at: '', message: match[2] ?? 'did not load', detail: [match[3] ?? ''], show: match[3] ? [match[3]] : [], failedTest: true }] : [];
  });
  return { errors, complete: errors.length === total };
};

// ── Any tool that names path:line ───────────────────────────────────────────────────────────────────────────

// mypy, ruff, go build and vet, golangci-lint, cargo. Not every one says how many: complete is null then.
const located = (lines) => {
  const errors = [];
  let title = null;
  for (const line of lines) {
    const near = /^(?:\.\/)?([^\s:]+\.\w+):(\d+(?::\d+)?): (.*)$/.exec(line);
    const arrow = /^\s*-->\s*(\S+?):(\d+:\d+)$/.exec(line);
    if (near && !/^(?:note|warning)\b/.test(near[3])) errors.push({ file: near[1], at: near[2], message: near[3], detail: [] });
    else if (arrow && title) errors.push({ file: arrow[1], at: arrow[2], message: title, detail: [] });
    if (arrow) title = null;
    else if (/^(?:error(?:\[\w+\])?: |[A-Z]{1,4}\d{2,4} )/.test(line)) title = line;
    else if (/^warning/.test(line)) title = null;
  }
  if (!errors.length) return null;
  const total = numberIn(lines, /^Found (\d+) errors?\b|due to (\d+) previous errors?|^(\d+) issues?:/);
  return { errors, complete: total === null ? null : total === errors.length };
};

// ── The whole ───────────────────────────────────────────────────────────────────────────────────────────────

const readPart = (lines) => {
  const tests = [jest, vitest, nodeTest, pytest].map((read) => read(lines)).filter(Boolean);
  const found = tests.length ? tests : [types, lint, prettier, biome].map((read) => read(lines)).filter(Boolean);
  return found.length ? found : [located(lines)].filter(Boolean);
};

// The failures of a failed run: [{ file, at, message, show: the few lines that explain it, detail: all of them,
// code: TypeScript's, suite: the test file that did not load because of it, failedTest: a test ran and failed, alone:
// about the file's own form only }]. complete: every failure is read, null when the tool gives no count to check by,
// false when some of the output is not understood. behind: tasks Nx did not run because of a failed one.
export const readFailures = (log, { root, cwd = '.', dirOf = () => undefined }) => {
  const { parts, failed, skipped } = partsOf(plain(log).split('\n'), { cwd, dirOf });
  const failures = [];
  const states = [];
  const explained = new Set();
  for (const { base, lines, task } of parts) {
    const place = (path) => {
      const full = (isAbsolute(path) ? [path] : [join(root, base, path), join(root, path)]).find((item) => existsSync(item));
      const inside = full && relative(root, full).split('\\').join('/');
      return inside && !inside.startsWith('../') ? inside : null;
    };
    for (const { errors, complete } of readPart(lines)) {
      const placed = errors.map((error) => ({ show: [], ...error, file: place(error.file), named: error.file, ...(error.suite && { suite: place(error.suite) ?? error.suite }) }));
      failures.push(...placed);
      states.push(placed.length && placed.every((error) => error.file) ? complete : false);
      if (task) explained.add(task);
    }
  }
  const known = states.length > 0 && !states.includes(false) && failed.every((task) => explained.has(task));
  return { failures, complete: known && (states.includes(null) ? null : true), behind: skipped };
};

const LINES = 60;
const PLACES = 8;

// Failures as lines: one a failure with the few that explain it; the same cause in more than three places is told once.
export const failureText = (failures) => {
  const byPlace = new Map();
  for (const failure of failures) {
    const where = failure.at ? `${failure.file ?? failure.named}:${failure.at}` : (failure.file ?? failure.named);
    const key = `${where} ${failure.message}`;
    if (!byPlace.has(key)) byPlace.set(key, { ...failure, where, suites: new Set() });
    if (failure.suite && failure.suite !== failure.file) byPlace.get(key).suites.add(failure.suite);
  }
  const byCause = new Map();
  for (const item of byPlace.values()) {
    const key = item.failedTest ? item : item.message;
    if (!byCause.has(key)) byCause.set(key, []);
    byCause.get(key).push(item);
  }
  const rest = (list) => (list.length > PLACES ? `, … ${list.length - PLACES} more` : '');
  const lines = [...byCause.values()].flatMap((items) => {
    const why = ({ why: reason }) => (reason ? ` [yours: ${reason}]` : '');
    if (items.length > 3) return [`${items[0].message} (${items.length} places)${why(items[0])}`, `  ${items.slice(0, PLACES).map((item) => item.where).join(', ')}${rest(items)}`];
    return items.flatMap((item) => [
      `${item.where} ${item.message}${why(item)}`,
      ...item.show.map((line) => `  ${line}`),
      ...(item.suites.size ? [`  did not run because of it: ${[...item.suites].slice(0, PLACES).join(', ')}${rest([...item.suites])}`] : []),
    ]);
  });
  return lines.length > LINES ? [...lines.slice(0, LINES), `… ${lines.length - LINES} more lines; all of them are in the log`] : lines;
};

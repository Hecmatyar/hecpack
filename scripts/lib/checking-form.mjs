// The read-only form of a check: a lint script that also fixes (eslint --fix, prettier --write, biome --apply)
// would rewrite the files a validation only judges.

const SEPARATOR = /(\s*(?:&&|\|\||[;|&\n])\s*)/;
const SCRIPT = /^(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+([\w:.-]+)$/;
const SCRIPT_CALL = /\b(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+([\w:.-]+)/g;
const DEPTH = 4;

const runs = (text, tool) => new RegExp(`(?:^|[\\s/])${tool}(?=\\s|$)`).test(text);
const has = (text, flags) => new RegExp(`\\s(?:${flags})(?=[\\s=]|$)`).test(text);
const drop = (text, flags) => text.replace(new RegExp(`\\s(?:${flags})(?:=\\S+)?(?=\\s|$)`, 'g'), '');
const after = (text, command, flag) => text.replace(new RegExp(`((?:^|[\\s/])${command})(?=\\s|$)`), `$1 ${flag}`);

// One command: the text as it is when it writes nothing, its checking form, or null when it has none.
const formOf = (text) => {
  if (runs(text, 'prettier')) {
    if (!has(text, '--write|-w')) return text;
    const plain = drop(text, '--write|-w');
    return has(plain, '--check|-c|--list-different|-l') ? plain : after(plain, 'prettier', '--check');
  }
  if (runs(text, 'biome')) return drop(text, '--write|--fix|--apply|--apply-unsafe|--unsafe');
  for (const tool of ['black', 'isort', 'ruff\\s+format', 'cargo\\s+fmt']) {
    if (runs(text, tool)) return has(text, '--check|--check-only|--diff') ? text : after(text, tool, '--check');
  }
  if (runs(text, 'go\\s+fmt') || (runs(text, '(?:gofmt|goimports)') && has(text, '-w'))) return null;
  if (has(text, '--fix') && !has(text, '--fix=false')) return drop(text, '--fix|--allow-dirty|--allow-staged').replace(/\s--fix-type(?:=|\s+)\S+/g, '');
  return has(text, '--write') ? null : text;
};

// `scripts`: the package's scripts, followed by name. → the command as given when it edits no file, the command to
// run instead, or null when it edits files and has no checking form.
export const checkingForm = (command, scripts = {}, depth = 0) => {
  if (depth > DEPTH) return command;
  const bodyForm = (name) => (typeof scripts[name] === 'string' ? checkingForm(scripts[name], scripts, depth + 1) : undefined);
  const parts = command.split(SEPARATOR).map((part, at) => {
    if (at % 2) return part;
    const name = SCRIPT.exec(part.trim())?.[1];
    const inner = name && bodyForm(name);
    if (inner !== undefined && inner !== '') {
      if (inner === null || inner === scripts[name]) return inner && part;
      return SEPARATOR.test(inner) ? `(${inner})` : inner;
    }
    // A script called with arguments of its own: its body has to be read-only as it is.
    const called = [...part.matchAll(SCRIPT_CALL)].map((match) => match[1]);
    if (called.some((script) => typeof scripts[script] === 'string' && bodyForm(script) !== scripts[script])) return null;
    return formOf(part);
  });
  return parts.includes(null) ? null : parts.join('');
};

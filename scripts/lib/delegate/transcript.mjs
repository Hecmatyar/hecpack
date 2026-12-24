// The last turn of a pane's transcript: its context, the text of its last assistant message (the report), the
// uuid of that message (another reply has another), and its Code Mode calls since the turn's prompt. Records of
// subagents are skipped, and so are synthetic ones, which Code Mode writes for each call a script makes. The end
// of the file is read first, the whole file only when the end holds no full turn.

import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';

const TAIL = 512 * 1024;
// The tool a Code Mode turn runs its scripts with.
const CODE_MODE_TOOL = 'REPL';
const NONE = { context: null, text: null, reply: null, codeMode: 0 };

export const lastTurn = (file) => {
  if (!file || !existsSync(file)) return NONE;
  const { size } = statSync(file);
  const buffer = Buffer.alloc(Math.min(size, TAIL));
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buffer, 0, buffer.length, size - buffer.length);
  } finally {
    closeSync(fd);
  }
  const turn = parseTurn(buffer.toString('utf8'), size <= TAIL);
  return size > TAIL && (turn.text === null || turn.codeMode === null) ? parseTurn(readFileSync(file, 'utf8')) : turn;
};

/** `whole` false: the lines are a tail, so a missing prompt leaves the Code Mode count unknown (null). */
export const parseTurn = (content, whole = true) => {
  const records = content.split('\n').reverse().map(mainRecord).filter(Boolean);
  const usage = records.find((record) => isOwn(record) && record.message.usage)?.message.usage;
  const prompt = records.findIndex(({ type, origin }) => type === 'user' && origin);
  return {
    context: usage ? (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) : null,
    ...lastText(records),
    codeMode: prompt === -1 && !whole ? null : codeModeCalls(prompt === -1 ? records : records.slice(0, prompt)),
  };
};

// One API message may be several records (one per content block) with the same message id; newest first here.
const lastText = (records) => {
  let id;
  let reply = null;
  const parts = [];
  for (const { type, uuid, message } of records) {
    if (type !== 'assistant') continue;
    const texts = blocks(message).filter((block) => block.type === 'text').map((block) => block.text);
    if (id === undefined) {
      if (!texts.length) continue;
      id = message.id ?? null;
      reply = uuid ?? null;
      parts.unshift(...texts);
    } else if (id !== null && message.id === id) parts.unshift(...texts);
    else break;
  }
  return { text: parts.length ? parts.join('\n\n') : null, reply };
};

const codeModeCalls = (records) =>
  records.filter(isOwn).flatMap(({ message }) => blocks(message)).filter(({ type, name }) => type === 'tool_use' && name === CODE_MODE_TOOL).length;

const isOwn = ({ type, message }) => type === 'assistant' && message.model !== '<synthetic>';
const blocks = (message) => (Array.isArray(message.content) ? message.content : []);

const mainRecord = (line) => {
  if (!line.includes('"assistant"') && !line.includes('"user"')) return null;
  try {
    const record = JSON.parse(line);
    return (record.type === 'assistant' || record.type === 'user') && !record.isSidechain && record.message ? record : null;
  } catch {
    // The tail's cut first line, or a line still being written.
    return null;
  }
};

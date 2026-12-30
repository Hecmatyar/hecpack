// The last turn of a pane's transcript: its context, the text of its last assistant message (the report), whether a
// refused question or Escape ended the turn after that text (`interrupted`; `resumed` when a newer prompt follows), its
// `reply`, the uuid of what ended it, the message or the interrupt (another turn has another), and its Code Mode calls
// since the turn's prompt. Records of subagents are skipped, and so are synthetic ones, which Code Mode writes for each
// call a script makes. The end of the file is read first, the whole file only when the end holds no full turn.

import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';

const TAIL = 512 * 1024;
// The tool a Code Mode turn runs its scripts with.
const CODE_MODE_TOOL = 'REPL';
const NONE = { context: null, text: null, reply: null, interrupted: false, resumed: false, codeMode: 0 };
// The user record with no origin that Claude Code writes last when a refused question or Escape ends a turn.
const INTERRUPT = /^\[Request interrupted by user( for tool use)?\]$/;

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
  const end = records.findIndex((record) => isInterrupt(record) || hasText(record));
  const interrupted = end !== -1 && isInterrupt(records[end]);
  return {
    context: usage ? (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) : null,
    ...lastText(records),
    ...(interrupted && { reply: records[end].uuid ?? null }),
    interrupted,
    resumed: interrupted && prompt !== -1 && prompt < end,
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

const isInterrupt = ({ type, origin, message }) => type === 'user' && !origin && blocks(message).some(({ text }) => INTERRUPT.test(text ?? ''));
const hasText = ({ type, message }) => type === 'assistant' && blocks(message).some((block) => block.type === 'text');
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

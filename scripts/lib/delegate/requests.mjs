// The calls a pane asked the user about: hooks/pane-state.mjs notes each one whole, a JSON line { tool, input } in
// tmp/delegate/<session>.ask, since a permission dialog may cut a long command or leave it out. `delegate.mjs` prints the
// one on screen and drops the file once the question is answered.

import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Claude Code's dialog for a shell command: its title, the dashed lines the command stands between, and what stands
// there for a command it does not show.
const BASH_TITLE = /^[\s│]*Bash command[\s│]*$/m;
const BOX_LINE = /^\s*╌{10,}\s*$/;
const WITHHELD = /value cannot be shown in full/;

const fileOf = ({ root, session }) => join(root, 'tmp/delegate', `${session}.ask`);

export const noteRequest = (pane, { tool, input }) => {
  const file = fileOf(pane);
  mkdirSync(dirname(file), { recursive: true });
  // Appended: calls a script makes side by side ask one after another, each noted before the first is answered.
  appendFileSync(file, `${JSON.stringify({ tool, input })}\n`);
};

export const dropRequests = (pane) => rmSync(fileOf(pane), { force: true });

export const readRequests = (pane) => {
  try {
    return readFileSync(fileOf(pane), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));
  } catch {
    // None noted, or a line still being written: the screen is shown all the same.
    return [];
  }
};

// Without spaces and the dialog's side line: the screen wraps a long command.
const squeeze = (text) => text.replace(/[\s│]/g, '');

// What the dialog shows between its last two dashed lines, from the top of the screen when the first is off it.
const drawnCommand = (screen) => {
  const lines = screen.split('\n');
  const last = (rows) => rows.findLastIndex((line) => BOX_LINE.test(line));
  const box = lines.slice(0, Math.max(last(lines), 0));
  return squeeze(box.slice(last(box) + 1).join(''));
};

/**
 * The noted calls the question on screen can be about. One answered in the pane itself stays noted, so a command the
 * dialog shows picks the call that ends with it (a long one is cut at the top). With the command withheld it is any
 * noted Bash call; in another tool's dialog, any call that is not Bash.
 */
export const requestsOn = (screen, requests) => {
  const drawn = drawnCommand(screen);
  const match = drawn && requests.findLast(({ input }) => squeeze(input?.command ?? '').endsWith(drawn));
  if (match) return [match];
  const bash = BASH_TITLE.test(screen);
  return requests.filter(({ tool }) => (tool === 'Bash' ? bash && WITHHELD.test(screen) : !bash));
};

export const requestLine = ({ tool, input }) => `request=${tool}: ${input?.command ?? input?.code ?? JSON.stringify(input)}`;

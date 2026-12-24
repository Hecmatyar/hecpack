// Code in languages the import graph does not read: which files are code and which are tests, and the public
// declarations of Python and Go files, read by line with their first docstring or comment. Other languages are
// known by file name only.

import { basename } from 'node:path';

export const OTHER_CODE = /\.(?:py|rb|go|rs|java|kt|kts|swift|php|cs|dart|ex|exs|scala)$/;
export const OTHER_TEST = /(?:_test\.(?:go|py|dart|exs)|(?:^|\/)(?:test_[^/]*|conftest)\.py|_spec\.rb|Tests?\.(?:java|kt|cs|php|swift|scala)|\.feature)$|(?:^|\/)(?:spec|\.maestro|maestro|cypress)\//;
export const DECLARED = /\.(?:py|go)$/;

// The text inside a Python docstring that starts at an index, after blank and comment lines; '' without one.
const docstringAt = (text, at) => /^(?:[ \t]*(?:#[^\n]*)?\n)*[ \t]*[rRuU]?("""|''')([\s\S]*?)\1/.exec(text.slice(at))?.[2] ?? '';

// Where the body of a def or class starts: after the colon that closes its head.
const bodyAt = (text, start) => {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if ('([{'.includes(text[i])) depth += 1;
    else if (')]}'.includes(text[i])) depth -= 1;
    else if (text[i] === ':' && depth === 0) return i + 1;
  }
  return text.length;
};

const python = (text) => ({
  header: docstringAt(text, 0),
  items: [...text.matchAll(/^(?:async[ \t]+def|def|class)[ \t]+([^\W_]\w*)/gm)].map((match) => ({ name: match[1], at: match.index, comment: docstringAt(text, bodyAt(text, match.index)) })),
});

// The // lines right above an index, directives left out.
const goComment = (text, at) => (/(?:^\/\/[^\n]*\n)+$/m.exec(text.slice(0, at))?.[0] ?? '').replace(/^\/\/(?:go:|\s*\+build)[^\n]*\n/gm, '');

const go = (text) => {
  const head = /^package\s/m.exec(text);
  return {
    header: head ? goComment(text, head.index) : '',
    items: [...text.matchAll(/^(?:func[ \t]+(?:\([^)]*?\*?([A-Za-z]\w*)(?:\[[^\]]*\])?\)[ \t]*)?|type[ \t]+)([A-Z]\w*)/gm)]
      .filter((match) => !match[1] || /^[A-Z]/.test(match[1]))
      .map((match) => ({ name: match[1] ? `${match[1]}.${match[2]}` : match[2], at: match.index, comment: goComment(text, match.index) })),
  };
};

// → { header, items: [{ name, line, comment }] }: what a Python or Go file declares for others.
export const declarationsOf = (path, text) => {
  const { header, items } = (path.endsWith('.py') ? python : go)(text.replaceAll('\r\n', '\n'));
  return { header, items: items.map(({ at, ...item }) => ({ ...item, line: text.slice(0, at).split('\n').length })) };
};

// The file a test is named after: test_cart.py, cart_test.go → cart.
export const testedName = (path) => basename(path).replace(/\.\w+$/, '').replace(/^test_|_(?:test|spec)$|Tests?$/g, '');

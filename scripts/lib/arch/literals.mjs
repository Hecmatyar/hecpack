// The colours and spacings a component file writes out by hand, for the token-literals rule: a string that is a
// colour, a colour or a px spacing inside styles, class names (bg-[#fff], p-[13px]) and css templates. What sits
// inside an <svg> is a drawing and is left out.

import { EMBEDDED_FILE } from '../code/source.mjs';
import { ts } from '../code/typescript.mjs';

const COLOUR_SOURCE = '#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\\w-])|(?:rgb|hsl)a?\\(\\s*[\\d.][^)]*\\)?';
const COLOUR = new RegExp(COLOUR_SOURCE, 'gi');
const ONLY_COLOUR = new RegExp(`^(?:${COLOUR_SOURCE})$`, 'i');
const CLASS_COLOUR = new RegExp(`\\[(?:[\\w-]+:)?(${COLOUR_SOURCE})`, 'gi');
// Zero and a hairline of 1 are no steps of a scale.
const PX = /(?<![\w.])-?(?:[2-9]|[1-9]\d+)(?:\.\d+)?px\b/g;
const CLASS_SPACING = /(?<![\w-])-?(?:[pm][trblxyse]?|gap(?:-[xy])?|space-[xy])-\[(-?(?:[2-9]|[1-9]\d+)(?:\.\d+)?px)\]/g;
const CSS_SPACING = /(?<![\w-])(?:margin|padding|gap|row-gap|column-gap)(?:-[\w-]+)?\s*:([^;{}]*)/g;
const SPACING_KEY = /^(?:(?:margin|padding)(?:[A-Z]\w*)?|gap|rowGap|columnGap)$/;
const COLOUR_KEY = /colou?r|background|border|shadow|fill|stroke|outline/i;
const STYLE_ATTRIBUTE = /^(?:sx|css)$|style$/i;
const CSS_TAG = /^(?:styled|css|keyframes|createGlobalStyle|injectGlobal)\b/;
// #add and #cafe here are anchors and ids.
const ADDRESS_ATTRIBUTE = /^(?:href|to|id|htmlFor|xlinkHref|key)$/;

// → [{ line, kind: 'colour' | 'spacing', text }]
export const literalsOf = (file) => {
  if (!/\.[jt]sx$/.test(file.fileName) || EMBEDDED_FILE.test(file.fileName)) return [];
  const found = [];
  const add = (kind, pos, text) => found.push({ line: file.getLineAndCharacterOfPosition(pos).line + 1, kind, text });
  const each = (node, pattern, kind) => {
    const start = node.getStart(file);
    for (const match of file.text.slice(start, node.end).matchAll(pattern)) add(kind, start + match.index, match[1] ?? match[0]);
  };

  // styles: inside a style value; numbers: a bare number there is pixels.
  const visit = (node, styles, numbers) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = (ts.isJsxElement(node) ? node.openingElement : node).tagName.getText(file);
      if (/^svg(?:\.|$)/i.test(tag)) return;
    }
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(file);
      if (ADDRESS_ATTRIBUTE.test(name) || !node.initializer) return;
      const style = STYLE_ATTRIBUTE.test(name);
      if (SPACING_KEY.test(name) && ts.isStringLiteral(node.initializer)) each(node.initializer, PX, 'spacing');
      visit(node.initializer, styles || style, numbers || (style && !/^(?:sx|css)$/.test(name)));
      return;
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'StyleSheet.create') {
      node.arguments.forEach((argument) => visit(argument, true, true));
      return;
    }
    if (ts.isTaggedTemplateExpression(node) && CSS_TAG.test(node.tag.getText(file))) {
      cssPieces(node.template).forEach((piece) => cssLiterals(piece.getStart(file), piece.end));
      ts.forEachChild(node.template, (child) => visitExpressions(child, styles, numbers));
      return;
    }
    if (ts.isPropertyAssignment(node)) {
      const name = node.name.text ?? '';
      if (styles && SPACING_KEY.test(name)) spacing(node.initializer, numbers);
      if (styles && COLOUR_KEY.test(name) && ts.isStringLiteralLike(node.initializer)) {
        each(node.initializer, COLOUR, 'colour');
        return;
      }
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      if (ts.isStringLiteralLike(node) && ONLY_COLOUR.test(node.text)) return add('colour', node.getStart(file), node.text);
      each(node, CLASS_COLOUR, 'colour');
      each(node, CLASS_SPACING, 'spacing');
      return;
    }
    ts.forEachChild(node, (child) => visit(child, styles, numbers));
  };
  const visitExpressions = (span, styles, numbers) => {
    if (ts.isTemplateSpan(span)) visit(span.expression, styles, numbers);
  };
  const cssLiterals = (start, end) => cssLiteralsOf(file.text.slice(start, end)).forEach(({ kind, at, text }) => add(kind, start + at, text));
  const spacing = (value, numbers) => {
    if (ts.isConditionalExpression(value)) {
      spacing(value.whenTrue, numbers);
      spacing(value.whenFalse, numbers);
    } else if (ts.isStringLiteralLike(value)) {
      each(value, PX, 'spacing');
    } else if (numbers) {
      const number = ts.isPrefixUnaryExpression(value) ? value.operand : value;
      if (ts.isNumericLiteral(number) && Number(number.text) > 1) add('spacing', value.getStart(file), value.getText(file));
    }
  };
  visit(file, false, false);
  return found;
};

const cssPieces = (template) => (ts.isTemplateExpression(template) ? [template.head, ...template.templateSpans.map((span) => span.literal)] : [template]);

// Of a piece of CSS → [{ kind, at, text }]. A selector (#add) is no value: a colour follows a colon.
export const cssLiteralsOf = (css) => [
  ...[...css.matchAll(/:[^;{}]*/g)].flatMap((value) =>
    [...value[0].matchAll(COLOUR)].map((match) => ({ kind: 'colour', at: value.index + match.index, text: match[0] })),
  ),
  ...[...css.matchAll(CSS_SPACING)].flatMap((value) => {
    const start = value.index + value[0].length - value[1].length;
    return [...value[1].matchAll(PX)].map((match) => ({ kind: 'spacing', at: start + match.index, text: match[0] }));
  }),
];

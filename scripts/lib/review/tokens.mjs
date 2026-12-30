// Sizes in tokens, estimated from characters: code and tables with paths and line numbers measured about 2.2
// characters a token, not the usual 4. The one measure a bundle, a report and a pane's room are counted in.

export const CHARS_PER_TOKEN = 2.2;

export const tokensOf = (text) => Math.ceil(text.length / CHARS_PER_TOKEN);

// 940, 12k
export const tokensText = (count) => (count < 1000 ? String(count) : `${Math.round(count / 1000)}k`);

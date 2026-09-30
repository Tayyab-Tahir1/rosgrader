export type TokenKind = "plain" | "keyword" | "string" | "comment" | "number" | "fn";
export interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else",
  "except", "False", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "None",
  "nonlocal", "not", "or", "pass", "raise", "return", "True", "try", "while", "with", "yield",
]);

const PATTERN = /(#.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)/g;

function tokenizeLine(line: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  let prevWord = "";
  for (const m of line.matchAll(PATTERN)) {
    const index = m.index ?? 0;
    if (index > last) tokens.push({ kind: "plain", text: line.slice(last, index) });
    const [text, comment, str, num, word] = m;
    let kind: TokenKind = "plain";
    if (comment) kind = "comment";
    else if (str) kind = "string";
    else if (num) kind = "number";
    else if (word && KEYWORDS.has(word)) kind = "keyword";
    else if (word && (prevWord === "def" || prevWord === "class")) kind = "fn";
    if (word) prevWord = word;
    tokens.push({ kind, text });
    last = index + text.length;
  }
  if (last < line.length) tokens.push({ kind: "plain", text: line.slice(last) });
  return tokens;
}

/** Minimal line-oriented Python highlighter for the review code viewer (no multi-line strings). */
export function highlightPython(source: string): Token[][] {
  return source.split("\n").map(tokenizeLine);
}

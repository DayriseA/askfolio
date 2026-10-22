// The code symbols of the pre-check (docs/05-agent-runtime.md §5.2): the character set the
// `symbol_dense` flag measures, defined once for the whole package.

/** `{ } [ ] ( ) ; = < > | & ! * / \ $ # @ ^ ~` */
export const SYMBOLS: ReadonlySet<string> = new Set([
  "{",
  "}",
  "[",
  "]",
  "(",
  ")",
  ";",
  "=",
  "<",
  ">",
  "|",
  "&",
  "!",
  "*",
  "/",
  "\\",
  "$",
  "#",
  "@",
  "^",
  "~",
]);

/** Characters of `text` that belong to `SYMBOLS`. */
export function countSymbols(text: string): number {
  let count = 0;
  for (const char of text) if (SYMBOLS.has(char)) count += 1;
  return count;
}

// The text of a JSON file of a workspace, read as a value: the prepared `card.json` of a card
// (`cards/prepared-dir.ts`) and the files of an evaluation's grading directory (`eval/grading.ts`).

/**
 * The text of a JSON file the agent wrote (`card.json`, the `verdicts.json` of an evaluation) as a
 * value, a UTF-8 byte order mark ignored; an error naming the position when it is not JSON. The
 * message never quotes the text, which may hold a secret.
 */
export function parseJsonText(text: string, name: string): { value: unknown } | { error: string } {
  try {
    return { value: JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text) };
  } catch (error) {
    const message = (error as Error).message;
    const lineColumn = /\(line (\d+) column (\d+)\)/.exec(message);
    const position = /at position (\d+)/.exec(message);
    const where =
      lineColumn !== null
        ? ` (line ${lineColumn[1]}, column ${lineColumn[2]})`
        : position !== null
          ? ` (at character ${position[1]})`
          : /end of JSON input/.test(message)
            ? " (it ends too early)"
            : "";
    return { error: `${name} is not valid JSON${where}` };
  }
}

// Stage 14 of the file filter pipeline (docs/04-snapshot-and-manifest.md §4.2): `.ipynb` files
// are rewritten with every cell's `outputs` emptied, `execution_count` set to null and the
// notebook's `metadata.widgets` removed; a notebook that does not parse is dropped (`notebook`).
// The rewrite is serialised as Jupyter does: JSON indented by one space, with a final newline.
//
// Decision (docs/04 §4.2, S66): the content rules of stage 12 (header markers, long lines) judge a
// notebook on its rewritten form, because the outputs it removes (base64 images, rich output) are
// single long lines that would otherwise drop nearly every notebook before it is rewritten.

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The rewritten notebook, or `null` when `text` is not a notebook (JSON with a `cells` array). */
export function rewriteNotebook(text: string): string | null {
  let notebook: unknown;
  try {
    notebook = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(notebook) || !Array.isArray(notebook.cells)) return null;
  for (const cell of notebook.cells) {
    if (!isObject(cell)) return null;
    if (cell.cell_type === "code" || "outputs" in cell) cell.outputs = [];
    if (cell.cell_type === "code" || "execution_count" in cell) cell.execution_count = null;
  }
  if (isObject(notebook.metadata)) delete notebook.metadata.widgets;
  return `${JSON.stringify(notebook, null, 1)}\n`;
}

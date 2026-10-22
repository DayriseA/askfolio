// The card diff of `askfolio build` (docs/07-maintainer-cli.md §2.5, docs/04 §6.5): a unified
// diff of every changed `CARD.md` against the previous snapshot, a new card in full, so the owner
// reviews every card before `push`.
//
// Decision (S69): lines are compared with a longest-common-subsequence table; each run of changed
// lines is one hunk without context lines, headed `@@ <heading> @@` with the nearest heading of
// the card (`#`, `##` or `###` line) before the run, as in the example of docs/07 §2.5. A new card
// is printed under `--- <path> (none)` with every line added. Cards are small (a few hundred
// lines); above `MAX_DIFF_CELLS` table cells the whole card is shown as replaced.

/** Largest LCS table computed; beyond it the previous card is shown removed and the new added. */
export const MAX_DIFF_CELLS = 4_000_000;

function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

type Op = { readonly kind: "same" | "del" | "add"; readonly line: string; readonly next: number };

function isHeading(line: string): boolean {
  return line.startsWith("# ") || line.startsWith("## ") || line.startsWith("### ");
}

/** The edit script turning `a` into `b`; `next` is the index in `b` where the op applies. */
function editScript(a: readonly string[], b: readonly string[]): Op[] {
  const n = a.length;
  const m = b.length;
  if (n * m > MAX_DIFF_CELLS) {
    return [
      ...a.map((line) => ({ kind: "del" as const, line, next: 0 })),
      ...b.map((line, index) => ({ kind: "add" as const, line, next: index })),
    ];
  }
  // lcs[i * (m + 1) + j]: length of the LCS of a[i..] and b[j..].
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? (lcs[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lcs[(i + 1) * width + j] ?? 0, lcs[i * width + j + 1] ?? 0);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push({ kind: "same", line: a[i] ?? "", next: j });
      i += 1;
      j += 1;
    } else if (
      i < n &&
      (j >= m || (lcs[(i + 1) * width + j] ?? 0) >= (lcs[i * width + j + 1] ?? 0))
    ) {
      // Removals first, as in a unified diff.
      ops.push({ kind: "del", line: a[i] ?? "", next: j });
      i += 1;
    } else {
      ops.push({ kind: "add", line: b[j] ?? "", next: j });
      j += 1;
    }
  }
  return ops;
}

/**
 * The diff lines of one card: `[]` when `next` equals `previous`; the whole card when `previous`
 * is `null` (a new card). `path` is the card's path in the snapshot.
 */
export function cardDiff(path: string, previous: string | null, next: string): string[] {
  if (previous === next) return [];
  const added = linesOf(next);
  if (previous === null) {
    return [`--- ${path} (none)`, `+++ ${path} (new)`, ...added.map((line) => `+${line}`)];
  }
  const lines = [`--- ${path} (previous)`, `+++ ${path} (new)`];
  const ops = editScript(linesOf(previous), added);
  let index = 0;
  while (index < ops.length) {
    const op = ops[index];
    if (op === undefined || op.kind === "same") {
      index += 1;
      continue;
    }
    let heading = "(start)";
    for (let k = op.next - 1; k >= 0; k -= 1) {
      const line = added[k] ?? "";
      if (isHeading(line)) {
        heading = line;
        break;
      }
    }
    lines.push(`@@ ${heading} @@`);
    while (index < ops.length && ops[index]?.kind !== "same") {
      const change = ops[index];
      if (change !== undefined) lines.push(`${change.kind === "del" ? "-" : "+"}${change.line}`);
      index += 1;
    }
  }
  return lines;
}

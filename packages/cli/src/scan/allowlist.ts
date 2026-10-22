// The `scan.allow` list (docs/04 §1.2, §5.4): an entry accepts a false positive. It matches a
// finding on `target`, the exact POSIX `path`, `rule`, and `fingerprint`, or `*` for every match
// of that rule in that path. Entries apply identically to built-in and external findings, and to
// `injection-phrase` warnings. A generated card is scanned under its project id with path
// `CARD.md`; `index.md` findings cannot be allowlisted (S51 default: fix the card or the title that
// produced the line). Entries that match nothing are reported as warnings.
import type { AllowEntry } from "@askfolio/shared";
import type { RawFinding } from "./external.js";

/** What is scanned: a project's filtered set, `PROFILE.md`, a generated card or `index.md`. */
export type ScanKind = "project" | "profile" | "card" | "index";

/** The path a generated card is scanned and allowlisted under (S51). */
export const CARD_PATH = "CARD.md";

/** `true` when `entry` accepts `finding` of `target`. */
export function allowEntryMatches(entry: AllowEntry, target: string, finding: RawFinding): boolean {
  return (
    entry.target === target &&
    entry.path === finding.path &&
    entry.rule === finding.rule &&
    (entry.fingerprint === "*" || entry.fingerprint === finding.fingerprint)
  );
}

/** A finding an entry accepted; `entry` is its 1-based position in `scan.allow`. */
export type AllowedFinding = RawFinding & { readonly entry: number };

export type AllowlistResult = {
  readonly kept: readonly RawFinding[];
  readonly allowed: readonly AllowedFinding[];
  /** 0-based positions of the entries that accepted something. */
  readonly used: ReadonlySet<number>;
};

/** Splits `findings` into the ones no entry accepts and the accepted ones. */
export function applyAllowlist(
  findings: readonly RawFinding[],
  entries: readonly AllowEntry[],
  target: string,
  kind: ScanKind,
): AllowlistResult {
  const kept: RawFinding[] = [];
  const allowed: AllowedFinding[] = [];
  const used = new Set<number>();
  for (const finding of findings) {
    const index =
      kind === "index"
        ? -1
        : entries.findIndex((entry) => allowEntryMatches(entry, target, finding));
    if (index === -1) {
      kept.push(finding);
    } else {
      used.add(index);
      allowed.push({ ...finding, entry: index + 1 });
    }
  }
  return { kept, allowed, used };
}

/**
 * The 0-based positions of the entries a scan of `target` was responsible for that accepted
 * nothing. A project scan leaves the entries with path `CARD.md` to the card scan; a card scan
 * answers for those entries only; an `index.md` scan for none.
 */
export function unusedAllowEntries(
  entries: readonly AllowEntry[],
  target: string,
  kind: ScanKind,
  used: ReadonlySet<number>,
): number[] {
  const unused: number[] = [];
  entries.forEach((entry, index) => {
    if (kind === "index" || entry.target !== target || used.has(index)) return;
    if (kind === "project" && entry.path === CARD_PATH) return;
    if (kind === "card" && entry.path !== CARD_PATH) return;
    unused.push(index);
  });
  return unused;
}

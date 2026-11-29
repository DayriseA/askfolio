// Applies the built-in rules of rules.ts to a text, line by line (docs/04 §5.3). Lines are
// 1-based and split on LF, a trailing CR removed (the filtered set holds LF only; PROFILE.md is the
// owner's file). Only fingerprints and previews leave this module, never the matched text.
import {
  BUILTIN_PREFIX,
  BUILTIN_RULES,
  fingerprintOf,
  previewOf,
  type RuleContext,
} from "./rules.js";

/** One rule match in a text. */
export type RuleMatch = {
  /** 1-based line number. */
  readonly line: number;
  /** `builtin:<id>`. */
  readonly rule: string;
  readonly fingerprint: string;
  readonly preview: string;
};

export type TextScan = {
  /** Secret and personal-data matches: each fails a scan unless allowlisted. */
  readonly findings: readonly RuleMatch[];
  /** `injection-phrase` matches: reported, never failing. */
  readonly warnings: readonly RuleMatch[];
};

export type TextScanOptions = {
  /**
   * The POSIX path the text is (or will be) stored at: `postal-address` applies to Markdown and
   * text files, `injection-phrase` to prose files. A generated card is `CARD.md`.
   */
  readonly path: string;
  /** `owner.emails` of `askfolio.yaml`. */
  readonly ownerEmails: readonly string[];
  /**
   * The path whose rules apply, when they are not those of `path`: the owner notes take the rules
   * of `PROFILE.md` whatever their name (D24: scanned like the profile).
   */
  readonly rulesOf?: string;
};

/** The context of the `accept` checks. */
export function ruleContext(ownerEmails: readonly string[]): RuleContext {
  return { ownerEmails: new Set(ownerEmails.map((email) => email.toLowerCase())) };
}

/** The lines of a text: split on LF, a trailing CR removed. */
export function textLines(text: string): string[] {
  return text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

/**
 * Scans `text` with every built-in rule that applies to `options.path`. Matches are ordered by
 * line, then rule (table order), then position; a repeated text of one rule on one line is
 * reported once. Used for files by `scanTarget` and for card JSON by the card validation.
 */
export function scanText(text: string, options: TextScanOptions): TextScan {
  const context = ruleContext(options.ownerEmails);
  const rules = BUILTIN_RULES.filter((rule) => rule.appliesTo(options.rulesOf ?? options.path));
  const findings: RuleMatch[] = [];
  const warnings: RuleMatch[] = [];
  textLines(text).forEach((content, index) => {
    for (const rule of rules) {
      const seen = new Set<string>();
      for (const pattern of rule.patterns) {
        for (const match of content.matchAll(pattern)) {
          const matched = match[0];
          if (matched === "" || (rule.accept !== undefined && !rule.accept(matched, context))) {
            continue;
          }
          const fingerprint = fingerprintOf(matched);
          if (seen.has(fingerprint)) continue;
          seen.add(fingerprint);
          const result: RuleMatch = {
            line: index + 1,
            rule: `${BUILTIN_PREFIX}${rule.id}`,
            fingerprint,
            preview: previewOf(matched),
          };
          (rule.category === "warning" ? warnings : findings).push(result);
        }
      }
    }
  });
  return { findings, warnings };
}

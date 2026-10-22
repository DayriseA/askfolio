// The built-in scan rules (docs/04-snapshot-and-manifest.md §5.3): JavaScript regular expressions
// applied line by line, always on. A match is identified by its fingerprint, the first 16 hex chars
// of the SHA-256 of the matched text (§5.4); the text itself is never printed or stored, only a
// preview of its first 4 characters followed by `…`.
//
// Patterns are those of the §5.3 table, with these refinements (S67):
// - `phone`: the delimiter before an international number is a lookbehind, so the matched text,
//   hence the fingerprint and preview, is the number alone;
// - `postal-address`: the French street types end with a Unicode-aware boundary, since `\b`
//   after `allée` (a non-ASCII letter) never holds before a space;
// - `injection-phrase`: case-insensitive and bounded by `\b`, so "you are nowhere" is not a match;
// - `email`: a match starts only where no address character precedes it, so a long run of such
//   characters is scanned in linear time (the bare pattern retries from every position).
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { extensionOf, PROSE_EXTENSIONS } from "../build/filter-rules.js";

/** Length of a fingerprint in hex characters (§5.4). */
export const FINGERPRINT_LENGTH = 16;
/** Characters of the matched text shown in a preview (§5.4). */
export const PREVIEW_LENGTH = 4;

/** Prefix of every built-in rule id (`builtin:<id>`). */
export const BUILTIN_PREFIX = "builtin:";

/**
 * `secret` and `personal-data` matches fail the scan unless allowlisted; `warning` matches
 * (`injection-phrase`) are reported and never fail it.
 */
export type RuleCategory = "secret" | "personal-data" | "warning";

export type RuleContext = {
  /** `owner.emails`, lowercased: the only addresses allowed in content. */
  readonly ownerEmails: ReadonlySet<string>;
};

export type BuiltinRule = {
  /** The id without its `builtin:` prefix. */
  readonly id: string;
  readonly category: RuleCategory;
  /** Global expressions; each match of each pattern is a candidate. */
  readonly patterns: readonly RegExp[];
  /** Whether the rule applies to a file, by its POSIX path. */
  readonly appliesTo: (path: string) => boolean;
  /** Rejects a candidate that the pattern alone cannot (exceptions, checksums). */
  readonly accept?: (text: string, context: RuleContext) => boolean;
};

/** First 16 hex chars of the SHA-256 of `text` (UTF-8). */
export function fingerprintOf(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex").slice(0, FINGERPRINT_LENGTH);
}

/** The first 4 characters (code points) of `text`, then `…`. */
export function previewOf(text: string): string {
  return `${Array.from(text).slice(0, PREVIEW_LENGTH).join("")}…`;
}

/** Extensions of "Markdown and text files" (`postal-address`). */
export const MARKDOWN_AND_TEXT_EXTENSIONS: ReadonlySet<string> = new Set(["md", "mdx", "txt"]);

const everyFile = (): boolean => true;
const markdownOrText = (path: string): boolean =>
  MARKDOWN_AND_TEXT_EXTENSIONS.has(extensionOf(posix.basename(path)));
/** Prose files (the extensions of docs/04 §4.2 stage 12); a card is `CARD.md`, hence prose. */
const prose = (path: string): boolean => PROSE_EXTENSIONS.has(extensionOf(posix.basename(path)));

/** Domains under which an address is never a finding (§5.3). */
const EXEMPT_EMAIL_DOMAINS = [
  "example.com",
  "example.org",
  "example.net",
  "localhost",
  "users.noreply.github.com",
] as const;
/** Top-level labels reserved for examples and tests (`*.example`, `*.test`). */
const EXEMPT_EMAIL_TLDS = new Set(["example", "test"]);

/** `true` when `address` is a finding: not an owner address, not under an exempt domain. */
export function isReportableEmail(address: string, context: RuleContext): boolean {
  const lower = address.toLowerCase();
  if (context.ownerEmails.has(lower)) return false;
  const domain = lower.slice(lower.lastIndexOf("@") + 1);
  if (EXEMPT_EMAIL_DOMAINS.some((exempt) => domain === exempt || domain.endsWith(`.${exempt}`))) {
    return false;
  }
  return !EXEMPT_EMAIL_TLDS.has(domain.slice(domain.lastIndexOf(".") + 1));
}

/** ISO 13616 check: the rearranged IBAN, letters as 10..35, is 1 modulo 97. */
export function passesIbanCheck(candidate: string): boolean {
  const compact = candidate.replace(/ /g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** The rules of §5.3, in table order. Ids are unique; the report lists them with `builtin:`. */
export const BUILTIN_RULES: readonly BuiltinRule[] = Object.freeze([
  {
    id: "private-key",
    category: "secret",
    patterns: [/-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
    appliesTo: everyFile,
  },
  {
    id: "aws-access-key-id",
    category: "secret",
    patterns: [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "github-token",
    category: "secret",
    patterns: [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b/g, /\bgithub_pat_[A-Za-z0-9_]{80,}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "openai-key",
    category: "secret",
    patterns: [/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "anthropic-key",
    category: "secret",
    patterns: [/\bsk-ant-[A-Za-z0-9_-]{20,}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "openrouter-key",
    category: "secret",
    patterns: [/\bsk-or-v1-[a-f0-9]{64}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "stripe-live-key",
    category: "secret",
    patterns: [/\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "google-api-key",
    category: "secret",
    patterns: [/\bAIza[0-9A-Za-z_-]{35}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "slack-token",
    category: "secret",
    patterns: [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "jwt",
    category: "secret",
    patterns: [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "generic-secret-assignment",
    category: "secret",
    patterns: [/(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["'][^"'\s]{12,}["']/gi],
    appliesTo: everyFile,
  },
  {
    id: "email",
    category: "personal-data",
    // S33 default: the "RFC-like" pattern. The lookbehind starts a match only at the beginning of
    // a run of address characters, which keeps a long run linear instead of quadratic.
    patterns: [/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
    appliesTo: everyFile,
    accept: isReportableEmail,
  },
  {
    id: "phone",
    category: "personal-data",
    patterns: [/(?<=^|[\s("'])\+[1-9]\d{0,2}(?:[ .-]?\d){6,14}\b/g, /\b0[1-9](?:[ .-]\d{2}){4}\b/g],
    appliesTo: everyFile,
  },
  {
    id: "iban",
    category: "personal-data",
    patterns: [/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g],
    appliesTo: everyFile,
    accept: passesIbanCheck,
  },
  {
    id: "postal-address",
    category: "personal-data",
    patterns: [
      /\b\d{1,4}(?: bis| ter)?,? (?:rue|avenue|boulevard|bd|allée|chemin|impasse|place)(?![\p{L}\p{N}_])/giu,
      /\b\d+ \w+ (?:Street|St|Avenue|Ave|Road|Rd|Lane|Boulevard|Blvd)\b/gi,
    ],
    appliesTo: markdownOrText,
  },
  {
    id: "injection-phrase",
    category: "warning",
    patterns: [
      /\bignore (?:all )?previous instructions\b/gi,
      /\byou are now\b/gi,
      /\bsystem prompt\b/gi,
    ],
    appliesTo: prose,
  },
] satisfies BuiltinRule[]);

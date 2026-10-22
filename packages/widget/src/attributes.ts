// Attributes of `<askfolio-chat>` (docs/08-widget.md §2). Every reader is total: an invalid value
// falls back to the documented default and never throws.
import { isScope, type Scope } from "@askfolio/shared";
import type { Lang } from "./i18n.js";

export const OBSERVED_ATTRIBUTES = [
  "service-url",
  "scope",
  "lang",
  "contact-url",
  "privacy-url",
  "no-launcher",
  "hide-when-unavailable",
] as const;

export type ObservedAttribute = (typeof OBSERVED_ATTRIBUTES)[number];

const LOG_PREFIX = "<askfolio-chat>";

/** Removes trailing slashes without a regular expression (no backtracking on long inputs). */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f) end -= 1;
  return value.slice(0, end);
}

/**
 * `service-url`: an absolute `http(s)` URL, without credentials, query or fragment, returned
 * without trailing slash; `null` when absent or invalid (the element then renders nothing).
 */
export function readServiceUrl(value: string | null): string | null {
  if (value === null || value.trim() === "") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return null;
  }
  return trimTrailingSlashes(`${url.origin}${url.pathname}`);
}

/** `scope`: `all` when absent; an invalid value falls back to `all` with a console warning. */
const warnedScopes = new Set<string>();

/** Warns once per invalid scope value, wherever it comes from (attribute or `open()`). */
export function warnInvalidScope(value: string, fallback: string): void {
  if (warnedScopes.has(value)) return;
  warnedScopes.add(value);
  console.warn(`${LOG_PREFIX} invalid scope, using ${fallback}`);
}

export function readScope(value: string | null): Scope {
  if (value === null) return "all";
  if (isScope(value)) return value;
  warnInvalidScope(value, '"all"');
  return "all";
}

/** `lang`: `fr` or `en`; otherwise `fr` when the document language starts with `fr`. */
export function readLang(value: string | null, documentLang: string): Lang {
  const lang = value?.trim().toLowerCase();
  if (lang === "fr" || lang === "en") return lang;
  return documentLang.trim().toLowerCase().startsWith("fr") ? "fr" : "en";
}

/**
 * A link target from an attribute, resolved against the document base URL; `null` when absent or
 * when its protocol is not in `protocols`.
 */
export function readLinkUrl(
  value: string | null,
  protocols: readonly string[],
  base: string,
): string | null {
  if (value === null || value.trim() === "") return null;
  try {
    const url = new URL(value.trim(), base);
    return protocols.includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export const CONTACT_PROTOCOLS = ["https:", "http:", "mailto:"] as const;
export const PRIVACY_PROTOCOLS = ["https:", "http:"] as const;

export type WidgetAttributes = {
  serviceUrl: string | null;
  scope: Scope;
  lang: Lang;
  contactUrl: string | null;
  privacyUrl: string | null;
  noLauncher: boolean;
  hideWhenUnavailable: boolean;
};

export function readAttributes(element: Element): WidgetAttributes {
  const doc = element.ownerDocument;
  const base = doc.baseURI;
  return {
    serviceUrl: readServiceUrl(element.getAttribute("service-url")),
    scope: readScope(element.getAttribute("scope")),
    lang: readLang(element.getAttribute("lang"), doc.documentElement.lang),
    contactUrl: readLinkUrl(element.getAttribute("contact-url"), CONTACT_PROTOCOLS, base),
    privacyUrl: readLinkUrl(element.getAttribute("privacy-url"), PRIVACY_PROTOCOLS, base),
    noLauncher: element.hasAttribute("no-launcher"),
    hideWhenUnavailable: element.hasAttribute("hide-when-unavailable"),
  };
}

export function logError(message: string): void {
  console.error(`${LOG_PREFIX} ${message}`);
}

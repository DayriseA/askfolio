// Markdown rendering and sanitisation (docs/08-widget.md §9, docs/06-security-and-abuse.md T11).
// The widget is the boundary for script injection into the host page.
//
// `marked` parses the answer into tokens; HTML is never parsed: `html` tokens are rendered as
// text. The sanitiser is the token renderer below, an allowlist by construction: it creates only
// the elements of `docs/08` §9 with `createElement`, sets text with `createTextNode`, and sets one
// attribute, `href`, on links whose URL parses with protocol `http:` or `https:` (kept links get
// `target="_blank"` and `rel="noopener noreferrer nofollow"`). No string ever reaches
// `innerHTML`. `h1` and `h2` become `h3`, images become their alt text, other links their text.
// A sanitising library on parser HTML output was replaced by this renderer for the size budget of
// docs/08 §12 (S84 (a)).
import { Lexer, type Token, type Tokens } from "marked";

export type RenderOptions = {
  /** Code blocks get a Copy button (answers with `validation: "not_required"`). */
  copyButton: { label: string } | null;
};

const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));/g;
const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Decodes the character references a browser would decode in markdown text. */
function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(ENTITY, (match, dec?: string, hex?: string, name?: string) => {
    if (name !== undefined) return NAMED[name] ?? match;
    const code = dec !== undefined ? Number(dec) : Number.parseInt(hex ?? "", 16);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
      ? String.fromCodePoint(code)
      : "�";
  });
}

/** The `href` to keep, or `null`: only absolute `http:` and `https:` URLs. */
export function safeHref(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

type Context = { doc: Document; options: RenderOptions };

function element<K extends keyof HTMLElementTagNameMap>(
  ctx: Context,
  parent: Node,
  tag: K,
): HTMLElementTagNameMap[K] {
  const node = ctx.doc.createElement(tag);
  parent.appendChild(node);
  return node;
}

function text(ctx: Context, parent: Node, value: string): void {
  if (value !== "") parent.appendChild(ctx.doc.createTextNode(value));
}

function inline(ctx: Context, parent: Node, tokens: readonly Token[] | undefined): void {
  for (const token of tokens ?? []) {
    switch (token.type) {
      case "strong":
      case "em":
      case "del":
        inline(ctx, element(ctx, parent, token.type), (token as Tokens.Generic).tokens);
        break;
      case "codespan":
        text(ctx, element(ctx, parent, "code"), (token as Tokens.Codespan).text);
        break;
      case "br":
        element(ctx, parent, "br");
        break;
      case "link": {
        const link = token as Tokens.Link;
        const href = safeHref(link.href);
        if (href === null) {
          inline(ctx, parent, link.tokens);
        } else {
          const a = element(ctx, parent, "a");
          a.href = href;
          a.target = "_blank";
          a.rel = "noopener noreferrer nofollow";
          inline(ctx, a, link.tokens);
        }
        break;
      }
      case "image":
        text(ctx, parent, decodeEntities((token as Tokens.Image).text));
        break;
      case "html":
        text(ctx, parent, (token as Tokens.HTML).text);
        break;
      case "checkbox":
        text(ctx, parent, (token as Tokens.Checkbox).checked ? "[x] " : "[ ] ");
        break;
      case "text": {
        const tokenText = token as Tokens.Text;
        if (tokenText.tokens !== undefined && tokenText.tokens.length > 0) {
          inline(ctx, parent, tokenText.tokens);
        } else {
          text(ctx, parent, decodeEntities(tokenText.text));
        }
        break;
      }
      default: {
        // `escape` and any token kind this renderer does not know: its text, never markup.
        const generic = token as Tokens.Generic;
        if (generic.tokens !== undefined) inline(ctx, parent, generic.tokens);
        else if (typeof generic.text === "string") text(ctx, parent, decodeEntities(generic.text));
      }
    }
  }
}

function codeBlock(ctx: Context, parent: Node, code: string): void {
  const copy = ctx.options.copyButton;
  if (copy === null) {
    text(ctx, element(ctx, element(ctx, parent, "pre"), "code"), code);
  } else {
    // Widget chrome around the content: the wrapper and the button are not from the answer.
    const wrapper = element(ctx, parent, "div");
    wrapper.className = "code";
    text(ctx, element(ctx, element(ctx, wrapper, "pre"), "code"), code);
    const button = element(ctx, wrapper, "button");
    button.type = "button";
    button.className = "copy";
    button.textContent = copy.label;
    button.addEventListener("click", () => {
      navigator.clipboard?.writeText(code).catch(() => undefined);
    });
  }
}

function blocks(ctx: Context, parent: Node, tokens: readonly Token[]): void {
  for (const token of tokens) {
    switch (token.type) {
      case "space":
      case "def":
        break;
      case "heading": {
        const depth = Math.min(6, Math.max(3, (token as Tokens.Heading).depth));
        const tag = `h${depth}` as "h3" | "h4" | "h5" | "h6";
        inline(ctx, element(ctx, parent, tag), (token as Tokens.Heading).tokens);
        break;
      }
      case "paragraph":
        inline(ctx, element(ctx, parent, "p"), (token as Tokens.Paragraph).tokens);
        break;
      case "code":
        codeBlock(ctx, parent, (token as Tokens.Code).text);
        break;
      case "blockquote":
        blocks(ctx, element(ctx, parent, "blockquote"), (token as Tokens.Blockquote).tokens);
        break;
      case "list": {
        const list = token as Tokens.List;
        const node = element(ctx, parent, list.ordered ? "ol" : "ul");
        for (const item of list.items) blocks(ctx, element(ctx, node, "li"), item.tokens);
        break;
      }
      case "table": {
        const table = token as Tokens.Table;
        const node = element(ctx, parent, "table");
        const headRow = element(ctx, element(ctx, node, "thead"), "tr");
        for (const cell of table.header) inline(ctx, element(ctx, headRow, "th"), cell.tokens);
        const body = element(ctx, node, "tbody");
        for (const row of table.rows) {
          const tr = element(ctx, body, "tr");
          for (const cell of row) inline(ctx, element(ctx, tr, "td"), cell.tokens);
        }
        break;
      }
      case "hr":
        element(ctx, parent, "hr");
        break;
      case "html":
        text(ctx, element(ctx, parent, "p"), (token as Tokens.HTML).text);
        break;
      default:
        // Block-level `text` (tight list items), `checkbox`, and unknown kinds: inline content.
        inline(ctx, parent, [token]);
    }
  }
}

/** Renders `markdown` into a fragment of allowlisted elements and text nodes. */
export function renderMarkdown(
  doc: Document,
  markdown: string,
  options: RenderOptions,
): DocumentFragment {
  const fragment = doc.createDocumentFragment();
  const tokens = Lexer.lex(markdown, { gfm: true, breaks: false });
  blocks({ doc, options }, fragment, tokens);
  return fragment;
}

/**
 * Re-renders an element at most once per animation frame while text streams in
 * (docs/08 §9); `flush` renders at once.
 */
export class FrameRenderer {
  #frame: number | null = null;
  #pending: (() => void) | null = null;

  schedule(render: () => void): void {
    this.#pending = render;
    if (this.#frame !== null) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = null;
      const pending = this.#pending;
      this.#pending = null;
      pending?.();
    });
  }

  flush(render: () => void): void {
    this.cancel();
    render();
  }

  cancel(): void {
    if (this.#frame !== null) cancelAnimationFrame(this.#frame);
    this.#frame = null;
    this.#pending = null;
  }
}

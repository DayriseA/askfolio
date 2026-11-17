// The entry of askfolio-markdown.js (task 44): the widget's renderer with no Copy button, the global
// `document` by default or the one given. The renderer's own allowlist is covered by
// markdown.test.ts; this file checks that the entry gives the same nodes and never throws on
// hostile input.
import { Window } from "happy-dom";
import { describe, expect, test } from "vitest";
import { renderMarkdown as widgetRender } from "../src/markdown.js";
import { renderMarkdown } from "../src/markdown-entry.js";

const INPUTS = [
  "# Title\n\nSome **bold** and _em_ text with `code`.",
  "- one\n- two\n\n3. three\n4. four",
  "```ts\nconst x = 1;\n```",
  "[a link](https://example.com) and [bad](javascript:alert(1)) and ![img](https://x/y.png)",
  "<script>alert(1)</script><img src=x onerror=alert(1)> <b style='x'>raw</b>",
  "| a | b |\n|---|---|\n| 1 | 2 |",
  `${"[".repeat(5000)}x`,
  `${"> ".repeat(100)}deep`,
  "",
];

function html(fragment: DocumentFragment): string {
  const holder = document.createElement("div");
  holder.append(fragment);
  return holder.innerHTML;
}

describe("renderMarkdown of askfolio-markdown.js", () => {
  test("gives the widget renderer's nodes without a Copy button", () => {
    for (const input of INPUTS) {
      expect(html(renderMarkdown(input)), input.slice(0, 40)).toBe(
        html(widgetRender(document, input, { copyButton: null })),
      );
    }
    const code = html(renderMarkdown("```\ncode\n```"));
    expect(code).toContain("<pre>");
    expect(code).not.toContain("copy");
  });

  test("hostile input produces no script, image, handler or style", () => {
    const holder = document.createElement("div");
    holder.append(renderMarkdown(INPUTS[4] ?? ""));
    holder.append(renderMarkdown(INPUTS[3] ?? ""));
    expect(holder.querySelector("script, img, [onerror], [style]")).toBeNull();
    for (const link of holder.querySelectorAll("a")) {
      expect(link.getAttribute("href")).toMatch(/^https:/);
      expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    }
  });

  test("uses the document it is given", () => {
    const other = new Window().document;
    const fragment = renderMarkdown("**hi**", { document: other as unknown as Document });
    expect(fragment.ownerDocument).toBe(other);
    expect(fragment.textContent).toBe("hi");
  });

  test("never throws on a non-string from plain JavaScript", () => {
    expect(() => renderMarkdown(undefined as unknown as string)).not.toThrow();
    expect(renderMarkdown(42 as unknown as string).textContent).toBe("");
  });
});

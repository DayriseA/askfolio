// Acceptance criterion 5 (docs/08-widget.md §9, docs/06-security-and-abuse.md T11): the renderer
// creates only allowlisted elements, with `href` as the only attribute and only on `http(s)`
// links; raw HTML, images, `javascript:` links and `style` never produce elements or attributes.
// Also: a Copy button only for `not_required` answers, and re-rendering at most once per frame.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Lexer } from "marked";
import { afterEach, describe, expect, test, vi } from "vitest";
import "../src/index.js";
import {
  decodeEntities,
  FrameRenderer,
  lexable,
  renderMarkdown,
  safeHref,
} from "../src/markdown.js";
import {
  installTurnstile,
  mount,
  openReady,
  query,
  send,
  shadow,
  sseResponse,
  stubFetch,
  waitForState,
} from "./helpers.js";

const CONTENT_TAGS = new Set([
  "P",
  "BR",
  "STRONG",
  "EM",
  "DEL",
  "CODE",
  "PRE",
  "BLOCKQUOTE",
  "UL",
  "OL",
  "LI",
  "A",
  "H3",
  "H4",
  "H5",
  "H6",
  "TABLE",
  "THEAD",
  "TBODY",
  "TR",
  "TH",
  "TD",
  "HR",
]);

function render(markdown: string, copy = false): HTMLElement {
  const container = document.createElement("div");
  container.append(
    renderMarkdown(document, markdown, { copyButton: copy ? { label: "Copy" } : null }),
  );
  return container;
}

/** Every element below `root` is allowlisted; `a` has exactly href, target and rel. */
function assertAllowlisted(root: Element): void {
  for (const node of root.querySelectorAll("*")) {
    expect(CONTENT_TAGS.has(node.tagName), node.tagName).toBe(true);
    const names = [...node.attributes].map((attribute) => attribute.name).sort();
    if (node.tagName === "A") {
      expect(names).toEqual(["href", "rel", "target"]);
      expect(new URL(node.getAttribute("href") ?? "").protocol).toMatch(/^https?:$/);
      expect(node.getAttribute("target")).toBe("_blank");
      expect(node.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    } else if (node.tagName === "OL" && names.length > 0) {
      expect(names).toEqual(["start"]);
      expect(node.getAttribute("start")).toMatch(/^[0-9]+$/);
    } else {
      expect(names, node.tagName).toEqual([]);
    }
  }
}

const ATTACKS = [
  "<script>alert(1)</script>",
  "Hello <script>alert(1)</script> world",
  '<img src=x onerror="alert(1)">',
  'Inline <img src=x onerror="alert(1)"> image',
  "[click](javascript:alert(1))",
  "[click](JaVaScRiPt:alert(1))",
  "[click](  javascript:alert(1))",
  "[data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
  "[relative](/admin)",
  '<a href="javascript:alert(1)">x</a>',
  "![x](http://a/b.png)",
  "![alt text](javascript:alert(1))",
  '<p style="position:fixed;inset:0">overlay</p>',
  '<span style="color:red">red</span>',
  "<iframe src=https://evil.test></iframe>",
  "<form action=https://evil.test><input name=p></form>",
  '<div onclick="alert(1)">click</div>',
  "<svg onload=alert(1)>",
  "<details open ontoggle=alert(1)>",
  "&lt;script&gt;alert(1)&lt;/script&gt;",
  "<https://example.com/ok>",
  "| a | b |\n|---|---|\n| <b onmouseover=x>1</b> | 2 |",
  "> quote <script>x</script>",
  "- item <img src=x onerror=y>\n- [ok](https://example.com)",
];

describe("sanitiser", () => {
  for (const attack of ATTACKS) {
    test(`only allowlisted elements and attributes: ${JSON.stringify(attack).slice(0, 60)}`, () => {
      const root = render(attack);
      assertAllowlisted(root);
      for (const tag of [
        "script",
        "img",
        "iframe",
        "form",
        "input",
        "svg",
        "details",
        "div",
        "span",
      ]) {
        expect(root.querySelector(tag)).toBeNull();
      }
      expect(
        root.querySelector("[style],[onerror],[onclick],[onload],[src],[id],[class]"),
      ).toBeNull();
    });
  }

  test("raw HTML is rendered as text", () => {
    expect(render("<script>alert(1)</script>").textContent).toBe("<script>alert(1)</script>");
    expect(render('Inline <img src=x onerror="alert(1)"> image').textContent).toBe(
      'Inline <img src=x onerror="alert(1)"> image',
    );
  });

  test("images render as their alt text; unsafe links as their text", () => {
    expect(render("![x](http://a/b.png)").textContent).toBe("x");
    const link = render("[click](javascript:alert(1))");
    expect(link.querySelector("a")).toBeNull();
    expect(link.textContent).toBe("click");
  });

  test("http(s) links are kept with target and rel", () => {
    const root = render("See [the docs](https://example.com/a?b=1) and <http://example.org>.");
    const links = [...root.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://example.com/a?b=1",
      "http://example.org/",
    ]);
    assertAllowlisted(root);
  });

  test("h1 and h2 become h3; h3 to h6 are kept", () => {
    const root = render("# One\n\n## Two\n\n### Three\n\n#### Four\n\n###### Six");
    expect([...root.children].map((node) => node.tagName)).toEqual(["H3", "H3", "H3", "H4", "H6"]);
    expect(root.querySelector("h1,h2")).toBeNull();
  });

  test("the allowlisted constructs render", () => {
    const root = render(
      "**b** _i_ ~~d~~ `c`\nline\n\n> q\n\n1. one\n2. two\n\n- x\n\n---\n\n| h |\n|---|\n| v |\n\n```\ncode <b>\n```",
    );
    for (const tag of [
      "strong",
      "em",
      "del",
      "code",
      "blockquote",
      "ol",
      "ul",
      "li",
      "hr",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "pre",
    ]) {
      expect(root.querySelector(tag), tag).not.toBeNull();
    }
    expect(root.querySelector("pre code")?.textContent).toBe("code <b>");
    assertAllowlisted(root);
  });

  test("character references are decoded into text, never into markup", () => {
    expect(render("a &amp; b &lt;i&gt; &#65; &#x42; &nbsp;").textContent).toBe("a & b <i> A B  ");
    expect(render("&lt;script&gt;").querySelector("script")).toBeNull();
  });

  test("safeHref accepts only absolute http and https URLs", () => {
    expect(safeHref("https://a.test/x")).toBe("https://a.test/x");
    expect(safeHref("http://a.test")).toBe("http://a.test/");
    for (const href of [
      "javascript:alert(1)",
      "mailto:a@b.test",
      "/relative",
      "data:,x",
      "vbscript:x",
      "ftp://a",
    ]) {
      expect(safeHref(href)).toBeNull();
    }
  });

  test("the widget sources never use innerHTML, outerHTML, insertAdjacentHTML or document.write", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "../src");
    for (const name of readdirSync(src)) {
      // Code only: comments may name what the code avoids.
      const code = readFileSync(join(src, name), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line))
        .join("\n");
      expect(code, name).not.toMatch(
        /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/,
      );
    }
  });
});

describe("Copy button", () => {
  test("rendered for code blocks only when requested", () => {
    expect(render("```\nx\n```", true).querySelector("button.copy")?.textContent).toBe("Copy");
    expect(render("```\nx\n```", false).querySelector("button")).toBeNull();
  });

  for (const [validation, expected] of [
    ["not_required", 1],
    ["passed", 0],
    ["rewritten", 0],
  ] as const) {
    test(`an answer with validation ${validation} has ${expected} Copy button`, async () => {
      installTurnstile();
      const text = "Run:\n\n```\npnpm test\n```";
      stubFetch({
        chat: () =>
          sseResponse([
            ": open\n\n",
            `event: message\ndata: ${JSON.stringify({ text, mode: "buffered", validation })}\n\n`,
            'event: done\ndata: {"turnId":"t_b3JpZ2luYWxUdXJuSWQwMQ","status":"ok"}\n\n',
          ]),
      });
      const { el } = mount();
      await openReady(el);
      await send(el, "How do I run the tests?");
      await waitForState(el, "idle");
      await vi.waitFor(() =>
        expect(query(el, ".assistant pre code").textContent).toBe("pnpm test"),
      );
      expect(shadow(el).querySelectorAll("button.copy")).toHaveLength(expected);
    });
  }
});

describe("streaming", () => {
  test("re-renders at most once per animation frame and per interval; a failing render is dropped", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const renderer = new FrameRenderer();
    const renders: string[] = [];
    for (const text of ["a", "ab", "abc"]) renderer.schedule(() => renders.push(text));
    await vi.advanceTimersByTimeAsync(0);
    expect(frames).toHaveLength(1);
    expect(renders).toEqual([]);
    frames[0]?.(0);
    expect(renders).toEqual(["abc"]);
    // The next render waits for the interval, however many deltas arrive.
    for (const text of ["abcd", "abcde"]) renderer.schedule(() => renders.push(text));
    await vi.advanceTimersByTimeAsync(99);
    expect(frames).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(frames).toHaveLength(2);
    frames[1]?.(0);
    expect(renders).toEqual(["abc", "abcde"]);
    renderer.schedule(() => {
      throw new RangeError("Maximum call stack size exceeded");
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(() => frames[2]?.(0)).not.toThrow();
    renderer.schedule(() => renders.push("late"));
    renderer.flush(() => renders.push("final"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(frames).toHaveLength(3);
    expect(renders).toEqual(["abc", "abcde", "final"]);
  });

  test("message.text replaces the streamed text", async () => {
    installTurnstile();
    stubFetch({
      chat: () =>
        sseResponse([
          ": open\n\n",
          'event: delta\ndata: {"text":"Draft <b>x</b>"}\n\n',
          'event: message\ndata: {"text":"Final **answer**.","mode":"streamed","validation":"not_required"}\n\n',
          'event: done\ndata: {"turnId":"t_b3JpZ2luYWxUdXJuSWQwMQ","status":"ok"}\n\n',
        ]),
    });
    const { el } = mount();
    await openReady(el);
    await send(el, "Hi");
    await waitForState(el, "idle");
    const content = query(el, ".assistant .content");
    expect(content.textContent).toBe("Final answer.");
    expect(content.querySelector("strong")?.textContent).toBe("answer");
    assertAllowlisted(content);
  });
});

// Review of task 22: `marked` overflows its stack or runs in quadratic time on some inputs.
const PATHOLOGICAL: [string, string][] = [
  ["8000 >", ">".repeat(8000)],
  ["5000 * x 5000 *", `${"*".repeat(5000)}x${"*".repeat(5000)}`],
  ["10000 _a", "_a ".repeat(10_000)],
];

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

describe("parser bounds (S84 (j))", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  for (const [name, input] of PATHOLOGICAL) {
    test(`${name} is rendered as plain text without calling the parser`, () => {
      const lex = vi.spyOn(Lexer, "lex");
      expect(lexable(input)).toBe(false);
      const root = render(input);
      expect(lex).not.toHaveBeenCalled();
      expect(root.textContent).toBe(input);
      assertAllowlisted(root);
    });

    test(`${name} as a streamed answer ends idle, with no error and nothing thrown`, async () => {
      installTurnstile();
      const half = Math.floor(input.length / 2);
      stubFetch({
        chat: () =>
          sseResponse([
            ": open\n\n",
            sse("delta", { text: input.slice(0, half) }),
            sse("delta", { text: input.slice(half) }),
            sse("message", { text: input, mode: "streamed", validation: "not_required" }),
            sse("done", { turnId: "t_b3JpZ2luYWxUdXJuSWQwMQ", status: "ok" }),
          ]),
      });
      const { el, events } = mount();
      await openReady(el);
      await send(el, "Hi");
      await waitForState(el, "idle");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(query(el, ".assistant .content").textContent).toBe(input);
      expect(events.filter((event) => event.type === "askfolio:error")).toEqual([]);
      expect(el.state).toBe("idle");
    });
  }

  test("a delta the parser fails on throws nothing into the page", async () => {
    vi.spyOn(Lexer, "lex").mockImplementation(() => {
      throw new RangeError("Maximum call stack size exceeded");
    });
    installTurnstile();
    stubFetch({
      chat: () =>
        sseResponse([
          ": open\n\n",
          sse("delta", { text: "**partial" }),
          sse("message", { text: "**final**", mode: "streamed", validation: "not_required" }),
          sse("done", { turnId: "t_b3JpZ2luYWxUdXJuSWQwMQ", status: "ok" }),
        ]),
    });
    const { el, events } = mount();
    await openReady(el);
    await send(el, "Hi");
    await waitForState(el, "idle");
    expect(query(el, ".assistant .content").textContent).toBe("**final**");
    expect(events.filter((event) => event.type === "askfolio:error")).toEqual([]);
  });

  test("a parser failure falls back to plain text", () => {
    vi.spyOn(Lexer, "lex").mockImplementation(() => {
      throw new RangeError("Maximum call stack size exceeded");
    });
    const root = render("**bold**\nnext");
    expect(root.textContent).toBe("**bold**next");
    expect(root.querySelectorAll("br")).toHaveLength(1);
  });

  test("ordinary answers stay within the bounds, code blocks included", () => {
    const fence = "```";
    const code = `${fence}python\n${"snake_case_name = other_name_here\n".repeat(200)}${fence}`;
    for (const text of [
      "**Bold**, _em_, `code`, [link](https://example.com).\n\n- a\n  - b\n    - c",
      "> quote\n> > nested",
      "---\n\n| a | b |\n|---|---|\n| 1 | 2 |",
      code,
      "-".repeat(32),
    ]) {
      expect(lexable(text), text.slice(0, 30)).toBe(true);
    }
    expect(lexable("x".repeat(50_001))).toBe(false);
    expect(lexable(`${"> ".repeat(17)}deep`)).toBe(false);
    expect(lexable(`${"- ".repeat(17)}deep`)).toBe(false);
    expect(lexable("[a".repeat(1001))).toBe(false);
  });
});

describe("review fixes", () => {
  test("links with credentials or a backslash are rendered as text", () => {
    for (const href of [
      "http://evil.test\\@ok.test",
      "http://evil.test@ok.test",
      "https://user:pw@ok.test/",
      "https://:pw@ok.test/",
    ]) {
      expect(safeHref(href), href).toBeNull();
    }
    for (const markdown of [
      "[ok](http://evil.test\\@ok.test)",
      "[ok](https://ok.test@evil.test)",
      "<https://ok.test@evil.test>",
    ]) {
      const root = render(markdown);
      expect(root.querySelector("a"), markdown).toBeNull();
      assertAllowlisted(root);
    }
  });

  test("an ordered list keeps its start", () => {
    const root = render("3. three\n4. four");
    expect(root.querySelector("ol")?.getAttribute("start")).toBe("3");
    expect(render("1. one").querySelector("ol")?.hasAttribute("start")).toBe(false);
    assertAllowlisted(root);
  });

  test("character references decode as the HTML parser does", () => {
    expect(
      decodeEntities("&copy; &mdash; &hellip; &#150; &#0; &#x110000; &#xD800; &unknown;"),
    ).toBe("© — … – � � � &unknown;");
  });
});

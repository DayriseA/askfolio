// The job-offer report (docs/09-job-offer-analysis.md §8, docs/08-widget.md §10): acceptance
// criterion 1. The report of the docs/03 §8.4 transcript renders in the order of §8 with the
// disclaimer first; every string is text, never markup; empty sections are omitted; headings
// follow `lang` while the content keeps the language of the offer.
import { JOB_OFFER_DISCLAIMERS, type JobOfferReport, renderReportText } from "@askfolio/shared";
import { describe, expect, test, vi } from "vitest";
import { Copy } from "../src/chat-view.js";
import "../src/index.js";
import { renderReport } from "../src/report-view.js";
import { decodeEvent } from "../src/stream.js";
import {
  installTurnstile,
  mount,
  openReady,
  query,
  type RecordedEvent,
  shadow,
  sseResponse,
  stubFetch,
} from "./helpers.js";
import { events as transcriptEvents, transcripts } from "./transcripts.js";

const TRANSCRIPT = transcripts().get("Job-offer analysis");

function transcriptReport(): JobOfferReport {
  if (TRANSCRIPT === undefined) throw new Error("job-offer transcript missing in docs/03");
  const result = transcriptEvents(TRANSCRIPT.body).find((event) => event.event === "result");
  if (result === undefined) throw new Error("no result event in the job-offer transcript");
  return (result.data as { report: JobOfferReport }).report;
}

const FULL: JobOfferReport = {
  formatVersion: 1,
  language: "fr",
  summary: "Poste backend <b>Node.js</b> & PostgreSQL.",
  requirements: [
    { requirement: "Kubernetes", importance: "nice", match: "none", evidence: [] },
    {
      requirement: "Rust <script>alert(1)</script>",
      importance: "nice",
      match: "partial",
      evidence: [
        {
          projectId: "demo-public",
          description: "Un outil en ligne de commande.",
          files: ["projects/demo-public/files/src/main.rs", "<img src=x onerror=alert(1)>"],
        },
      ],
    },
    {
      requirement: "5 ans de Node.js",
      importance: "must",
      match: "strong",
      evidence: [
        { projectId: "profile", description: "Six ans de Node.js." },
        { projectId: "demo-private", description: "Un moteur de facturation." },
      ],
    },
    { requirement: "Anglais courant", importance: "must", match: "unknown", evidence: [] },
  ],
  gaps: ["Pas d'expérience Kubernetes."],
  questionsForCandidate: ["Avez-vous exploité Kubernetes ?"],
  disclaimer: JOB_OFFER_DISCLAIMERS.fr,
  input: { kind: "pdf", characters: 30000, pages: 3, truncated: true },
};

function render(report: JobOfferReport, lang: "en" | "fr" = "en") {
  const copy = new Copy(lang);
  const node = renderReport(document, copy, report);
  document.body.append(node);
  return { node, copy };
}

/** The report as a list of `[tag.class, text]`, in document order. */
function outline(node: HTMLElement): string[] {
  return [...node.children].map((child) => `${child.tagName.toLowerCase()}: ${child.textContent}`);
}

describe("order and content (docs/09 §8)", () => {
  test("the transcript's report: disclaimer, summary, requirements, gaps, questions", () => {
    const report = transcriptReport();
    const { node } = render(report);
    expect(outline(node)).toEqual([
      `p: ${report.disclaimer}`,
      "h3: Summary",
      `p: ${report.summary}`,
      "h3: Requirements",
      "ul: 5+ years of Node.jsRequired Strong matchEvidenceProfile Six years of Node.js work described in the profile.",
      "h3: Gaps",
      "ul: No evidence of Kubernetes operations.",
      "h3: Questions to ask the candidate",
      "ul: Have you operated Kubernetes in production?",
    ]);
    expect(node.firstElementChild?.className).toBe("disclaimer");
    expect(node.firstElementChild?.getAttribute("role")).toBe("note");
  });

  test("truncated notice second; must before nice, stable; tags and badges; evidence labels", () => {
    const { node } = render(FULL);
    expect(node.children[1]?.className).toBe("truncated");
    expect(node.children[1]?.textContent).toBe(
      "The offer was long; only its first part was analysed.",
    );
    const rows = [...node.querySelectorAll(".row")];
    expect(rows.map((row) => row.querySelector(".requirement")?.textContent)).toEqual([
      "5 ans de Node.js",
      "Anglais courant",
      "Kubernetes",
      "Rust <script>alert(1)</script>",
    ]);
    expect(rows.map((row) => row.querySelector(".tags")?.textContent)).toEqual([
      "Required Strong match",
      "Required Cannot be assessed",
      "Nice to have No evidence found",
      "Nice to have Partial match",
    ]);
    expect(rows.map((row) => row.querySelector(".badge")?.className)).toEqual([
      "badge strong",
      "badge unknown",
      "badge none",
      "badge partial",
    ]);
    const evidence = [...(rows[0]?.querySelectorAll(".evidence > li") ?? [])];
    expect(evidence.map((item) => item.querySelector(".project")?.textContent)).toEqual([
      "Profile",
      "demo-private",
    ]);
    // No evidence list for a requirement without evidence.
    expect(rows[1]?.querySelector(".evidence")).toBeNull();
    expect(rows[1]?.querySelector("h4")).toBeNull();
    // File paths: plain text items, never links.
    const paths = [...(rows[3]?.querySelectorAll(".files li") ?? [])].map((li) => li.textContent);
    expect(paths).toEqual([
      "projects/demo-public/files/src/main.rs",
      "<img src=x onerror=alert(1)>",
    ]);
    expect(node.querySelector("a")).toBeNull();
  });

  test("markup in any string is rendered as text (acceptance criterion 1)", () => {
    const { node } = render(FULL);
    expect(node.querySelector("b, script, img")).toBeNull();
    expect(node.textContent).toContain("Poste backend <b>Node.js</b> & PostgreSQL.");
    expect(node.textContent).toContain("Rust <script>alert(1)</script>");
    // Only the elements the view creates, and no attribute from the content.
    const tags = new Set([...node.querySelectorAll("*")].map((child) => child.tagName));
    expect([...tags].sort()).toEqual(["H3", "H4", "LI", "P", "SPAN", "UL"]);
    for (const child of node.querySelectorAll("*")) {
      for (const attribute of child.getAttributeNames()) {
        expect(["class", "lang", "role"]).toContain(attribute);
      }
    }
  });

  test("empty gaps and questions are omitted; no truncated notice when not truncated", () => {
    const { node } = render({
      ...FULL,
      gaps: [],
      questionsForCandidate: [],
      input: { kind: "text", characters: 300, truncated: false },
    });
    expect(node.querySelector(".truncated")).toBeNull();
    expect([...node.querySelectorAll("h3")].map((h) => h.textContent)).toEqual([
      "Summary",
      "Requirements",
    ]);
  });

  test("headings follow lang; the content keeps the offer's language", () => {
    const { node, copy } = render({ ...FULL, language: "de" }, "fr");
    expect([...node.querySelectorAll("h3")].map((h) => h.textContent)).toEqual([
      "Synthèse",
      "Exigences",
      "Écarts",
      "Questions à poser au candidat",
    ]);
    expect(node.querySelector(".requirement")?.getAttribute("lang")).toBe("de");
    expect(node.querySelector("h3")?.hasAttribute("lang")).toBe(false);
    // The disclaimer is French for French offers, English for every other language (docs/09 §6).
    expect(node.querySelector(".disclaimer")?.getAttribute("lang")).toBe("en");
    copy.setLang("en");
    expect(node.querySelector("h3")?.textContent).toBe("Summary");
    expect(node.querySelector(".tag")?.textContent).toBe("Required");
    expect(node.querySelector(".summary, p:not(.disclaimer):not(.truncated)")?.textContent).toBe(
      FULL.summary,
    );
  });

  test("renderReportText of @askfolio/shared gives the order the view shows", () => {
    const text = renderReportText(FULL);
    const order = ["5 ans de Node.js", "Anglais courant", "Kubernetes", "Rust"];
    const positions = order.map((needle) => text.indexOf(needle));
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });
});

describe("result guard (docs/03 §8.2)", () => {
  const decode = (report: unknown) =>
    decodeEvent({ event: "result", data: JSON.stringify({ report }) });

  test("the transcript's report is accepted", () => {
    expect(decode(transcriptReport())).toMatchObject({ event: "result" });
  });

  test.each([
    ["no disclaimer", { disclaimer: undefined }],
    ["an empty disclaimer", { disclaimer: "" }],
    ["a summary that is not a string", { summary: 3 }],
    ["an unknown importance", { requirements: [{ ...FULL.requirements[0], importance: "high" }] }],
    ["an unknown match", { requirements: [{ ...FULL.requirements[0], match: "maybe" }] }],
    [
      "evidence without a description",
      { requirements: [{ ...FULL.requirements[2], evidence: [{ projectId: "profile" }] }] },
    ],
    [
      "files that are not strings",
      {
        requirements: [
          {
            ...FULL.requirements[1],
            evidence: [{ projectId: "demo-public", description: "x", files: [1] }],
          },
        ],
      },
    ],
    ["gaps that are not strings", { gaps: [null] }],
    ["no input", { input: undefined }],
  ])("a report with %s is invalid", (_name, change) => {
    expect(decode({ ...FULL, ...change })).toBe("invalid");
  });
});

describe("in the element", () => {
  test("the transcript replayed: the report renders below the form, disclaimer first", async () => {
    if (TRANSCRIPT === undefined) throw new Error("job-offer transcript missing in docs/03");
    const body = `${TRANSCRIPT.body}\n`;
    installTurnstile();
    stubFetch({ jobOffer: () => sseResponse([body]) });
    const { el, events } = mount();
    await openReady(el, { view: "job-offer" });
    const area = query<HTMLTextAreaElement>(el, "#askfolio-offer-text");
    area.value = "x".repeat(300);
    area.dispatchEvent(new Event("input"));
    await vi.waitFor(() =>
      expect(query<HTMLButtonElement>(el, ".offer-form .send").disabled).toBe(false),
    );
    query<HTMLButtonElement>(el, ".offer-form .send").click();
    await vi.waitFor(() => expect(shadow(el).querySelector(".result .report")).not.toBeNull());
    const report = query(el, ".result .report");
    expect(report.firstElementChild?.textContent).toBe(transcriptReport().disclaimer);
    // The AI disclosure stays above the report (docs/09 §8).
    expect(query(el, ".disclosure").closest("[hidden]")).toBeNull();
    const assistant = events.find(
      (event: RecordedEvent) =>
        event.type === "askfolio:message" &&
        (event.detail as { role: string }).role === "assistant",
    );
    expect(assistant?.detail).toMatchObject({
      kind: "job-offer",
      length: [...renderReportText(transcriptReport())].length,
    });
  });
});

// The judge rubric (docs/05 §5.4): the loaded rubric equals the
// text block of docs/05 §5.4 byte for byte, and its front matter version is the one the question
// log records.
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parsePromptFile } from "../../src/agent/prompts.js";
import { loadJudgeRubric } from "../../src/validation/index.js";

const DOC = new URL("../../../../docs/05-agent-runtime.md", import.meta.url);

/** The ```text block that follows the §5.4 heading of docs/05. */
async function documentedRubric(): Promise<string> {
  const doc = (await readFile(DOC, "utf8")).replace(/\r\n?/g, "\n");
  const lines = doc.split("\n");
  const heading = lines.findIndex((line) => line.startsWith("### 5.4 "));
  expect(heading).toBeGreaterThan(0);
  const open = lines.findIndex((line, i) => i > heading && line === "```text");
  const close = lines.findIndex((line, i) => i > open && line === "```");
  expect(open).toBeGreaterThan(heading);
  expect(close).toBeGreaterThan(open);
  return lines.slice(open + 1, close).join("\n");
}

describe("prompts/judge-rubric.md", () => {
  it("equals the rubric block of docs/05 §5.4 byte for byte", async () => {
    const rubric = await loadJudgeRubric();
    const documented = await documentedRubric();
    expect(Buffer.from(rubric.text, "utf8").equals(Buffer.from(documented, "utf8"))).toBe(true);
    expect(rubric.text).toBe(documented);
  });

  it("carries version rubric-v4", async () => {
    const rubric = await loadJudgeRubric();
    expect(rubric.version).toBe("rubric-v4");
  });

  it("is loaded like the system prompt: front matter stripped, CRLF normalised", () => {
    const parsed = parsePromptFile(
      "judge-rubric.md",
      "---\r\nversion: rubric-v9\r\n---\r\nA\r\nB\r\n\r\n",
    );
    expect(parsed).toEqual({ version: "rubric-v9", text: "A\nB" });
  });

  it("refuses a missing directory", async () => {
    await expect(loadJudgeRubric(new URL("file:///no/such/prompts/"))).rejects.toThrow();
  });

  it("stays short: it is sent with every judge call (docs/05 §5.3, about 2 600 characters)", async () => {
    const { text } = await loadJudgeRubric();
    expect(text.length).toBeGreaterThan(2_400);
    expect(text.length).toBeLessThan(2_800);
  });
});

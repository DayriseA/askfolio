// The judge rubric (docs/05 §5.4; task 19 acceptance criterion 1): the loaded rubric equals the
// text block of docs/05 §5.4 byte for byte, and its front matter version is the one the question
// log records (`RUBRIC_VERSION`, S41).
import { readFile } from "node:fs/promises";
import { RUBRIC_VERSION } from "@askfolio/shared";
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

  it("carries version rubric-v1, the RUBRIC_VERSION of @askfolio/shared", async () => {
    const rubric = await loadJudgeRubric();
    expect(rubric.version).toBe("rubric-v1");
    expect(rubric.version).toBe(RUBRIC_VERSION);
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
});

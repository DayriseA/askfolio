// Byte stability of the prompt (docs/05 §1, §1.3; AGENTS.md rule 10): segment 1
// first, byte-identical for every request; the scope block right after
// it; nothing variable before the scope block; the same scope and history give byte-identical
// `instructions` and tool JSON, in the runtime and in the HTTP request the provider sends.

import { fixtureProjects } from "@askfolio/shared/node";
import { asSchema } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { instructionsText } from "../../src/agent/prompts.js";
import { createAgentModel } from "../../src/agent/provider.js";
import { buildScopeBlock } from "../../src/agent/scope-block.js";
import { devConfig } from "../helpers.js";
import { useFixtureSnapshot } from "../tools/helpers.js";
import {
  drain,
  fakeProvider,
  runtimeOf,
  scriptedModel,
  testSystemPrompt,
  turnInput,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

afterEach(() => {
  vi.useRealTimers();
});

const SCOPES = [
  "profile",
  "all",
  "project:demo-public",
  "project:demo-private",
  "project:demo-summary",
] as const;

const HISTORY = [
  { seq: 0, role: "user" as const, content: "Who is the owner?" },
  { seq: 1, role: "assistant" as const, content: "A backend engineer, see `profile/PROFILE.md`." },
];

async function toolJson(tools: Record<string, { description?: unknown; inputSchema: unknown }>) {
  return JSON.stringify(
    await Promise.all(
      Object.entries(tools).map(async ([name, tool]) => ({
        name,
        description: tool.description,
        inputSchema: await asSchema(tool.inputSchema as Parameters<typeof asSchema>[0]).jsonSchema,
      })),
    ),
  );
}

describe("the request of a turn", () => {
  it("is byte-identical when built twice for the same scope and history", async () => {
    const { model } = scriptedModel([{ text: "x" }]);
    const runtime = await runtimeOf(model);
    for (const scope of SCOPES) {
      const input = { version: snapshot(), scope, history: HISTORY, message: "And the projects?" };
      const first = runtime.buildRequest(input);
      snapshot().scopeBlockCache.clear();
      const second = runtime.buildRequest(input);
      expect(JSON.stringify(second.instructions)).toBe(JSON.stringify(first.instructions));
      expect(
        Buffer.from(instructionsText(second.instructions)).equals(
          Buffer.from(instructionsText(first.instructions)),
        ),
      ).toBe(true);
      expect(JSON.stringify(second.messages)).toBe(JSON.stringify(first.messages));
      expect(await toolJson(second.tools)).toBe(await toolJson(first.tools));
    }
  });

  it("starts with segment 1, byte for byte, then the scope block, for every scope (rule 10)", async () => {
    const { model } = scriptedModel([{ text: "x" }]);
    const runtime = await runtimeOf(model);
    const segment1 = (await testSystemPrompt()).text;
    for (const scope of SCOPES) {
      const instructions = instructionsText(
        runtime.buildRequest({ version: snapshot(), scope, history: [], message: "Hi" })
          .instructions,
      );
      expect(instructions.slice(0, segment1.length)).toBe(segment1);
      expect(instructions).toBe(`${segment1}\n\n${buildScopeBlock(snapshot(), scope)}`);
      expect(instructions.slice(segment1.length, segment1.length + 9)).toBe("\n\n<scope ");
    }
  });

  it("puts nothing variable before the scope block: two turns of different sessions, dates and messages share the whole system prompt", async () => {
    const provider = fakeProvider();
    const config = devConfig({ ASKFOLIO_LLM_BASE_URL: "https://openrouter.ai/api/v1" });
    const model = createAgentModel(config, { fetch: provider.fetch });
    const runtime = await runtimeOf(model, {
      ASKFOLIO_LLM_BASE_URL: "https://openrouter.ai/api/v1",
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 4, 6, 7, 8, 9));
    await drain(
      runtime.runTurn({
        ...turnInput(snapshot(), "project:demo-public", "First visitor question"),
        conversationId: "c_firstconversation000001",
      }),
    );
    vi.setSystemTime(Date.UTC(2031, 10, 12, 13, 14, 15));
    await drain(
      runtime.runTurn({
        ...turnInput(snapshot(), "project:demo-public", "Une autre question, d'un autre visiteur"),
        history: HISTORY,
        conversationId: "c_secondconversation00002",
      }),
    );
    const [first, second] = provider.requests;
    const systemOf = (request: typeof first) => request?.body.messages[0];
    expect(systemOf(first)).toEqual({ role: "system", content: expect.any(String) });
    expect(Buffer.from(systemOf(second).content).equals(Buffer.from(systemOf(first).content))).toBe(
      true,
    );
    const content: string = systemOf(first).content;
    expect(
      content.startsWith(
        `${(await testSystemPrompt()).text}\n\n<scope kind="project" id="demo-public">`,
      ),
    ).toBe(true);
    for (const variable of [
      "2030",
      "2031",
      "c_first",
      "c_second",
      "First visitor",
      "autre visiteur",
    ]) {
      expect(content).not.toContain(variable);
    }
    // The tool definitions are identical too, and the session id is a body field, not prompt text.
    expect(JSON.stringify(second?.body.tools)).toBe(JSON.stringify(first?.body.tools));
    expect(
      first?.body.tools.map((tool: { function: { name: string } }) => tool.function.name),
    ).toEqual(["list_files", "search_files", "read_file"]);
    expect(first?.body.session_id).not.toBe(second?.body.session_id);
    // The conversation follows the system prompt: history replayed as stored, then the message.
    expect(second?.body.messages.slice(1)).toEqual([
      { role: "user", content: "Who is the owner?" },
      { role: "assistant", content: "A backend engineer, see `profile/PROFILE.md`." },
      { role: "user", content: "Une autre question, d'un autre visiteur" },
    ]);
  });
});

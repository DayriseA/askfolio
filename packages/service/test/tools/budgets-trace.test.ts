// Turn budgets and the turn trace (docs/05 §3.5, docs/06 §13). The touched projects are the input of the validation policy (docs/02 §7, §8) and of the
// streaming switch (docs/05 §6): these are its validation-policy tests at the tool level.
import { LIMIT_DEFAULTS, TOOL_ERROR_MESSAGES } from "@askfolio/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { serialisedBytes } from "../../src/tools/budgets.js";
import { TurnTrace } from "../../src/tools/index.js";
import {
  call,
  contextOf,
  errorOf,
  requireRipgrep,
  TOOL_FIXTURE_PROJECTS,
  useFixtureSnapshot,
} from "./helpers.js";

const snapshot = useFixtureSnapshot(TOOL_FIXTURE_PROJECTS);

beforeAll(() => requireRipgrep());

describe("calls per step", () => {
  it("answers too_many_calls to the 21st call of a step by default, and resets on the next step", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "all", { trace });
    expect(LIMIT_DEFAULTS.ASKFOLIO_MAX_TOOL_CALLS_PER_STEP).toBe(20);
    trace.startStep();
    for (let i = 1; i <= 20; i += 1) {
      expect(errorOf(await call("list_files", {}, context)), `call ${i}`).toBeNull();
    }
    expect(await call("read_file", { path: "index.md" }, context)).toEqual({
      error: { code: "too_many_calls", message: TOOL_ERROR_MESSAGES.too_many_calls },
    });
    expect(TOOL_ERROR_MESSAGES.too_many_calls).toBe(
      "Too many tool calls in one step. Use the results you have, then continue.",
    );
    expect(errorOf(await call("search_files", { query: "x" }, context))?.code).toBe(
      "too_many_calls",
    );
    expect(trace.reads).toEqual([]);
    trace.startStep();
    expect(errorOf(await call("read_file", { path: "index.md" }, context))).toBeNull();
    expect(trace).toMatchObject({ toolCalls: 23, steps: 2 });
  });

  it("counts calls made before the first startStep in step 1", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "all", { trace, budgets: { maxToolCallsPerStep: 2 } });
    await call("list_files", {}, context);
    await call("list_files", {}, context);
    expect(errorOf(await call("list_files", {}, context))?.code).toBe("too_many_calls");
    expect(trace.steps).toBe(1);
  });
});

describe("tool-result bytes per turn", () => {
  it("answers budget_exhausted past the byte budget, sets the flag and keeps refusing", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "all", {
      trace,
      budgets: { toolResultMaxBytesPerTurn: 8192 },
    });
    const small = await call("read_file", { path: "projects/app/files/notes.txt" }, context);
    expect(errorOf(small)).toBeNull();
    expect(trace.resultBytes).toBe(serialisedBytes(small));
    expect(trace.budgetExhausted).toBe(false);

    const huge = await call("read_file", { path: "projects/big/files/wide.txt" }, context);
    expect(huge).toEqual({
      error: { code: "budget_exhausted", message: TOOL_ERROR_MESSAGES.budget_exhausted },
    });
    expect(TOOL_ERROR_MESSAGES.budget_exhausted).toBe(
      "No more tool results can be returned for this answer. Answer now with what you found.",
    );
    // D9: the message the model reads teaches it no word about a budget or a limit.
    expect(TOOL_ERROR_MESSAGES.budget_exhausted).not.toMatch(/\b(?:budgets?|limits?)\b/i);
    expect(trace.budgetExhausted).toBe(true);
    expect(trace.resultBytes).toBe(serialisedBytes(small));
    // The refused read is not a read, and later calls of the turn are refused too.
    expect(trace.reads.map((read) => read.path)).toEqual(["projects/app/files/notes.txt"]);
    expect(errorOf(await call("list_files", {}, context))?.code).toBe("budget_exhausted");
  });

  it("charges exactly up to the budget", async () => {
    const probe = await call("read_file", { path: "index.md" }, contextOf(snapshot(), "all"));
    const bytes = serialisedBytes(probe);
    const fits = contextOf(snapshot(), "all", { budgets: { toolResultMaxBytesPerTurn: bytes } });
    expect(await call("read_file", { path: "index.md" }, fits)).toEqual(probe);
    const over = contextOf(snapshot(), "all", {
      budgets: { toolResultMaxBytesPerTurn: bytes - 1 },
    });
    expect(errorOf(await call("read_file", { path: "index.md" }, over))?.code).toBe(
      "budget_exhausted",
    );
  });

  it("does not touch a project with an output it refused", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "all", {
      trace,
      budgets: { toolResultMaxBytesPerTurn: 100 },
    });
    const output = await call(
      "read_file",
      { path: "projects/demo-private/files/src/invoice.ts" },
      context,
    );
    expect(errorOf(output)?.code).toBe("budget_exhausted");
    expect(trace.touchedProjects.size).toBe(0);
  });
});

describe("trace", () => {
  it("records successful reads in order with their line ranges, and the call count", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "all", { trace });
    await call("read_file", { path: "projects/app/files/notes.txt", offset: 3, limit: 2 }, context);
    await call("read_file", { path: "projects/app/files/missing.txt" }, context);
    await call("read_file", { path: "/profile/PROFILE.md" }, context);
    await call("search_files", { query: "needle-app" }, context);
    expect(trace.reads).toEqual([
      {
        path: "projects/app/files/notes.txt",
        startLine: 3,
        endLine: 4,
        project: "app",
        tier: "public",
      },
      { path: "profile/PROFILE.md", startLine: 1, endLine: 11 },
    ]);
    expect(trace.toolCalls).toBe(4);
  });
});

describe("touched projects (validation-policy input)", () => {
  it("a search with no match in a private project does not touch it; one match does", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "project:demo-private", { trace });
    const none = (await call("search_files", { query: "no-such-text-anywhere" }, context)) as {
      matches: unknown[];
    };
    expect(none.matches).toEqual([]);
    expect(trace.touchedProjects.size).toBe(0);
    const one = (await call("search_files", { query: "totalCents" }, context)) as {
      matches: unknown[];
    };
    expect(one.matches.length).toBeGreaterThan(0);
    expect([...trace.touchedProjects]).toEqual([["demo-private", "private"]]);
  });

  it("a search matching only CARD.md or the profile touches nothing", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "all", { trace });
    const found = (await call("search_files", { query: "Demo private project" }, context)) as {
      matches: { path: string }[];
    };
    expect(found.matches.map((match) => match.path)).toContain("projects/demo-private/CARD.md");
    expect(found.matches.some((match) => match.path.includes("/files/"))).toBe(true);
    // README.md under files/ matches too: that is a touch; the card alone is not.
    expect([...trace.touchedProjects.keys()]).toEqual(["demo-private"]);
    const cardOnly = new TurnTrace();
    const scoped = contextOf(snapshot(), "all", { trace: cardOnly });
    await call("search_files", { query: "Card generated with the private prompt" }, scoped);
    await call("search_files", { query: "Jane Doe" }, scoped);
    expect(cardOnly.touchedProjects.size).toBe(0);
  });

  it("reading CARD.md does not touch; reading under files/ does", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "all", { trace });
    await call("read_file", { path: "projects/demo-private/CARD.md" }, context);
    await call("read_file", { path: "index.md" }, context);
    expect(trace.touchedProjects.size).toBe(0);
    await call("read_file", { path: "projects/demo-private/files/src/invoice.ts" }, context);
    await call("read_file", { path: "projects/demo-public/files/README.md" }, context);
    expect([...trace.touchedProjects]).toEqual([
      ["demo-private", "private"],
      ["demo-public", "public"],
    ]);
  });

  it("listing entries under files/ touches; listing the project directory does not", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "all", { trace });
    await call("list_files", { path: "projects/demo-private" }, context);
    await call("list_files", { path: "projects", depth: 2 }, context);
    expect(trace.touchedProjects.size).toBe(0);
    await call("list_files", { path: "projects/demo-private/files" }, context);
    expect([...trace.touchedProjects]).toEqual([["demo-private", "private"]]);
    // Three levels below projects/ reach inside files/: every project with files is touched.
    const deep = new TurnTrace();
    await call(
      "list_files",
      { path: "projects", depth: 3 },
      contextOf(snapshot(), "all", { trace: deep }),
    );
    expect(new Set(deep.touchedProjects.keys())).toEqual(
      new Set(["app", "app-secret", "big", "demo-private", "demo-public"]),
    );
  });

  it("fires onTouch once per project, before the tool result is returned", async () => {
    const events: string[] = [];
    const trace = new TurnTrace({
      onTouch: async (projectId, tier) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        events.push(`touch ${projectId} ${tier}`);
      },
    });
    const context = contextOf(snapshot(), "all", { trace });
    const tracked = async (name: Parameters<typeof call>[0], input: unknown) => {
      const output = await call(name, input, context);
      events.push(`result ${name}`);
      return output;
    };
    await tracked("read_file", { path: "projects/demo-private/CARD.md" });
    await tracked("search_files", { query: "totalCents" });
    await tracked("read_file", { path: "projects/demo-private/files/src/invoice.ts" });
    await tracked("list_files", { path: "projects/demo-public/files" });
    expect(events).toEqual([
      "result read_file",
      "touch demo-private private",
      "result search_files",
      "result read_file",
      "touch demo-public public",
      "result list_files",
    ]);
  });

  it("never touches a summary-only project, which has no files", async () => {
    const trace = new TurnTrace();
    const context = contextOf(snapshot(), "project:demo-summary", { trace });
    await call("list_files", { depth: 3 }, context);
    await call("search_files", { query: "logistics" }, context);
    await call("read_file", { path: "projects/demo-summary/CARD.md" }, context);
    expect(trace.touchedProjects.size).toBe(0);
  });
});

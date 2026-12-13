// The checks of `POST /v1/chat` before the stream opens (docs/03 §1, §2, §2.1, §6, §10): schema, normalisation and code-point limit, scope against
// the snapshot, and their place in the order of checks.

import { fixtureProjects } from "@askfolio/shared/node";
import { describe, expect, it } from "vitest";
import { useFixtureSnapshot } from "../tools/helpers.js";
import { chatHarness, eventOf, postChat, sessionOf } from "./helpers.js";

const snapshot = useFixtureSnapshot(fixtureProjects({ withPrivate: true }));

async function harness(env: Record<string, string> = {}) {
  return chatHarness(snapshot(), { steps: [{ text: "Ok." }], env });
}

describe("chat request checks", () => {
  it("answers invalid_scope for a scope string that fails the grammar or names no project", async () => {
    const h = await harness();
    for (const scope of ["project:", "Project:demo-public", "everything", "project:absent"]) {
      const response = await postChat(h, { scope, message: "Hi" });
      expect(response.status).toBe(400);
      expect(response.error?.code).toBe("invalid_scope");
    }
  });

  it("answers invalid_request for any other schema failure", async () => {
    const h = await harness();
    for (const body of [
      '{"message":"Hi"}',
      '{"scope":42,"message":"Hi"}',
      '{"scope":"project:","message":"Hi","extra":1}',
      '{"scope":"all","message":7}',
      '{"scope":"all","message":"Hi","conversationId":"c_short"}',
      "not json",
    ]) {
      const response = await postChat(h, body);
      expect(response.status).toBe(400);
      expect(response.error?.code).toBe("invalid_request");
    }
  });

  it("normalises the message: empty after normalisation is 400", async () => {
    const h = await harness();
    const empty = await postChat(h, { scope: "all", message: " \u0007\u0000 \t\n " });
    expect(empty.status).toBe(400);
    expect(empty.error?.code).toBe("invalid_request");
  });

  it("counts code points: at the limit passes, one more is 413", async () => {
    const h = await harness({ ASKFOLIO_MAX_MESSAGE_CHARS: "100" });
    const at = await postChat(h, { scope: "all", message: "😀".repeat(100) });
    expect(at.status).toBe(200);
    expect(eventOf(at.events, "done").data.status).toBe("ok");
    const over = await postChat(h, { scope: "all", message: "😀".repeat(101) });
    expect(over.status).toBe(413);
    expect(over.error?.code).toBe("payload_too_large");
    // Normalisation comes first: surrounding whitespace does not count.
    const padded = await postChat(h, { scope: "all", message: `  ${"a".repeat(100)}  ` });
    expect(padded.status).toBe(200);
  });

  it("checks the token before the body, and the scope before the concurrency slot", async () => {
    const h = await harness();
    const noToken = await postChat(h, '{"scope":"project:","message":""}', {});
    expect(noToken.status).toBe(401);
    const session = sessionOf();
    const grant = h.serviceState.slots.acquire(session.sessionId);
    const badScope = await postChat(h, { scope: "project:absent", message: "Hi" }, session.headers);
    expect(badScope.status).toBe(400);
    const busy = await postChat(h, { scope: "all", message: "Hi" }, session.headers);
    expect(busy.status).toBe(429);
    if (grant.ok) grant.release();
    // Refusals before admission consumed nothing.
    expect((await h.tables()).question_log).toEqual([]);
    expect((await h.tables()).rate_counters).toEqual([]);
  });
});

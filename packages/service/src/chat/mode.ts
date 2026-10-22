// The streaming policy of one chat turn (docs/02-architecture.md §8, docs/05-agent-runtime.md §6,
// AGENTS.md rule 6). In a `project:<id>` scope whose project is `private`, the turn is buffered
// from the start. In every other scope it streams text deltas until a tool call touches a private
// project's files; `onTouch` fires before that tool result is returned to the model (task 17), so
// the turn switches there, for the rest of the turn, and never switches back. From then on no
// `delta` is sent: text is held and goes through the validation layer, and only `progress` events
// precede the final `message`.
import { parseScope, type Tier } from "@askfolio/shared";
import type { ScopeView } from "../tools/index.js";

export type TurnModeName = "streamed" | "buffered";

export class TurnMode {
  #buffered: boolean;
  #switched = false;

  constructor(view: ScopeView) {
    const scope = parseScope(view.scope);
    this.#buffered = scope?.kind === "project" && view.version.tiers.get(scope.id) === "private";
  }

  /** The turn trace's touch listener: the first touch of a private project buffers the turn. */
  readonly onTouch = (_projectId: string, tier: Tier): void => {
    if (tier !== "private" || this.#buffered) return;
    this.#buffered = true;
    this.#switched = true;
  };

  /** `true` while text deltas may be sent to the visitor. */
  get streaming(): boolean {
    return !this.#buffered;
  }

  /** `true` once the turn switched from streamed to buffered (not when buffered from the start). */
  get switched(): boolean {
    return this.#switched;
  }

  /** `message.mode`: `buffered` for a turn buffered from the start or switched mid-turn. */
  get name(): TurnModeName {
    return this.#buffered ? "buffered" : "streamed";
  }
}

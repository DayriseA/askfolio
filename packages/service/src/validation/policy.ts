// The validation policy (docs/02-architecture.md §8, docs/05-agent-runtime.md §5.1, AGENTS.md
// rule 5): the judge applies when the scope is `project:<id>` and that project is `private`, or
// when the turn touched the `files/` of any `private` project. It never applies to `summary-only`
// projects, which have no files. Otherwise the answer is delivered without a judge call.
import { parseScope, type Scope, type Tier } from "@askfolio/shared";
import type { SnapshotVersion } from "../snapshot/version.js";

export type PolicyInput = {
  readonly scope: Scope;
  readonly version: Pick<SnapshotVersion, "tiers">;
  /** The turn trace's touched projects (docs/05 §3.5), with their tiers. */
  readonly touchedProjects: ReadonlyMap<string, Tier>;
};

function isPrivate(version: PolicyInput["version"], id: string, tier?: Tier): boolean {
  return tier === "private" || version.tiers.get(id) === "private";
}

/**
 * The private project ids of a turn, in order: the scope's project when it is private, then the
 * private projects the turn touched (first-touch order). `{IDS}` of the rewrite instruction.
 */
export function privateIdsOfTurn(input: PolicyInput): string[] {
  const ids: string[] = [];
  const parsed = parseScope(input.scope);
  if (parsed?.kind === "project" && isPrivate(input.version, parsed.id)) ids.push(parsed.id);
  for (const [id, tier] of input.touchedProjects) {
    if (isPrivate(input.version, id, tier) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** `true` when the answer must go through the pre-check and the judge before it is sent. */
export function judgeApplies(input: PolicyInput): boolean {
  return privateIdsOfTurn(input).length > 0;
}

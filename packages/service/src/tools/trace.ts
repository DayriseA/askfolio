// The turn trace (docs/05-agent-runtime.md §3.5): what the tools did during one turn. It records
// every successful `read_file` (virtual path and line range) in order, the number of tool calls
// and steps, the serialised bytes returned so far, whether the byte budget ran out, and the
// touched projects with their tiers, which drive the validation policy (docs/02 §7, §8) and the
// streaming switch (docs/05 §6). Sources (§7) and the question log are built from it.
//
// A project is touched when `read_file` returns content under `projects/<id>/files/`, when
// `search_files` returns at least one match there, or when `list_files` returns entries under it;
// `CARD.md` never counts. The paths `search_files` returned matches in are kept too (the evidence files
// a job-offer report may name, docs/09 §4.4). `onTouch` fires once per project, on its first touch, before the tool
// result that touched it is returned to the model.
import type { Tier, ToolError } from "@askfolio/shared";
import type { ViewProject } from "./scope-view.js";

export type ReadRecord = {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly project?: string;
  readonly tier?: Tier;
};

/** What a tool implementation hands back to the shared wrapper of `index.ts`. */
export type ToolOutcome<T> = {
  readonly output: T | ToolError;
  /** Projects this output touches, applied only when the output is returned. */
  readonly touches?: readonly ViewProject[];
  /** The `read_file` window this output returns. */
  readonly read?: ReadRecord;
  /** The file paths of the `search_files` matches this output returns. */
  readonly matched?: readonly string[];
};

export type TouchListener = (projectId: string, tier: Tier) => void | Promise<void>;

export class TurnTrace {
  readonly #onTouch: TouchListener | undefined;
  readonly #reads: ReadRecord[] = [];
  readonly #matched = new Set<string>();
  readonly #touched = new Map<string, Tier>();
  #toolCalls = 0;
  #steps = 0;
  #callsInStep = 0;
  #resultBytes = 0;
  #budgetExhausted = false;
  #toolsClosed = false;

  constructor(options: { readonly onTouch?: TouchListener } = {}) {
    this.#onTouch = options.onTouch;
  }

  /** Successful `read_file` windows, in call order. */
  get reads(): readonly ReadRecord[] {
    return this.#reads;
  }

  /** Virtual file paths `search_files` returned matches in, in first-match order. */
  get matchedPaths(): ReadonlySet<string> {
    return this.#matched;
  }

  /** Touched project ids with their tiers, in first-touch order. */
  get touchedProjects(): ReadonlyMap<string, Tier> {
    return this.#touched;
  }

  /** Tool calls received this turn, refused ones included. */
  get toolCalls(): number {
    return this.#toolCalls;
  }

  /** Steps started; a call before the first `startStep` starts step 1. */
  get steps(): number {
    return this.#steps;
  }

  /** Tool calls received in the current step. */
  get callsInStep(): number {
    return this.#callsInStep;
  }

  /** Serialised bytes of the tool outputs returned this turn. */
  get resultBytes(): number {
    return this.#resultBytes;
  }

  /** Set once a call got `budget_exhausted`: the loop forces the next step to answer (task 18). */
  get budgetExhausted(): boolean {
    return this.#budgetExhausted;
  }

  /** Starts a model step; the tool loop calls it before each step (`prepareStep`, S79). */
  startStep(): void {
    this.#steps += 1;
    this.#callsInStep = 0;
  }

  /** Counts a call; returns the number of calls of the current step, this one included. */
  recordCall(): number {
    if (this.#steps === 0) this.#steps = 1;
    this.#toolCalls += 1;
    this.#callsInStep += 1;
    return this.#callsInStep;
  }

  addResultBytes(bytes: number): void {
    this.#resultBytes += bytes;
  }

  markBudgetExhausted(): void {
    this.#budgetExhausted = true;
  }

  /**
   * Set when the loop forces an answer (docs/05 §4): every later call gets `budget_exhausted` and
   * reads nothing, as after the byte ceiling, without being counted as that ceiling.
   */
  get toolsClosed(): boolean {
    return this.#toolsClosed;
  }

  closeTools(): void {
    this.#toolsClosed = true;
  }

  /** Adds a touched project; the first touch of a project awaits `onTouch`. */
  async touch(project: ViewProject): Promise<void> {
    if (this.#touched.has(project.id)) return;
    this.#touched.set(project.id, project.tier);
    await this.#onTouch?.(project.id, project.tier);
  }

  recordRead(read: ReadRecord): void {
    this.#reads.push(Object.freeze({ ...read }));
  }

  /** Records the file paths of returned search matches (job-offer evidence, docs/09 §4.4). */
  recordMatches(paths: readonly string[]): void {
    for (const path of paths) this.#matched.add(path);
  }
}

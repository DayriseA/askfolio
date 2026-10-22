// @vitest-environment edge-runtime
/// <reference types="vite/client" />
// Access control (task 06 criterion 1, docs/06 §7.1, AGENTS.md rule 17): the functions are
// enumerated from the modules of `convex/` (loaded with `import.meta.glob`, not from the generated
// `api` object, which is a proxy), never listed by hand. Every public one rejects a call without
// `secret`, with a wrong one, and on a deployment without a valid `ASKFOLIO_STATE_SECRET`, with
// `ConvexError` `state_unauthorized`, before its handler writes anything. Retention is internal;
// there is no HTTP action and no action at all.
import { existsSync } from "node:fs";
import { getFunctionName, makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { describe, expect, test, vi } from "vitest";
import { secretsEqual } from "../../convex/lib/guard.js";
import { stateFunctions } from "../../src/convex-functions.js";
import { STATE_UNAUTHORIZED } from "../../src/errors.js";
import { makeConvex, readTables, SECRET, type TestConvex } from "./harness.js";

/** A registered Convex function, as `convex/server` builds it. */
type Registered = {
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
  isHttp?: boolean;
  isPublic?: boolean;
  isInternal?: boolean;
  exportArgs(): string;
};

type FunctionInfo = {
  name: string;
  kind: "query" | "mutation" | "action" | "http";
  public: boolean;
};

const loaded: Record<string, Record<string, unknown>> = import.meta.glob(
  ["../../convex/**/*.ts", "!../../convex/_generated/**", "!../../convex/**/*.d.ts"],
  { eager: true },
);

function isRegistered(value: unknown): value is Registered {
  if (typeof value !== "function") return false;
  const fn = value as unknown as Registered;
  return Boolean(fn.isQuery || fn.isMutation || fn.isAction || fn.isHttp);
}

const functions: (FunctionInfo & { registered: Registered })[] = Object.entries(loaded).flatMap(
  ([path, module]) => {
    const modulePath = path.replace(/^\.\.\/\.\.\/convex\//, "").replace(/\.ts$/, "");
    return Object.entries(module)
      .filter(([, value]) => isRegistered(value))
      .map(([exportName, value]) => {
        const registered = value as unknown as Registered;
        const kind = registered.isQuery
          ? "query"
          : registered.isMutation
            ? "mutation"
            : registered.isAction
              ? "action"
              : "http";
        return {
          name: `${modulePath}:${exportName}`,
          kind,
          public: registered.isPublic === true,
          registered,
        } as const;
      });
  },
);
const publicFunctions = functions.filter((fn) => fn.public);

/** A `v` validator in its exported JSON form. */
type ValidatorJson =
  | { type: "object"; value: Record<string, { fieldType: ValidatorJson; optional: boolean }> }
  | { type: "union"; value: ValidatorJson[] }
  | { type: "array"; value: ValidatorJson }
  | { type: "literal"; value: unknown }
  | { type: "record" | "string" | "number" | "bigint" | "boolean" | "null" | "bytes" | "any" };

/** The smallest value a validator accepts: required fields only, first union member. */
function sample(validator: ValidatorJson): unknown {
  switch (validator.type) {
    case "object":
      return Object.fromEntries(
        Object.entries(validator.value)
          .filter(([, field]) => !field.optional)
          .map(([name, field]) => [name, sample(field.fieldType)]),
      );
    case "union":
      return sample(validator.value[0] as ValidatorJson);
    case "array":
      return [];
    case "literal":
      return validator.value;
    case "record":
      return {};
    case "string":
      return "x";
    case "number":
      return 0;
    case "bigint":
      return 0n;
    case "boolean":
      return false;
    case "null":
    case "any":
      return null;
    case "bytes":
      return new ArrayBuffer(0);
  }
}

function argsOf(fn: { registered: Registered }): ValidatorJson {
  return JSON.parse(fn.registered.exportArgs()) as ValidatorJson;
}

async function call(t: TestConvex, fn: FunctionInfo, args: unknown): Promise<unknown> {
  type Call = (reference: unknown, args: unknown) => Promise<unknown>;
  const reference = makeFunctionReference(fn.name);
  return fn.kind === "query"
    ? (t.query as Call)(reference, args)
    : (t.mutation as Call)(reference, args);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => "resolved",
    (error: unknown) => error,
  );
}

function expectUnauthorized(error: unknown, name: string): void {
  expect(error, name).toBeInstanceOf(ConvexError);
  expect((error as ConvexError<{ code: string }>).data, name).toEqual({
    code: STATE_UNAUTHORIZED,
  });
}

describe("function enumeration", () => {
  test("finds the functions of every module", () => {
    expect(Object.keys(loaded).length).toBeGreaterThanOrEqual(13);
    expect(publicFunctions.map((fn) => fn.name).sort()).toEqual([
      "health:ping",
      "question_log:exportPage",
      "question_log:observe",
      "salts:daily",
      "sessions:create",
      "spend:budget",
      "spend:record",
      "spend:replayDegraded",
      "turns:admit",
      "turns:finish",
    ]);
  });

  test("has no action, no HTTP action and no HTTP router", () => {
    expect(functions.filter((fn) => fn.kind === "action" || fn.kind === "http")).toEqual([]);
    expect(existsSync(new URL("../../convex/http.ts", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../../convex/http.js", import.meta.url))).toBe(false);
    for (const module of Object.values(loaded)) {
      expect((module.default as { isRouter?: boolean } | undefined)?.isRouter).not.toBe(true);
    }
  });

  test("every function is public or internal; the internal ones are the retention's", () => {
    for (const fn of functions) {
      expect(fn.registered.isPublic === true || fn.registered.isInternal === true, fn.name).toBe(
        true,
      );
    }
    expect(functions.filter((fn) => !fn.public).map((fn) => fn.name)).toEqual(["retention:run"]);
  });

  test("the client's function table names every public function with its kind", () => {
    const declared = Object.entries(stateFunctions).map(([operation, reference]) => ({
      operation,
      name: getFunctionName(reference),
    }));
    expect(declared.map((entry) => entry.name).sort()).toEqual(
      publicFunctions.map((fn) => fn.name).sort(),
    );
    const queries = new Set(
      publicFunctions.filter((fn) => fn.kind === "query").map((fn) => fn.name),
    );
    expect(
      declared.filter((entry) => queries.has(entry.name)).map((entry) => entry.operation),
    ).toEqual(["budgetState", "ping", "exportQuestionLog"]);
  });

  test("every public function takes an optional string `secret`", () => {
    for (const fn of publicFunctions) {
      const args = argsOf(fn);
      expect(args.type, fn.name).toBe("object");
      if (args.type === "object") {
        expect(args.value.secret, fn.name).toEqual({
          fieldType: { type: "string" },
          optional: true,
        });
      }
    }
  });
});

describe.each(publicFunctions)("$name", (fn) => {
  const valid = sample(argsOf(fn)) as Record<string, unknown>;

  test("rejects a call without `secret` or with a wrong one, and writes nothing", async () => {
    const t = makeConvex();
    const wrong = [
      undefined,
      "",
      "wrong",
      `${SECRET.slice(0, -1)}X`, // same length, last character differs
      `X${SECRET.slice(1)}`, // same length, first character differs
      `${SECRET}x`,
      SECRET.slice(0, -1),
    ];
    for (const secret of wrong) {
      const args = secret === undefined ? valid : { ...valid, secret };
      expectUnauthorized(await rejection(call(t, fn, args)), `${fn.name} secret=${secret}`);
    }
    const tables = await readTables(t);
    expect(Object.values(tables).every((rows) => rows.length === 0)).toBe(true);
  });

  test("rejects every call on a deployment without a valid ASKFOLIO_STATE_SECRET", async () => {
    const t = makeConvex();
    vi.stubEnv("ASKFOLIO_STATE_SECRET", "");
    expectUnauthorized(await rejection(call(t, fn, { ...valid, secret: "" })), fn.name);
    expectUnauthorized(await rejection(call(t, fn, { ...valid, secret: SECRET })), fn.name);
    vi.stubEnv("ASKFOLIO_STATE_SECRET", "short-secret");
    expectUnauthorized(await rejection(call(t, fn, { ...valid, secret: "short-secret" })), fn.name);
  });

  test("lets the right secret through to the handler", async () => {
    const t = makeConvex();
    const error = await rejection(call(t, fn, { ...valid, secret: SECRET }));
    const code = error instanceof ConvexError ? (error.data as { code?: string }).code : null;
    expect(code, fn.name).not.toBe(STATE_UNAUTHORIZED);
  });
});

describe("secretsEqual", () => {
  test("compares length, then every character", () => {
    expect(secretsEqual(SECRET, SECRET)).toBe(true);
    expect(secretsEqual(SECRET, `${SECRET}x`)).toBe(false);
    expect(secretsEqual("", "")).toBe(true);
    expect(secretsEqual("a", "")).toBe(false);
    for (let index = 0; index < SECRET.length; index += 1) {
      const changed = `${SECRET.slice(0, index)}#${SECRET.slice(index + 1)}`;
      expect(secretsEqual(changed, SECRET), `index ${index}`).toBe(false);
    }
  });
});

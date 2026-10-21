// The configuration schemas against the tables of docs/10-configuration-reference.md.
import { describe, expect, test } from "vitest";
import {
  CONFIG_DEFAULTS,
  cliEnvSchema,
  convexEnvSchema,
  DEVELOPMENT_DEFAULTS,
  LIMIT_SPECS,
  serviceEnvSchema,
} from "../src/index.js";
import { readDoc, section, tableRows, variableNames } from "./docs.js";

const doc = readDoc("10-configuration-reference.md");
const serviceAndCli = [section(doc, "## 1."), section(doc, "## 2."), section(doc, "## 3.")].join(
  "\n",
);
const convex = section(doc, "## 4.");

function tableNames(text: string): Set<string> {
  return new Set(tableRows(text).flatMap((row) => variableNames(row.join(" | "))));
}

/** Rows whose first cell is exactly one variable, keyed by that variable. */
function rowsByVariable(text: string): Map<string, { type: string; defaultValue: string }> {
  const rows = new Map<string, { type: string; defaultValue: string }>();
  for (const row of tableRows(text)) {
    const match = /^`(ASKFOLIO_[A-Z0-9_]+)`$/.exec(row[0] ?? "");
    if (match?.[1] !== undefined) {
      rows.set(match[1], { type: row[1] ?? "", defaultValue: row[2] ?? "" });
    }
  }
  return rows;
}

describe("variable names", () => {
  test("the service and CLI schemas know exactly the variables of docs/10 §1-§3", () => {
    const known = new Set([
      ...Object.keys(serviceEnvSchema.shape),
      ...Object.keys(cliEnvSchema.shape),
    ]);
    expect([...known].sort()).toEqual([...tableNames(serviceAndCli)].sort());
  });

  test("convexEnvSchema knows exactly the variables of docs/10 §4", () => {
    expect(Object.keys(convexEnvSchema.shape).sort()).toEqual([...tableNames(convex)].sort());
  });
});

describe("defaults and ranges", () => {
  const rows = new Map([...rowsByVariable(serviceAndCli), ...rowsByVariable(convex)]);

  test("every numeric variable has the documented default and range", () => {
    const numeric = [...rows].filter(([, row]) => /^(int|decimal)\b/.test(row.type));
    expect(numeric.map(([name]) => name).sort()).toEqual(Object.keys(LIMIT_SPECS).sort());
    for (const [name, row] of numeric) {
      const spec = LIMIT_SPECS[name as keyof typeof LIMIT_SPECS];
      const type = /^(int|decimal) (?:([\d.]+)–([\d.]+)|≥ ([\d.]+))$/.exec(row.type);
      expect(type, `${name} type "${row.type}"`).not.toBeNull();
      expect(spec.integer, name).toBe(type?.[1] === "int");
      expect(spec.min, name).toBe(Number(type?.[2] ?? type?.[4]));
      expect(spec.max, name).toBe(
        type?.[3] === undefined ? Number.MAX_SAFE_INTEGER : Number(type[3]),
      );
      const defaultValue = /^`([\d.]+)`/.exec(row.defaultValue);
      expect(defaultValue, `${name} default "${row.defaultValue}"`).not.toBeNull();
      expect(spec.default, name).toBe(Number(defaultValue?.[1]));
    }
  });

  test("every other default is the documented one", () => {
    for (const [name, value] of Object.entries(CONFIG_DEFAULTS)) {
      expect(rows.get(name)?.defaultValue, name).toBe(`\`${value}\``);
    }
    for (const [name, value] of Object.entries(DEVELOPMENT_DEFAULTS)) {
      expect(rows.get(name)?.defaultValue, name).toBe(`dev: \`${value}\``);
    }
  });
});

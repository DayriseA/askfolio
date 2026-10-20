import { expect, test } from "vitest";
import { PACKAGE_NAME } from "./index.js";

test("exports the package name", () => {
  expect(PACKAGE_NAME).toBe("@askfolio/service");
});

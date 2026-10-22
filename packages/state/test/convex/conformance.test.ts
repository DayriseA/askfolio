// @vitest-environment edge-runtime
// The conformance suite of task 05, unchanged, against ConvexStateStore over convex-test
// (task 06 criterion 2).
import { describeStateStoreConformance } from "../conformance/index.js";
import { makeConvexHarness } from "./harness.js";

describeStateStoreConformance("ConvexStateStore over convex-test", makeConvexHarness);

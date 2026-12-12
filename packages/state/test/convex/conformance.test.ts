// @vitest-environment edge-runtime
// The conformance suite, unchanged, against ConvexStateStore over convex-test.
import { describeStateStoreConformance } from "../conformance/index.js";
import { makeConvexHarness } from "./harness.js";

describeStateStoreConformance("ConvexStateStore over convex-test", makeConvexHarness);

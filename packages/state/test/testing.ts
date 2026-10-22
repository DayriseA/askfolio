// `@askfolio/state/testing`: the test harnesses other packages' tests reuse (the CLI's
// `log export` tests, task 13; the service's degraded-mode tests, task 16): the convex-test
// deployment of `convex/` with its two-method caller and its tables, and the input fixtures of the
// conformance harness. Test-only: the subpath is exported
// under the `askfolio-source` condition alone (Vitest and `tsc` resolve it; Node does not), and
// `test/` is not in the package's `files`, so it is never shipped. It needs Vite
// (`import.meta.glob`) and `convex-test`, a development dependency of this package.
export {
  admitInput,
  conversationId,
  createSessionInput,
  finishInput,
  GENEROUS,
  ipHash,
  questionLogRow,
  sessionId,
  spendRow,
  T0,
} from "./conformance/harness.js";
export {
  CONVEX_TRANSACTION_LIMITS,
  type MakeConvexOptions,
  makeConvex,
  readTables,
  SECRET,
  type TestConvex,
  testCaller,
} from "./convex/harness.js";

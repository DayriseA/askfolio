// `@askfolio/shared/testing`: the test support other packages' tests reuse: the readers of the
// specification in docs/ and the temporary directories that may be made read-only. Test-only: the
// subpath is exported under the `askfolio-source` condition alone (Vitest and `tsc` resolve it;
// Node does not), and `test/` is not in the package's `files`, so it is never shipped.
export {
  between,
  codeRows,
  fencedBlocks,
  readDoc,
  section,
  tableRows,
  variableNames,
} from "./docs.js";
export { makeReadOnly, temporaryDirectories } from "./temporary.js";

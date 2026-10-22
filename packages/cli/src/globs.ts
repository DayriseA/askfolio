// Owner globs (`include`, `exclude`, `defaults.exclude`; docs/04-snapshot-and-manifest.md §1.3):
// picomatch semantics, case-sensitive, `dot: true`, matched against POSIX paths relative to the
// repository root. `strictBrackets` makes an unbalanced bracket, brace or parenthesis a compile
// error instead of a literal character. Validation and the filter (task 08) use the same options.
import picomatch from "picomatch";

export const GLOB_OPTIONS: picomatch.PicomatchOptions = Object.freeze({
  dot: true,
  nocase: false,
  strictBrackets: true,
});

/** A matcher for `glob`; throws when the glob does not compile. */
export function compileGlob(glob: string): (path: string) => boolean {
  return picomatch(glob, GLOB_OPTIONS);
}

/** `true` when `glob` compiles. */
export function isValidGlob(glob: string): boolean {
  try {
    compileGlob(glob);
    return true;
  } catch {
    return false;
  }
}

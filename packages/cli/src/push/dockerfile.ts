// The owner image Dockerfile (docs/04-snapshot-and-manifest.md §9.1): exactly three
// instructions, `FROM` the generic image, `ADD` of the archive at `/snapshot/`, and the two labels.
// Every value written into it is checked first, so nothing the owner passes can add an
// instruction.
import { PUSH_ID_PATTERN, SNAPSHOT_VERSION_PATTERN } from "@askfolio/shared";
import { usageError } from "../errors.js";

/** Longest `--base-image` reference accepted. */
export const MAX_IMAGE_REFERENCE_CHARS = 255;
/** Characters of a Docker image reference (`name[:tag][@digest]`), checked before any use. */
const IMAGE_REFERENCE = /^[A-Za-z0-9][\w.\-/:@]*$/;

/** Fails with a usage error (exit 2) unless `reference` is a plausible Docker image reference. */
export function checkImageReference(reference: string): string {
  if (reference.length > MAX_IMAGE_REFERENCE_CHARS || !IMAGE_REFERENCE.test(reference)) {
    throw usageError(
      `--base-image ${JSON.stringify(reference)} is not a Docker image reference (name[:tag][@digest])`,
    );
  }
  return reference;
}

export function renderDockerfile(
  baseImage: string,
  snapshotVersion: string,
  pushId: string,
): string {
  checkImageReference(baseImage);
  if (!SNAPSHOT_VERSION_PATTERN.test(snapshotVersion) || !PUSH_ID_PATTERN.test(pushId)) {
    throw new Error("invalid snapshot version or push id");
  }
  return [
    `FROM ${baseImage}`,
    "ADD snapshot.tar /snapshot/",
    `LABEL io.askfolio.snapshot-version="${snapshotVersion}" io.askfolio.push-id="${pushId}"`,
    "",
  ].join("\n");
}

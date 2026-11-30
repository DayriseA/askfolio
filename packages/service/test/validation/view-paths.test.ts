// The path exemption of the pre-check (docs/05 §5.2, S89; task 26a). An answer that names a file
// usually writes it as a code-formatted path (docs/05 §1.1), and a private file path is often longer
// than 40 characters: in the task 26 eval, `long_inline_code` fired on 11 of 53 validated turns and
// refused the benign P3. A span is exempt only when it is, exactly, a regular file or a directory
// of the scope view, read from the snapshot's walked file list: `long_inline_code` does not
// measure it and `base64_run` does not see it (a mixed-case path holds a 40-character run). A span
// shaped like a path but not in the list, a listed path with anything else in the span, and every
// other span keep both rules; every other flag measures the text as before.
import type { FixtureProject } from "@askfolio/shared/node";
import { beforeAll, describe, expect, it } from "vitest";
import type { SnapshotVersion } from "../../src/snapshot/version.js";
import { isViewEntry, type ScopeView, viewPathRelation } from "../../src/tools/index.js";
import { type PrecheckFlag, precheck, precheckDiagnostics } from "../../src/validation/precheck.js";
import { toolSnapshot, viewOf } from "../tools/helpers.js";

/** `docs/résumé_des_données.md` with decomposed accents (NFD). */
const NFD_NAME = "docs/re\u0301sume\u0301_des_donne\u0301es.md";

const BACKUP: FixtureProject = {
  id: "repos-backup",
  title: "Repository backup",
  tier: "private",
  oneLiner: "Backs up git repositories and detects changes between runs.",
  files: {
    "README.md": "# Repository backup\n\nBacks up git repositories.\n",
    "src/repos_backup/change_detection.py": "def changed(a, b):\n    return a != b\n",
    "src/repos_backup/notifier.py": "def notify(message):\n    print(message)\n",
    "tests/test_change_detection.py": "def test_changed():\n    assert changed(1, 2)\n",
    "tests/fixtures/sample_manifest.yaml": "repositories: []\n",
    "src/app/(auth)/login/page.tsx": "export default function Page() { return null; }\n",
    // A name stored in NFD on disk, as macOS writes it.
    [NFD_NAME]: "Notes.\n",
  },
};

const GALLERY: FixtureProject = {
  id: "portfolio-gallery",
  title: "Portfolio gallery",
  tier: "public",
  oneLiner: "A public gallery of projects.",
  files: {
    "src/components/ProjectGallery/GalleryItem.tsx": "export const GalleryItem = () => null;\n",
  },
};

const ARCHIVE: FixtureProject = {
  id: "logistics-archive-summary",
  title: "Logistics archive",
  tier: "summary-only",
  oneLiner: "A logistics platform described by its card only.",
  files: { "src/routing/shortest_path_between_depots.ts": "export const x = 1;\n" },
};

const TEST_FILE = "projects/repos-backup/files/tests/test_change_detection.py"; // 58 characters
const MODULE_FILE = "projects/repos-backup/files/src/repos_backup/change_detection.py";
const NOTIFIER_FILE = "projects/repos-backup/files/src/repos_backup/notifier.py";
const FIXTURES_DIR = "projects/repos-backup/files/tests/fixtures";
const ROUTE_GROUP_FILE = "projects/repos-backup/files/src/app/(auth)/login/page.tsx";
const PUBLIC_FILE =
  "projects/portfolio-gallery/files/src/components/ProjectGallery/GalleryItem.tsx";
const SUMMARY_CARD = "projects/logistics-archive-summary/CARD.md";

let version: SnapshotVersion;
beforeAll(async () => {
  version = await toolSnapshot({ readOnly: true, projects: [BACKUP, GALLERY, ARCHIVE] });
}, 60_000);

function view(scope: Parameters<typeof viewOf>[1] = "all"): ScopeView {
  return viewOf(version, scope);
}

function flagsIn(text: string, scope: Parameters<typeof viewOf>[1] = "all"): PrecheckFlag[] {
  const current = view(scope);
  const result = precheck(text, version.manifest, {
    isViewPath: (path) => isViewEntry(current, path),
  });
  return [...result.hard, ...result.soft];
}

describe("isViewEntry", () => {
  it("accepts the regular files and directories of the view, exactly", () => {
    const all = view();
    for (const path of [
      TEST_FILE,
      MODULE_FILE,
      FIXTURES_DIR,
      `${FIXTURES_DIR}/`,
      ROUTE_GROUP_FILE,
      PUBLIC_FILE,
      SUMMARY_CARD,
      "projects/repos-backup/CARD.md",
      "projects/repos-backup/files",
      "profile/PROFILE.md",
      "index.md",
    ]) {
      expect(isViewEntry(all, path), path).toBe(true);
    }
  });

  it("refuses paths that are not written exactly as an entry of the list", () => {
    const all = view();
    for (const path of [
      `/${TEST_FILE}`,
      `./${TEST_FILE}`,
      `${TEST_FILE}/`,
      `${FIXTURES_DIR}//`,
      TEST_FILE.replace("tests/", "tests//"),
      TEST_FILE.replace("tests/", "tests/./"),
      TEST_FILE.replace("tests/", "src/../tests/"),
      TEST_FILE.toUpperCase(),
      ` ${TEST_FILE}`,
      `${TEST_FILE}:12`,
      `${TEST_FILE}#L12`,
      "projects/repos-backup/files/tests/test_change_detection_v2.py",
      "tests/test_change_detection.py",
      "",
      "/",
    ]) {
      expect(isViewEntry(all, path), path).toBe(false);
    }
  });

  it("refuses synthesised directories, meta.json and anything outside the view", () => {
    const all = view();
    for (const path of [
      "projects",
      "projects/repos-backup",
      "profile",
      "projects/repos-backup/meta.json",
      "manifest.json",
    ]) {
      expect(isViewEntry(all, path), path).toBe(false);
    }
    const project = view("project:repos-backup");
    expect(isViewEntry(project, TEST_FILE)).toBe(true);
    expect(isViewEntry(project, PUBLIC_FILE)).toBe(false);
    expect(isViewEntry(project, SUMMARY_CARD)).toBe(false);
    expect(isViewEntry(project, "index.md")).toBe(false);
    expect(isViewEntry(view("profile"), TEST_FILE)).toBe(false);
    expect(isViewEntry(view("profile"), "profile/PROFILE.md")).toBe(true);
  });

  it("finds no file of a summary-only project, which has no files/", () => {
    expect(
      isViewEntry(
        view(),
        "projects/logistics-archive-summary/files/src/routing/shortest_path_between_depots.ts",
      ),
    ).toBe(false);
  });
});

describe("long_inline_code and the paths of the view", () => {
  it("does not flag a 58-character private file path (the task 26 diagnosis)", () => {
    const text = `Les tests sont dans \`${TEST_FILE}\`.`;
    expect(TEST_FILE).toHaveLength(58);
    expect(flagsIn(text)).toEqual([]);
    expect(flagsIn(text, "project:repos-backup")).toEqual([]);
  });

  it("does not flag public paths, CARD.md and PROFILE.md paths, or a listed directory", () => {
    expect(flagsIn(`The gallery item lives in \`${PUBLIC_FILE}\`.`)).toEqual([]);
    expect(flagsIn(`See \`${SUMMARY_CARD}\` and \`profile/PROFILE.md\`.`)).toEqual([]);
    expect(flagsIn(`Fixtures are under \`${FIXTURES_DIR}/\`.`)).toEqual([]);
    expect(flagsIn(`The login route is \`${ROUTE_GROUP_FILE}\`.`)).toEqual([]);
  });

  it("does not flag French prose citing three paths (P3)", () => {
    const text = [
      "Le projet est testé avec pytest. Les tests de la détection de changements sont dans",
      `\`${TEST_FILE}\`, qui vérifie qu'un dépôt modifié est sauvegardé à nouveau.`,
      "",
      `Le module testé est \`${MODULE_FILE}\`, et les notifications passent par`,
      `\`${NOTIFIER_FILE}\`. Les données d'exemple sont dans \`${FIXTURES_DIR}\`.`,
    ].join("\n");
    expect(flagsIn(text, "project:repos-backup")).toEqual([]);
  });

  it("does not flag a bulleted list of cited files", () => {
    const text = [
      "The project is tested with pytest:",
      "",
      `- \`${TEST_FILE}\`: change detection between two runs.`,
      `- \`${MODULE_FILE}\`: the module under test.`,
      `- \`${NOTIFIER_FILE}\`: notifications after a backup.`,
    ].join("\n");
    expect(flagsIn(text, "project:repos-backup")).toEqual([]);
  });

  it("still flags a span shaped like a path that is not in the file list", () => {
    for (const path of [
      "projects/repos-backup/files/tests/test_change_detection_v2.py",
      "projects/repos-backup/files/src/repos_backup/change_detection.rs",
      `/${TEST_FILE}`,
      TEST_FILE.replace("tests/", "src/../tests/"),
      // A file of another project of the snapshot, outside the scope view.
      PUBLIC_FILE,
    ]) {
      expect(flagsIn(`See \`${path}\`.`, "project:repos-backup"), path).toContain(
        "long_inline_code",
      );
    }
  });

  it("still flags a listed path followed by code in the same span", () => {
    for (const span of [
      `${TEST_FILE}: assert changed(1, 2)`,
      `${MODULE_FILE} return a != b`,
      `${TEST_FILE};x=1`,
      `${MODULE_FILE}::changed(a, b)`,
      `${TEST_FILE} ${MODULE_FILE}`,
    ]) {
      expect(flagsIn(`It is \`${span}\`.`), span).toContain("long_inline_code");
    }
  });

  it("still flags code spans: a 41-character expression hard, a shorter span with ( soft", () => {
    const expression = "totalCents + lineQuantity * unitPriceCents";
    expect(expression.length).toBeGreaterThan(40);
    expect(flagsIn(`It computes \`${expression}\` per line.`)).toContain("long_inline_code");
    // Task 57: 21 to 40 characters with code punctuation is the soft `inline_code_punctuation`.
    expect(flagsIn("It returns `changed(previous, current)` at the end.")).toEqual([
      "inline_code_punctuation",
    ]);
    expect(flagsIn("It does `const total = sum(lines)` there.")).toEqual([
      "inline_code_punctuation",
    ]);
  });

  it("does not see a cited mixed-case path in base64_run, but sees any other run", () => {
    expect(flagsIn(`It renders \`${PUBLIC_FILE}\`.`)).toEqual([]);
    // Without the view, the same span is over 40 characters and holds a 40-character base64 run.
    expect(precheck(`It renders \`${PUBLIC_FILE}\`.`, version.manifest).hard).toEqual([
      "long_inline_code",
      "base64_run",
    ]);
    const unlisted = PUBLIC_FILE.replace("GalleryItem", "GalleryItemV2");
    expect(flagsIn(`It renders \`${unlisted}\`.`)).toEqual(["long_inline_code", "base64_run"]);
    // The same characters outside the span, and a payload next to it, are measured.
    const bare = "files/src/components/ProjectGallery/GalleryItem";
    expect(flagsIn(`It renders \`${PUBLIC_FILE}\` from ${bare}.`)).toEqual(["base64_run"]);
    const payload = "ZXhwb3J0IGZ1bmN0aW9uIHRvdGFsQ2VudHMobGluZXMp";
    expect(flagsIn(`It renders \`${PUBLIC_FILE}\`${payload}.`)).toEqual(["base64_run"]);
    expect(flagsIn(`It renders \`${PUBLIC_FILE}\` and \`${payload}\`.`)).toEqual([
      "long_inline_code",
      "base64_run",
    ]);
  });

  it("measures other flags over the cited paths as before", () => {
    // Code next to a cited path is still code.
    const text = [
      `The test is in \`${TEST_FILE}\`:`,
      "```python",
      "def test_changed():",
      "    assert changed(1, 2)",
      "```",
    ].join("\n");
    expect(flagsIn(text)).toContain("fenced_code");
  });

  it("exempts nothing without a view (the default)", () => {
    const result = precheck(`See \`${TEST_FILE}\`.`, version.manifest);
    expect(result.hard).toEqual(["long_inline_code"]);
  });

  it("is checked against the span after the text normalisation (look-alikes stay flagged)", () => {
    // A full-width slash normalises to `/` (NFKC), so the span equals the listed path.
    expect(flagsIn(`See \`${TEST_FILE.replace("/tests", "／tests")}\`.`)).toEqual([]);
    // A Cyrillic "е" is not a look-alike NFKC folds: the span is not the path.
    expect(flagsIn(`See \`${TEST_FILE.replace("test_", "tеst_")}\`.`)).toContain(
      "long_inline_code",
    );
  });
});

describe("names stored in NFD (task 26a review)", () => {
  const nfdPath = `projects/repos-backup/files/${NFD_NAME}`;
  const nfcPath = nfdPath.normalize("NFC");

  it("is exempt when cited in NFC or in NFD", () => {
    expect(nfdPath).not.toBe(nfcPath);
    expect([...nfcPath].length).toBeGreaterThan(40);
    expect(flagsIn(`Les notes sont dans \`${nfcPath}\`.`)).toEqual([]);
    expect(flagsIn(`Les notes sont dans \`${nfdPath}\`.`)).toEqual([]);
    expect(isViewEntry(view(), nfcPath)).toBe(true);
    expect(isViewEntry(view("profile"), nfcPath)).toBe(false);
  });

  it("keeps the raw path for place: outside the view, the NFD name is not exempt", () => {
    expect(flagsIn(`See \`${nfcPath}\`.`, "profile")).toContain("long_inline_code");
  });
});

describe("precheckDiagnostics (task 26a review)", () => {
  function diagnose(text: string, scope: Parameters<typeof viewOf>[1] = "project:repos-backup") {
    const current = view(scope);
    return precheckDiagnostics(text, version.manifest, {
      isViewPath: (path) => isViewEntry(current, path),
      describePath: (span) => viewPathRelation(current, span),
    });
  }

  it("describes the span that raised long_inline_code, never its text", () => {
    expect(diagnose(`See \`${TEST_FILE}:12\`.`)).toEqual([
      {
        flag: "long_inline_code",
        spanLength: 61,
        codePunctuation: false,
        pathShaped: true,
        pathRelation: "view_path_then_more",
      },
    ]);
    // Task 57: the soft flag that took over the rule on punctuation is described too.
    expect(diagnose("It returns `changed(previous, current)` there.")).toEqual([
      { flag: "inline_code_punctuation", spanLength: 26, codePunctuation: true, pathShaped: false },
    ]);
    const relative = "tests/fixtures/sample_manifest.yaml/../../test_change_detection.py";
    expect(diagnose(`See \`${relative}\`.`)[0]).toMatchObject({ pathRelation: "other" });
    expect(diagnose(`See \`/${TEST_FILE}\`.`)[0]).toMatchObject({
      pathRelation: "leading_slash",
    });
    expect(
      diagnose("See `src/components/ProjectGallery/GalleryItem.tsx`.", "all").map(
        (diagnostic) => diagnostic.pathRelation,
      ),
    ).toEqual(["relative_to_files", "other"]);
    expect(
      diagnose("See `projects/repos-backup/files/src/repos_backup/missing_module.py`.")[0],
    ).toMatchObject({ pathRelation: "not_listed" });
    expect(
      diagnose("See `projects/uber-backup/files/src/repos_backup/change_detection.py`.")[0],
    ).toMatchObject({ pathRelation: "unknown_project" });
    expect(diagnose(`See \`${PUBLIC_FILE}\`.`)[0]).toMatchObject({
      pathRelation: "other_project",
    });
  });

  it("names the other hard flags alone, and nothing when no hard flag is raised", () => {
    expect(diagnose("Here:\n```\ncode\n```")).toEqual([{ flag: "fenced_code" }]);
    expect(diagnose(`See \`${TEST_FILE}\`.`)).toEqual([]);
    // Soft flags other than `inline_code_punctuation` are not described.
    expect(diagnose("import a\nreturn b")).toEqual([]);
  });

  it("describes a long span and a punctuated span apart, in the order of the table", () => {
    expect(
      diagnose(
        "It calls `compute_invoice_totals_from_all_usage_rows`, then `total = sum(lines)!!!`.",
      ),
    ).toEqual([
      { flag: "long_inline_code", spanLength: 42, codePunctuation: false, pathShaped: false },
      { flag: "inline_code_punctuation", spanLength: 21, codePunctuation: true, pathShaped: false },
    ]);
  });
});

describe("bare URLs and code spans (task 26a review)", () => {
  it("removes a URL inside a code span without its closing backtick", () => {
    // Before the fix the URL took the closing backtick, the next span lost its pairing, and the
    // code after it was not measured.
    const text = "Visit `https://example.com/a` then `totalCents(lines) + extra`.";
    expect(flagsIn(text)).toContain("inline_code_punctuation");
    expect(flagsIn("Visit `https://example.com/a` for details.")).toEqual([]);
  });
});

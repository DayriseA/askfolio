// `askfolio init` (docs/07-maintainer-cli.md §2.1): creates, in the workspace directory, only what
// does not exist yet: `askfolio.yaml`, the profile file from the template of docs/04 §7,
// `.askfolio/`, and the `.askfolio/` line of `.gitignore`. Never overwrites a file. An existing
// `askfolio.yaml` must be valid (exit 3); its `profile` path is the one created when missing.
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { PROFILE_PATH } from "@askfolio/shared";
import { Document } from "yaml";
import { checkConfig, configError, parseConfigText } from "../config-file.js";
import type { CliContext } from "../environment.js";
import { CliError } from "../errors.js";
import type { Output } from "../output.js";
import { localSourcePath } from "../source.js";
import { CONFIG_FILE, STATE_DIR, withWorkspaceLock, workspacePaths } from "../workspace.js";

export type InitOptions = {
  readonly workspace: string | undefined;
  readonly ownerName: string | undefined;
  readonly ownerEmails: readonly string[];
};

/** Owner name written when `--owner-name` is not given (S63). */
export const PLACEHOLDER_OWNER_NAME = "Your Name";

/** The `PROFILE.md` template of docs/04 §7, headed by the owner's name. */
export function profileTemplate(ownerName: string): string {
  return [
    `# ${ownerName}`,
    "## Summary",
    "Backend engineer, 8 years. What I build, what I am looking for.",
    "## Experience",
    "- 2023–now, Company, Role. Scope, team size, outcomes.",
    "## Skills",
    "Languages, frameworks, practices.",
    "## How I work",
    "Collaboration, ownership, what I enjoy.",
    "## Practical",
    "City or region only, remote preference, languages spoken, availability. Contact: the portfolio contact page.",
    "",
  ].join("\n");
}

/** `askfolio.yaml` as `init` writes it: version, owner block, profile, no project. */
export function initialConfigText(ownerName: string, ownerEmails: readonly string[]): string {
  const doc = new Document({
    version: 1,
    owner: { name: ownerName, emails: [...ownerEmails] },
    profile: PROFILE_PATH,
    projects: [],
  });
  const emails = doc.getIn(["owner", "emails"], true) as { flow?: boolean } | undefined;
  if (emails !== undefined) emails.flow = true;
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

const IGNORE_LINES = new Set([".askfolio", ".askfolio/", "/.askfolio", "/.askfolio/"]);

export async function init(
  context: CliContext,
  options: InitOptions,
  output: Output,
): Promise<void> {
  const root = resolve(context.cwd, options.workspace ?? ".");
  const paths = workspacePaths(root);
  const gitignore = resolve(root, ".gitignore");

  // An existing askfolio.yaml must be valid before anything is created; only the profile file
  // may be missing, since init creates it.
  let profile = PROFILE_PATH;
  let ownerName = options.ownerName ?? PLACEHOLDER_OWNER_NAME;
  const configExists = existsSync(paths.config);
  if (configExists) {
    const result = parseConfigText(await readFile(paths.config, "utf8"));
    if (!result.ok) throw configError(result.issues);
    const issues = await checkConfig(result.loaded, root, {
      env: context.env,
      output,
      checkProfile: false,
    });
    if (issues.length > 0) throw configError(issues);
    profile = result.loaded.config.profile;
    ownerName = result.loaded.config.owner.name;
  } else if (ownerName.trim() === "" || options.ownerEmails.some((email) => email.trim() === "")) {
    throw new CliError("invalid_request", "--owner-name and --owner-email must not be empty");
  }

  await mkdir(root, { recursive: true });
  const stateDirExisted = existsSync(paths.stateDir);
  const created: string[] = [];
  let gitignoreUpdated = false;

  await withWorkspaceLock(paths, "init", context.now(), output, async () => {
    if (!configExists) {
      await writeFile(paths.config, initialConfigText(ownerName, options.ownerEmails), {
        flag: "wx",
      });
      created.push(CONFIG_FILE);
      output.line(`✔ created ${CONFIG_FILE}`);
    } else {
      output.line(`· ${CONFIG_FILE} exists`);
    }

    const profilePath = localSourcePath(root, profile);
    if (!existsSync(profilePath)) {
      await mkdir(dirname(profilePath), { recursive: true });
      await writeFile(profilePath, profileTemplate(ownerName), { flag: "wx" });
      created.push(profile);
      output.line(`✔ created ${profile} (edit it: no phone number, no postal address)`);
    } else {
      output.line(`· ${profile} exists`);
    }

    if (!stateDirExisted) created.push(`${STATE_DIR}/`);
    const ignore = existsSync(gitignore) ? await readFile(gitignore, "utf8") : null;
    const ignored = ignore?.split(/\r?\n/).some((line) => IGNORE_LINES.has(line.trim())) === true;
    if (!ignored) {
      const newline = ignore?.includes("\r\n") ? "\r\n" : "\n";
      const lead = ignore !== null && ignore !== "" && !ignore.endsWith("\n") ? newline : "";
      await appendFile(gitignore, `${lead}${STATE_DIR}/${newline}`);
      gitignoreUpdated = true;
      if (ignore === null) created.push(".gitignore");
    }
    if (!stateDirExisted && gitignoreUpdated) {
      output.line(`✔ created ${STATE_DIR}/ and added it to .gitignore`);
    } else if (!stateDirExisted) {
      output.line(`✔ created ${STATE_DIR}/ (already in .gitignore)`);
    } else if (gitignoreUpdated) {
      output.line(`✔ added ${STATE_DIR}/ to .gitignore`);
    } else {
      output.line(`· ${STATE_DIR}/ exists and is in .gitignore`);
    }
  });

  output.line("Next: askfolio project add <id> --source <url|path> --tier <tier>");
  output.setResult({ workspace: root, created, gitignoreUpdated });
}

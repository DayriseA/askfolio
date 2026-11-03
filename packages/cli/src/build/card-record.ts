// The card record `.askfolio/reports/<id>.card.json`: the validated card JSON a build generated,
// with the `cardKey`, prompt version, model and writer (`cardSource`, docs/07 §2.5) it was
// generated for; a record written before the writer was recorded reads as `api`, like a lock entry. `CARD.md` does not render
// `oneLiner`, and `index.md` needs it and `stack.frameworks` for every project (docs/04 §7, S31),
// including the projects whose card is reused; `project remove` regenerates `index.md` from the
// records too, without any LLM call.
//
// Decision (S69): the record is written atomically when a card is generated, before the project
// directory is replaced; a build reuses a card only when its record exists, passes the card schema
// of the tier and carries the `cardKey` of `lock.json`, else the card is generated again. It stays
// on the owner's machine (`.askfolio/reports/`), like the filter and scan reports.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CARD_PROMPT_VERSION_PATTERN,
  type CardSource,
  CardSourceSchema,
  DeclaredProjectIdSchema,
  SHA256_HEX_PATTERN,
  type Tier,
} from "@askfolio/shared";
import { z } from "zod";
import { writeFileAtomic } from "../atomic-write.js";
import { type CardJson, cardJsonSchemaFor } from "../cards/schema.js";
import type { Output } from "../output.js";
import type { WorkspacePaths } from "../workspace.js";
import { realDirectory } from "./filter.js";

export type CardRecord = {
  readonly id: string;
  readonly cardKey: string;
  readonly cardPromptVersion: string;
  readonly cardModel: string;
  readonly cardSource: CardSource;
  readonly card: CardJson;
};

const RecordShape = z.strictObject({
  id: DeclaredProjectIdSchema,
  cardKey: z.string().regex(SHA256_HEX_PATTERN),
  cardPromptVersion: z.string().regex(CARD_PROMPT_VERSION_PATTERN),
  cardModel: z.string().min(1),
  cardSource: CardSourceSchema.default("api"),
  card: z.unknown(),
});

/** `.askfolio/reports/<id>.card.json`. */
export function cardRecordPath(paths: WorkspacePaths, id: string): string {
  return join(paths.reportsDir, `${id}.card.json`);
}

/**
 * The card record of `id` for a project of `tier`, or `null` when it is missing, unreadable,
 * for another project, or its card does not pass the card schema of the tier.
 */
export async function readCardRecord(
  paths: WorkspacePaths,
  id: string,
  tier: Tier,
): Promise<CardRecord | null> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(cardRecordPath(paths, id), "utf8"));
  } catch {
    return null;
  }
  const shape = RecordShape.safeParse(value);
  if (!shape.success || shape.data.id !== id) return null;
  if (!shape.data.cardPromptVersion.startsWith(`card-${tier}@`)) return null;
  const card = cardJsonSchemaFor(tier).safeParse(shape.data.card);
  if (!card.success) return null;
  return { ...shape.data, card: card.data };
}

export async function writeCardRecord(
  paths: WorkspacePaths,
  record: CardRecord,
  output: Output,
): Promise<void> {
  await realDirectory(paths.reportsDir);
  await writeFileAtomic(
    cardRecordPath(paths, record.id),
    `${JSON.stringify(record, null, 2)}\n`,
    output,
  );
}

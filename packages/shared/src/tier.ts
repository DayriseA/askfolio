// Project tiers (docs/02-architecture.md §2, D09).
import { z } from "zod";

export const TIERS = ["public", "private", "summary-only"] as const;

export const TierSchema = z.enum(TIERS);

export type Tier = z.infer<typeof TierSchema>;

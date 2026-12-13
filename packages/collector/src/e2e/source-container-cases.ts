// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { z } from "zod";

const caseSchema = z
  .object({
    sourceType: z.string(),
    field: z.string(),
    scope: z.enum(["global", "device"]),
    label: z.string(),
    markers: z.tuple([z.string(), z.string()]),
    directCount: z.number().int().min(0).max(2),
    syntheticPackage: z.string().startsWith("@omnesis/provider-").endsWith("-synth"),
  })
  .strict();
export type SourceContainerCase = z.infer<typeof caseSchema>;
export const SOURCE_CONTAINER_CASES = z
  .array(caseSchema)
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../../../evals/universes/source-containers/browse-cases.json", import.meta.url),
        "utf8",
      ),
    ),
  );

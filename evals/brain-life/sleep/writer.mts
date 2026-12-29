// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync } from "node:fs";
import { contract, hash, type Plan } from "../packet-study.mjs";
import { author, type Notes } from "./author.mjs";
import { events, nights } from "./chronicle.mjs";
import type { Split } from "../sleep-world/material.mjs";

// Commit to both hidden rubrics and code by digest. The writer and
// reader prompts themselves are built without an evaluator import.
export function protocol() {
  const inputs = ["sleep", "sleep-world"].flatMap((dir) =>
    readdirSync(new URL("../" + dir + "/", import.meta.url))
      .filter((name) => name.endsWith(".mts"))
      .map((name) => dir + "/" + name),
  );
  return contract([
    ...inputs,
    "sleep-run.mts",
    "gateway.mts",
    "semantic.mts",
    "synthetic-embeddings.mts",
    "../../packages/agent/src/codex-managed-process.ts",
    "../../packages/agent/src/codex-managed-model-catalog.ts",
    "../../packages/gateway/src/indexer/embedder-prefixes.ts",
    "../../packages/gateway/src/brain/knowledge/cue-index.ts",
    "../../packages/gateway/src/brain/knowledge/routing-terms.ts",
  ]);
}
export function nightPlan(split: Split): Plan<Notes> {
  const batches = nights(events(split));
  return {
    version: "conditional-recall-v2",
    packets: batches.map(author),
    source: () => hash([protocol(), split, batches]),
  };
}

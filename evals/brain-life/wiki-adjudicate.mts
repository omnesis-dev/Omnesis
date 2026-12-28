// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { runProof } from "./wiki-proof.mjs";
import { withInference } from "./luna.mjs";

if (
  process.argv[2] === "live" &&
  (process.env.CI || process.env.VITEST || process.env.NODE_ENV === "test")
)
  throw Error("Live wiki reviews require a manual run");
await withInference(process.argv[2], (infer) =>
  runProof("adjudicate", process.argv.slice(2), infer, (info) =>
    process.stdout.write(JSON.stringify(info) + "\n"),
  ),
);

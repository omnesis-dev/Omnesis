// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { runProof, compareAdditions } from "./wiki-proof.mjs";
import { withInference } from "./luna.mjs";

if (
  process.argv[2] === "live" &&
  (process.env.CI || process.env.VITEST || process.env.NODE_ENV === "test")
)
  throw Error("Live wiki reviews require a manual run");
if (process.argv[2] === "compare-additions") {
  const paths = process.argv.slice(3);
  if (paths.length !== 4)
    throw Error(
      "Specify the original writer, original review, expanded writer and expanded review",
    );
  process.stdout.write(
    JSON.stringify(compareAdditions(paths[0]!, paths[1]!, paths[2]!, paths[3]!)) + "\n",
  );
} else
  await withInference(process.argv[2], (infer) =>
    runProof("review", process.argv.slice(2), infer, (info) =>
      process.stdout.write(JSON.stringify(info) + "\n"),
    ),
  );

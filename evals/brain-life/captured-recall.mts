// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual, offline-only diagnostic. Never opens a gateway or model. */
import { privateJson, readOpenings } from "./captured-recall-input.mjs";
import { development } from "./captured-recall-dev.mjs";
import { report } from "./captured-recall-report.mjs";
import { replay } from "./captured-recall-search.mjs";

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const profile = argv[0] === "--rebuilt" ? "rebuilt" : "startup";
  if (profile === "rebuilt") argv.shift();
  const [split, root, base, ...extra] = argv;
  if (
    (split !== "dev" && split !== "choices-dev") ||
    !root ||
    extra.length ||
    process.env.CI ||
    process.env.VITEST
  )
    throw Error("Expected [--rebuilt] dev|choices-dev /private/dialogue [/private/baseline.json]");
  const data = readOpenings(root, development(split));
  const results = await replay(
    data.rows,
    data.openings.map((o) => o.call),
    profile,
  );
  process.stdout.write(
    JSON.stringify(
      report(data, results, base === undefined ? undefined : privateJson(base), profile),
      null,
      2,
    ) + "\n",
  );
}

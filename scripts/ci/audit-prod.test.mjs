// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../audit-prod.mjs", import.meta.url));
const reviewedMemoryAdvisories = [
  "GHSA-xm6h-2993-3ch9",
  "GHSA-9hmx-4f52-v64x",
  "GHSA-9239-v992-p74f",
];
const unknownAdvisory = "GHSA-0000-0000-0000";

/** Exercise the actual audit gate; replace only npm's external advisory report. */
function audit(via) {
  const directory = mkdtempSync(join(tmpdir(), "omnesis-audit-policy-"));
  const preload = join(directory, "npm-report.mjs");
  const report = { vulnerabilities: { tar: { via } } };
  writeFileSync(
    preload,
    `import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
childProcess.execFileSync = (command, args) => {
  if (command !== "npm" || JSON.stringify(args) !== JSON.stringify(["audit", "--omit=dev", "--audit-level=moderate", "--json"]))
    throw new Error("Unexpected audit invocation");
  const error = new Error("npm audit found vulnerabilities");
  error.stdout = ${JSON.stringify(JSON.stringify(report))};
  throw error;
};
syncBuiltinESMExports();
`,
  );
  try {
    return spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, script], {
      encoding: "utf8",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function advisory(id, severity = "high") {
  return {
    url: `https://github.com/advisories/${id}`,
    severity,
    title: "Archive memory exhaustion",
  };
}

describe("production audit policy", () => {
  it.each(reviewedMemoryAdvisories)("accepts reviewed unreachable tar advisory %s", (id) => {
    const result = audit([advisory(id)]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`ACCEPTED ${id}`);
    expect(result.stdout).toContain("Production audit clean (1 reviewed+accepted advisory/ies)");
  });

  it.each(["moderate", "high", "critical"])(
    "still rejects an unreviewed %s advisory on the same tar dependency",
    (severity) => {
      const result = audit([
        ...reviewedMemoryAdvisories.map((id) => advisory(id)),
        advisory(unknownAdvisory, severity),
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("1 unaccepted production advisory/ies");
      expect(result.stderr).toContain(`${unknownAdvisory}  tar (${severity})`);
      expect(result.stdout).not.toContain("Production audit clean");
    },
  );
});

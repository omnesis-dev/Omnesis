// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

const script = readFileSync(new URL("../run-android-e2e.sh", import.meta.url), "utf8");
const start = script.indexOf("# Wait for at least one document");
const end = script.indexOf("# The first suite reads the source catalogue", start);
if (start < 0 || end < 0) throw new Error("Missing ingestion readiness stage");
const readiness = script.slice(start, end);

function runReadiness(total, { readyAfter = 0, storage = undefined } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "android-readiness-"));
  const storagePath = join(directory, "storage.json");
  writeFileSync(storagePath, storage ?? "", { mode: 0o600 });
  try {
    return spawnSync(
      "bash",
      [
        "-c",
        `
set -euo pipefail
URL=https://localhost:17700
TOKEN=invented-test-token
attempt=0
curl() {
  case "\${*: -1}" in
    */status) if (( attempt >= ${readyAfter} )); then printf '%s' '{"documents":{"total":${total}}}'; else printf '%s' '{"documents":{"total":0}}'; fi ;;
    */admin/storage) if [[ -n "${storage === undefined ? "" : "override"}" ]]; then cat "$STORAGE_RESPONSE_FILE"; else printf '%s' '{"pressure":{"state":"blocked","reasons":["disk-used"],"volumes":[{"id":"private-volume","totalBytes":1000,"availableBytes":40}],"policy":{"maxDiskUsedPercent":95}},"retention":[{"sourceId":"private-source"}]}'; fi ;;
    *) return 2 ;;
  esac
}
# Validate the unchanged production poll budget, then compress scheduling only.
seq() { [[ "$*" == "1 90" ]] || return 2; printf '1\n2\n3\n'; }
sleep() { attempt=$((attempt + 1)); }
${readiness}
printf '%s' 'PAIRING_STAGE_REACHED'
`,
      ],
      {
        encoding: "utf8",
        timeout: 10_000,
        env: { ...process.env, STORAGE_RESPONSE_FILE: storagePath },
      },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("empty ingestion fails before pairing rather than running an empty-corpus suite", () => {
  const result = runReadiness(0);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stdout).not.toContain("PAIRING_STAGE_REACHED");
  expect(result.stderr).toContain("No documents were ingested");
});

test("a populated corpus proceeds into pairing", () => {
  const result = runReadiness(3);
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("ingested 3 documents");
  expect(result.stdout).toContain("PAIRING_STAGE_REACHED");
});

test("readiness may arrive on the final readiness poll", () => {
  const result = runReadiness(1, { readyAfter: 2 });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("PAIRING_STAGE_REACHED");
  expect(result.stderr).not.toContain("Storage pressure");
});

test("capacity diagnostics preserve numeric admission facts without private identifiers", () => {
  const result = runReadiness(0);
  expect(result.status).toBe(1);
  const line = result.stderr.split("\n").find((value) => value.startsWith("Storage pressure: "));
  const pressure = JSON.parse(line.slice("Storage pressure: ".length));
  expect(pressure).toMatchObject({
    state: "blocked",
    reasons: ["disk-used"],
    policy: { maxDiskUsedPercent: 95 },
    volumes: [{ totalBytes: 1000, availableBytes: 40 }],
  });
  expect(result.stderr).not.toContain("private-volume");
  expect(result.stderr).not.toContain("private-source");
  expect(result.stderr).not.toContain("invented-test-token");
});

test("unavailable capacity diagnostics cannot turn failed ingestion into success", () => {
  const result = runReadiness(0, { storage: "not-json" });
  expect(result.status).toBe(1);
  expect(result.stdout).not.toContain("PAIRING_STAGE_REACHED");
  expect(result.stderr).toContain("Storage pressure diagnostics unavailable");
  expect(result.stderr).not.toContain("not-json");
});

test.each([null, [], "invalid-pressure"])(
  "malformed pressure shape is unavailable without exposing payload: %j",
  (pressure) => {
    const result = runReadiness(0, { storage: JSON.stringify({ pressure }) });
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("PAIRING_STAGE_REACHED");
    expect(result.stderr).toContain("Storage pressure diagnostics unavailable");
    expect(result.stderr).not.toContain("Traceback");
    expect(result.stderr).not.toContain("invalid-pressure");
  },
);

test("diagnostics enforce a byte bound for multibyte response text", () => {
  const storage = JSON.stringify({ padding: "é".repeat(40_000), pressure: { state: "blocked" } });
  const result = runReadiness(0, { storage });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Storage pressure diagnostics unavailable");
  expect(result.stderr).not.toContain("Storage pressure: ");
  expect(result.stderr).not.toContain("é");
  expect(result.stderr).not.toContain("Traceback");
});

test("an unrepresentable numeric measurement cannot leak a traceback", () => {
  const result = runReadiness(0, { storage: `{"pressure":{"usageBytes":${"9".repeat(400)}}}` });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Storage pressure diagnostics unavailable");
  expect(result.stderr).not.toContain("Traceback");
  expect(result.stdout).not.toContain("PAIRING_STAGE_REACHED");
});

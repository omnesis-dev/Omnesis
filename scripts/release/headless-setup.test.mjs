// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const entry = fileURLToPath(new URL("../../packages/cli/src/index.ts", import.meta.url));
function preview(args) {
  const home = mkdtempSync(join(tmpdir(), "omnesis-setup-"));
  try {
    const dir = join(home, "profile");
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", entry, "setup", "--no-prompt", "--dry-run", ...args],
      {
        env: {
          HOME: home,
          PATH: process.env.PATH,
          OMNESIS_RUNTIME_MODE: "test",
          OMNESIS_TEST_INSTANCE: "1",
          OMNESIS_TELEMETRY: "off",
          OMNESIS_CONFIG_DIR: dir,
          OMNESIS_GATEWAY_URL: "https://127.0.0.1:18602",
        },
        encoding: "utf8",
        timeout: 20000,
      },
    );
    expect(result.error).toBeUndefined();
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(dir + ".bootstrap")).toBe(false);
    return { status: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
}
test.skipIf(process.platform === "win32").each([
  ["gateway", "gateway only"],
  ["collector", "collector for another gateway"],
  ["both", "gateway and collector"],
])(
  "installed CLI previews %s without acquiring software or state",
  (role, message) => {
    const result = preview(["--role", role, "--no-model", "--no-service"]);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Role:      " + message);
    expect(result.output).toContain("installed CLI (no download or rebuild)");
  },
  30000,
);
test.each([
  [[], "Choose --role"],
  [["--role", "gateway", "--embedder", "test", "--no-model"], "Choose either"],
  [["--role", "both", "--code-file", "missing"], "Pairing options require"],
  [["--role", "collector", "--port", "17601"], "Only a local gateway"],
  [["--role", "collector", "--gateway-url", "https://foo@example.org"], "HTTPS origin"],
  [["--role", "both", "--port", "99999"], "Choose a port"],
])(
  "invalid setup %j fails before touching state",
  (args, message) => {
    const result = preview(args);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(message);
  },
  30000,
);

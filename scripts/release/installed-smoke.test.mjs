// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const smoke = fileURLToPath(new URL("../runtime/installed-smoke.mjs", import.meta.url));

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "an installed daemon crash reports only its status and known diagnostic markers",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-smoke-failure-"));
    try {
      const cli = join(dir, "omnesis");
      writeFileSync(
        cli,
        `#!/bin/sh
set -eu
case "$1" in
  --version) echo fixture ;;
  setup)
    echo private-setup-output
    if [ "$3" = both ]; then
      echo 'another role or installation method' >&2
      exit 1
    fi
    mkdir -p "$OMNESIS_CONFIG_DIR"
    echo '{"phase":"configured","role":"gateway"}' > "$OMNESIS_CONFIG_DIR/headless-setup.json"
    ;;
  gateway)
    echo private-daemon-output
    echo 'Startup page listening on HTTPS port 17601' >&2
    echo 'Cannot start: SQLITE_BUSY: private-database-path' >&2
    exit 17
    ;;
esac
`,
        { mode: 0o700 },
      );
      const result = spawnSync(process.execPath, [smoke, "--cli", cli], {
        encoding: "utf8",
        timeout: 10_000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("gateway daemon stopped unexpectedly");
      expect(result.stderr).toContain("launch 1");
      expect(result.stderr).toContain("exit 17");
      expect(result.stderr).toContain("Startup page listening");
      expect(result.stderr).toContain("SQLITE_BUSY");
      expect(result.stdout + result.stderr).not.toContain("private-");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test
  .skipIf(process.platform === "win32" || process.getuid?.() === 0)
  .each(["gateway", "collector"])(
  "only the npm %s seeds the archive before the installed commands run offline",
  (role) => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-smoke-seed-"));
    try {
      const cli = join(dir, "omnesis");
      writeFileSync(
        cli,
        `#!/bin/sh
set -eu
if [ "$1" = --version ]; then
  echo "\${HOME##*/} \${OMNESIS_RUNTIME_ARCHIVE:-offline}" >> "$(dirname "$0")/versions"
  echo fixture
  exit 0
fi
exit 18
`,
        { mode: 0o700 },
      );
      const result = spawnSync(
        process.execPath,
        [smoke, "--cli", cli, "--version", "fixture", "--npm-role", role],
        {
          env: { ...process.env, OMNESIS_RUNTIME_ARCHIVE: "private-archive" },
          encoding: "utf8",
          timeout: 10_000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("gateway: setup exited with 18");
      expect(result.stderr).toMatch(new RegExp(role + " npm install: [0-9]+ms"));
      expect(result.stdout + result.stderr).not.toContain("private-archive");
      expect(readFileSync(join(dir, "versions"), "utf8").trim().split("\n")).toEqual([
        `${role} private-archive`,
        "gateway offline",
        "collector offline",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

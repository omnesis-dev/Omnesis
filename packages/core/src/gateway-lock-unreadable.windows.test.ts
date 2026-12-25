// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  acquireGatewayLock,
  GATEWAY_LOCK_FILE,
  GatewayLockHeldError,
  readGatewayLockHolder,
} from "./gateway-lock.js";

// A restart hands PIDs out again, often to a system service whose start time this user cannot read.
vi.mock("./windows-process-tree.js", async (original) => ({
  ...(await original<typeof import("./windows-process-tree.js")>()),
  windowsProcessStart: () => null,
}));

it.runIf(process.platform === "win32")(
  "asks the claim guard who holds a PID whose start time cannot be read",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-gateway-lock-unreadable-"));
    const running = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    const exited = once(running, "exit");
    try {
      await once(running, "spawn");
      const owner = await acquireGatewayLock(dir, { pid: running.pid, waitMs: 0 });
      const record = readGatewayLockHolder(dir)!;
      expect(record.processStart).toMatch(/^[0-9]+$/u);
      await expect(acquireGatewayLock(dir, { waitMs: 0 })).rejects.toBeInstanceOf(
        GatewayLockHeldError,
      );
      writeFileSync(
        join(dir, GATEWAY_LOCK_FILE),
        JSON.stringify({
          ...record,
          hostname: hostname(),
          processStart: String(BigInt(record.processStart!) - 1n),
        }),
      );
      const lock = await acquireGatewayLock(dir, { waitMs: 0 });
      expect(readGatewayLockHolder(dir)?.pid).toBe(process.pid);
      lock.release();
      owner.release();
    } finally {
      running.kill("SIGKILL");
      await exited;
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60_000,
);

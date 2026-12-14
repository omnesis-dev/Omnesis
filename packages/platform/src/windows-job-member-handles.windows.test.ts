// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WINDOWS_JOB_CANCEL_TIMEOUT_MS } from "./windows-job-control.js";
import { spawnWindowsJob } from "./windows-job.js";

/**
 * A member of the Job that is not its root holds a SQLite database open, as a
 * spawned service does under a launcher. SQLite opens it without delete
 * sharing, so the file can be removed only once that process's handles are
 * closed. A cancelled Job is joined only then: the caller removes it at once.
 */
const MEMBER = String.raw`
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE IF NOT EXISTS held (value TEXT)");
db.prepare("INSERT INTO held VALUES (?)").run("open");
process.stdout.write("held\n");
setInterval(() => {}, 60_000);
`;
const ROOT = String.raw`
const { spawn } = require("node:child_process");
spawn(process.execPath, ["-e", process.argv[1], process.argv[2]], { stdio: ["ignore", "inherit", "inherit"] });
setInterval(() => {}, 60_000);
`;

describe.runIf(process.platform === "win32")("the members of a cancelled job", () => {
  it.each([false, true])(
    "have closed their files once the Job is joined (blocked owner: %s)",
    async (blockedOwner) => {
      const directory = mkdtempSync(join(tmpdir(), "omnesis-job-members-"));
      try {
        for (let round = 0; round < 20; round += 1) {
          const database = join(directory, `held-${round}.sqlite`);
          const job = spawnWindowsJob(process.execPath, ["-e", ROOT, MEMBER, database], {
            startupTimeoutMs: 30_000,
          });
          let diagnostic = "";
          job.stderr.on("data", (chunk: Buffer) => {
            diagnostic = (diagnostic + chunk.toString("utf8")).slice(-4_000);
          });
          await new Promise<void>((resolve, reject) => {
            let output = "";
            job.stdout.on("data", (chunk: Buffer) => {
              output += chunk.toString("utf8");
              if (output.includes("held\n")) resolve();
            });
            job.once("close", () => reject(new Error(`The member never held its file: ${output}`)));
          });
          const cancelled = performance.now();
          await new Promise<void>((resolve) =>
            setImmediate(() => {
              job.kill("SIGKILL");
              if (blockedOwner) {
                // Exercise the due fallback with queued I/O as well as shorter stalls.
                const stall = round === 0 ? WINDOWS_JOB_CANCEL_TIMEOUT_MS + 500 : 1_500;
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, stall);
              }
              resolve();
            }),
          );
          // See #1744 — file closure alone does not certify native JOINED.
          await job.jobClosed.catch((cause: unknown) => {
            throw new Error(
              `Native member cancellation round ${round} failed after ${Math.round(performance.now() - cancelled)}ms (exit=${job.exitCode}, signal=${job.signalCode}): ${diagnostic}`,
              { cause },
            );
          });
          expect(() => unlinkSync(database)).not.toThrow();
        }
      } finally {
        rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    },
    180_000,
  );
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
  it("have closed their files once the Job is joined", async () => {
    const directory = mkdtempSync(join(tmpdir(), "omnesis-job-members-"));
    try {
      for (let round = 0; round < 20; round += 1) {
        const database = join(directory, `held-${round}.sqlite`);
        const job = spawnWindowsJob(process.execPath, ["-e", ROOT, MEMBER, database], {
          startupTimeoutMs: 30_000,
        });
        job.stderr.resume();
        await new Promise<void>((resolve, reject) => {
          let output = "";
          job.stdout.on("data", (chunk: Buffer) => {
            output += chunk.toString("utf8");
            if (output.includes("held\n")) resolve();
          });
          job.once("close", () => reject(new Error(`The member never held its file: ${output}`)));
        });
        job.kill("SIGKILL");
        await job.jobClosed.catch(() => {});
        expect(() => unlinkSync(database)).not.toThrow();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 180_000);
});

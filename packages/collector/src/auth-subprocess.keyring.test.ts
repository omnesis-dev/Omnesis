// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The auth subprocess must say so when it cannot reach the install root key.
 *
 * `keyringUnavailableNotice` is unit-tested next to the other emitters; what
 * this covers is the wiring the script does around it, which is where the
 * original defect lived: `primeSecretFileKeyCache` answers `false` rather than
 * throwing, and the script used to discard that answer entirely. Only running
 * the real script proves the answer is still read.
 *
 * The child is driven with a descriptor id that does not exist, so it emits the
 * notice, reports the unknown descriptor, and exits — no provider, no network,
 * no auth flow.
 *
 * Each test stops waiting as soon as it holds its evidence. The notice is
 * written before the script imports the source registry, which loads every
 * provider and is most of the child's run time, so the positive case never
 * waits for that import. The negative case has to see the whole run, because
 * only a finished run proves the notice was never written. Every wait has a
 * deadline below the test timeout; on expiry the child is asked for a Node
 * diagnostic report, killed, and the failure carries its output, exit state and
 * the report's JavaScript stack, so a stall says where it stopped.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { resolveSubprocessEntry, secureMarkerPath } from "@omnesis/core";

/** How long one wait may take before the child is diagnosed and killed. */
const WAIT_DEADLINE_MS = 40_000;
/** How long a stalled child gets to write its diagnostic report. */
const REPORT_GRACE_MS = 5_000;
const NOTICE_LINE = /install root key unavailable[^\n]*\n/;
const UNKNOWN_DESCRIPTOR_LINE = /"No auth flow for no-such-source"/;

const dirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  // A test that has its evidence leaves the child running; none outlives it.
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A config dir that requires secret-file encryption but holds no root key. */
function configDirRequiringEncryption(): string {
  const dir = tempDir("omnesis-auth-keyring-");
  // The marker's presence is the "encryption is in use" signal. Its path comes
  // from the same helper the reader uses, so a rename cannot leave this fixture
  // quietly writing a file nothing looks for.
  const marker = secureMarkerPath("secret-files", dir);
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, "omnesis.secret-files.required.v1\n");
  return dir;
}

interface SubprocessRun {
  readonly stdout: () => string;
  readonly stderr: () => string;
  /** Resolves once `done` holds; rejects with the child's state at the deadline. */
  until(what: string, done: () => boolean): Promise<void>;
  readonly closed: () => boolean;
}

function startSubprocess(configDir: string): SubprocessRun {
  const entry = resolveSubprocessEntry("./auth-subprocess.ts", import.meta.url);
  const reportDir = tempDir("omnesis-auth-report-");
  const startedAt = Date.now();
  const child = spawn(
    entry.command,
    [
      "--report-on-signal",
      "--report-signal=SIGUSR2",
      `--report-directory=${reportDir}`,
      ...entry.args,
      "no-such-source",
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: import.meta.dirname,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        OMNESIS_CONFIG_DIR: configDir,
        // Name a backend with no passphrase anywhere: the root key cannot be
        // unsealed, which is exactly the state the notice exists to report.
        OMNESIS_SECRET_STORE: "passphrase",
      },
    },
  );
  children.push(child);

  let stdout = "";
  let stderr = "";
  let exit: string | undefined;
  let closed = false;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  child.stdout!.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
    changed();
  });
  child.stderr!.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
    changed();
  });
  child.on("exit", (code, signal) => {
    exit = `code ${code} signal ${signal} after ${Date.now() - startedAt} ms`;
    changed();
  });
  child.on("close", () => {
    closed = true;
    changed();
  });

  function diagnosticReport(): string {
    const file = readdirSync(reportDir).find((name) => name.endsWith(".json"));
    if (!file) return `no diagnostic report within ${REPORT_GRACE_MS} ms of SIGUSR2`;
    try {
      const report = JSON.parse(readFileSync(join(reportDir, file), "utf8")) as {
        javascriptStack?: { stack?: string[] };
        libuv?: { type?: string; is_active?: boolean }[];
        resourceUsage?: { userCpuSeconds?: number; kernelCpuSeconds?: number; rss?: number };
      };
      // CPU time against wall time tells a starved child from a busy or an idle one.
      const usage = report.resourceUsage;
      const cpu = usage
        ? `cpu user ${usage.userCpuSeconds}s sys ${usage.kernelCpuSeconds}s, rss ${usage.rss} bytes`
        : "no resource usage";
      const stack = report.javascriptStack?.stack?.join("\n    ") ?? "(none)";
      const handles = (report.libuv ?? [])
        .filter((handle) => handle.is_active)
        .map((handle) => handle.type)
        .join(", ");
      return `${cpu}\n  JavaScript stack:\n    ${stack}\n  active libuv handles: ${handles || "(none)"}`;
    } catch (error) {
      return `unreadable diagnostic report ${file}: ${String(error)}`;
    }
  }

  async function diagnose(what: string): Promise<Error> {
    const alive = child.exitCode === null && child.signalCode === null;
    let report = "child had already exited";
    if (alive) {
      child.kill("SIGUSR2");
      const asked = Date.now();
      while (
        Date.now() - asked < REPORT_GRACE_MS &&
        !readdirSync(reportDir).some((n) => n.endsWith(".json"))
      ) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // The report file appears before Node has finished writing it.
      await new Promise((resolve) => setTimeout(resolve, 200));
      report = diagnosticReport();
      child.kill("SIGKILL");
    }
    return new Error(
      [
        `auth subprocess: no ${what} within ${WAIT_DEADLINE_MS} ms`,
        `  exit: ${exit ?? "not exited"}; stdio closed: ${closed}`,
        `  ${report}`,
        `  stdout:\n${stdout || "(empty)"}`,
        `  stderr:\n${stderr || "(empty)"}`,
      ].join("\n"),
    );
  }

  return {
    stdout: () => stdout,
    stderr: () => stderr,
    closed: () => closed,
    until: (what, done) =>
      new Promise<void>((resolve, reject) => {
        const check = () => {
          if (!done()) return;
          listeners.delete(check);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          listeners.delete(check);
          void diagnose(what).then(reject);
        }, WAIT_DEADLINE_MS);
        listeners.add(check);
        check();
      }),
  };
}

describe("auth subprocess keyring diagnostics", () => {
  test(
    "names the unreachable root key on stderr before the flow fails",
    { timeout: 60_000 },
    async () => {
      const run = startSubprocess(configDirRequiringEncryption());
      await run.until("keyring notice on stderr", () => NOTICE_LINE.test(run.stderr()));
      expect(run.stderr().match(NOTICE_LINE)?.[0]).toContain("passphrase");
    },
  );

  test("stays quiet on an install that encrypts nothing", { timeout: 60_000 }, async () => {
    const run = startSubprocess(tempDir("omnesis-auth-plain-"));
    // Only a finished run shows the notice was never written: wait for the
    // script's own verdict on the unknown descriptor, then for both pipes to end.
    await run.until(
      "completed run",
      () => UNKNOWN_DESCRIPTOR_LINE.test(run.stdout()) && run.closed(),
    );
    expect(run.stderr()).not.toContain("install root key unavailable");
  });
});

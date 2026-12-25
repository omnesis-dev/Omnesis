// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";

/**
 * Starts `omnesis desktop bridge` of a bundled runtime and asks for its state. An account without
 * a library must be offered the first-run page.
 */
export function probeDesktopBridge(command, args, { cwd, env }) {
  return new Promise((resolveSmoke, rejectSmoke) => {
    const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let failure;
    let termination;
    const stop = (message) => {
      if (failure) return;
      failure = new Error(message);
      child.kill("SIGTERM");
      termination = setTimeout(() => child.kill("SIGKILL"), 5000);
    };
    const timeout = setTimeout(() => stop("Bundled desktop bridge did not answer"), 30_000);
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 65_536) {
        stop("Unexpected desktop bridge output");
        return;
      }
      if (stdout.includes("\n")) child.stdin.end();
    });
    // Drain diagnostic output without putting credentials or local paths in CI logs.
    child.stderr.resume();
    child.on("error", (error) => {
      clearTimeout(timeout);
      clearTimeout(termination);
      rejectSmoke(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      clearTimeout(termination);
      if (failure) return rejectSmoke(failure);
      try {
        const reply = JSON.parse(stdout.trim());
        const answered =
          code === 0 &&
          reply.version === 1 &&
          reply.id === "bundle-status" &&
          reply.ok === true &&
          reply.result?.phase === "welcome";
        if (!answered) throw new Error("Bundled desktop bridge failed its first-run contract");
        resolveSmoke();
      } catch {
        rejectSmoke(new Error("Bundled desktop bridge failed its first-run contract"));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.write(
      JSON.stringify({ version: 1, id: "bundle-status", command: "status" }) + "\n",
    );
  });
}

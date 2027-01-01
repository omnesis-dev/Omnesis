// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** The terminal sees progress and the final aggregate only. Library logs,
 * per-case stderr, stack traces and raw captures stay behind this boundary. */
import { fork } from "node:child_process";
import { once } from "node:events";
import {
  command,
  exclusive,
  freezeGuard,
  requireCandidate,
  type Command,
} from "./qualification-custody.mjs";

async function worker(config: Command) {
  requireCandidate(config.candidate);
  if (config.stage !== "report") freezeGuard(config);
  let work = 0;
  const result = await exclusive(config.root, config.stage === "freeze", async (location) => {
    const { qualify } = await import("./qualification-engine.mjs");
    return qualify(config, location, () => {
      if (++work % 10 === 0) process.send!({ work });
    });
  });
  process.send!({ result });
  // A recorded failure is a terminal observation on this lane. Its
  // denominator and disposition are part of the final aggregate.
  process.exitCode = 0;
}

async function terminal(argv: string[]) {
  const { PATH, HOME, CODEX_HOME, LANG, TMPDIR } = process.env;
  const child = fork(import.meta.filename, argv, {
    execArgv: ["--import", "tsx"],
    env: { PATH, HOME, CODEX_HOME, LANG, TMPDIR, TZ: "UTC", OMNESIS_LOG_LEVEL: "error" },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const stop = () => child.kill("SIGTERM");
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let result: { status: string } | undefined;
  try {
    child.on("message", (message: { work?: number; result?: { status: string } }) => {
      if (message.work && Number.isSafeInteger(message.work))
        process.stderr.write("Processed this invocation " + message.work + "\n");
      if (message.result) result = message.result;
    });
    const [code] = await once(child, "exit");
    if (code !== 0 || !result) throw Error("Qualification stopped");
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (result.status === "paused") process.exitCode = 1;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    const config = command(argv, process.env);
    if (process.send) await worker(config);
    else await terminal(argv);
  } catch {
    process.stderr.write(
      "Qualification refused or interrupted. Check the frozen revision, private directory, guard and receipts.\n",
    );
    process.exitCode = 1;
  }
}

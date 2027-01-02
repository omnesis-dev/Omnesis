// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A single manual run owns both arms. Never accept a database or an
 * alternate story, question set, reference, or gateway on this boundary. */
import { lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { callerOwns, modeLacks } from "../private-stat.mjs";
import { checkedEpisodes, stagedEpisodes, type Options } from "./records.mjs";
import { transferFailure, transferPhase } from "./transfer-phase.mjs";

export function transferSettings(argv: string[], env: NodeJS.ProcessEnv) {
  const flag = argv[0];
  const policy =
    flag === "--full-draft"
      ? "full"
      : flag === "--delta-draft"
        ? "delta"
        : flag === "--commitments-draft"
          ? "commitments"
          : undefined;
  const [stage, mode, root, cutoff, guard, ...extra] = policy ? argv.slice(1) : argv;
  const repo = resolve(import.meta.dirname, "../../..");
  if (
    (policy && stage !== "capture") ||
    env.CI ||
    env.VITEST ||
    env.NODE_ENV === "test" ||
    (stage !== "capture" && stage !== "inspect" && stage !== "review" && stage !== "report") ||
    (mode !== "live" && mode !== "dry") ||
    !root ||
    !isAbsolute(root) ||
    root !== resolve(root) ||
    root === repo ||
    root.startsWith(repo + sep) ||
    !cutoff ||
    !/^[1-6]$/.test(cutoff) ||
    extra.length ||
    (mode === "dry" && (stage === "review" || stage === "report")) ||
    (mode === "live" && (stage === "capture" || stage === "review")
      ? !guard || !isAbsolute(guard)
      : guard !== undefined)
  )
    throw Error(
      "Expected manual [--full-draft|--delta-draft|--commitments-draft] capture|inspect|review|report dry|live /private/directory 1..6 [/absolute/guard]",
    );
  return { stage, mode, root, n: Number(cutoff), guard, policy } as const;
}

async function main() {
  const { stage, mode, root, n, guard, policy } = transferSettings(
    process.argv.slice(2),
    process.env,
  );
  const episodes = stagedEpisodes(
    checkedEpisodes(
      JSON.parse(readFileSync(new URL("./episodes.json", import.meta.url), "utf8")),
    ).slice(0, n),
  );
  if (episodes.length !== n || realpathSync(dirname(root)) !== dirname(root))
    throw Error("Invalid transfer path or cutoff");
  if (stage === "capture") mkdirSync(root, { mode: 0o700 });
  const dir = lstatSync(root);
  if (
    !dir.isDirectory() ||
    realpathSync(root) !== root ||
    !callerOwns(dir) ||
    !modeLacks(dir, 0o077)
  )
    throw Error("Private transfer directory required");
  process.env.OMNESIS_LOG_LEVEL = "error";
  delete process.env.OMNESIS_LOG_FILE;
  if (stage === "capture") {
    const { captureChats, readerSignature } = await import("./transfer-chats.mjs");
    const signature = readerSignature();
    const { withForks } = await import("./transfer-forks.mjs");
    const options: Options =
      mode === "live"
        ? { mode, root: join(root, "writer"), maxCalls: n * 100, guard: guard! }
        : { mode, root: join(root, "writer"), maxCalls: n * 100 };
    await transferPhase("capture", () =>
      withForks({ ...options, policy }, episodes, async (...args) => {
        await captureChats(root, ...args, signature);
      }),
    );
  }
  const { readPair } = await import("./transfer-chats.mjs");
  const { sealPair, reviewTransfer, transferReport } = await import("./transfer-grade.mjs");
  if (stage === "capture") await transferPhase("seal", () => sealPair(root, episodes));
  if (stage === "review")
    await transferPhase("review", () => reviewTransfer(root, episodes, guard!));
  const report = await transferPhase("report", () =>
    transferReport(
      readPair(root, episodes, mode),
      episodes,
      stage === "review" || stage === "report",
    ),
  );
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(transferFailure(error) + "\n");
    process.exitCode = 1;
  }
}

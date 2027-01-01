// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { reserve } from "./reserve.mjs";
import { compile, CLOCK, digest, type Archive } from "./schema.mjs";
import { demo } from "./stories.mjs";
import { competition } from "./competition.mjs";
import { checkPinnedServer, MODEL, MODEL_FILE } from "./vectors.mjs";
import { report } from "./score.mjs";
import type { Run } from "./measure.mjs";
import type { Hybrid } from "./store.mjs";

if (process.env.NODE_ENV !== "test") throw Error("Use NODE_ENV=test");
const root = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const runner = "evals/brain-life/archive";
const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "keyword" },
    candidate: { type: "string" },
    survey: { type: "boolean" },
    detail: { type: "boolean" },
    cache: { type: "string" },
    populate: { type: "boolean" },
    freeze: { type: "string" },
    once: { type: "string" },
  },
});
const alternative = values.candidate ? realpathSync(values.candidate) : undefined;
const privateDir = values.freeze || values.once;
const mode = values.mode!;
if (!["keyword", "hybrid", "both"].includes(mode)) throw Error("Use keyword, hybrid or both");
if ((mode !== "keyword") !== !!values.cache || (values.populate && !values.cache))
  throw Error("Specify a dedicated --cache only for hybrid or both");
if (
  privateDir &&
  (!alternative || alternative === root || values.detail || (values.freeze && values.once))
)
  throw Error("Frozen comparisons require two arms and aggregate output");
const survey = !!values.survey;

// Record the exact source versions. Keep the shared benchmark outside the
// treatment's identity and verify its code separately across checkouts.
function revision(path: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: path,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  const commit = git("rev-parse", "HEAD").toString().trim();
  const changes = createHash("sha256").update(commit);
  const inputs = [
    "packages/gateway/src",
    "packages/agent/src",
    "packages/core/src",
    "packages/types/src",
    "package-lock.json",
  ];
  changes.update(git("diff", "--no-ext-diff", "--binary", "HEAD", "--", ...inputs));
  for (const f of git("ls-files", "-zo", "--exclude-standard", "--", ...inputs)
    .toString()
    .split("\0")
    .filter(Boolean)
    .sort())
    changes.update(JSON.stringify([f, digest(readFileSync(join(path, f)))]));
  const names = readdirSync(join(path, runner))
    .filter((n) => n.endsWith(".mts"))
    .sort();
  const harness = digest(
    JSON.stringify(names.map((n) => [n, digest(readFileSync(join(path, runner, n)))])),
  );
  return { commit, source: changes.digest("hex"), harness };
}
function identity(payload: string) {
  const baseline = revision(root);
  const candidate = alternative ? revision(alternative) : undefined;
  if (candidate && candidate.harness !== baseline.harness) throw Error("Runner mismatch");
  if (privateDir && candidate?.source === baseline.source)
    throw Error("Paired trial requires distinct revisions");
  return {
    version: 1,
    payload,
    baseline,
    candidate,
    mode,
    survey,
    populate: !!values.populate,
    clock: CLOCK,
    node: process.version,
    ...(mode !== "keyword" ? { model: MODEL, pinned: MODEL_FILE } : {}),
  };
}
function worker(where: string, archive: Archive, hybrid?: Hybrid): Run {
  const child = spawnSync(process.execPath, ["--import", "tsx", join(runner, "worker.mts")], {
    cwd: where,
    stdio: ["pipe", "ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    timeout: 1_800_000,
    input: JSON.stringify({ archive, survey, hybrid }),
    env: {
      ...process.env,
      ARCHIVE_EVAL_WORKER: "1",
      TZ: "UTC",
      NODE_ENV: "test",
      OMNESIS_LOG_LEVEL: "error",
    },
  });
  if (child.status !== 0 || !child.output[3]) {
    if (!privateDir && child.stderr) process.stderr.write(child.stderr);
    throw Error("Archive worker failed");
  }
  return JSON.parse(child.output[3].toString()) as Run;
}
const publish = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + "\n");
async function execute() {
  const trial = privateDir ? reserve(privateDir) : undefined;
  const hash = trial?.sha256 ?? digest(JSON.stringify(demo));
  const session = identity(hash);
  const snapshot = JSON.stringify(session);
  if (values.freeze && trial) {
    trial.freeze(snapshot);
    publish({ frozen: session });
    return;
  }
  trial?.check(snapshot);
  const server = values.populate
    ? (process.env.OMNESIS_TEST_EMBEDDER_URL ?? "http://127.0.0.1:8001")
    : undefined;
  if (server) await checkPinnedServer(server);
  const archive = compile(trial?.open(snapshot) ?? demo, competition());
  const scores: Record<string, unknown> = {};
  for (const lane of mode === "both" ? ["keyword", "hybrid"] : [mode]) {
    const graph = mkdtempSync(join(tmpdir(), "omnesis-archive-"));
    try {
      const hybrid =
        lane === "hybrid" ? { cache: resolve(values.cache!), graph, server } : undefined;
      const baseline = worker(root, archive, hybrid);
      const candidate = alternative ? worker(alternative, archive, hybrid) : undefined;
      scores[lane] = report(
        archive,
        baseline,
        candidate,
        privateDir ? "aggregate" : values.detail ? "detail" : "demo",
      );
    } finally {
      rmSync(graph, { recursive: true, force: true });
    }
  }
  if (JSON.stringify(identity(hash)) !== snapshot) throw Error("Source drift during run");
  const result = { session, scores };
  trial?.publish(result);
  publish(result);
}
try {
  await execute();
} catch (err) {
  if (!privateDir) throw err;
  process.stderr.write(
    "Aggregate unavailable. Check the frozen inputs and one-use marker. No individual cases reported.\n",
  );
  process.exitCode = 1;
}

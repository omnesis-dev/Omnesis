// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { withModel } from "../dialogue-bridge.mjs";
import { MODEL } from "../dialogue-protocol.mjs";
import { isolate } from "../gateway.mjs";
import {
  checkedEpisodes,
  hash,
  readOpen,
  reserveCapture,
  type Episode,
  type Options,
} from "./records.mjs";
import { serve, session } from "./transport.mjs";
import type { Original } from "./snapshot.mjs";

export { readOpen, type Episode, type Options } from "./records.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const digest = () =>
  hash(
    [
      "index.mts",
      "transport.mts",
      "records.mts",
      "snapshot.mts",
      "dry.mts",
      "../dialogue-bridge.mts",
      "../dialogue-protocol.mts",
      "../gateway.mts",
      "../luna.mts",
      "../../watch/codex.ts",
      "../../../packages/collector/src/e2e/brain-bench/bench.ts",
      "../../../packages/agent/src/http-backend.ts",
      "../../../packages/agent/src/session.ts",
      "../../../packages/gateway/src/brain/run-driver.ts",
      "../../../packages/gateway/src/brain/knowledge/http-tools.ts",
      "../../../packages/gateway/src/brain/knowledge/cue-index.ts",
      "../../../packages/gateway/src/brain/knowledge/source-read-receipts.ts",
      "../../../packages/gateway/src/brain/knowledge/source-use.ts",
      "../../../packages/gateway/src/brain/knowledge/wiki-authoring.ts",
      "../../../packages/gateway/src/brain/knowledge/engine-frontier.ts",
      "../../../packages/gateway/src/brain/knowledge/tools.ts",
      "../../../packages/gateway/src/brain/runtime/prompts.ts",
      "../../../packages/gateway/src/brain/runtime/memory-prompts.ts",
      "../../../packages/gateway/src/brain/runtime/runtime.ts",
    ].map((path) => [path, hash(readFileSync(new URL(path, import.meta.url), "utf8"))]),
  );

let active = false;

// Standalone process only. Every run boots an empty isolated gateway.
// The caller supplies a fixed fictional stream, never questions or gold labels.
export async function runOpen(request: Options, raw: readonly Episode[]) {
  const options = Object.freeze({ ...request });
  const env = process.env;
  if (active || !relative(repo, options.root).startsWith(".." + sep))
    throw Error("Use a separate process and private directory outside the checkout");
  if (
    options.mode === "live"
      ? !options.guard ||
        !isAbsolute(options.guard) ||
        env.CI ||
        env.VITEST ||
        env.NODE_ENV === "test"
      : options.mode !== "dry" || options.guard !== undefined
  )
    throw Error("Manual evaluation only. A live run requires an absolute guard");
  const episodes = checkedEpisodes(raw);
  const implementation = digest();
  const capture = reserveCapture(options, episodes, implementation);
  let stage = "setup";
  active = true;
  try {
    await withModel(options.guard, async (run, check, signal) => {
      const home = mkdtempSync(join(tmpdir(), "open-home-"));
      process.env = { PATH: env.PATH, LANG: env.LANG, TZ: "UTC", HOME: home };
      const restore = isolate();
      try {
        const { BrainBench, compressCognitionCadences } =
          await import("../../../packages/collector/src/e2e/brain-bench/bench.js");
        const { snapshot, settle } = await import("./snapshot.mjs");
        const agent = session(
          capture,
          check ? { run, check } : { script: (await import("./dry.mjs")).scripted() },
          options.maxCalls,
        );
        const bridge = await serve(agent, signal);
        try {
          stage = "startup";
          compressCognitionCadences();
          const bench = await BrainBench.start({
            experimental: true,
            universe: "e2e-minimal",
            syncSources: false,
            clock: "virtual",
            labFeatures: { brain: true, tasks: true, watches: false },
            extraGatewayConfig: { self: { name: "Sacha Bellamy" } },
            brain: {
              bootstrap: { enabled: false },
              mergeAdjudication: { enabled: false },
              derivationBarrier: "0s",
              documentUpdateDebounce: "0s",
              workerConcurrency: 1,
              knowledge: { soonDelay: "0s", routineDelay: "0s", maxFailedAttempts: 1 },
            },
            extraInference: {
              backends: { open: bridge.backend },
              assignments: { "background-agent": "open/" + MODEL },
              allowRemoteInference: false,
            },
          });
          try {
            if (env.HOME) process.env.HOME = env.HOME;
            if (env.CODEX_HOME) process.env.CODEX_HOME = env.CODEX_HOME;
            const originals = new Map<string, Original>();
            const settled = new Set<string>();
            const abort = AbortSignal.any([signal, agent.signal]);
            if (bench.sql.prepare("SELECT 1 FROM knowledge_nodes WHERE kind='wiki' LIMIT 1").get())
              throw Error("Unexpected seed");
            for (const [index, episode] of episodes.entries()) {
              stage = "intake";
              abort.throwIfAborted();
              agent.arm(index, episode.maxRuns, (ctx) => {
                const row = bench.runRow(ctx.runId);
                return (
                  row?.kind === ctx.kind &&
                  (ctx.kind !== "time_based" ||
                    z
                      .object({ decayCheckLoopId: z.string() })
                      .safeParse(bench.runPayload(ctx.runId)).data?.decayCheckLoopId ===
                      ctx.subject) &&
                  row.status === "pending" &&
                  row.attempts === 1 &&
                  row.last_attempt_at != null &&
                  row.last_error == null &&
                  row.completed_at == null
                );
              });
              await bench.clock.set(Date.parse(episode.at));
              for (const key of episode.remove ?? []) {
                const original = originals.get(key)!;
                await bench.deleteDoc(original.id);
                original.removed = true;
              }
              if (episode.upsert.length) {
                const docs = episode.upsert.map((r) => {
                  const channel = r.channel ?? "mail";
                  const account = "synthetic:" + channel;
                  return {
                    externalId: hash(r.id),
                    sourceId: account,
                    providerId: account,
                    title: r.title,
                    content: r.body,
                    documentType: channel === "mail" ? "email" : channel,
                    sourceCreatedAt: originals.get(r.id)?.created ?? r.at,
                    sourceUpdatedAt: r.at,
                  };
                });
                await bench.harness.pushDocuments(docs);
                for (const [i, doc] of docs.entries()) {
                  const key = episode.upsert[i].id;
                  const id = await bench.docId(doc.externalId);
                  if (originals.has(key) && originals.get(key)?.id !== id)
                    throw Error("Unstable document ID");
                  originals.set(key, {
                    id,
                    created: doc.sourceCreatedAt,
                    removed: false,
                    documentHash: hash([
                      doc.title,
                      doc.content,
                      Date.parse(doc.sourceCreatedAt),
                      Date.parse(doc.sourceUpdatedAt),
                    ]),
                  });
                }
              }
              await bench.harness.refreshSearchSnapshot();
              stage = "drain";
              const timeoutMs = check ? 30 * 60_000 : 60_000;
              const parked = await settle(
                bench,
                Date.parse(episode.at),
                AbortSignal.any([abort, AbortSignal.timeout(timeoutMs)]),
              );
              agent.disarm();
              stage = "snapshot";
              capture.step(index, await snapshot(bench, episode.at, originals, settled));
              if (parked) {
                stage = "pending-retry";
                throw Error("Retry pending");
              }
            }
            abort.throwIfAborted();
            stage = "teardown";
          } finally {
            await bench.destroy();
          }
        } finally {
          await bridge.close();
          if (agent.failure) stage = agent.failure;
        }
        if (agent.failure) throw Error("Incomplete transport");
      } finally {
        restore();
        process.env = env;
        rmSync(home, { force: true, recursive: true });
      }
    });
    if (implementation !== digest()) throw Error("Implementation changed");
    stage = "replay";
    capture.seal();
    return readOpen(options.root, episodes);
  } catch {
    capture.fail(stage);
    throw Error("Open benchmark stopped at " + stage + ". Do not retry this capture.");
  } finally {
    active = false;
  }
}

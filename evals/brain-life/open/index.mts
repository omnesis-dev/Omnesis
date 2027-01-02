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
  reviewTimes,
  reserveCapture,
  type Episode,
  type Options,
} from "./records.mjs";
import { ingestEpisode, openSettings, stopAmbientSync } from "./intake.mjs";
import { serve, session } from "./transport.mjs";
import { compose } from "./draft-log.mjs";
import type { Draft } from "./draft.mjs";
import type { BrainBench } from "../../../packages/collector/src/e2e/brain-bench/bench.js";
import type { Original } from "./snapshot.mjs";

export { readOpen, type Episode, type Options } from "./records.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
export const writerFingerprint = (
  source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8"),
) =>
  hash(
    [
      "index.mts",
      "intake.mts",
      "transfer-roster.mts",
      "../reader-ready.mts",
      "../../../packages/collector/src/e2e/synth-harness.ts",
      "transport.mts",
      "actions.mts",
      "records.mts",
      "snapshot.mts",
      "dry.mts",
      "draft.mts",
      "draft-controller.mts",
      "draft-tasks.mts",
      "../../../packages/collector/src/e2e/brain-bench/knowledge-puppet.ts",
      "../../../packages/collector/src/e2e/brain-bench/source-interpretations.ts",
      "../../../packages/collector/src/e2e/brain-bench/puppet-plan.ts",
      "draft-log.mts",
      "draft-meter.mts",
      "../../../packages/agent/src/pending-document-reads.ts",
      "../../../packages/gateway/src/brain/knowledge/wiki-inventory.ts",
      "../../../packages/gateway/src/brain/knowledge/wiki-publication.ts",
      "../../../packages/gateway/src/brain/knowledge/wiki-tool-reconciliation.ts",
      "../dialogue-bridge.mts",
      "../dialogue-protocol.mts",
      "../gateway.mts",
      "../luna.mts",
      "../../watch/codex.ts",
      "../../../packages/collector/src/e2e/brain-bench/bench.ts",
      "../../../packages/agent/src/http-backend.ts",
      "../../../packages/agent/src/session.ts",
      "../../../packages/gateway/src/brain/run-driver.ts",
      "../../../packages/gateway/src/search/lexical-index.ts",
      "../../../packages/gateway/src/search/lexical-index-data.ts",
      "../../../packages/gateway/src/brain/knowledge/http-tools.ts",
      "../../../packages/gateway/src/brain/knowledge/cue-index.ts",
      "../../../packages/gateway/src/brain/knowledge/source-read-receipts.ts",
      "../../../packages/gateway/src/brain/knowledge/source-use.ts",
      "../../../packages/gateway/src/brain/knowledge/source-review-group.ts",
      "../../../packages/gateway/src/brain/runtime/tools.ts",
      "../../../packages/gateway/src/brain/knowledge/wiki-authoring.ts",
      "../../../packages/gateway/src/brain/knowledge/engine-frontier.ts",
      "../../../packages/gateway/src/brain/knowledge/engine-intake.ts",
      "../../../packages/gateway/src/brain/knowledge/engine.ts",
      "../../../packages/gateway/src/brain/knowledge/work.ts",
      "../../../packages/gateway/src/brain/knowledge/engine-organization.ts",
      "../../../packages/gateway/src/brain/knowledge/tools.ts",
      "../../../packages/gateway/src/brain/runtime/prompts.ts",
      "../../../packages/gateway/src/brain/runtime/memory-prompts.ts",
      "../../../packages/gateway/src/brain/runtime/runtime.ts",
    ].map((path) => [path, hash(source(path))]),
  );

let active = false;

// Standalone process only. Every run boots an empty isolated gateway.
// The caller supplies a fixed fictional stream, never questions or gold labels.
export async function runOpen(
  request: Options,
  raw: readonly Episode[],
  terminal?: (bench: BrainBench) => Promise<void>,
) {
  const options = Object.freeze({ ...request });
  const env = process.env;
  // On another drive, `relative` returns an absolute path: that is outside too.
  const fromRepo = relative(repo, options.root);
  if (active || !(fromRepo.startsWith(".." + sep) || isAbsolute(fromRepo)))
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
  const implementation = writerFingerprint();
  const started: { capture?: ReturnType<typeof reserveCapture> } = {};
  let stage = "setup";
  active = true;
  try {
    await withModel(options.guard, async (run, check, signal, stamp) => {
      const capture = reserveCapture(options, episodes, implementation, stamp);
      started.capture = capture;
      const home = mkdtempSync(join(tmpdir(), "open-home-"));
      process.env = { PATH: env.PATH, LANG: env.LANG, TZ: "UTC", HOME: home };
      const restore = isolate();
      try {
        const { BrainBench, compressCognitionCadences } =
          await import("../../../packages/collector/src/e2e/brain-bench/bench.js");
        const { snapshot, settle, observePlanning } = await import("./snapshot.mjs");
        const { episodeInventory, readyIndex } = await import("./transfer-roster.mjs");
        const controller = options.policy
          ? (await import("./draft-controller.mjs")).draftController()
          : undefined;
        let draft: Draft | undefined;
        const agent = session(
          capture,
          controller ??
            (check ? { run, check } : { script: (await import("./dry.mjs")).scripted() }),
          options.maxCalls,
        );
        const bridge = await serve(agent, signal);
        try {
          stage = "startup";
          compressCognitionCadences();
          const bench = await BrainBench.start({
            ...openSettings(episodes[0]!),
            extraInference: {
              backends: { open: bridge.backend },
              assignments: { "background-agent": "open/" + MODEL },
              allowRemoteInference: false,
            },
          });
          try {
            await stopAmbientSync(bench.harness);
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
              const timeoutMs = check ? 30 * 60_000 : 90_000;
              const limit = AbortSignal.any([abort, AbortSignal.timeout(timeoutMs)]);
              // The waker can start a request while pushDocuments is in flight.
              // Delay reservation until every expected original has landed and
              // the index matches. Recheck identity after each quota guard.
              const intake = Promise.withResolvers<string | undefined>();
              const prefix = episodes.slice(0, index + 1);
              if (options.policy) {
                stage = "draft";
                draft = await compose(capture, options.policy, prefix, draft, run, check, limit);
                stage = "intake";
              }
              const fingerprint = bench.sql.transaction(() =>
                hash(episodeInventory(bench.sql, prefix).identity),
              );
              agent.arm(index, episode.maxRuns, limit, async (ctx) => {
                const expected = await intake.promise;
                if (!expected || expected !== fingerprint()) return false;
                if (controller && ctx.kind === "synthesis") {
                  await controller.recover(ctx.runId, async (previous) => {
                    const run = bench.runRow(previous);
                    if (
                      run?.status !== "completed" ||
                      run.attempts !== 1 ||
                      !bench.sql
                        .prepare(
                          "SELECT 1 FROM knowledge_batches WHERE run_id=? AND status='abandoned'",
                        )
                        .get(previous)
                    )
                      return;
                    return (await bench.obs.executedTools(previous, 1)).at(-1);
                  });
                }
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
              let parked = false;
              for (const [step, now] of reviewTimes(episode).entries()) {
                limit.throwIfAborted();
                if (step === 0) {
                  let verified: string | undefined;
                  try {
                    await bench.clock.set(now);
                    await ingestEpisode(bench, episode, originals);
                    await readyIndex(bench.harness, bench.sql, limit);
                    if (controller && draft) controller.arm(draft, originals);
                    verified = fingerprint();
                  } finally {
                    // Release a waiting turn on failed intake too, without
                    // allowing a reservation or a paid call.
                    intake.resolve(verified);
                  }
                } else await bench.clock.set(now);
                stage = "drain";
                if (episode.receivedAt) await observePlanning(bench, limit);
                parked = await settle(bench, now, limit);
                if (parked) break;
              }
              agent.disarm();
              stage = "snapshot";
              if (fingerprint() !== (await intake.promise))
                throw Error("Changed episode inventory");
              capture.step(index, await snapshot(bench, episode.at, originals, settled));
              if (parked) {
                stage = "pending-retry";
                throw Error("Retry pending");
              }
            }
            abort.throwIfAborted();
            if (terminal) {
              stage = "terminal-checkpoint";
              // Any restarted test gateway inherits only the isolated home.
              process.env.HOME = home;
              delete process.env.CODEX_HOME;
              await terminal(bench);
            }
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
    if (implementation !== writerFingerprint()) throw Error("Implementation changed");
    stage = "replay";
    if (!started.capture) throw Error("Missing open capture");
    started.capture.seal();
    return readOpen(options.root, episodes);
  } catch {
    started.capture?.fail(stage);
    throw Error("Open benchmark stopped at " + stage + ". Do not retry this capture.");
  } finally {
    active = false;
  }
}

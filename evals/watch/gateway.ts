// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// eslint-disable-next-line no-restricted-imports -- evals share the isolated collector E2E kit
import "../../packages/collector/src/e2e/synth-env.js";
import { fetchAllowingSlowResponse } from "@omnesis/core";
// eslint-disable-next-line no-restricted-imports -- no package export for the E2E harness
import { SyntheticE2EHarness } from "../../packages/collector/src/e2e/synth-harness.js";
import { freezeBindings, restoreBindings } from "./bindings.js";
import type { Arrival, World } from "./types.js";
import type { Firing } from "./score.js";

export const embedder = process.env.OMNESIS_TEST_EMBEDDER_MODEL ?? "Qwen/Qwen3-Embedding-0.6B";
export interface Snapshot {
  at: string;
  head: number;
  indexed: { id: string; externalId: string }[];
  watches: {
    id: string;
    status: string;
    note: string | null;
    pending: number;
    firings: Firing[];
  }[];
}

const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });

export function gateway(start: string, url: string, owner: World["owner"], compilerTools = true) {
  const embed = process.env.OMNESIS_TEST_EMBEDDER_URL ?? "http://127.0.0.1:8001";
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(embed).hostname))
    throw new Error("Use a loopback embedder");
  const documents = new Map<string, string>();
  const h = new SyntheticE2EHarness({
    gatewayMode: "synthetic-experimental",
    labFeatures: { watches: true },
    universe: "e2e-minimal",
    extraGatewayConfig: { self: owner },
    extraGatewayEnv: { OMNESIS_WATCHBENCH_START: start, TZ: "UTC" },
    extraInference: {
      backends: { bench: { type: "http", url }, localembed: { type: "http", url: embed } },
      assignments: {
        // The compiler borrows its read-only tools from the interactive agent service.
        ...(compilerTools ? { agent: "bench/compiler" } : {}),
        "watch-compiler": "bench/compiler",
        "watch-judge": "bench/judge",
        embedder: "localembed/" + embedder,
      },
    },
  });
  // A single boundary can drain many sequential judge retries before
  // sending headers. Keep a wall-clock bound independent of model timeouts.
  const tick = (at: string, beforeArrival = false, indexExternalIds: string[] = []) =>
    h.gatewayJson<Snapshot>(
      "/admin/watch/replay",
      {
        ...post({ at, beforeArrival, indexExternalIds }),
        signal: AbortSignal.timeout(30 * 60_000),
      },
      fetchAllowingSlowResponse,
    );
  return {
    async start() {
      await h.start();
      const drained = await h.stopSyncLoopsAndDrain();
      if (drained.inflight || drained.timedOut)
        throw new Error("Unexpected synthetic sync activity");
      const self = await h.gatewayJson<{ isSelf: boolean }>("/people/self");
      if (!self.isSelf) throw new Error("Missing WatchBench owner");
      await tick(start);
    },
    async arrive(at: string, batch: Arrival[]) {
      await tick(at, true);
      const docs = batch.flatMap((a) => ("doc" in a ? [a.doc] : []));
      if (docs.length) await h.pushDocuments(docs);
      for (const a of batch)
        if ("table" in a)
          await h.pushAnalyticsRow(a.table, a.row, {
            sourceId: a.sourceId,
            primaryKey: a.primaryKey,
            schema: a.schema,
          });
      const result = await tick(
        at,
        false,
        docs.map((d) => d.externalId),
      );
      if (result.indexed.length !== docs.length)
        throw new Error("Incomplete benchmark document bindings");
      for (const { id, externalId } of result.indexed) {
        if (documents.has(externalId) && documents.get(externalId) !== id)
          throw new Error("Ambiguous benchmark document binding");
        documents.set(externalId, id);
      }
      return result;
    },
    tick,
    async install(request: string, dsl?: unknown) {
      const read = (path: string) => h.gatewayFetch(path);
      const res = await h.gatewayFetch(
        dsl ? "/admin/watch/watches" : "/admin/watch/compile",
        post(dsl ? { dsl: await restoreBindings(dsl, read, documents) } : { request }),
      );
      const answer = (await res.json()) as {
        watch?: { id: string; dsl: unknown };
        reasons?: string[];
      };
      if (res.status === 201 && answer.watch && !dsl)
        answer.watch.dsl = await freezeBindings(answer.watch.dsl, read, documents);
      return { status: res.status, answer };
    },
    async diagnostics(id: string) {
      const path = "/admin/watch/watches/" + encodeURIComponent(id);
      return {
        trace: await h.gatewayJson(path + "/trace"),
        exchanges: await h.gatewayJson(path + "/judge-exchanges"),
        state: await h.gatewayJson(path + "/state"),
      };
    },
    close: () => h.destroy(),
  };
}

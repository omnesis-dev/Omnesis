// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import { agentMessageSendResponse, agentSessionCreateResponse } from "@omnesis/core";
import { isolate, pushRows, type selectPool } from "./gateway.mjs";
import { MODEL, type dialogue } from "./dialogue-protocol.mjs";
import { openBridge } from "./dialogue-bridge.mjs";
import { traceDialogue } from "./dialogue-trace.mjs";
import type { SyntheticE2EHarness } from "../../packages/collector/src/e2e/synth-harness.js";

type Pool = ReturnType<typeof selectPool>;

async function ingest(h: SyntheticE2EHarness, rows: Pool, signal: AbortSignal) {
  const status = await h.gatewayJson<{ lab: { brain: boolean; tasks: boolean } }>("/status", {
    signal,
  });
  if (!status.lab.brain || status.lab.tasks) throw Error("Unexpected Lab features");
  const drained = await h.stopSyncLoopsAndDrain();
  if (drained.timedOut || drained.inflight) throw Error("Collectors did not drain");
  await pushRows(h, rows);
  for (;;) {
    const { totalIndexed, totalIndexErrors, totalDegraded } = await h.gatewayJson<{
      totalIndexed: number;
      totalIndexErrors?: number;
      totalDegraded?: number;
    }>("/index/stats", { signal });
    if (totalIndexErrors || totalDegraded || totalIndexed > rows.length)
      throw Error("Unexpected index");
    if (totalIndexed === rows.length) break;
    await delay(500, undefined, { signal });
  }
  const refreshed = await h.gatewayFetch("/admin/search-snapshot/refresh", {
    method: "POST",
    signal,
  });
  if (!refreshed.ok) throw Error("Could not refresh search snapshot");
  await refreshed.body?.cancel();
  const db = new Database(h.getDbPath(), { readonly: true, fileMustExist: true });
  try {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const originals = new Map<string, Pool[number]>();
    const docs = db
      .prepare<[], { id: string; key: string; body: string; source: string }>(
        "SELECT id,external_id AS key,content AS body,source_id AS source FROM documents",
      )
      .all();
    for (const doc of docs) {
      const row = byId.get(doc.key);
      if (!row || doc.source !== "synthetic:brain-life" || row.content !== doc.body)
        throw Error("Unknown document");
      byId.delete(doc.key);
      originals.set(doc.id, row);
    }
    if (byId.size || originals.size !== rows.length) throw Error("Missing document");
    return originals;
  } finally {
    db.close();
  }
}

async function ask(
  h: SyntheticE2EHarness,
  originals: Awaited<ReturnType<typeof ingest>>,
  question: string,
  arm: (signal: AbortSignal) => void,
  stop: AbortSignal,
  phase: (name: string) => void,
) {
  const turn = new AbortController();
  const signal = AbortSignal.any([stop, turn.signal, AbortSignal.timeout(10 * 60_000)]);
  const sse = await h.gatewayFetch("/agent/events", {
    headers: { Accept: "text/event-stream" },
    signal,
  });
  if (!sse.ok || !sse.body) throw Error("Cannot open agent stream");
  const reader = sse.body.getReader();
  try {
    phase("session");
    const session = agentSessionCreateResponse.parse(
      await h.gatewayJson("/agent/sessions", {
        method: "POST",
        body: JSON.stringify({ timeZone: "UTC", profile: "interactive" }),
        signal,
      }),
    );
    if (session.messageCount || session.busy || session.model !== MODEL)
      throw Error("Expected fresh session");
    const start = performance.now();
    phase("send");
    arm(signal);
    const { messageId } = agentMessageSendResponse.parse(
      await h.gatewayJson("/agent/sessions/" + session.sessionId + "/messages", {
        method: "POST",
        body: JSON.stringify({ text: question }),
        signal,
      }),
    );
    phase("transcript");
    const trace = await traceDialogue(reader, session.sessionId, messageId, originals);
    return { trace, chatMs: Math.round(performance.now() - start) };
  } finally {
    turn.abort();
    await reader.cancel().catch(() => undefined);
  }
}

// This module is used only by the standalone runner. Never reuse a gateway:
// completed conversations become searchable records. The caller supplies
// only the visible snapshot and question. No evaluator metadata crosses here.
export async function runConversation(
  rows: Pool,
  question: string,
  session: ReturnType<typeof dialogue>,
  signal: AbortSignal,
  phase: (name: string) => void,
) {
  const home = mkdtempSync(join(tmpdir(), "dialogue-home-"));
  const env = process.env;
  process.env = { PATH: env.PATH, LANG: env.LANG, HOME: home, TZ: "UTC" };
  const restore = isolate();
  let bridge: Awaited<ReturnType<typeof openBridge>> | undefined;
  try {
    bridge = await openBridge(session);
    const { SyntheticE2EHarness } =
      await import("../../packages/collector/src/e2e/synth-harness.js");
    const h = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      universe: "e2e-minimal",
      labFeatures: { brain: true, tasks: false, watches: false },
      extraGatewayConfig: {
        brain: { bootstrap: { enabled: false }, mergeAdjudication: { enabled: false } },
        search: { embedderPrefixes: { enabled: true } },
      },
      extraGatewayEnv: { OMNESIS_CHAT_DEBOUNCE_MS: "0", TZ: "UTC" },
      extraInference: {
        backends: { dialogue: bridge.backend },
        assignments: { agent: "dialogue/" + MODEL },
        allowRemoteInference: false,
      },
    });
    try {
      phase("startup");
      await h.start();
      phase("ingestion");
      const originals = await ingest(
        h,
        rows,
        AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]),
      );
      // Only after the isolated gateway has spawned, make the caller's
      // local CLI home available to WatchBench and the quota guard.
      if (env.HOME) process.env.HOME = env.HOME;
      if (env.CODEX_HOME) process.env.CODEX_HOME = env.CODEX_HOME;
      phase("subscribe");
      const result = await ask(h, originals, question, bridge.arm, signal, phase);
      phase("teardown");
      return result;
    } finally {
      await h.destroy();
    }
  } finally {
    restore();
    process.env = env;
    await bridge?.close();
    rmSync(home, { recursive: true, force: true });
  }
}

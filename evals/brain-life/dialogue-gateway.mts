// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import { agentMessageSendResponse, agentSessionCreateResponse } from "@omnesis/core";
import { waitForPeople } from "./reader-ready.mjs";
import { SOURCE, isolate, pushRows, type selectPool } from "./gateway.mjs";
import { MODEL, type dialogue, type FinalAnnotation } from "./dialogue-protocol.mjs";
import { openBridge } from "./dialogue-bridge.mjs";
import { dialogueDocuments, dialogueTurn, type DialogueDocuments } from "./dialogue-documents.mjs";
import { traceDialogue } from "./dialogue-trace.mjs";
import type { SyntheticE2EHarness } from "../../packages/collector/src/e2e/synth-harness.js";

type Pool = ReturnType<typeof selectPool>;

async function ingest(
  h: SyntheticE2EHarness,
  rows: Pool,
  signal: AbortSignal,
  phase: (name: string) => void,
) {
  const status = await h.gatewayJson<{
    lab: { brain: boolean; tasks: boolean };
    brain: { active: boolean };
  }>("/status", {
    signal,
  });
  if (!status.lab.brain || status.lab.tasks || status.brain.active !== false)
    throw Error("Expected a reader with background work parked");
  phase("collectors");
  const drained = await h.stopSyncLoopsAndDrain();
  if (drained.timedOut || drained.inflight) throw Error("Collectors did not drain");
  phase("ingestion");
  const byUrl = await pushRows(h, rows);
  phase("index");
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
  phase("snapshot");
  const refreshed = await h.gatewayFetch("/admin/search-snapshot/refresh", {
    method: "POST",
    signal,
  });
  if (!refreshed.ok) throw Error("Could not refresh search snapshot");
  await refreshed.body?.cancel();
  phase("read-index");
  const db = new Database(h.getDbPath(), { readonly: true, fileMustExist: true });
  try {
    await waitForPeople(db, signal);
    return db.transaction(() => {
      const byId = new Map(rows.map((row) => [row.id, row]));
      const originals = new Map<string, Pool[number]>();
      // This is a first import with no maintenance. Do not grant a
      // navigation exception to an unexpected page or an indexed chat.
      if (
        db.prepare("SELECT 1 FROM knowledge_nodes LIMIT 1").get() ||
        db.prepare("SELECT 1 FROM cognition_runs LIMIT 1").get()
      )
        throw Error("Background work before chat");
      const docs = db
        .prepare<[], { id: string; key: string; body: string; source: string }>(
          "SELECT id,json_extract(metadata,'$.sourceUrl') AS key,content AS body,source_id AS source FROM documents",
        )
        .all();
      for (const doc of docs) {
        phase("identity");
        const row = byId.get(byUrl.get(doc.key) ?? "");
        if (!row || doc.source !== SOURCE) throw Error("Unknown document");
        phase("content");
        if (row.content !== doc.body) throw Error("Modified document");
        byId.delete(row.id);
        originals.set(doc.id, row);
      }
      phase("coverage");
      if (byId.size || originals.size !== rows.length) throw Error("Missing document");
      return dialogueDocuments(originals, SOURCE, null);
    })();
  } finally {
    db.close();
  }
}

export async function ask(
  h: SyntheticE2EHarness,
  documents: DialogueDocuments,
  question: string,
  arm: (signal: AbortSignal, documents: DialogueDocuments) => void,
  stop: AbortSignal,
  phase: (name: string) => void,
  resume?: string,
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
    const session = resume
      ? undefined
      : agentSessionCreateResponse.parse(
          await h.gatewayJson("/agent/sessions", {
            method: "POST",
            body: JSON.stringify({ timeZone: "UTC", profile: "interactive" }),
            signal,
          }),
        );
    if (session && (session.messageCount || session.busy || session.model !== MODEL))
      throw Error("Expected fresh session");
    const sessionId = resume ?? session!.sessionId;
    const start = performance.now();
    phase("send");
    const receipts = dialogueTurn(documents);
    arm(signal, receipts.documents);
    const { messageId } = agentMessageSendResponse.parse(
      await h.gatewayJson("/agent/sessions/" + sessionId + "/messages", {
        method: "POST",
        body: JSON.stringify({ text: question }),
        signal,
      }),
    );
    phase("transcript");
    // Keep the accepted receipt in memory until the first follow-up
    // request only. Historical captures have no new transcript fields.
    let finalAnnotation: FinalAnnotation | undefined;
    const trace = await traceDialogue(
      reader,
      sessionId,
      messageId,
      receipts.documents,
      phase,
      (value) => {
        finalAnnotation = value;
      },
    );
    receipts.verify();
    return { sessionId, trace, chatMs: Math.round(performance.now() - start), finalAnnotation };
  } finally {
    turn.abort();
    await reader.cancel().catch(() => undefined);
  }
}

// Start a fresh gateway per branch. Only the optional follow-up resumes
// the original owner session. Completed conversations can become searchable
// records and are never allowed as benchmark evidence. The caller supplies
// only the visible snapshot and question. No evaluator metadata crosses here.
export async function runConversation(
  rows: Pool,
  question: string,
  session: ReturnType<typeof dialogue>,
  signal: AbortSignal,
  phase: (name: string) => void,
  follow?: {
    reply: string;
    after: (
      trace: Awaited<ReturnType<typeof traceDialogue>>,
      chatMs: number,
      finalAnnotation?: FinalAnnotation,
    ) => ReturnType<typeof dialogue>;
  },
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
        // An omitted background role inherits the reader and could dispatch
        // an unrelated discovery call while a long conversation is armed.
        assignments: { agent: "dialogue/" + MODEL, "background-agent": "missing/parked" },
        allowRemoteInference: false,
      },
    });
    try {
      phase("startup");
      await h.start();
      phase("lab");
      const documents = await ingest(
        h,
        rows,
        AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]),
        phase,
      );
      // Only after the isolated gateway has spawned, make the caller's
      // local CLI home available to WatchBench and the quota guard.
      if (env.HOME) process.env.HOME = env.HOME;
      if (env.CODEX_HOME) process.env.CODEX_HOME = env.CODEX_HOME;
      phase("subscribe");
      const { sessionId, trace, chatMs, finalAnnotation } = await ask(
        h,
        documents,
        question,
        bridge.arm,
        signal,
        phase,
      );
      if (follow) {
        const next = follow.after(trace, chatMs, finalAnnotation);
        const arm = bridge.arm;
        const second = await ask(
          h,
          documents,
          follow.reply,
          (signal, docs) => arm(signal, docs, next),
          signal,
          phase,
          sessionId,
        );
        phase("teardown");
        return { trace, chatMs, follow: { trace: second.trace, chatMs: second.chatMs } };
      }
      phase("teardown");
      return { trace, chatMs };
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

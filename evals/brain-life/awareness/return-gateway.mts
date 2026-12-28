// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import { z } from "zod";
import {
  KNOWLEDGE_PROVIDER_ID,
  KNOWLEDGE_SOURCE_ID,
} from "@omnesis/gateway/src/brain/knowledge/source-meta.js";
import { dialogueDocuments } from "../dialogue-documents.mjs";
import { ask } from "../dialogue-gateway.mjs";
import { dialogue, MAX_ROUNDS, MODEL, type Guard, type RunModel } from "../dialogue-protocol.mjs";
import { openBridge } from "../dialogue-bridge.mjs";
import { isolate, pushRows, SOURCE } from "../gateway.mjs";
import { readyIndex } from "../open/transfer-roster.mjs";
import { afterChange, question, type Fact, type Row, type trials } from "./return-story.mjs";
import {
  delivered,
  opening,
  score,
  type Book,
  type Opening,
  type Passage,
} from "./return-score.mjs";
import type { SyntheticE2EHarness } from "../../../packages/collector/src/e2e/synth-harness.js";

export const limit = 4;
export const digest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
export type Driver = {
  stop: AbortSignal;
  phase: (s: string) => void;
  live?: {
    check: Guard;
    run: RunModel;
    reserve: (n: number, inputBytes: number, packetDocuments: number, packetMatch: boolean) => void;
    finish: (
      n: number,
      usage: { inputTokens: number; cachedTokens: number; outputTokens: number; ms: number },
    ) => void;
  };
};
type Trial = (typeof trials)[number];

function inventory(db: Database.Database, rows: Row[]) {
  const stats = db
    .prepare<[string], { n: number; version: number }>(
      "SELECT doc_count n,dirty_version version FROM source_stats WHERE source_id=?",
    )
    .get(SOURCE);
  const root = db
    .prepare<
      [string, string],
      { documentId: string; nodeId: string; sourceId: string; content: string }
    >(
      "SELECT d.id documentId,n.id nodeId,d.source_id sourceId,d.content FROM documents d JOIN knowledge_nodes n ON n.id=d.external_id WHERE d.provider_id=? AND d.source_id=? AND n.kind='root'",
    )
    .all(KNOWLEDGE_PROVIDER_ID, KNOWLEDGE_SOURCE_ID);
  if (!stats || stats.n !== rows.length || root.length !== 1)
    throw Error("Unverified source state");
  const all = db
    .prepare<[], Row & { physical: string; source: string; provider: string }>(
      "SELECT id physical,source_id source,provider_id provider,external_id id,title,content,source_created_at created,source_updated_at updated FROM documents",
    )
    .all();
  const expected = new Map(rows.map((r) => [r.id, r]));
  const book = new Map<string, Row>();
  for (const { physical, source, provider, ...row } of all) {
    if (physical === root[0]!.documentId) continue;
    if (source !== SOURCE || provider !== SOURCE || !isDeepStrictEqual(expected.get(row.id), row))
      throw Error("Unexpected synthetic original");
    expected.delete(row.id);
    book.set(physical, row);
  }
  if (expected.size || book.size !== rows.length) throw Error("Incomplete roster");
  return { book, documents: dialogueDocuments(book, SOURCE, root[0]!), version: stats.version };
}

function physical(book: Book, key: string) {
  const found = [...book].find(([, r]) => r.id === key);
  if (!found) throw Error("Missing synthetic identity");
  return found[0];
}

// The warm-up and dry drivers know the synthetic route. They only quote
// complete texts actually delivered and are never graded as model answers.
function scripted(
  facts: Fact[],
  book: Book,
  packet: Opening,
  receipts: Passage[][],
  prompt: string,
) {
  const reply = (next: unknown) => ({
    text: JSON.stringify(next),
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
  });
  const rows = facts.map(({ id }) => ({ id, documentId: physical(book, id) }));
  if (!receipts.length) {
    if (!facts.length)
      return reply({ tool: "knowledge_recall", arguments: { question: prompt, limit: 3 } });
    if (!facts.every((f) => packet.ids.includes(f.id)))
      return reply({
        tool: "fetch_many",
        arguments: { documents: rows.map(({ documentId }) => ({ documentId })) },
      });
  }
  if (facts.length && (!receipts.length || (receipts[0]!.length && receipts.length === 1))) {
    const annotations = rows.map(({ id, documentId }) => {
      const quote = book.get(documentId)!.content;
      if (!packet.ids.includes(id) && !receipts.flat().some((r) => r.id === id && r.body === quote))
        throw Error("Missing scripted body");
      return { documentId, quote };
    });
    return reply({ tool: "annotate_many", arguments: { annotations } });
  }
  return reply({ answer: facts.map((f) => f.value).join(",") || "UNKNOWN" });
}

const transcript = z.array(z.object({ role: z.string(), content: z.string().nullable() }));
async function chat(
  h: SyntheticE2EHarness,
  bridge: Awaited<ReturnType<typeof openBridge>>,
  roster: ReturnType<typeof inventory>,
  prompt: string,
  facts: Fact[],
  expected: string[],
  driver: Driver,
) {
  const { book, documents } = roster;
  const { phase, live } = driver;
  let packet: Opening | undefined;
  const receipts: Passage[][] = [];
  let packetMatch = false;
  let n = 0,
    requestBytes = 0;
  const measured: RunModel = async (system, input, signal, schema, offer) => {
    phase("dispatch");
    if (++n > limit) throw Error("Exceeded return budget");
    const budget = "At most " + (MAX_ROUNDS + 1 - n) + " responses remain including this one.";
    if (!system.includes(budget)) throw Error("Unknown protocol");
    system = system.replace(
      budget,
      "At most " + (limit + 1 - n) + " responses remain including this one.",
    );
    const shown = opening(system, book);
    if (!packet) {
      packet = shown;
      packetMatch = isDeepStrictEqual([...packet.ids].sort(), [...expected].sort());
      if (!live && !packetMatch) {
        phase(packet.ids.length ? "unexpected-packet" : "missing-packet");
        throw Error("Dry exposure mismatch");
      }
    } else {
      if (!isDeepStrictEqual(packet, shown)) throw Error("Changing packet");
      const last = transcript.parse(JSON.parse(input)).at(-1);
      if (last?.role !== "tool" || !last.content) throw Error("Missing provider tool receipt");
      receipts.push(delivered(JSON.parse(last.content), book));
    }
    const bytes = Buffer.byteLength(system) + Buffer.byteLength(input);
    requestBytes += bytes;
    if (!live) return scripted(facts, book, packet, receipts, prompt);
    phase("reserve");
    signal.throwIfAborted();
    live.reserve(n, bytes, packet.ids.length, packetMatch);
    phase("model");
    const start = performance.now();
    const result = await live.run(system, input, signal, schema, offer);
    const { inputTokens, cachedTokens, outputTokens } = result;
    live.finish(n, {
      inputTokens,
      cachedTokens,
      outputTokens,
      ms: Math.round(performance.now() - start),
    });
    return result;
  };
  const session = dialogue(prompt, measured, live?.check);
  const { trace, sessionId, chatMs } = await ask(
    h,
    documents,
    prompt,
    (s, d) => bridge.arm(s, d, session),
    driver.stop,
    phase,
  ).catch((error: unknown) => {
    if (session.failure && session.failure !== "model") phase("request-" + session.failure);
    throw error;
  });
  phase("verification");
  const last = session.rounds.at(-1);
  if (
    !packet ||
    session.failure ||
    (!session.done && last?.citedAnswerHash !== digest(trace.answer)) ||
    (last?.outcome === "answer" ? n - 1 : n) !== trace.steps.length ||
    !trace.steps.every((s, i) => s.tool === session.rounds[i]?.outcome)
  )
    throw Error("Unconfirmed response");
  const metrics = score(trace, book, facts, packet, receipts);
  if (
    !live &&
    (!metrics.success ||
      metrics.failedTools ||
      !trace.citations.every((c) => c.quote === book.get(physical(book, c.id))?.content))
  )
    throw Error("Incomplete scripted response");
  return { sessionId, metrics: { ...metrics, packetMatch, chatMs, requestBytes, requests: n } };
}

export async function exchange({ episode, warm }: Trial, driver: Driver) {
  const { stop, phase } = driver;
  const home = mkdtempSync(join(tmpdir(), "return-home-")),
    env = process.env;
  process.env = { PATH: env.PATH, LANG: env.LANG, HOME: home, TZ: "UTC" };
  const restore = isolate();
  let bridge: Awaited<ReturnType<typeof openBridge>> | undefined;
  try {
    bridge = await openBridge(
      dialogue("unarmed", async () => {
        throw Error("Unarmed bridge");
      }),
    );
    const { SyntheticE2EHarness } =
      await import("../../../packages/collector/src/e2e/synth-harness.js");
    const h = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      universe: "e2e-minimal",
      labFeatures: { brain: true, tasks: false, watches: false },
      extraGatewayConfig: {
        brain: { bootstrap: { enabled: false }, mergeAdjudication: { enabled: false } },
        agent: { useBrainKnowledgeMode: "check_stale_claims" },
      },
      // Keep projected chats out of search for the entire paired exchange.
      extraGatewayEnv: {
        OMNESIS_CHAT_DEBOUNCE_MS: "1800000",
        TZ: "UTC",
        OMNESIS_BRIEFS_VIRTUAL_CLOCK: "1",
        OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS: String(Date.parse("2026-09-10T12:00:00Z")),
      },
      extraInference: {
        backends: { repeat: bridge.backend },
        assignments: { agent: "repeat/" + MODEL, "background-agent": "missing/parked" },
        allowRemoteInference: false,
      },
    });
    try {
      phase("start");
      await h.start();
      const status = await h.gatewayJson<{
        lab: { brain: boolean; tasks: boolean };
        brain: { active: boolean };
      }>("/status", { signal: stop });
      if (!status.lab.brain || status.lab.tasks || status.brain.active !== false)
        throw Error("Unexpected Lab state");
      const drain = await h.stopSyncLoopsAndDrain();
      if (drain.timedOut || drain.inflight) throw Error("Busy fixture");
      const db = new Database(h.getDbPath(), { readonly: true, fileMustExist: true });
      try {
        phase("ingest");
        await pushRows(h, episode.initial);
        await readyIndex(h, db, stop);
        const before = inventory(db, episode.initial);
        if (env.HOME) process.env.HOME = env.HOME;
        if (env.CODEX_HOME) process.env.CODEX_HOME = env.CODEX_HOME;
        const prior = warm
          ? await chat(h, bridge, before, episode.warm.question, episode.warm.facts, [], {
              stop,
              phase,
            })
          : undefined;
        if (
          prior &&
          (prior.metrics.firstAction !== "fetch_many" ||
            prior.metrics.requests !== 3 ||
            prior.metrics.accepted !== episode.warm.facts.length)
        )
          throw Error("Missing warm-up");
        phase("change");
        const change = episode.change;
        if (change) {
          if ("remove" in change)
            await h.gatewayJson("/documents/" + physical(before.book, change.remove), {
              method: "DELETE",
              signal: stop,
            });
          else await pushRows(h, [change.upsert]);
          await readyIndex(h, db, stop);
        }
        phase("snapshot");
        const rows = afterChange(episode);
        const after = inventory(db, rows);
        if (change ? after.version <= before.version : after.version !== before.version)
          throw Error("Wrong ingest fence");
        for (const [id, row] of before.book)
          if (rows.some((r) => r.id === row.id) && physical(after.book, row.id) !== id)
            throw Error("Unstable identity");
        const response = await chat(
          h,
          bridge,
          after,
          question(episode),
          episode.repeat.facts,
          warm ? episode.expectedPacket : [],
          driver,
        );
        if (
          response.sessionId === prior?.sessionId ||
          inventory(db, rows).version !== after.version
        )
          throw Error("Repeated chat or drift");
        return response.metrics;
      } finally {
        db.close();
      }
    } finally {
      await h.destroy();
    }
  } finally {
    restore();
    process.env = env;
    try {
      await bridge?.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

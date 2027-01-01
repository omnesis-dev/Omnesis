// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import { z } from "zod";
import { dialogueRoster } from "../dialogue-documents.mjs";
import { ask } from "../dialogue-gateway.mjs";
import {
  dialogue,
  responseBudget,
  MODEL,
  type Guard,
  type RunModel,
} from "../dialogue-protocol.mjs";
import { openBridge } from "../dialogue-bridge.mjs";
import { isolate, pushRows, SOURCE } from "../gateway.mjs";
import { readyIndex } from "../open/transfer-roster.mjs";
import { sourceSearch, verifySearch } from "../rehearsal-search.mjs";
import { afterChange, question, type Episode, type Row, type trials } from "./return-story.mjs";
import {
  delivered,
  opening,
  observeOpening,
  type OpeningState,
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
    observe: (state: OpeningState) => void;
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
  // With maintenance parked there is no first tick to create an overview.
  // Both arms must see the same bare originals and no maintained pages.
  if (
    !stats ||
    stats.n !== rows.length ||
    db.prepare("SELECT 1 FROM knowledge_nodes LIMIT 1").get()
  )
    throw Error("Unverified source state");
  const all = db
    .prepare<[], Row & { physical: string; source: string; provider: string }>(
      "SELECT id physical,source_id source,provider_id provider,external_id id,title,content,source_created_at created,source_updated_at updated FROM documents",
    )
    .all();
  const expected = new Map(rows.map((r) => [r.id, r]));
  const book = new Map<string, Row>();
  for (const { physical, source, provider, ...row } of all) {
    if (source !== SOURCE || provider !== SOURCE || !isDeepStrictEqual(expected.get(row.id), row))
      throw Error("Unexpected synthetic original");
    expected.delete(row.id);
    book.set(physical, row);
  }
  if (expected.size || book.size !== rows.length) throw Error("Incomplete roster");
  return {
    book,
    documents: dialogueRoster(
      new Map([...book].map(([id, row]) => [id, { ...row, sourceId: SOURCE }])),
      new Map(),
    ),
    version: stats.version,
  };
}

function physical(book: Book, key: string) {
  const found = [...book].find(([, r]) => r.id === key);
  if (!found) throw Error("Missing synthetic identity");
  return found[0];
}

// The warm-up and dry drivers know the synthetic route. They only quote
// complete texts actually delivered and are never graded as model answers.
export function scripted(
  { question, facts }: Episode["repeat"],
  book: Book,
  packet: Opening,
  receipts: Passage[][],
  latest: unknown,
) {
  const reply = (next: unknown) => ({
    text: JSON.stringify(next),
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
  });
  const rows = facts.map(({ id }) => ({ id, documentId: physical(book, id) }));
  const missing = rows.filter(({ id }) => !packet.ids.includes(id));
  if (!receipts.length) {
    if (!facts.length)
      return reply({ tool: "knowledge_recall", arguments: { question, limit: 3 } });
    if (missing.length)
      return reply({
        tool: "fetch_many",
        arguments: { documents: missing.map(({ documentId }) => ({ documentId })) },
      });
  }
  // A complete opening skips the fetch, but still needs an independent search.
  const beforeSearch = !facts.length || missing.length ? 1 : 0;
  if (receipts.length === beforeSearch) return reply(sourceSearch(question));
  if (receipts.length === beforeSearch + 1) {
    verifySearch(latest);
    if (!facts.length) return reply({ answer: "UNKNOWN" });
    const annotations = rows.map(({ id, documentId }) => {
      const quote = book.get(documentId)!.content;
      if (!packet.ids.includes(id) && !receipts.flat().some((r) => r.id === id && r.body === quote))
        throw Error("Missing scripted body");
      return { documentId, quote };
    });
    return reply({ tool: "annotate_many", arguments: { annotations } });
  }
  return reply({ answer: facts.map((f) => f.value).join(",") });
}

const transcript = z.array(z.object({ role: z.string(), content: z.string().nullable() }));
async function chat(
  h: SyntheticE2EHarness,
  bridge: Awaited<ReturnType<typeof openBridge>>,
  roster: ReturnType<typeof inventory>,
  prompt: string,
  target: Episode["repeat"],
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
    if (!system.includes(responseBudget(limit + 1 - n))) throw Error("Unknown protocol");
    const shown = packet
      ? opening(system, book)
      : observeOpening(system, book, expected, live?.observe);
    let latest: unknown;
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
      latest = JSON.parse(last.content);
      receipts.push(delivered(latest, book));
    }
    const bytes = Buffer.byteLength(system) + Buffer.byteLength(input);
    requestBytes += bytes;
    if (!live) return scripted(target, book, packet, receipts, latest);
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
  const session = dialogue(prompt, measured, live?.check, { limit });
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
  const metrics = score(trace, book, target.facts, packet, receipts);
  if (
    !live &&
    (!metrics.success ||
      metrics.failedTools ||
      !trace.steps.some((s) => s.tool === "search_many") ||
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
          ? await chat(h, bridge, before, episode.warm.question, episode.warm, [], {
              stop,
              phase,
            })
          : undefined;
        if (
          prior &&
          (prior.metrics.firstAction !== "fetch_many" ||
            prior.metrics.firstAnnotation !== 3 ||
            prior.metrics.requests !== limit ||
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
          episode.repeat,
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

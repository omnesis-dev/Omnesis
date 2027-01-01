// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import { z } from "zod";
import { openBridge } from "../dialogue-bridge.mjs";
import { dialogueRoster } from "../dialogue-documents.mjs";
import { ask } from "../dialogue-gateway.mjs";
import { dialogue, MODEL, type Guard, type RunModel } from "../dialogue-protocol.mjs";
import { deliveredCitedAnswer } from "../dialogue-run.mjs";
import { isolate } from "../gateway.mjs";
import { readyIndex } from "../open/transfer-roster.mjs";
import { sourceSearch, verifySearch } from "../rehearsal-search.mjs";
import { delivered, opening, type Book, type Passage } from "../awareness/return-score.mjs";
import { action, evaluate, expected, key, type Action } from "./chat-score.mjs";
import type { Entry, Episode } from "./histories.mjs";
import type { SyntheticE2EHarness } from "../../../packages/collector/src/e2e/synth-harness.js";

export type Trial = { episode: Episode; warm: boolean; revision: boolean };
export const budget = 5;
type Live = { check: Guard; run: RunModel; reserve: (n: number) => void };
const now = Date.parse("2026-10-21T12:00:00Z");

function row([title, content]: Entry, i: number, arrival = false) {
  const at = new Date(now - (arrival ? 1 : 10 + i) * 3600000).toISOString();
  return {
    id: key(i),
    sourceId: "synthetic:reading-" + (arrival ? 4 : i % 4),
    title,
    content,
    created: at,
    updated: at,
  };
}
type Row = ReturnType<typeof row>;

async function ingest(
  h: SyntheticE2EHarness,
  db: Database.Database,
  rows: Row[],
  prior: Row[],
  signal: AbortSignal,
) {
  await h.pushDocuments(
    rows.map(({ id, sourceId, title, content, created, updated }) => ({
      externalId: id,
      providerId: sourceId,
      sourceId,
      title,
      content,
      documentType: "file",
      sourceCreatedAt: created,
      sourceUpdatedAt: updated,
    })),
  );
  await readyIndex(h, db, signal);
  return inventory(db, [...prior, ...rows]);
}

function inventory(db: Database.Database, rows: Row[]) {
  const all = db
    .prepare<[], Row & { physical: string; provider: string }>(
      "SELECT id physical,provider_id provider,source_id sourceId,external_id id,title,content,source_created_at created,source_updated_at updated FROM documents ORDER BY id",
    )
    .all();
  const expected = new Map(rows.map((r) => [r.id, r]));
  const book = new Map<string, Row>();
  for (const { physical, provider, ...r } of all) {
    if (provider !== r.sourceId || !isDeepStrictEqual(expected.get(r.id), r))
      throw Error("Unexpected original");
    expected.delete(r.id);
    book.set(physical, r);
  }
  if (
    expected.size ||
    book.size !== rows.length ||
    db.prepare("SELECT 1 FROM knowledge_nodes LIMIT 1").get()
  )
    throw Error("Unverified roster");
  return { book, documents: dialogueRoster(book, new Map()) };
}

const transcript = z.array(z.object({ role: z.string(), content: z.string().nullable() }));
const recorded = z.object({
  kind: z.literal("annotate.batch"),
  items: z.array(
    z.object({ kind: z.literal("annotate.recorded"), documentId: z.string(), quote: z.string() }),
  ),
});
// Only the rehearsal reader knows the labels. Preserve the recall sequence
// and verify both originals before the independent search and citation.
export function scriptedReader(
  e: Episode,
  revision: boolean,
  book: Book,
  history: Action[],
  receipts: Passage[][],
  latest: unknown,
) {
  const { facts } = expected(e, revision);
  const reply = (command: unknown) => ({
    text: JSON.stringify(command),
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
  });
  const recall = (question: string, limit: number) =>
    reply({ tool: "knowledge_recall", arguments: { question, limit } });
  if (!history.length) return recall(e.question, 6);
  const last = history.at(-1)!.tool;
  const annotations = facts.map(({ id }) => {
    const [documentId, r] = [...book].find(([, entry]) => entry.id === id)!;
    return { documentId, quote: r.content };
  });
  const missing = annotations.filter(
    ({ documentId, quote }) =>
      !receipts.flat().some((r) => r.id === book.get(documentId)!.id && r.body === quote),
  );
  if (missing.length) {
    if (history.length === 1 && !revision && receipts[0]!.some((r) => r.id === facts[0].id))
      return recall(e.followUp, 4);
    if (last === "fetch_many") throw Error("Unconfirmed scripted read");
    return reply({
      tool: "fetch_many",
      arguments: { documents: missing.map(({ documentId }) => ({ documentId })) },
    });
  }
  if (last === "annotate_many") {
    const accepted = recorded.safeParse(latest);
    const wanted = annotations.map((a) => ({ kind: "annotate.recorded", ...a }));
    if (!accepted.success || !isDeepStrictEqual(accepted.data.items, wanted))
      throw Error("Unconfirmed scripted citations");
    return reply({ answer: facts[1].value });
  }
  if (last !== "search_many") return reply(sourceSearch(e.question));
  verifySearch(latest);
  return reply({ tool: "annotate_many", arguments: { annotations } });
}

async function chat(
  h: SyntheticE2EHarness,
  bridge: Awaited<ReturnType<typeof openBridge>>,
  { book, documents }: ReturnType<typeof inventory>,
  episode: Episode,
  revision: boolean,
  stop: AbortSignal,
  phase: (name: string) => void,
  live?: Live,
) {
  const shown: Passage[][] = [],
    actions: Action[] = [];
  const run: RunModel = async (system, input, signal, schema, offer) => {
    // Independent deliveries change the source counters. A direct opening
    // would mix in a different shortcut and must stop the comparison.
    if (opening(system, book).ids.length) throw Error("Unexpected opening");
    let latest: unknown;
    if (actions.length) {
      const last = transcript.parse(JSON.parse(input)).at(-1);
      if (last?.role !== "tool" || !last.content) throw Error("Missing receipt");
      latest = JSON.parse(last.content);
      shown.push(delivered(latest, book));
    }
    const result = live
      ? await live.run(system, input, signal, schema, offer)
      : scriptedReader(episode, revision, book, actions, shown, latest);
    actions.push(action(result.text, episode.question));
    return result;
  };
  const session = dialogue(episode.question, run, live?.check, {
    // Two recalls, fallback fetch, search, citations and reply can take six
    // scripted responses. The measured model still has five.
    limit: live ? budget : 6,
    reserve: live?.reserve,
  });
  const { trace, sessionId, chatMs } = await ask(
    h,
    documents,
    episode.question,
    (signal, docs) => bridge.arm(signal, docs, session),
    stop,
    phase,
  ).catch((err: unknown) => {
    if (session.failure) phase("dialogue-" + session.failure);
    throw err;
  });
  phase("receipts");
  const { rounds } = session;
  if (
    session.failure ||
    (!session.done && !deliveredCitedAnswer(rounds, trace)) ||
    actions.length !== rounds.length ||
    actions.length !== trace.steps.length + Number(session.done) ||
    !actions.every(
      (a, i) => a.tool === rounds[i]?.outcome && a.tool === (trace.steps[i]?.tool ?? "answer"),
    )
  )
    throw Error("Unconfirmed terminal receipt");
  const metrics = evaluate(episode, revision, trace, book, shown, actions);
  if (!live && (!metrics.grounded || metrics.errors || metrics.annotations !== 2 || !metrics.usual))
    throw Error("Incomplete scripted exchange");
  return { sessionId, metrics: { ...metrics, requests: rounds.length, chatMs } };
}

export async function exchange(
  { episode, warm, revision }: Trial,
  stop: AbortSignal,
  phase: (name: string) => void,
  live?: Live,
) {
  const env = process.env;
  const home = mkdtempSync(join(tmpdir(), "companion-home-"));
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
      extraGatewayEnv: {
        OMNESIS_CHAT_DEBOUNCE_MS: "1800000",
        TZ: "UTC",
        OMNESIS_BRIEFS_VIRTUAL_CLOCK: "1",
        OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS: String(now),
      },
      extraInference: {
        backends: { repeat: bridge.backend },
        assignments: { agent: "repeat/" + MODEL, "background-agent": "missing/parked" },
        allowRemoteInference: false,
      },
    });
    try {
      phase("boot");
      await h.start();
      const state = await h.gatewayJson<{
        lab: { brain: boolean; tasks: boolean };
        brain: { active: boolean };
      }>("/status", { signal: stop });
      const drain = await h.stopSyncLoopsAndDrain();
      if (
        !state.lab.brain ||
        state.lab.tasks ||
        state.brain.active !== false ||
        drain.timedOut ||
        drain.inflight
      )
        throw Error("Unstable fixture");
      const db = new Database(h.getDbPath(), { readonly: true, fileMustExist: true });
      try {
        phase("ingest");
        const initial = episode.records.map((r, i) => row(r, i));
        const before = await ingest(h, db, initial, [], stop);
        const prior = warm
          ? await chat(h, bridge, before, episode, false, stop, (s) => phase("prior-" + s))
          : undefined;
        phase("arrival");
        const arrival = row(
          revision
            ? episode.correction
            : [
                "Night fern",
                "The starling boxes are under the cedars. Watch the chicks through the round pane.",
              ],
          initial.length,
          true,
        );
        const after = await ingest(h, db, [arrival], initial, stop);
        for (const [id, r] of before.book)
          if (!isDeepStrictEqual(r, after.book.get(id))) throw Error("Original changed");
        if (live) {
          if (env.HOME) process.env.HOME = env.HOME;
          if (env.CODEX_HOME) process.env.CODEX_HOME = env.CODEX_HOME;
        }
        const response = await chat(h, bridge, after, episode, revision, stop, phase, live);
        phase("verify");
        if (
          response.sessionId === prior?.sessionId ||
          !isDeepStrictEqual(after.book, inventory(db, [...initial, arrival]).book)
        )
          throw Error("Repeated session or drift");
        const priorState: "none" | "complete" | "second" | "fallback" = prior
          ? prior.metrics.firstCovered
            ? "complete"
            : prior.metrics.fallback
              ? "fallback"
              : "second"
          : "none";
        return { ...response.metrics, prior: priorState };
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

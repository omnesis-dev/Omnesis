// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** One automatic lookup. Neither reader receives a page id, a subject,
 * the gold sources or an earlier answer. Only the worker's ability to
 * recheck a same-page route differs. See NEIGHBORS.md for the protocol. */
import { isAbsolute } from "node:path";
import { z } from "zod";
import { fitToolResultForModel } from "@omnesis/agent";
import { withModel } from "../dialogue-bridge.mjs";
import { jsonReply, MODEL } from "../dialogue-protocol.mjs";
import { isolate } from "../gateway.mjs";
import { hash } from "../interpretations/world.mjs";
import { instant } from "../pockets/cases.mjs";
import { books, collection, type Collection } from "./cases.mjs";
import { independent, openVolume } from "./catalog.mjs";
import { assessRead, answer, reply } from "./follow.mjs";
import { openSnapshot } from "./originals.mjs";
import { seasons, almanac, winter, solstice } from "./seasons.mjs";

type Ask = Collection["requests"][number];
type Shelf = Awaited<ReturnType<typeof openSnapshot>>;
/** Treat dates as sensitivity inputs, never labels. Keep bodies,
 * commands and the competing library intact. No inference from questions. */
export const calendars = ["sequence", "reverse", "batch"] as const;
type Calendar = (typeof calendars)[number];

export function redate(collection: Collection, clock: Calendar) {
  const rows = new Map(collection.rows);
  const seen = new Set<string>();
  const batch = new Date(instant - 40 * 86_400_000).toISOString();
  for (const page of collection.edition.pages) {
    const originals = page.claims.map(({ doc }) => {
      const row = rows.get(doc);
      if (!row || seen.has(doc)) throw Error("Expected an independent record");
      seen.add(doc);
      return row;
    });
    const dates = originals.map((r) => r.at).sort();
    if (clock === "reverse") dates.reverse();
    for (const [i, row] of originals.entries()) {
      rows.set(row.id, { ...row, at: clock === "batch" ? batch : dates[i]! });
    }
  }
  if (rows.size !== seen.size) throw Error("Unassigned record");
  return { ...collection, rows };
}

export function assemble(transfer: boolean, clock?: Calendar) {
  if (clock && !transfer) throw Error("Calendar controls require the transfer set");
  const prior = [
    ...seasons(),
    ...almanac(),
    ...winter(),
    ...solstice(),
    ...books.map((b) => ({ collection: collection(b), now: instant })),
  ];
  const target = transfer
    ? independent.map((b) => {
        const book = openVolume(b);
        return { collection: clock ? redate(book, clock) : book, now: instant };
      })
    : prior;
  const volumes = transfer ? [...prior, ...target] : prior;
  const now = Math.max(...volumes.map((v) => v.now));
  const rows = new Map(
    volumes.flatMap((v) => [...v.collection.rows]).sort(([a], [b]) => a.localeCompare(b)),
  );
  const pages = volumes
    .flatMap((v) => v.collection.edition.pages)
    .sort((a, b) => a.id.localeCompare(b.id));
  const requests = target
    .flatMap((v) => v.collection.requests)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (
    rows.size !== volumes.reduce((n, v) => n + v.collection.rows.size, 0) ||
    new Set(pages.map((p) => p.id)).size !== pages.length ||
    new Set(requests.map((r) => r.id)).size !== requests.length ||
    requests.length !== (transfer ? 120 : 728)
  )
    throw Error("Unexpected library");
  // This combines unrelated fictional topics as distractors. It is not
  // a single timeline. No overview can supply the identity of the answer.
  return {
    now,
    library: { rows, edition: { pages, overview: [] }, requests } satisfies Collection,
  };
}

export async function lookup(shelf: Shelf, request: Ask, withTopic: boolean) {
  const result = await shelf.run(request.q, 6, true, undefined, false, undefined, withTopic);
  const delivery = fitToolResultForModel(result.batch, 12000, {
    timeZone: "UTC",
    toolName: "knowledge_recall",
  });
  if (delivery.shrink || result.opened.size !== 6) throw Error("Partial lookup");
  const text = delivery.text;
  const records = [...result.opened].map(([id, body]) => ({ id, body }));
  const ids = records.map((r) => r.id);
  if (records.some(({ id, body }) => !text.includes(id) || !text.includes(JSON.stringify(body))))
    throw Error("Record missing after delivery");
  const hits = request.proof.filter((p) => result.opened.get(p.doc)?.includes(p.quote));
  return {
    text,
    records,
    verifyAnnotations: result.verifyAnnotations,
    metrics: {
      ids,
      ms: result.elapsed,
      relatedMs: result.relatedMs,
      queries: result.queries.length,
      digest: hash(text),
      bytes: Buffer.byteLength(text),
      hits: hits.length,
      complete: !!hits.length && hits.length === request.proof.length,
    },
  };
}

export async function compareShelf(transfer: boolean, clock?: Calendar) {
  const { now, library } = assemble(transfer, clock);
  const shelf = await openSnapshot(now, library);
  try {
    const pairs = [];
    for (const [n, request] of library.requests.entries()) {
      const first = await lookup(shelf, request, n % 2 === 1);
      const second = await lookup(shelf, request, n % 2 === 0);
      const [prior, topic] = n % 2 === 1 ? ([second, first] as const) : ([first, second] as const);
      const a = prior.metrics,
        b = topic.metrics;
      if (
        a.queries !== b.queries ||
        a.ids.slice(0, 4).some((id, i) => id !== b.ids[i]) ||
        a.ids.filter((id) => !b.ids.includes(id)).length > 1
      )
        throw Error("Different searches or displaced protected results");
      const changed = a.ids.some((id, i) => id !== b.ids[i]);
      if (!changed && a.digest !== b.digest) throw Error("Unstable identical lookup");
      pairs.push({ request, prior, topic, changed, transfer });
    }
    return pairs;
  } finally {
    shelf.close();
  }
}

async function runTrial(mode: string, guard?: string) {
  const restore = isolate();
  try {
    const clock = calendars.find((v) => v === mode);
    const pairs = await compareShelf(mode === "transfer" || !!clock, clock);
    if (mode === "measure" || mode === "transfer" || clock) {
      for (const { request, prior, topic, changed, transfer } of pairs)
        process.stdout.write(
          JSON.stringify({
            id: request.id,
            kind: request.kind,
            required: request.proof.length,
            prior: prior.metrics,
            topic: topic.metrics,
            clock,
            changed,
            transfer,
          }) + "\n",
        );
      return;
    }
    // Only changed batches get separate answers. The decision to include
    // a question does not depend on the expected records or either score.
    const different = pairs.filter((p) => p.changed);
    await withModel(guard, async (run, check, signal, stamp) => {
      const schema = z.toJSONSchema(answer, { target: "draft-7" });
      for (const [n, pair] of different.entries())
        for (const packed of [n % 2 === 1, n % 2 === 0]) {
          const { request } = pair;
          const { text, records, metrics } = packed ? pair.topic : pair.prior;
          const turn = {
            bank: "neighbors",
            id: request.id,
            kind: request.kind,
            packed,
            model: guard ? MODEL : "scripted",
            stamp,
          };
          const input = JSON.stringify({ question: request.q }) + "\nTool result:\n" + text;
          const digest = hash(JSON.stringify([reply, input, schema]));
          let response: z.infer<typeof answer> = { answer: "", citations: [] };
          const calls = [];
          if (guard) {
            if (!check || (await check(signal)) !== 0) throw Error("Quota guard stopped the study");
            signal.throwIfAborted();
            process.stdout.write(JSON.stringify({ ...turn, started: 1, digest }) + "\n");
            const start = performance.now();
            const out = await run(reply, input, signal, schema);
            calls.push({
              inputTokens: out.inputTokens,
              cachedTokens: out.cachedTokens,
              outputTokens: out.outputTokens,
              ms: performance.now() - start,
              digest,
            });
            response = answer.parse(jsonReply(out.text));
          }
          const scores = assessRead(request.proof, records, response);
          process.stdout.write(
            JSON.stringify({ ...turn, ...metrics, digest, response, scores, calls }) + "\n",
          );
        }
    });
  } finally {
    restore();
  }
}

if (import.meta.main) {
  const [mode, guard, ...extra] = process.argv.slice(2);
  if (
    !mode ||
    extra.length ||
    process.env.CI ||
    process.env.VITEST ||
    process.env.NODE_ENV === "test" ||
    (mode === "live"
      ? !guard || !isAbsolute(guard)
      : !["dry", "measure", "transfer", ...calendars].includes(mode) || guard !== undefined)
  )
    throw Error(
      "Manual evaluation only. Use measure, transfer, sequence, reverse, batch, dry or live /absolute/quota-guard",
    );
  await runTrial(mode, guard);
}

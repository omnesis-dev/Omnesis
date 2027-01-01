// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { CitationReads, serializeToolResultForModel } from "@omnesis/agent";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { createGatewayDocumentPort } from "@omnesis/gateway/src/agent/ports.js";
import { generate } from "../passages/turn.mjs";
import { hash } from "../interpretations/world.mjs";
import { instant, type History, type Request } from "./cases.mjs";
import { desk, type Library } from "./library.mjs";
import { trace, type Trace } from "./trace.mjs";

type Selection = {
  pages: number;
  originals: string[];
  bytes: number;
  calls: number;
  searches: number;
};
const readable = z.object({
  kind: z.literal("wiki"),
  provenance: z.object({
    items: z.array(
      z.object({
        claimId: z.string(),
        documentId: z.string(),
        relation: z.string(),
        stale: z.boolean(),
      }),
    ),
  }),
});
export const routes = ["direct", "guided", "wiki", "pair"] as const;
export type Route = (typeof routes)[number];
type Db = Library["gatewayDb"];

export async function follow(
  db: Db,
  refs: string[],
  evidence: History["rows"],
  limit?: number,
): Promise<Selection> {
  const reads = new CitationReads();
  const ctx = {
    sessionId: "desk",
    messageId: "question",
    caller: { kind: "operator" } as const,
    timeZone: "UTC",
  };
  const fetch = createFetchManyTool({
    port: createGatewayDocumentPort(db, undefined, {
      knowledgeReads: true,
      allowVerifiedAnswers: false,
    }),
    citationReads: reads,
  });
  let calls = 0,
    bytes = 0;
  async function batch(ids: string[]) {
    if (!ids.length || ids.length > 6) throw Error("Read budget exceeded");
    const result = await fetch.invoke(
      { documents: ids.map((documentId) => ({ documentId })) },
      ctx,
    );
    if (result.kind !== "document.batch" || result.items.length !== ids.length)
      throw Error("Missing batch");
    bytes += Buffer.byteLength(serializeToolResultForModel(result, { timeZone: ctx.timeZone }));
    calls++;
    return result.items.map((item) => {
      if (item.kind !== "document") throw Error("Unusable document");
      return item;
    });
  }
  const pages = await batch(refs);
  const candidates = new Set<string>();
  for (const { document } of pages) {
    const { provenance } = readable.parse(document.knowledgeContext);
    for (const link of provenance.items)
      if (link.relation === "supports" && !link.stale) candidates.add(link.documentId);
  }
  const selected = [...candidates].slice(0, limit);
  const records = await batch(selected);
  const originals = records.map(({ document, ref }) => {
    const id = ref.documentId,
      row = evidence.get(id);
    if (
      !selected.includes(id) ||
      !row ||
      document.content !== row.body ||
      reads.deliveredSourceRevision(ctx, id) !== hash(row.body) ||
      !reads.snapshot(ctx).some((r) => r.documentId === id && r.full)
    )
      throw Error("Missing full primary evidence");
    return id;
  });
  if (new Set(originals).size !== selected.length) throw Error("Partial route");
  return { pages: pages.length, originals, bytes, calls, searches: 0 };
}

function check(r: Request, s: Selection) {
  const ids = new Set(s.originals);
  const covered = r.need.filter((id) => ids.has(id)).length;
  return {
    covered,
    complete: Number(r.need.length > 0 && covered === r.need.length),
    extra: ids.size - covered,
    originals: ids.size,
    bytes: s.bytes,
    calls: s.calls,
    searches: s.searches,
    pages: s.pages,
  };
}

async function ask(source: Library, plan: Trace, q: string, rows: History["rows"]) {
  const search = async (subjects?: string[]) => {
    const result = await source.run(q, 6, true, undefined, false, subjects);
    return {
      originals: [...result.opened.keys()],
      pages: 0,
      calls: 1,
      searches: result.queries.length,
      bytes: result.bytes,
    };
  };
  const direct = await search();
  const [first, second] = plan.pages;
  const guided = first && !first.exact ? await search([first.title]) : direct;
  const wiki = first ? await follow(source.gatewayDb, [first.ref], rows) : direct;
  const pair =
    first && second ? await follow(source.gatewayDb, [first.ref, second.ref], rows) : wiki;
  return { direct, guided, wiki, pair };
}

export async function compare(h: History, questions: Request[]) {
  const source = await desk(h);
  const db = source.gatewayDb;
  try {
    const out = [];
    for (const r of questions) {
      const opened = await generate(
        {
          db,
          ids: [],
          edit() {
            throw Error("Unexpected edit");
          },
        },
        r.q,
        "ordinary",
        undefined,
        instant,
      );
      if (!opened.sent || opened.early || opened.confirmed.length !== opened.receipts.length)
        throw Error("Unconfirmed initial delivery");
      const { base, input } = opened.generated;
      const prompt = trace(base, r.q);
      const start = opened.receipts.map((receipt) => {
        const row = h.rows.get(receipt.documentId);
        if (
          !row ||
          !input.includes(JSON.stringify(row.body).slice(1, -1)) ||
          (!receipt.full &&
            !receipt.spans.some((s) => s.offset === 0 && s.length === row.body.length))
        )
          throw Error("Undelivered primary evidence");
        return receipt.documentId;
      });
      const results = await ask(source, prompt, r.q, h.rows);
      const grade = (s: Selection) => ({
        ...check(r, s),
        combined: check(r, { ...s, originals: [...start, ...s.originals] }).complete,
      });
      out.push({
        id: r.id,
        random: hash("logging/" + r.q),
        kind: r.kind,
        need: r.need.length,
        hints: prompt.hints,
        ready: grade({
          originals: start,
          pages: 0,
          bytes: Buffer.byteLength(input) - Buffer.byteLength(base),
          calls: 0,
          searches: 0,
        }),
        context: Buffer.byteLength(base),
        fetches: opened.fetches,
        direct: grade(results.direct),
        guided: grade(results.guided),
        wiki: grade(results.wiki),
        pair: grade(results.pair),
      });
    }
    return out;
  } finally {
    source.close();
  }
}
export type Row = Awaited<ReturnType<typeof compare>>[number];

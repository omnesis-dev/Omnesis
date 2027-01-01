// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { generate } from "../passages/turn.mjs";
import { writeTrial } from "./writer.mjs";
import { instant, type History } from "./cases.mjs";
import { desk, type Edition } from "./library.mjs";
import type { collection, Collection } from "./cross.mjs";

type Stories = ReturnType<typeof collection>;
export async function readWriters(root: string, later = false) {
  const read = async (bank: string) =>
    writeTrial({ bank, mode: "report", root: join(root, bank), guard: undefined });
  const written = await read(later ? "later-pages" : "pages");
  const overview = await read(later ? "later-overviews" : "overviews");
  for (const r of [written, overview])
    if (r.summary.completed !== r.summary.assigned) throw Error("Incomplete manual stage");
  return {
    summaries: [written.summary, overview.summary],
    edition(letter: Collection, h: History): Edition {
      const pages = h.pages.map((p) => {
        const page = written.results.get(p.id);
        if (!page || page.title !== p.title) throw Error("Missing page");
        return {
          id: page.id,
          title: p.title,
          claims: page.facts.map((f) => ({ id: f.reference, doc: f.source, text: f.statement })),
        };
      });
      return { pages, overview: overview.summaries.get(letter)! };
    },
  };
}

// Keep the subjects of interest old. In two disjoint halves of a library,
// move the other projects' records into this week. The older requests stay
// untouched. This also checks whether a busy week suppresses direct recall.
export function crowded(stories: Stories) {
  const chapters = [...new Set(stories.questions.map((r) => r.id))];
  return [0, 1].map((i) => {
    const { h } = stories;
    const questions = stories.questions.filter((r) => chapters.indexOf(r.id) % 2 === i);
    const stillOld = new Set(questions.flatMap((q) => q.need));
    const rows = new Map(h.rows);
    let n = 0;
    for (const p of h.pages)
      for (const c of p.claims) {
        const row = rows.get(c.doc)!;
        if (stillOld.has(c.doc)) continue;
        const at = new Date(instant - 60000 - 3_600_000 * 3 * n++).toISOString();
        rows.set(c.doc, { ...row, at });
      }
    if (n !== 20) throw Error("Unbalanced pressure");
    return { questions, h: { ...h, rows } };
  });
}

export async function delivery({ h, questions }: Stories, edition: Edition, limit = 8000) {
  const source = await desk(h, edition);
  const db = source.gatewayDb;
  try {
    const rows = [];
    for (const r of questions) {
      const opened = await generate(
        {
          db,
          ids: [r.need],
          edit() {
            throw Error("Unexpected edit");
          },
        },
        r.q,
        "ordinary",
        (connection, req, check) =>
          captureOwnerOrientation(connection, { ...req, rootMaxChars: limit }, check),
        instant,
      );
      const { base, input } = opened.generated;
      const initial = opened.receipts;
      if (!opened.sent || opened.early || opened.confirmed.length !== initial.length)
        throw Error("Unconfirmed prompt");
      const read = new Set<string>();
      for (const item of initial) {
        const d = h.rows.get(item.documentId);
        if (
          !d ||
          read.has(d.id) ||
          !input.includes(JSON.stringify(d.body).slice(1, -1)) ||
          (!item.full &&
            !item.spans.some((span) => span.offset === 0 && span.length === d.body.length))
        )
          throw Error("Missing body");
        read.add(d.id);
        if (
          r.need.includes(d.id) &&
          (!opened.cite(d.id, d.body) || !(await opened.verify(d.id, [d.body])))
        )
          throw Error("Unusable citation");
      }
      const visible = h.pages.filter((p) => base.includes("wiki:" + p.id));
      const affected = h.pages.filter((p) => p.claims.some((c) => read.has(c.doc)));
      const expected = h.pages.filter((p) => p.claims.some((c) => r.need.includes(c.doc)));
      const complete = r.need.length > 0 && r.need.every((id) => read.has(id));
      const cost = Buffer.byteLength(input) - Buffer.byteLength(base);
      const row = {
        id: r.id,
        kind: r.kind,
        query: r.q,
        named: visible.some((p) => r.q.includes(p.title)),
        open: read.size > 0,
        complete,
        partial: read.size > 0 && !complete && r.need.length > 0,
        unrelated: r.need.length > 0 && affected.some((p) => !expected.includes(p)),
        shown: expected.length > 0 && expected.every((p) => visible.includes(p)),
        overview:
          expected.length > 0 &&
          expected.every((p) => edition.overview.some((g) => p.id === g.pageId)),
        needed: r.need.length,
        have: r.need.filter((id) => read.has(id)).length,
        reads: read.size,
        fetches: opened.fetches,
        bytes: cost,
        base: Buffer.byteLength(base),
      };
      rows.push({ row, read, base, input, request: r });
    }
    return rows;
  } finally {
    source.close();
  }
}
export type Exposure = Awaited<ReturnType<typeof delivery>>[number];

export function summarize(cases: Exposure[]) {
  const rows = cases.map((x) => x.row);
  const total = (fn: (x: Exposure["row"]) => number | boolean) =>
    rows.reduce((n, x) => n + Number(fn(x)), 0);
  const questions = rows.length;
  const open = total((r) => r.open);
  const complete = total((r) => r.complete);
  return {
    questions,
    open,
    complete,
    partial: total((r) => r.partial),
    unrelated: total((r) => r.unrelated),
    completeWithTitle: total((r) => r.complete && r.named),
    missing: total((r) => r.kind === "missing" && r.open),
    ambiguous: total((r) => r.kind === "ambiguous" && r.open),
    shown: total((r) => r.shown),
    overview: total((r) => r.overview),
    reads: total((r) => r.reads),
    fetches: total((r) => r.fetches),
    needed: total((r) => r.needed),
    have: total((r) => r.have),
    bytes: total((r) => r.bytes),
    base: total((r) => r.base),
  };
}
export function byType(cases: Exposure[]) {
  const byKind = Object.fromEntries(
    [...Map.groupBy(cases, (x) => x.row.kind)].map(([k, values]) => [k, summarize(values)]),
  );
  return { summary: summarize(cases), byKind };
}

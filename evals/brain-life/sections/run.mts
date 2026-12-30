// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { isolate } from "../gateway.mjs";
import { generate } from "../passages/turn.mjs";
import { instant } from "../pockets/cases.mjs";
import { publishLibrary } from "../pockets/library.mjs";
import { follow } from "../pockets/play.mjs";
import { trace } from "../pockets/trace.mjs";
import { collection, books, type Book, type Collection } from "./cases.mjs";

type Ask = Collection["requests"][number];

function score(
  c: Collection,
  r: Ask,
  originals: readonly string[],
  bytes: number,
  calls: number,
  base: number,
) {
  const read = new Set(originals);
  const need = r.proof.map((o) => o.doc);
  const have = need.filter((id) => read.has(id)).length;
  const page = c.edition.pages.find((p) => p.id === r.page)!;
  const unrelated = originals.some((id) => !page.claims.some((k) => k.doc === id));
  return {
    open: Number(!!read.size),
    complete: Number(!!have && have === need.length),
    partial: Number(have > 0 && have < need.length),
    unrelated: Number(unrelated),
    missed: Number(!!read.size && !need.length),
    unnecessary: Number(!!read.size && !have && !!need.length),
    have,
    reads: read.size,
    bytes,
    calls,
    base,
  };
}
type Stats = ReturnType<typeof score>;

// Identical presentation and pressure schedule for both delivery and
// candidate diagnostics. Each question belongs to exactly one partition.
export function* views(c: Collection, mode: "ordinary" | "short" | "busy") {
  const time = instant - 3_600_000;
  // Put half the competing topics into the last day without ever moving
  // the subject of a question. Use both halves, preserving all 60 requests.
  const selected = new Set(c.edition.pages.filter((_, i) => i % 2 === 0).map((p) => p.id));
  for (const part of mode === "busy" ? [true, false] : [undefined]) {
    const rows = new Map(c.rows);
    if (part !== undefined)
      for (const chapter of c.edition.pages) {
        if (selected.has(chapter.id) === part) continue;
        for (const [n, claim] of chapter.claims.entries()) {
          const row = rows.get(claim.doc)!;
          rows.set(claim.doc, { ...row, at: new Date(time - (n + 1) * 900000).toISOString() });
        }
      }
    const requests = c.requests.filter((r) => part === undefined || selected.has(r.page) === part);
    yield { rows, requests };
  }
}

export async function evaluate(
  c: Collection,
  mode: "ordinary" | "short" | "busy",
  onlyOpening = false,
) {
  const trials: Trial[] = [];
  for (const { rows, requests } of views(c, mode)) {
    const source = await publishLibrary(rows, c.edition);
    try {
      const db = source.gatewayDb;
      const limit = mode === "short" ? 2000 : 8000;
      for (const r of requests) {
        const result = await generate(
          {
            db,
            ids: [r.proof.map((p) => p.doc)],
            edit() {
              throw Error("Unexpected edit");
            },
          },
          r.q,
          "ordinary",
          (conn, req, check) =>
            captureOwnerOrientation(conn, { ...req, rootMaxChars: limit }, check),
          instant,
        );
        if (result.early || !result.sent || result.receipts.length !== result.confirmed.length)
          throw Error("Unconfirmed opening");
        const { input, base } = result.generated;
        const original: string[] = [];
        for (const doc of result.receipts) {
          const id = doc.documentId;
          const body = rows.get(id)?.body;
          if (
            !body ||
            original.includes(id) ||
            !input.includes(JSON.stringify(body).slice(1, -1)) ||
            (!doc.full && !doc.spans.some((s) => s.offset === 0 && s.length === body.length))
          )
            throw Error("Missing body");
          const part = r.proof.find((p) => p.doc === id);
          if (part && (!result.cite(id, part.quote) || !(await result.verify(id, [part.quote]))))
            throw Error("Unusable quote");
          original.push(id);
        }
        const start = Buffer.byteLength(base);
        const compare = (ids: string[], bytes: number, calls: number) =>
          score(c, r, ids, bytes, calls, start);
        const opening = compare(original, Buffer.byteLength(input) - start, 0);
        const first = trace(base, r.q).pages[0];
        const event = { kind: r.kind, id: r.id, opening, fetches: result.fetches, page: r.page };
        if (onlyOpening) {
          trials.push(event);
          continue;
        }
        const recall = await source.run(r.q, 6, true);
        for (const [id, body] of recall.opened)
          if (rows.get(id)?.body !== body) throw Error("Partial direct read");
        const direct = compare([...recall.opened.keys()], recall.bytes, 1);
        const byPage = first ? await follow(db, [first.ref], rows, 6) : undefined;
        const wiki = byPage ? compare(byPage.originals, byPage.bytes, byPage.calls) : direct;
        const combined = compare(
          [...original, ...recall.opened.keys()],
          opening.bytes + recall.bytes,
          1,
        );
        trials.push({ ...event, direct, wiki, combined });
      }
    } finally {
      source.close();
    }
  }
  return trials;
}
type Trial = { kind: Ask["kind"]; id: string; page: string; opening: Stats; fetches: number } & (
  | { direct: Stats; wiki: Stats; combined: Stats }
  | { direct?: never; wiki?: never; combined?: never }
);
export function summary(trials: Trial[]) {
  function total(rows: Trial[]) {
    const sum = (field: keyof Stats, read: (r: Trial) => Stats) =>
      rows.reduce((n, r) => n + read(r)[field], 0);
    const roll = (read: (r: Trial) => Stats) =>
      Object.fromEntries(
        (Object.keys(rows[0]!.opening) as (keyof Stats)[]).map((k) => [k, sum(k, read)]),
      );
    if (rows.some((r) => !!r.direct !== !!rows[0]!.direct)) throw Error("Mixed runs");
    return {
      n: rows.length,
      fetches: rows.reduce((n, r) => n + r.fetches, 0),
      opening: roll((r) => r.opening),
      ...(rows[0]!.direct
        ? {
            direct: roll((r) => r.direct!),
            wiki: roll((r) => r.wiki!),
            combined: roll((r) => r.combined!),
          }
        : {}),
    };
  }
  return {
    all: total(trials),
    byKind: Object.fromEntries(
      [...Map.groupBy(trials, (t) => t.kind)].map(([k, rows]) => [k, total(rows)]),
    ),
  };
}
if (import.meta.main) {
  const [name, quick, ...rest] = process.argv.slice(2);
  if (
    rest.length ||
    !(name === "all" || books.includes(name as Book)) ||
    (quick && quick !== "quick")
  )
    throw Error("Expected a library or all, optionally followed by quick");
  const seen = new Set<string>();
  const restore = isolate();
  try {
    for (const book of name === "all" ? books : [name as Book]) {
      const c = collection(book, seen);
      for (const mode of ["ordinary", "short", "busy"] as const) {
        const rows = await evaluate(c, mode, !!quick || mode !== "ordinary");
        if (rows.length !== c.requests.length) throw Error("Missing question");
        process.stdout.write(JSON.stringify({ book, mode, summary: summary(rows), rows }) + "\n");
      }
    }
  } finally {
    restore();
  }
}

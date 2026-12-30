// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { isolate } from "../gateway.mjs";
import { hash } from "../interpretations/world.mjs";
import { generate } from "../passages/turn.mjs";
import { instant, type History } from "../pockets/cases.mjs";
import { collections, transfer, collection as pocket } from "../pockets/cross.mjs";
import { crowded } from "../pockets/delivery.mjs";
import { publishLibrary, supplied, type Edition, type Library } from "../pockets/library.mjs";
import { books, collection, type Book } from "./cases.mjs";
import { views } from "./run.mjs";

const text = z.string().min(1);
const qualified = z.strictObject({
  pageId: text,
  title: text,
  candidates: z
    .array(
      z.strictObject({
        doc: text,
        claimId: text,
        section: z.string(),
        claim: text,
        body: text.max(1500),
      }),
    )
    .min(2)
    .max(16),
});
type Rows = History["rows"];
type Mode = "ordinary" | "short" | "busy";
type Key = { page: string | null; kind: string; need: string[]; quotes: string[] };
type Probe = { gate: string; page?: unknown };

// The reader bounds the whole JSON array in UTF-16 units. The opening
// instruction and leading newlines add another 300 bytes on the wire.
// Compare the estimate with every actual older-source delivery.
const budgetUnits = 1500;
const headerBytes = 300;
export function candidates(question: string, probe: Probe, rows: Rows) {
  if ((probe.gate === "eligible") !== (probe.page !== undefined))
    throw Error("Unexpected candidate disclosure");
  const page = probe.page === undefined ? undefined : qualified.parse(probe.page);
  const claims = new Set<string>();
  const items = (page?.candidates ?? []).map(({ doc, claimId, section, claim, body }) => {
    const row = rows.get(doc);
    if (!row || row.body !== body || claims.has(claimId))
      throw Error("Candidate differs from its qualified original or repeats a claim");
    claims.add(claimId);
    const passage = JSON.stringify({
      documentId: doc,
      title: row.title,
      created: row.at,
      content: body,
    });
    return {
      doc,
      claimId,
      section,
      claim,
      body,
      heading: row.title,
      units: passage.length,
      bytes: Buffer.byteLength(passage),
    };
  });
  // Opaque order, independent of question kind and the positions of the
  // answers in the author files. Claim IDs and doc IDs are join keys only.
  items.sort((a, b) => a.claimId.localeCompare(b.claimId));
  return {
    question,
    gate: probe.gate,
    pageId: page?.pageId ?? null,
    title: page?.title ?? null,
    budgetUnits,
    headerBytes,
    candidates: items,
  };
}
type Features = ReturnType<typeof candidates>;

export function cost(input: Features, ids: readonly string[]) {
  if (!ids.length) return { bytes: 0, units: 0 };
  if (new Set(ids).size !== ids.length || ids.length > 2) return;
  let units = 1 + ids.length; // brackets and commas
  let bytes = units + input.headerBytes;
  for (const id of ids) {
    const entry = input.candidates.find((c) => c.doc === id);
    if (!entry) return;
    units += entry.units;
    bytes += entry.bytes;
  }
  return { units, bytes };
}

export function reachable(input: Features, { need, quotes }: Pick<Key, "need" | "quotes">) {
  if (!need.length) return false;
  const packet = cost(input, need);
  return (
    !!packet &&
    packet.units <= input.budgetUnits &&
    need.length === quotes.length &&
    need.every((id, i) =>
      input.candidates.some((c) => c.doc === id && !!quotes[i] && c.body.includes(quotes[i]!)),
    )
  );
}

// Only the question enters a fresh owner turn. The patch observes a single
// terminal gate or the qualified candidate set, never a proposed selection.
async function inspect(db: Library["gatewayDb"], rows: Rows, question: string, mode: Mode) {
  const probes: Probe[] = [];
  let called = false;
  let displayed: string | undefined;
  const result = await generate(
    {
      db,
      ids: [],
      edit() {
        throw Error("Unexpected edit");
      },
    },
    question,
    "ordinary",
    (conn, req, check) => {
      called = true;
      const input = {
        ...req,
        rootMaxChars: mode === "short" ? 2000 : 8000,
        reach(gate: string, page?: unknown) {
          probes.push({ gate, page });
        },
      };
      const view = captureOwnerOrientation(conn, input, check);
      displayed = view.text;
      return view;
    },
    instant,
  );
  if (result.early || !result.sent || result.receipts.length !== result.confirmed.length)
    throw Error("Unconfirmed delivery");
  if (called && (!displayed || !result.generated.base.includes(displayed) || probes.length !== 1))
    throw Error("Missing study view. Apply automatic.patch, passages.patch and reach.patch");
  const sample = candidates(question, probes[0] ?? { gate: "omitted" }, rows);
  const { input, base } = result.generated;
  const opened = result.receipts.map((d) => d.documentId);
  const bytes = Buffer.byteLength(input) - Buffer.byteLength(base);
  if (sample.gate === "eligible") {
    const packet = cost(sample, opened);
    if (!packet || packet.units > budgetUnits || packet.bytes !== bytes)
      throw Error("Automatic packet differs from estimate");
  }
  return { sample, opened, bytes };
}

type Example = { q: string; key: Key };
type Part = { rows: Rows; edition: Edition; asks: Example[] };
function* partitions(
  book: Book | (typeof collections)[number] | (typeof transfer)[number],
  mode: Mode,
): Generator<Part> {
  const letter = [...collections, ...transfer].find((k) => k === book);
  if (letter) {
    const stories = pocket(letter);
    const edition = supplied(stories.h);
    for (const { h, questions } of mode === "busy" ? crowded(stories) : [stories]) {
      const asks = questions.map(({ q, kind, need }) => {
        const pages = h.pages.filter(
          (p) => p.claims.some((c) => need.includes(c.doc)) || q.includes(p.title),
        );
        const page = pages.length === 1 ? pages[0]!.id : null;
        return { q, key: { page, kind, need, quotes: need.map((id) => h.rows.get(id)!.body) } };
      });
      yield { edition, rows: h.rows, asks };
    }
  } else {
    const data = collection(z.enum(books).parse(book));
    for (const { rows, requests } of views(data, mode)) {
      const asks = requests.map(({ q, page, kind, proof }) => ({
        q,
        key: {
          page,
          kind,
          need: proof.map((p) => p.doc),
          quotes: proof.map((p) => p.quote),
        },
      }));
      yield { edition: data.edition, rows, asks };
    }
  }
}

type Result = Awaited<ReturnType<typeof inspect>> & {
  id: string;
  book: string;
  mode: Mode;
  key: Key;
};
function report(results: Result[]) {
  const gates: Record<string, number> = {};
  const controls = results.filter((r) => r.key.need.length === 0);
  const targets = results.filter((r) => r.key.need.length > 0);
  for (const { sample } of results) gates[sample.gate] = (gates[sample.gate] ?? 0) + 1;
  return {
    book: results[0]!.book,
    mode: results[0]!.mode,
    total: results.length,
    answerable: targets.length,
    gates,
    eligibleControls: controls.filter((r) => r.sample.gate === "eligible").length,
    complete: targets.filter((r) => r.key.need.every((doc) => r.opened.includes(doc))).length,
    oracle: targets.filter((r) => reachable(r.sample, r.key)).length,
  };
}

async function run(selection: string, dir: string) {
  const selected =
    selection === "all"
      ? books
      : selection === "pockets"
        ? [...collections, ...transfer]
        : [z.enum(books).parse(selection)];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (readdirSync(dir).length) throw Error("Output must be empty");
  const results: Result[] = [];
  for (const book of selected) {
    for (const mode of ["ordinary", "short", "busy"] as const) {
      const batch: Result[] = [];
      for (const { rows, edition, asks } of partitions(book, mode)) {
        const source = await publishLibrary(rows, edition);
        try {
          for (const { q, key } of asks) {
            const id = hash(JSON.stringify([book, mode, q])).slice(0, 24);
            const value = await inspect(source.gatewayDb, rows, q, mode);
            batch.push({ id, book, mode, key, ...value });
          }
        } finally {
          source.close();
        }
      }
      if (batch.length !== (book.length === 1 ? 90 : 60)) throw Error("Missing request");
      results.push(...batch);
      process.stdout.write(JSON.stringify(report(batch)) + "\n");
    }
  }
  if (new Set(results.map((r) => r.id)).size !== results.length) throw Error("Duplicate request");
  results.sort((a, b) => a.id.localeCompare(b.id));
  const write = (name: string, project: (row: Result) => object) =>
    writeFileSync(
      join(dir, name + ".jsonl"),
      results.map((r) => JSON.stringify(project(r))).join("\n") + "\n",
      { mode: 0o600, flag: "wx" },
    );
  write("candidates", ({ id, sample }) => ({ id, ...sample }));
  write("assignment", ({ id, book, mode, opened, bytes }) => ({ id, book, mode, opened, bytes }));
  write("gold", ({ id, key }) => ({ id, ...key }));
}

if (import.meta.main) {
  const [selection, dir, ...rest] = process.argv.slice(2);
  if (!selection || !dir || rest.length)
    throw Error("Expected all, pockets or a book and an empty directory");
  const restore = isolate();
  try {
    await run(selection, dir);
  } finally {
    restore();
  }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isolate } from "../gateway.mjs";
import { collections, transfer, collection, type Collection } from "../pockets/cross.mjs";
import { publishLibrary, supplied } from "../pockets/library.mjs";
import { project } from "./clock.mjs";
import { choose, openVolume, type Volume } from "./catalog.mjs";
import { arms, cutoff, describe, keep, learn, type Arm } from "./risk.mjs";

const batch = z.looseObject({
  kind: z.literal("document.batch"),
  items: z
    .array(
      z.looseObject({
        kind: z.literal("document"),
        ref: z.looseObject({ documentId: z.string().min(1) }),
        document: z.looseObject({ title: z.string().nullish(), content: z.string() }),
      }),
    )
    .max(6),
});
type Batch = z.infer<typeof batch>;

export function packet(serialized: string, opened: Map<string, string>) {
  const value = batch.parse(JSON.parse(serialized));
  const order = [...opened.keys()];
  if (
    Buffer.byteLength(serialized) !== Buffer.byteLength(JSON.stringify(value)) ||
    value.items.length !== opened.size ||
    value.items.some(
      (item, i) =>
        order[i] !== item.ref.documentId ||
        opened.get(item.ref.documentId) !== item.document.content,
    )
  )
    throw Error("Serialized delivery differs from authorized reads");
  return value;
}

// Reprice the exact serialized item objects. The shortened response pays
// for an explicit reminder even if no dropped item was needed by the key.
export function price(full: Batch, retain: boolean[]) {
  if (full.items.length !== retain.length) throw Error("Misaligned mask");
  const items = full.items.filter((_, i) => retain[i]);
  return Buffer.byteLength(
    JSON.stringify(
      items.length === retain.length
        ? full
        : {
            ...full,
            items,
            omitted: full.items.length - items.length,
            notice:
              "Results shortened. Check for missing or contradictory evidence before answering.",
          },
    ),
  );
}

const inputs = (value: Batch) =>
  value.items.map(({ document }) => ({ title: document.title ?? "", content: document.content }));
function library(book: Collection | Volume) {
  const name = [...collections, ...transfer].find((k) => k === book);
  if (name) {
    const { h, questions } = collection(name);
    return {
      rows: h.rows,
      edition: supplied(h),
      requests: questions.map((r) => ({ q: r.q, need: r.need, subject: r.id })),
    };
  }
  const entry = choose(book);
  if (entry.length !== 1) throw Error("Expected one library");
  const { rows, edition, requests } = openVolume(entry[0]!);
  return {
    rows,
    edition,
    requests: requests.map((r) => ({ q: r.q, need: r.proof.map((x) => x.doc), subject: r.page })),
  };
}

async function capture(book: Collection | Volume) {
  const { rows, edition, requests } = library(book);
  const db = await publishLibrary(rows, edition);
  try {
    const recorded = [];
    for (const { q, need, subject } of requests) {
      const { serialized, opened, elapsed } = await db.run(q, 6, true);
      for (const [id, text] of opened)
        if (rows.get(id)?.body !== text) throw Error("Incomplete source text");
      const original = packet(serialized, opened);
      const values = describe(q, inputs(original));
      recorded.push({
        book,
        group: book + "/" + subject,
        q,
        original,
        values,
        elapsed,
        expected: need.length,
        needed: [...opened.keys()].map((id) => need.includes(id)),
      });
    }
    return recorded;
  } finally {
    db.close();
  }
}

type Capture = Awaited<ReturnType<typeof capture>>[number];
type Trial = Capture & { scores: number[] };
export function evidence(needed: boolean[], expected: number, retained: boolean[]) {
  if (needed.length !== retained.length || needed.filter(Boolean).length > expected)
    throw Error("Misaligned evidence");
  const total = retained.filter(Boolean).length;
  const have = needed.filter((x, i) => x && retained[i]).length;
  const lost = needed.filter(Boolean).length - have;
  const complete = expected > 0 && expected === have;
  return {
    records: total,
    essential: have,
    lost,
    complete: Number(complete),
    clean: Number(complete && have === total),
    partial: Number(!!have && !complete),
    absentReads: expected === 0 ? total : 0,
    lostComplete: Number(!!lost && have + lost === expected),
  };
}

function summary(rows: Trial[], arm: Arm, threshold: number) {
  const sum = { bytes: 0, changed: 0, ...evidence([], 0, []) };
  for (const r of rows) {
    const retain = keep(r.scores, threshold, arm);
    const quality = evidence(r.needed, r.expected, retain);
    sum.bytes += price(r.original, retain);
    sum.changed += Number(retain.includes(false));
    for (const key of Object.keys(quality) as (keyof typeof quality)[]) sum[key] += quality[key];
  }
  return sum;
}

function costs(rows: Trial[], score: ReturnType<typeof learn>, threshold: number) {
  const samples: number[] = [];
  for (let i = 0; i < 11; i++)
    for (const r of rows) {
      const start = performance.now();
      const output = score(describe(r.q, inputs(r.original)));
      const prefix = keep(output, threshold, "prefix");
      const select = keep(output, threshold, "select");
      const ms = performance.now() - start;
      if (output.some((v, j) => v !== r.scores[j]) || select.some((v, j) => v && !prefix[j]))
        throw Error("Unstable selection");
      if (i) samples.push(ms);
    }
  samples.sort((a, b) => a - b);
  return {
    n: samples.length,
    p50: samples[Math.floor(samples.length / 2)],
    p95: samples[Math.floor(0.95 * samples.length)],
  };
}

async function study(independent: boolean) {
  const collect = async (books: readonly (Collection | Volume)[]) => {
    const rows: Capture[] = [];
    for (const book of books) rows.push(...(await capture(book)));
    return rows;
  };
  const training = await collect(collections);
  const calibration = await collect([...transfer, "ink"]);
  if (training.length !== 270 || calibration.length !== 330)
    throw Error("Incomplete development split");
  const score = learn(training);
  const group = cutoff(calibration, score);
  if (group.groups !== 40 || group.order !== 2) throw Error("Unexpected calibration");
  const books = independent ? choose("independent") : (["dune", "pool"] as const);
  const test = await collect(books);
  if (test.length !== 120 || test.filter((r) => r.expected).length !== 100)
    throw Error("Incomplete reading split");
  if (new Set([...training, ...calibration, ...test].map((r) => r.q)).size !== 720)
    throw Error("Repeated question");
  const rows = test.map((r) => ({ ...r, scores: score(r.values) }));
  const report = (data: Trial[]) => ({
    queries: data.length,
    answerable: data.filter((r) => r.expected).length,
    arms: Object.fromEntries(arms.map((arm) => [arm, summary(data, arm, group.threshold)])),
  });
  return {
    group,
    training: training.length,
    calibration: calibration.length,
    timing: costs(rows, score, group.threshold),
    retrievalMs: rows.reduce((a, r) => a + r.elapsed, 0),
    all: report(rows),
    perBook: Object.fromEntries(
      books.map((book) => [book, report(rows.filter((r) => r.book === book))]),
    ),
    multi: report(rows.filter((r) => r.expected > 1)),
    missing: report(rows.filter((r) => !r.expected)),
  };
}

const views = ["original", "supplied", "delayed", "edited"] as const;
type Condition = (typeof views)[number];
type Hit = Parameters<typeof project>[0];

// Hold ordered results fixed, then vary how the same records reached
// the index. The library fixtures copy creation into metadata and set
// every top-level clock to that time. Real imports can happen later.
function conditions(batch: Hit, kind: Condition) {
  if (kind === "supplied") return batch;
  const sample = structuredClone(batch);
  for (const item of sample.items) {
    if (item.kind !== "document" || typeof item.ref.ts !== "number" || !item.document.metadata)
      throw Error("Missing fixture time");
    const { document: d } = item;
    if (kind === "original") {
      delete d.sourceUpdatedAt;
      continue;
    }
    delete d.metadata!.sourceCreatedAt;
    d.updatedAt = new Date(item.ref.ts + 86400000).toISOString();
    if (kind === "edited") d.sourceUpdatedAt = new Date(item.ref.ts + 3600000).toISOString();
  }
  return sample;
}

async function sizes() {
  const stats = new Map(
    views.map((v) => [
      v,
      { queries: 0, documents: 0, changed: 0, repeated: 0, shared: 0, beside: 0, prior: 0 },
    ]),
  );
  const books: (Collection | Volume)[] = [...collections, ...transfer, "ink", "dune", "pool"];
  for (const book of books) {
    const { rows, edition, requests } = library(book);
    const db = await publishLibrary(rows, edition);
    try {
      for (const { q } of requests) {
        const { batch, opened, serialized } = await db.run(q, 6, true);
        packet(serialized, opened);
        for (const [view, counts] of stats) {
          const source = conditions(batch, view);
          const { shared, repeated, beside } = project(source, "UTC");
          if (
            (view === "supplied" && repeated !== serialized) ||
            Math.max(Buffer.byteLength(shared), Buffer.byteLength(beside)) >
              Buffer.byteLength(repeated)
          )
            throw Error("Unexpected rendering");
          counts.queries++;
          counts.documents += opened.size;
          counts.changed += Number(Buffer.byteLength(shared) < Buffer.byteLength(repeated));
          counts.repeated += Buffer.byteLength(repeated);
          counts.shared += Buffer.byteLength(shared);
          counts.beside += Buffer.byteLength(beside);
          counts.prior += Buffer.byteLength(
            project(conditions(source, "original"), "UTC").repeated,
          );
        }
      }
    } finally {
      db.close();
    }
  }
  return Object.fromEntries(stats);
}

if (import.meta.main) {
  const [mode, ...more] = process.argv.slice(2);
  if (more.length || (mode !== "develop" && mode !== "independent" && mode !== "sizes"))
    throw Error("Expected develop, independent or sizes");
  const restore = isolate();
  try {
    process.stdout.write(
      JSON.stringify(mode === "sizes" ? await sizes() : await study(mode === "independent")) + "\n",
    );
  } finally {
    restore();
  }
}

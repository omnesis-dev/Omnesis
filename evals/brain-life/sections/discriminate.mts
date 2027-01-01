// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Compare equal-sized indexes while holding the proposed evidence fixed.
 * The report path is read-only. It cannot call the writer or the embedder. */
import { join } from "node:path";
import { prepareSemanticCache, readSemanticVectors } from "../semantic.mjs";
import { syntheticEmbeddings } from "../synthetic-embeddings.mjs";
import { compileIndex, originals, type Proposal } from "./anticipate.mjs";
import { books } from "./cases.mjs";
import { calibrate, discrimination, pack, similarity } from "./contrast.mjs";
import { recommend } from "./fit.mjs";
import { frontier, fitOnce, read, summarize } from "./selection.mjs";

type Row = ReturnType<typeof read>[number];
type Forecast = Row & ReturnType<typeof recommend>;
type VectorSet = ReturnType<typeof readSemanticVectors>;
const arms = ["lexical", "body", "ask", "difference"] as const;
type Arm = (typeof arms)[number];

const wording = ({ sample: { question, title } }: Row) =>
  title ? question.replaceAll(title, " ").replace(/\s+/gu, " ").trim() : question;
function forecast(pairs: string, rows: Row[]) {
  const train = read(pairs, ["d", "e", "f", "g", "h", "i"]).filter((r) => r.mode === "ordinary");
  const ink = rows.filter((r) => r.book === "ink" && r.mode === "ordinary");
  if (train.length !== 540 || ink.length !== 60) throw Error("Missing training requests");
  const earlier = fitOnce(train);
  const full = fitOnce([...train, ...ink]);
  return rows.map((r) => ({
    ...r,
    ...recommend(r.options, r.book === "ink" ? earlier : full, 0.05),
  }));
}

async function writing(root: string) {
  const proposals: Proposal[] = [];
  const receipts = [];
  for (const bank of books) {
    const data = await compileIndex({
      mode: "report",
      bank,
      root: join(root, bank),
      guard: undefined,
    });
    const { audit, usage } = data;
    if (audit.completed !== audit.assigned) throw Error("Incomplete writer receipts");
    receipts.push({ ...audit, usage, accepted: data.proposals.length });
    proposals.push(...data.proposals);
  }
  return { receipts, proposals };
}

export function index(arm: Arm, v: VectorSet, proposals: Proposal[]) {
  const lookup = new Map<string, Int8Array>();
  let fallbacks = 0;
  if (arm !== "lexical")
    for (const [id, body] of v.docs) {
      const p = proposals.find((r) => r.id === id);
      const prediction =
        arm === "body" || !p
          ? null
          : pack(
              p.pairs.map((r) => v.requests.get(r.ask)!),
              arm === "ask" ? [] : p.pairs.map((r) => v.requests.get(r.near)!),
            );
      if (arm !== "body" && !prediction) fallbacks++;
      lookup.set(id, prediction ?? pack([body])!);
    }
  return {
    fallbacks,
    bytes: [...lookup.values()].reduce((n, x) => n + x.byteLength, 0),
    measure(r: Forecast) {
      if (arm === "lexical") return [r.score];
      const unit = v.requests.get(wording(r))!;
      const sims = r.pick.ids.map((id) => similarity(unit, lookup.get(id)!));
      return [r.score, sims.reduce((a, b) => a + b, 0) / sims.length];
    },
  };
}

function complete(r: Forecast) {
  return r.key.need.length > 0 && r.key.need.every((id) => r.pick.ids.includes(id));
}

export function compare(rows: Forecast[], arm: Arm, v: VectorSet, proposals: Proposal[]) {
  const { measure, bytes, fallbacks } = index(arm, v, proposals);
  const calibration = rows.filter(
    (r) => r.mode === "ordinary" && r.book === "ink" && r.pick.ids.length,
  );
  const apply = calibrate(
    calibration.map((r) => ({ features: measure(r), complete: complete(r) })),
  );
  const score = (r: Forecast) => apply(measure(r));
  const test = rows.filter((r) => r.book !== "ink");
  const active = test.filter((r) => r.mode === "ordinary" && r.pick.ids.length);
  for (const r of active) score(r);
  const times: number[] = [];
  let checked = 0;
  for (let i = 0; i < 20; i++)
    for (const r of active) {
      const start = performance.now();
      if (score(r) >= 0.8) checked++;
      times.push(performance.now() - start);
    }
  times.sort((a, b) => a - b);
  const held = test.map((r) => ({ ...r, score: r.pick.ids.length ? score(r) : 0 }));
  const report = (subset: Forecast[]) => {
    const original = summarize(subset, "original");
    return {
      original,
      ...discrimination(
        subset
          .filter((r) => r.pick.ids.length)
          .map((r) => ({ complete: complete(r), score: r.score })),
      ),
      open: summarize(subset, 0.8),
      matched: frontier(subset, original.bytes),
      twice: frontier(subset, 2 * original.bytes),
    };
  };
  const ordinary = held.filter((r) => r.mode === "ordinary");
  return {
    bytes,
    fallbacks,
    calibration: calibration.length,
    scoring: {
      n: times.length,
      checked,
      p50: times[Math.floor(times.length * 0.5)],
      p95: times[Math.floor(times.length * 0.95)],
    },
    ordinary: report(ordinary),
    books: Object.fromEntries(
      books.slice(1).map((b) => [b, report(ordinary.filter((r) => r.book === b))]),
    ),
    busy: report(held.filter((r) => r.mode === "busy")),
    short: report(held.filter((r) => r.mode === "short")),
  };
}

async function run(mode: "prepare" | "report", pairs: string, directory: string, root: string) {
  const rows = read(directory, books);
  const { receipts, proposals } = await writing(root);
  const docs = books.flatMap((b) =>
    originals(b).map(({ id, body }) => ({ id, body, channel: "notes", title: "" })),
  );
  const offline = proposals.flatMap((p) => p.pairs.flatMap(({ ask, near }) => [ask, near]));
  const queries = [...new Set(rows.filter((r) => r.options.length > 1).map(wording))];
  if (mode === "prepare") {
    const encode = syntheticEmbeddings();
    return {
      offline: await prepareSemanticCache(root, docs, offline, encode),
      requests: await prepareSemanticCache(root, [], queries, encode),
    };
  }
  const v = readSemanticVectors(root, docs, [...offline, ...queries]);
  const predictions = forecast(pairs, rows);
  return {
    receipts,
    stamp: v.stamp,
    results: Object.fromEntries(arms.map((a) => [a, compare(predictions, a, v, proposals)])),
  };
}

if (import.meta.main) {
  const [mode, pairs, directory, root, ...extra] = process.argv.slice(2);
  if ((mode !== "prepare" && mode !== "report") || !pairs || !directory || !root || extra.length)
    throw Error("Expected prepare|report, two exports and a private writer directory");
  process.stdout.write(JSON.stringify(await run(mode, pairs, directory, root)) + "\n");
}

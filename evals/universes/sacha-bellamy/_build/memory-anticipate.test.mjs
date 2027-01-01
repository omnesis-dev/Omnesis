// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { inspect, originals, prompts } from "../../../brain-life/sections/anticipate.mts";
import {
  calibrate,
  discrimination,
  pack,
  similarity,
} from "../../../brain-life/sections/contrast.mts";
import { compare, index } from "../../../brain-life/sections/discriminate.mts";
import { originalRows } from "../../../brain-life/sections/selection.mts";
import { candidates, cost } from "../../../brain-life/sections/reach.mts";
import { hash } from "../../../brain-life/interpretations/world.mts";
import { collection } from "../../../brain-life/sections/cases.mts";

const sample = (id, left, right) => ({
  id,
  title: "Paper hills",
  heading: "Decor",
  body: left + " / " + right,
});
const entries = [
  sample("A", "Red windows", "Maple steps"),
  sample("B", "Yellow curtain", "Pearwood frame"),
];
const examples = entries.map(({ body }, i) => ({
  record: "r" + i,
  pairs: body
    .split(" / ")
    .map((quote, j) => ({ quote, ask: "What material " + j + "?", near: "What price " + j + "?" })),
}));
it("builds one assignment per original from the source alone without the owner queries", () => {
  for (const b of ["ink", "dune", "pool"]) {
    const tasks = prompts(b);
    expect(tasks).toHaveLength(16);
    expect(tasks.flatMap((x) => x.items)).toEqual(originals(b));
    const { requests } = collection(b);
    for (const { input, items } of tasks) {
      const batch = JSON.parse(input.split("\n").at(-1));
      expect(batch).toEqual(items.map(({ id: _, ...rest }, i) => ({ record: "r" + i, ...rest })));
      for (const item of items) expect(input).not.toContain(item.id);
      expect(requests.some((r) => input.includes(r.q))).toBe(false);
    }
  }
  expect(() => originals("invalid")).toThrow();
});
it("accepts cards out of order only for unambiguous records with distinct questions and exact evidence", () => {
  const first = { id: "A", pairs: examples[0].pairs };
  expect(inspect(entries, { cards: [...examples].reverse() })).toEqual([
    first,
    { id: "B", pairs: examples[1].pairs },
  ]);
  expect(inspect(entries, { cards: [...examples, examples[1]] })).toEqual([first]);
  expect(inspect(entries, { cards: [examples[0]] })).toEqual([first]);
  expect(inspect(entries, { cards: [examples[0], { ...examples[1], record: "r3" }] })).toEqual([]);
  expect(
    inspect(entries, { cards: [examples[0], { ...examples[1], value: "not asked" }] }),
  ).toEqual([]);
  for (const patch of [
    { ask: "What price 0!" },
    { near: "what MATERIAL 1" },
    { quote: "Red windows" },
    { quote: "Pearwood frame" },
  ]) {
    const bad = structuredClone(examples);
    Object.assign(bad[1].pairs[0], patch);
    expect(inspect(entries, { cards: bad })).toEqual([first]);
  }
  expect(inspect(entries, undefined)).toEqual([]);
});

it("subtracts paired near misses, stores signed bytes and uses the rounded norm", () => {
  const x = new Float32Array([1, 0]);
  const y = new Float32Array([0, 1]);
  const query = new Float32Array([0.6, 0.8]);
  const packed = pack([x, y], [y, y]);
  expect([...packed]).toEqual([127, -127]);
  expect(packed.byteLength).toBe(2);
  expect(similarity(query, packed)).toBeCloseTo(-0.2 / Math.sqrt(2));
  expect(similarity(query, pack([query]))).toBeCloseTo(1);
  expect(pack([x, y], [y, x])).toBeNull();
  expect(() => pack([x, new Float32Array(1)])).toThrow();
  expect(() => pack([new Float32Array([NaN])])).toThrow();
  expect(() => similarity(x, new Int8Array(2))).toThrow();
  expect(() => similarity(y, new Int8Array(1))).toThrow();
});

it("treats identical evidence scores as ties, reporting no AUC when one class is absent", () => {
  const row = (score, complete) => ({ score, complete });
  expect(discrimination([row(0.5, true), row(0.5, false), row(0, false)])).toEqual({
    auc: 0.75,
    brier: 0.5 / 3,
    positive: 1,
    negative: 2,
  });
  expect(discrimination([])).toMatchObject({ auc: null, brier: null });
  expect(discrimination([row(1, true)])).toMatchObject({ auc: null, brier: 0 });
});

it("fits the gate only on training outcomes and ignores an uninformative constant", () => {
  const predict = calibrate(
    Array.from({ length: 30 }, (_, i) => ({
      features: [1, i % 2],
      complete: !!(i % 2),
    })),
  );
  expect(predict([1, 1])).toBeGreaterThan(predict([1, 0]));
  expect(predict([1, 1])).toEqual(predict([100, 1]));
  expect(() => predict([1])).toThrow();
  expect(() => predict([NaN, 1])).toThrow();
  expect(() => calibrate([])).toThrow();
});

it("reconstructs the assigned story, proofs and wire budget from the original sources", () => {
  const data = collection("ink");
  const { q, page, kind, proof } = data.requests[0];
  const chapter = data.edition.pages.find((p) => p.id === page);
  const id = hash(JSON.stringify(["ink", "ordinary", q])).slice(0, 24);
  const key = { id, page, kind, need: proof.map((r) => r.doc), quotes: proof.map((r) => r.quote) };
  const v = {
    id,
    ...candidates(
      q,
      {
        gate: "eligible",
        page: {
          title: chapter.title,
          pageId: page,
          candidates: chapter.claims.map(({ doc, text, section, id: claimId }) => ({
            doc,
            claimId,
            section,
            claim: text,
            body: data.rows.get(doc).body,
          })),
        },
      },
      data.rows,
    ),
  };
  const job = { id, book: "ink", mode: "ordinary", opened: [v.candidates[0].doc], bytes: 0 };
  job.bytes = cost(v, job.opened).bytes;
  const verify = originalRows(["ink"]).get(id);
  verify(job, v, key);
  expect(() => verify(job, v, { ...key, need: [], quotes: [] })).toThrow("Changed assignment");
  expect(() => verify({ ...job, mode: "busy" }, v, key)).toThrow("Changed assignment");
  expect(() => verify({ ...job, bytes: 0 }, v, key)).toThrow("opening budget");
  expect(() => verify(job, { ...v, title: "Paper hills" }, key)).toThrow("evidence");
  for (const edits of [
    { bytes: 0 },
    { units: 0 },
    { claimId: "other" },
    { body: "new text" },
    { section: "other" },
  ]) {
    const altered = structuredClone(v);
    Object.assign(altered.candidates[0], edits);
    expect(() => verify(job, altered, key)).toThrow("evidence");
  }
});

it("keeps the chosen set, backs off to body on a missing card and counts skipped requests separately", () => {
  const a = new Float32Array([1, 0]),
    b = new Float32Array([0, 1]);
  const v = {
    docs: new Map([
      ["A", b],
      ["B", b],
    ]),
    requests: new Map([
      ["which?", a],
      ["one", a],
      ["two", a],
      ["three", b],
      ["four", b],
    ]),
  };
  const proposed = [
    {
      id: "A",
      pairs: [
        { ask: "one", near: "three" },
        { ask: "two", near: "four" },
      ],
    },
  ];
  const opening = (book, ids, need, score) => ({
    book,
    mode: "ordinary",
    key: { need },
    target: need.length,
    score,
    sample: { question: "Paper hills which?", title: "Paper hills" },
    opened: ids,
    bytes: ids.length * 100,
    pick: { ids, bytes: ids.length * 100 },
  });
  const pair = opening("dune", ["A", "B"], ["A", "B"], 0.9);
  const method = index("difference", v, proposed);
  expect(method.fallbacks).toBe(1);
  expect(method.bytes).toBe(4);
  expect(method.measure(pair)[1]).toBeCloseTo(Math.sqrt(0.5) / 2);
  expect(index("ask", v, proposed).measure(pair)).toEqual([0.9, 0.5]);
  expect(index("body", v, proposed).measure(pair)).toEqual([0.9, 0]);
  expect(index("lexical", v, proposed).measure(pair)).toEqual([0.9]);
  const trial = compare(
    [
      opening("ink", ["A"], ["A"], 0.9),
      opening("ink", ["B"], [], 0.3),
      pair,
      opening("pool", [], ["A"], 0),
      opening("pool", ["B"], [], 0.3),
    ],
    "difference",
    v,
    proposed,
  );
  expect(trial.calibration).toBe(2);
  expect(trial.ordinary).toMatchObject({
    positive: 1,
    negative: 1,
    auc: 1,
    original: { total: 3, bytes: 300, complete: 1, missing: 1 },
    matched: { total: 3, complete: 1, missing: 1 },
  });
  expect(trial.busy).toMatchObject({ auc: null, brier: null, open: { total: 0 } });
});

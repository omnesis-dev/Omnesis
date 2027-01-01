// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Reconstruct the reader's opportunities independently of the captured
 * orders. Foreign records cost a read. A citation to one is never proof
 * for the target, and even unquoted foreign rows must be current. */
import { grade, pairs, type Submission } from "../sleep-world/gold.mjs";
import { prompt, question, type Row, type Split } from "../sleep-world/prefix.mjs";
import { request } from "./catalog.mjs";
import { events, mornings, version } from "./chronicle.mjs";
import { deliver, methods, type Method } from "./rank.mjs";
import { visibleInput, type Response } from "./reader.mjs";
import type { DayPlan, MorningPlan } from "./study.mjs";

export function submission(rows: Row[], own: Set<string>, response?: Response): Submission {
  const reads = rows.filter((r) => own.has(r.id));
  const citations = (response?.citations ?? []).map(({ record, quote }) => ({
    id: rows[record - 1]?.id ?? "outside",
    quote,
  }));
  return { answer: response?.answer ?? "", reads, citations };
}

export function evidenceReport(split: Split, data: MorningPlan, day: DayPlan) {
  const clocks = mornings(events(split));
  const twins = pairs(split);
  if (
    clocks.length !== data.requests.length ||
    day.orders.length !== clocks.length ||
    day.ids.length !== clocks.length
  )
    throw Error("Changed study roster");
  const cases = clocks.map((clock, i) => {
    const req = data.requests[i]!,
      order = day.orders[i]!;
    const expected = request(
      clock,
      question(split, clock.id),
      prompt(split, clock.id),
      () => undefined,
    );
    if (
      clock.id !== req.id ||
      clock.at !== req.at ||
      req.reader !== expected.reader ||
      req.question !== expected.question ||
      req.context !== expected.context
    )
      throw Error("Changed decision input");
    const { slate } = expected;
    const history = new Set(expected.history.map((c) => version(c.row)));
    if (
      req.history.length !== history.size ||
      req.history.some(
        (c, j) =>
          version(c.row) !== version(expected.history[j]!.row) ||
          (c.lead && !clock.catalog.has(version(c.row))),
      )
    )
      throw Error("Unverified history");
    if (
      slate.length !== req.slate.length ||
      slate.some((row, j) => version(row) !== version(req.slate[j]!))
    )
      throw Error("Changed current slate");
    for (const method of methods) {
      const remainder = new Set(history);
      for (const row of order[method])
        if (!remainder.delete(version(row))) throw Error("Stale or duplicate candidate");
      if (remainder.size) throw Error("Missing candidate");
    }
    const evaluate = (rows: Row[]) => {
      const g = grade(split, clock.id, submission(rows, clock.own));
      if (g.contamination) throw Error("Stale slice");
      return {
        id: clock.id,
        needed: g.required,
        found: g.available,
        opened: rows.length,
        bytes: Buffer.byteLength(visibleInput(clock.at, req.reader, rows)),
      };
    };
    const free = evaluate(slate);
    const retained = clock.current.filter((row) => !clock.withdrawn.has(version(row)));
    const predicted = req.history.filter((c) => c.lead).map((c) => c.row);
    const lost = free.needed - evaluate(retained).found;
    const hinted = evaluate([...req.slate, ...predicted]).found - free.found;
    return { clock, req, order, evaluate, free, lost, hinted };
  });
  type Point = (typeof cases)[number]["free"];
  const totals = (points: Point[]) => {
    const count = (key: "needed" | "found" | "opened" | "bytes") =>
      points.reduce((n, p) => n + p[key], 0);
    const complete = new Set(points.filter((p) => p.found === p.needed).map((p) => p.id));
    return {
      assigned: points.length,
      complete: complete.size,
      both: twins.filter(([a, b]) => complete.has(a) && complete.has(b)).length,
      found: count("found"),
      needed: count("needed"),
      opened: count("opened"),
      bytes: count("bytes"),
    };
  };
  const ratios = (found: number, needed: number, opened: number) => ({
    found,
    needed,
    opened,
    precision: opened ? found / opened : 0,
    recall: needed ? found / needed : 0,
  });
  const free = totals(cases.map((c) => c.free));
  const ranked = (method: Method, cap: number) => {
    const total = totals(cases.map((c) => c.evaluate(deliver(c.req, c.order, method, cap))));
    return {
      ...total,
      ...ratios(total.found, total.needed, total.opened),
      history: ratios(
        total.found - free.found,
        total.needed - free.found,
        total.opened - free.opened,
      ),
    };
  };
  const widths = [2, 3, 4, 6];
  const evidence = Object.fromEntries(
    widths.map((cap) => [
      cap,
      Object.fromEntries(methods.map((method) => [method, ranked(method, cap)])),
    ]),
  );
  // Every proof group uses a distinct original. The number missing from
  // the slate is the least number of additional reads a perfect index needs.
  const capacity = Object.fromEntries(
    widths.map((cap) => {
      const reachable = new Set(
        cases.filter((c) => c.free.needed - c.free.found <= cap).map((c) => c.clock.id),
      );
      return [
        cap,
        {
          complete: reachable.size,
          both: twins.filter(([a, b]) => reachable.has(a) && reachable.has(b)).length,
        },
      ];
    }),
  );
  return {
    clocks,
    metrics: {
      evidence,
      capacity,
      zeroLookup: { ...free, ...ratios(free.found, free.needed, free.opened) },
      historyRequirements: {
        needed: free.needed - free.found,
        lostToWithdrawal: cases.reduce((n, c) => n + c.lost, 0),
        withLead: cases.reduce((n, c) => n + c.hinted, 0),
      },
    },
  };
}

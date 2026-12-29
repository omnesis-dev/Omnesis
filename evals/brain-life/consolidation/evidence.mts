// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Post-planning diagnostics. Only the evaluator learns which stream a
 * record belongs to. A mixed pair consumes both reads, and can contribute
 * at most one independent witness. */
import { consolidation, grade, pairs } from "../sleep-world/gold.mjs";
import { version, type Morning } from "../sleep/chronicle.mjs";
import { evidenceReport, submission } from "../sleep/evidence.mjs";
import { visibleInput } from "../sleep/reader.mjs";
import { openingSize } from "../sleep/rank.mjs";
import { local, open, type Readers, type Policy } from "./reading.mjs";
import type { DayPlan, MorningPlan } from "../sleep/study.mjs";
import type { Split } from "../sleep-world/material.mjs";
import type { Pair } from "./pairing.mjs";
import type { Route } from "./proposal.mjs";

type Twin = [string, string];
function group(
  split: Split,
  clocks: Morning[],
  twins: Twin[],
  groups: (Pair | Route)[][],
  quotes = false,
) {
  let total = 0,
    foreign = 0,
    mixed = 0,
    twoWitness = 0;
  const onscreen = new Set<string>();
  const values = clocks.map(({ id, own }, i) => {
    const bundles = groups[i]!.map((p) => {
      total++;
      const witnesses = (["earlier", "later"] as const).flatMap((side) => {
        const { row } = p[side];
        if (!own.has(row.id)) return [];
        if (quotes && !("link" in p)) throw Error("No bound quotes");
        const quote = quotes && "link" in p ? p.link[side] : row.content;
        return [{ id: row.id, updated: row.updated, quote }];
      });
      if (!witnesses.length) foreign++;
      if (witnesses.length === 1) mixed++;
      if (witnesses.length === 2 && consolidation(split, id, [witnesses]).joint === 2) twoWitness++;
      return witnesses;
    });
    const r = consolidation(split, id, bundles);
    if (r.invalid) throw Error("Changed link witness");
    if (r.joint === 2) onscreen.add(id);
    return r;
  });
  return {
    total,
    foreign,
    mixed,
    twoWitness,
    decisions: onscreen.size,
    both: twins.filter(([a, b]) => onscreen.has(a) && onscreen.has(b)).length,
    covered: values.reduce((n, r) => n + r.covered, 0),
    required: values.reduce((n, r) => n + r.required, 0),
    fitsOnePair: values.filter((r) => r.required === 2).length,
    completePair: values.filter((r) => r.preciseLink).length,
  };
}

export function evidence(
  split: Split,
  inputs: MorningPlan,
  day: DayPlan,
  study: Readers,
  preview: boolean,
) {
  const { clocks, metrics } = evidenceReport(split, inputs, day);
  const twins = pairs(split);
  if (clocks.length !== study.cases.length) throw Error("Different observer roster");
  const originals = clocks.map((c) => new Set(c.current.map(version)));
  // Post-hoc opportunity only. If the best single pair in the entire
  // active graph had been chosen, could it have fixed the missing proof
  // without changing the strongest individual read or the lookup cap?
  function rescue(pool: "paired" | "eligible" | "linked") {
    let improved = 0,
      completed = 0,
      additional = 0;
    for (const [i, clock] of clocks.entries()) {
      const order = day.orders[i]!.contrast,
        req = inputs.requests[i]!;
      const available = (forced: Pair | undefined) => {
        const keep = new Set(order.slice(0, 1).map((row) => row.id));
        if (forced) {
          keep.add(forced.earlier.row.id);
          keep.add(forced.later.row.id);
        }
        for (const row of order) {
          if (keep.size === openingSize) break;
          keep.add(row.id);
        }
        const rows = [...req.slate, ...order.filter((row) => keep.has(row.id))];
        return grade(split, clock.id, submission(rows, clock.own));
      };
      const baseline = available(undefined);
      let best = baseline.available;
      for (const pair of study.cases[i]!.active[pool]) {
        if (best === baseline.required) break;
        if (!clock.own.has(pair.earlier.row.id) && !clock.own.has(pair.later.row.id)) continue;
        best = Math.max(best, available(pair).available);
      }
      if (best > baseline.available) {
        improved++;
        additional += best - baseline.available;
        if (best === baseline.required) completed++;
      }
    }
    return { improved, completed, additional };
  }
  const byId = (method: Policy, cap: number) => {
    const complete = new Set<string>();
    let opened = 0,
      found = 0,
      needed = 0,
      bytes = 0,
      short = 0;
    const points = clocks.map((clock, i) => {
      const req = inputs.requests[i]!;
      const rows = open(req, day.orders[i]!, study.cases[i]!.routes, method, cap);
      const remainder = new Set(originals[i]!);
      if (
        rows.length !==
          req.slate.length +
            (method === "all" ? req.history.length : Math.min(cap, req.history.length)) ||
        rows.some((row) => !remainder.delete(version(row))) ||
        req.slate.some((row) => remainder.has(version(row)))
      )
        throw Error("Ineligible delivery");
      const g = grade(split, clock.id, submission(rows, clock.own));
      if (g.contamination) throw Error("Unverified delivery");
      if (g.available === g.required) complete.add(clock.id);
      else if (g.available + 1 === g.required) short++;
      opened += rows.length;
      found += g.available;
      needed += g.required;
      bytes += Buffer.byteLength(visibleInput(clock.at, req.reader, rows));
      return g.available;
    });
    const free = metrics.zeroLookup;
    const prior = found - free.found;
    const cost = opened - free.opened;
    const required = needed - free.found;
    return {
      complete,
      points,
      totals: {
        complete: complete.size,
        both: twins.filter(([a, b]) => complete.has(a) && complete.has(b)).length,
        oneShort: short,
        opened,
        found,
        needed,
        bytes,
        prior: {
          found: prior,
          opened: cost,
          needed: required,
          recall: required ? prior / required : 0,
          precision: cost ? prior / cost : 0,
        },
      },
    };
  };
  const policies = local.filter(
    (m) => !preview || (m !== "filtered" && m !== "linked" && m !== "shuffled"),
  );
  const widths = Object.fromEntries(
    [2, 3, 4, 6].map((width) => {
      const baseline = byId("contrast", width);
      const results = policies.map((method) => {
        const result = method === "contrast" ? baseline : byId(method, width);
        return [
          method,
          {
            ...result.totals,
            gain: [...result.complete].filter((id) => !baseline.complete.has(id)).length,
            loss: [...baseline.complete].filter((id) => !result.complete.has(id)).length,
            more: result.points.filter((p, i) => p > baseline.points[i]!).length,
            fewer: result.points.filter((p, i) => p < baseline.points[i]!).length,
          },
        ];
      });
      return [width, Object.fromEntries(results)];
    }),
  );
  const { cases } = study;
  const links = (rows: Pair[][], quotes = false) => group(split, clocks, twins, rows, quotes);
  return {
    clocks,
    metrics: {
      assigned: clocks.length,
      openingSize,
      free: metrics.zeroLookup,
      capacity: metrics.capacity,
      widths,
      proposals: cases.reduce((n, c) => n + c.active.proposed, 0),
      sparse: links(cases.map((c) => c.active.sparse)),
      paired: links(cases.map((c) => c.active.paired)),
      eligible: links(cases.map((c) => c.active.eligible)),
      onePairOpportunity: {
        paired: rescue("paired"),
        eligible: rescue("eligible"),
        ...(preview ? {} : { linked: rescue("linked") }),
      },
      ...(preview
        ? {}
        : {
            accepted: cases.reduce((n, c) => n + c.active.accepted, 0),
            retired: cases.reduce((n, c) => n + c.active.retired, 0),
            decisionsWithLinks: cases.filter((c) => c.active.linked.length > 0).length,
            positiveCues: cases.reduce(
              (n, c) => n + c.routes.edges.linked.filter((e) => e.signal > 0).length,
              0,
            ),
            byKind: Object.fromEntries(
              ["combine", "limit", "conflict"].map((kind) => [
                kind,
                cases.reduce(
                  (n, c) => n + c.active.linked.filter((p) => p.link.kind === kind).length,
                  0,
                ),
              ]),
            ),
            linked: links(cases.map((c) => c.active.linked)),
            quoted: links(
              cases.map((c) => c.active.linked),
              true,
            ),
            shuffled: links(cases.map((c) => c.routes.edges.shuffled)),
            swapped: cases.reduce((n, c) => n + c.routes.swapped, 0),
            withSwap: cases.filter((c) => c.routes.swapped > 0).length,
            differentDelivery: cases.filter((c) => c.ids.get("linked") !== c.ids.get("shuffled"))
              .length,
          }),
    },
  };
}

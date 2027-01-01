// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { openLibrary } from "./bridges/library.mjs";
import { inputs, type Probe } from "./bridges/inputs.mjs";
import { isolate } from "./gateway.mjs";
import type { measureWork } from "./bridges/work.mjs";

type Work = ReturnType<typeof measureWork>;
type Rows = ReturnType<typeof inputs>["rows"];
async function replay(rows: Rows, probes: Probe[], limits: number[]) {
  const { run, close } = await openLibrary(rows);
  try {
    const pairs: Pair[] = [];
    for (const limit of limits) {
      for (const [i, q] of probes.entries()) {
        const first = i % 2 === 0;
        const a = await run(q.question, limit, first);
        const b = await run(q.question, limit, !first);
        if (
          JSON.stringify(a.queries) !== JSON.stringify(b.queries) ||
          JSON.stringify([...a.hits]) !== JSON.stringify([...b.hits])
        )
          throw Error("Unpaired candidate pools");
        const score = (arm: typeof a) => {
          const found = [...q.required]
            .filter(([id, anchor]) => arm.opened.get(id)?.includes(anchor))
            .map(([id]) => id);
          const ids = [...arm.opened.keys()];
          return {
            ids,
            found,
            all: found.length === q.required.size,
            decoys: ids.filter((id) => q.distractors.has(id)),
            chars: [...arm.opened.values()].join("").length,
            elapsed: arm.elapsed,
            relatedMs: arm.relatedMs,
          };
        };
        pairs.push({
          limit,
          q,
          proposal: first ? a.proposal : b.proposal,
          work: (first ? a : b).measure?.(),
          lookups: a.queries.length,
          hits: a.hits,
          before: score(first ? b : a),
          after: score(first ? a : b),
        });
      }
    }
    return pairs;
  } finally {
    close();
  }
}
type Arm = {
  ids: string[];
  found: string[];
  all: boolean;
  decoys: string[];
  chars: number;
  elapsed: number;
  relatedMs: number;
};
type Pair = {
  limit: number;
  proposal: string[];
  work?: Work;
  q: Probe;
  lookups: number;
  hits: Set<string>;
  before: Arm;
  after: Arm;
};

function report(rows: Pair[]) {
  const sum = (f: (pair: Pair) => number) => rows.reduce((total, r) => total + f(r), 0);
  const delta = (a: string[], b: string[]) => a.filter((id) => !b.includes(id));
  function arm(which: "before" | "after") {
    return {
      all: sum((p) => Number(p[which].all)),
      matched: sum((p) => p[which].found.length),
      outsideSearch: sum((p) => p[which].found.filter((id) => !p.hits.has(id)).length),
      opened: sum((p) => p[which].ids.length),
      decoys: sum((p) => p[which].decoys.length),
      chars: sum((p) => p[which].chars),
    };
  }
  return {
    count: rows.length,
    required: sum((p) => p.q.required.size),
    lookupsPerArm: sum((p) => p.lookups),
    before: arm("before"),
    after: arm("after"),
    proposed: sum((p) => Number(p.proposal.length > 0)),
    unrelated: sum((p) => Number(p.proposal.some((id) => !p.q.required.has(id)))),
    changed: sum(({ before: b, after: a }) => Number(b.ids.join() !== a.ids.join())),
    added: sum(({ before: b, after: a }) => delta(a.ids, b.ids).length),
    useful: sum(({ before: b, after: a }) => delta(a.found, b.found).length),
    lost: sum(({ before: b, after: a }) => delta(b.found, a.found).length),
    introducedDecoys: sum(({ before: b, after: a }) => delta(a.decoys, b.decoys).length),
  };
}

// A full answer in both worlds can come from opening both options.
// The stricter count demands that the unrelated branch stay closed.
function forks(rows: Pair[]) {
  const pairs = Map.groupBy(
    rows.filter((row) => row.q.kind === "fork"),
    (row) => row.q.id,
  );
  function outcome(which: "before" | "after") {
    let complete = 0;
    let exclusive = 0;
    for (const pair of pairs.values()) {
      if (pair.length !== 2 || pair[0]!.q.question !== pair[1]!.q.question)
        throw Error("Unpaired fork");
      if (!pair.every((p) => p[which].all)) continue;
      complete++;
      if (
        pair.every((p, i) =>
          p[which].ids.every((id) => p.q.required.has(id) || !pair[1 - i]!.q.required.has(id)),
        )
      )
        exclusive++;
    }
    return { complete, exclusive };
  }
  return { count: pairs.size, before: outcome("before"), after: outcome("after") };
}

function times(rows: Pair[]) {
  const percentiles = (metric: (p: Pair) => number) => {
    const xs = rows.map(metric).sort((a, b) => a - b);
    return [0.5, 0.95].map((p) => Number(xs[Math.ceil(xs.length * p) - 1]!.toFixed(3)));
  };
  return {
    baselineMs: percentiles((p) => p.before.elapsed),
    activeMs: percentiles((p) => p.after.elapsed),
    baselineRelatedMs: percentiles((p) => p.before.relatedMs),
    activeRelatedMs: percentiles((p) => p.after.relatedMs),
  };
}

const restore = isolate();
try {
  const limits = [3, 4, 6];
  const first = inputs("base");
  const noise = inputs("noise");
  const filed = inputs("filed");
  const pairs = [
    ...(await replay(filed.rows, filed.probes, limits)),
    ...(await replay(noise.rows, noise.probes, limits)),
    ...(await replay(first.rows, first.probes, limits)),
  ];
  for (const q of first.probes.filter((p) => p.kind === "fork")) {
    const second = inputs({ fork: q.id });
    const changes = [...second.rows].filter(
      ([id, row]) => JSON.stringify(row) !== JSON.stringify(first.rows.get(id)),
    );
    if (changes.length !== 1 || second.rows.size !== first.rows.size || second.probes.length !== 1)
      throw Error("A fork must change exactly one record");
    pairs.push(...(await replay(second.rows, second.probes, limits)));
  }
  for (const limit of limits) {
    const rows = pairs.filter((p) => p.limit === limit);
    const lanes = new Set(rows.map((p) => p.q.kind));
    const details = Object.fromEntries(
      [...lanes].map((k) => [k, report(rows.filter((p) => p.q.kind === k))]),
    );
    const operations: (keyof Work)[] = [
      "prefixQueries",
      "sourceSlots",
      "rawMatches",
      "bodyLookups",
      "bodyBytes",
    ];
    const work = Object.fromEntries(
      operations.map((key) => {
        const costs = rows.map((row) => row.work?.[key] ?? 0);
        return [key, { total: costs.reduce((a, b) => a + b, 0), peak: Math.max(...costs) }];
      }),
    );
    if (!work.prefixQueries?.total || !work.bodyLookups?.total)
      throw Error("Missing work instrumentation");
    const inspect = process.argv.includes("--detail")
      ? rows
          .filter((p) => p.q.kind !== "control" || p.before.ids.join() !== p.after.ids.join())
          .map(({ q, hits, before, after, proposal }) => {
            const brief = (a: Arm) =>
              a.ids
                .map((id) =>
                  q.required.has(id)
                    ? (hits.has(id) ? "+" : "*") + [...q.required.keys()].indexOf(id)
                    : q.distractors.has(id)
                      ? "-"
                      : "·",
                )
                .join(" ");
            return [q.kind, q.id, brief(before), brief(after), proposal.length];
          })
      : undefined;
    process.stdout.write(
      JSON.stringify({
        limit,
        documents: first.rows.size,
        details,
        total: report(rows),
        forks: forks(rows),
        timing: times(rows),
        work,
        inspect,
      }) + "\n",
    );
  }
} finally {
  restore();
}

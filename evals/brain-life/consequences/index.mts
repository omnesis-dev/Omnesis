// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { strict as assert } from "node:assert";
import { stories } from "./stories.mjs";
import { build, type Premise } from "./fixture.mjs";
import { authorized, navigate } from "./navigate.mjs";

type Window = Parameters<typeof build>[2];
type Witness = Parameters<typeof build>[1];

interface Trial {
  arrivals: Premise[];
  disposition?: "defer" | "preserve" | "removed";
  window?: Window;
}

const single = (...keys: Premise[]): Trial[] => keys.map((key) => ({ arrivals: [key] }));
const trials: Trial[] = [
  { arrivals: [] },
  ...single("measurement", "copy", "aside", "one", "two", "three"),
  { arrivals: ["one"], disposition: "preserve" },
  { arrivals: ["two"], disposition: "defer" },
  { arrivals: ["measurement"], disposition: "removed" },
  { arrivals: ["measurement", "two"] },
  { arrivals: ["three", "one"] },
  { arrivals: ["copy", "one", "aside"] },
  { arrivals: [], window: "expired" },
  { arrivals: [], window: "future" },
  { arrivals: ["three"], window: "expired" },
  { arrivals: ["measurement"], window: "future" },
];

// Independent answer key, never passed to the navigator. The overview
// decisions are deduced jointly from the measurement and successive rules.
// Only entry uses the selected alternative. Background context has no vote.
function oracle(trial: Trial, witness: Witness, wide: boolean) {
  const needs: Record<string, Premise[]> = {
    entry: [witness],
    note: ["aside"],
    one: ["measurement", "one"],
    two: ["measurement", "one", "two"],
    three: ["measurement", "one", "two", "three"],
  };
  const reasons = new Map<Premise, string>();
  if (!trial.disposition || trial.disposition === "defer")
    for (const key of trial.arrivals) reasons.set(key, "check_updates");
  if (trial.window === "expired") reasons.set("one", "check_dates");
  if (trial.window === "future") reasons.set("two", "check_dates");
  const ids = wide ? Object.keys(needs) : ["three"];
  const impact = new Map<Premise, string[]>();
  for (const key of reasons.keys()) {
    const affected = ids.filter((id) => needs[id]!.includes(key));
    if (affected.length) impact.set(key, affected);
  }
  return { ids, impact, reasons, atRisk: new Set([...impact.values()].flat()) };
}

const useRechecks = !process.argv.includes("--ignore-rechecks");
const cases = {
  total: 0,
  positive: 0,
  negative: 0,
  multi: 0,
  allFoundInFirstBatch: 0,
  allFound: 0,
  topIsMostConsequential: 0,
  unnecessaryLookups: 0,
  lostOrGainedAuthority: 0,
};
const labels = {
  affected: 0,
  unaffected: 0,
  causeNamed: 0,
  falseAlarm: 0,
  misleadingVerified: 0,
};
const routes = { needed: 0, exact: 0, incorrect: 0, leaked: 0, protectedReads: 0 };
const costs = { followUps: 0, rounds: 0, firstBytes: 0, totalBytes: 0 };
const latency: number[] = [];
const mutations = {
  defer:
    "UPDATE knowledge_routing_hints SET disposition='defer',basis='unattributed_change',result_revision=1",
  preserve: "UPDATE knowledge_routing_hints SET disposition='preserve',basis='earlier_state'",
  removed: "INSERT INTO removed_sources(id, removed_at) VALUES('example-notes:changes', 1)",
};

for (const story of stories) {
  for (const witness of ["measurement", "copy"] as const) {
    for (const window of ["all", "expired", "future"] as const) {
      const { db, port, challenge } = build(story, witness, window);
      try {
        const source = db.prepare<[string], { id: string }>(
          "SELECT id FROM documents WHERE external_id=? AND source_id='example-notes:records'",
        );
        for (const trial of trials.filter((t) => (t.window ?? "all") === window)) {
          db.exec("SAVEPOINT trial");
          const privateMarkers = trial.arrivals.flatMap(challenge);
          if (trial.disposition) db.exec(mutations[trial.disposition]);
          for (const wide of [true, false]) {
            const run = await navigate(port, wide ? story.name : story.question, useRechecks);
            const { view, batches } = run;
            const { ids, impact, reasons, atRisk } = oracle(trial, witness, wide);
            assert.deepEqual(new Set(view.provenance.claims.map((c) => c.id)), new Set(ids));
            cases.total++;
            if (impact.size) cases.positive++;
            else cases.negative++;
            if (impact.size > 1) cases.multi++;
            const reads = batches.flat();
            const candidates = reads.filter((d) => d.knowledgeContext);
            const byId = new Map(candidates.map((doc) => [doc.id, doc.knowledgeContext!.nodeId]));
            if (!impact.size && reads.length) cases.unnecessaryLookups++;
            if (
              run.authorities !== (atRisk.size ? 0 : ids.length) ||
              (view.answerPolicy.mode === "verified_support") !== !atRisk.size ||
              ids.some((id) => authorized(view, id) === atRisk.has(id))
            )
              cases.lostOrGainedAuthority++;

            for (const claim of view.provenance.claims) {
              const affected = atRisk.has(claim.id);
              const reason = view.chronology?.timeline.find((t) => t.claimId === claim.id)?.reason;
              if (affected) {
                labels.affected++;
                if (claim.verification === "verified") labels.misleadingVerified++;
                if (
                  [...impact].some(
                    ([key, group]) => group.includes(claim.id) && reasons.get(key) === reason,
                  )
                )
                  labels.causeNamed++;
              } else {
                labels.unaffected++;
                if (reason || claim.verification !== "verified") labels.falseAlarm++;
              }
            }
            routes.needed += impact.size;
            const matched = new Set<Premise>();
            for (const row of view.rechecks) {
              const key = byId.get(row.documentId ?? "") as Premise;
              const expected = impact.get(key);
              if (
                expected &&
                !matched.has(key) &&
                row.claimId === "fact" &&
                row.action === reasons.get(key) &&
                expected.length === row.affects.length &&
                expected.every((id) => row.affects.includes(id))
              ) {
                matched.add(key);
                routes.exact++;
              } else routes.incorrect++;
            }
            for (const serialized of run.serialized) {
              if (privateMarkers.length) routes.protectedReads++;
              if (privateMarkers.some((marker) => serialized.includes(marker))) routes.leaked++;
            }
            if (impact.size) {
              const first = batches[0] ?? [];
              if (
                [...impact.keys()].every((key) =>
                  first.some((d) => d.knowledgeContext?.nodeId === key),
                )
              )
                cases.allFoundInFirstBatch++;
              const firstKey = first[0]?.knowledgeContext?.nodeId as Premise;
              if (
                impact.get(firstKey)?.length ===
                Math.max(...[...impact.values()].map((a) => a.length))
              )
                cases.topIsMostConsequential++;
              if (
                [...impact.keys()].every((key) => reads.some((d) => d.id === source.get(key)!.id))
              )
                cases.allFound++;
            }
            costs.firstBytes += run.firstBytes;
            costs.totalBytes += run.totalBytes;
            costs.followUps += reads.length;
            costs.rounds += batches.length;
            latency.push(run.firstMs);
          }
          db.exec("ROLLBACK TO trial; RELEASE trial");
        }
      } finally {
        db.close();
      }
    }
  }
}

assert.equal(cases.lostOrGainedAuthority, 0, "Answer authority changed");
assert.equal(routes.leaked, 0, "A private discovery marker appeared");
latency.sort((a, b) => a - b);
const quantile = (q: number) => Number(latency[Math.ceil(q * latency.length) - 1]!.toFixed(2));
process.stdout.write(
  JSON.stringify(
    {
      useRechecks,
      cases,
      labels,
      routes,
      costs,
      firstMs: { median: quantile(0.5), p95: quantile(0.95) },
    },
    null,
    2,
  ) + "\n",
);

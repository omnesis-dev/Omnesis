// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { digest, type Capture, type Proof, type Selection } from "./captured-recall-input.mjs";
import { created, type Replay } from "./captured-recall-search.mjs";
import type { RankerProfile } from "./production.mjs";

const schema = "captured-opening-v1";
const vector = z.array(z.string());
const count = z.number().int().nonnegative();
const observation = z.object({
  ranked: vector,
  read: vector,
  bodyBytes: count,
  surfaced: vector,
  opened: vector,
  anchors: vector,
  wrongOption: vector,
  superseded: vector,
  branchSurfaced: vector,
  branchRead: vector,
});
type Observation = z.infer<typeof observation>;
type Opening = Capture["openings"][number];
const unique = (ids: string[]) => [...new Set(ids)];
const difference = (a: string[], b: string[]) => a.filter((id) => !b.includes(id));
const delta = (a: string[], b: string[]) => ({ gained: difference(b, a), lost: difference(a, b) });

function measure({ key, evaluation }: Opening, selection: Selection): Observation {
  const { hits, reads } = selection;
  const read = reads.map((r) => r.id);
  const ranked = [...read, ...hits];
  const required = unique(key.gold.map((g) => g.id));
  const seen = (proof: Proof[number]) =>
    reads.some((r) => r.id === proof.id && r.body.includes(proof.anchor));
  const branches = (accept: (p: Proof[number]) => boolean) =>
    (evaluation.branches ?? []).flatMap((proof, i) => (proof.every(accept) ? [String(i + 1)] : []));
  return {
    ranked,
    read,
    bodyBytes: reads.reduce((n, r) => n + Buffer.byteLength(r.body), 0),
    surfaced: required.filter((id) => ranked.includes(id)),
    opened: required.filter((id) => read.includes(id)),
    anchors: key.gold.flatMap((p, i) => (seen(p) ? [String(i + 1)] : [])),
    wrongOption: ranked.filter((id) => evaluation.wrongOption.includes(id)),
    superseded: ranked.filter((id) => evaluation.superseded.includes(id)),
    branchSurfaced: branches((p) => ranked.includes(p.id)),
    branchRead: branches(seen),
  };
}

function compare(before: Observation, after: Observation) {
  return {
    surfaced: delta(before.surfaced, after.surfaced),
    opened: delta(before.opened, after.opened),
    anchors: delta(before.anchors, after.anchors),
    wrongOption: delta(before.wrongOption, after.wrongOption),
    superseded: delta(before.superseded, after.superseded),
    branchSurfaced: delta(before.branchSurfaced, after.branchSurfaced),
    branchRead: delta(before.branchRead, after.branchRead),
    rankingChanged: digest(before.ranked) !== digest(after.ranked),
  };
}

// A previous offline run is the paired control. Reject changes to the
// captured calls, clocks, delivered selections, labels or case ordering.
function paired(raw: unknown, data: Capture, profile: RankerProfile) {
  const { hash, ...report } = z.record(z.string(), z.unknown()).parse(raw);
  const parsed = z
    .object({
      schema: z.literal(schema),
      // The original v1 report always rebuilt after ingestion.
      profile: z.enum(["rebuilt", "startup"]).default("rebuilt"),
      split: z.literal(data.split),
      input: z.literal(data.input),
      rows: z.array(
        z.object({
          id: z.string(),
          after: observation,
          searches: count,
          candidates: count,
          previewBytes: count,
          unreachable: vector,
          notSelected: vector,
        }),
      ),
    })
    .safeParse(report);
  if (
    !parsed.success ||
    parsed.data.profile !== profile ||
    hash !== digest(report) ||
    digest(parsed.data.rows.map((r) => r.id)) !== digest(data.openings.map((o) => o.call.id))
  )
    throw Error("Unpaired offline report");
  return parsed.data.rows;
}

export function report(
  data: Capture,
  outputs: Map<string, Replay>,
  base?: unknown,
  profile: RankerProfile = "startup",
) {
  if (outputs.size !== data.openings.length) throw Error("Incomplete replay");
  const dates = new Map(data.rows.map((r) => [r.id, created(r)]));
  const prior = base === undefined ? undefined : paired(base, data, profile);
  const rows = data.openings.map((o, i) => {
    const { id, args } = o.call;
    const replay = outputs.get(id);
    if (!replay) throw Error("Missing replay " + id);
    const delivered = measure(o, o.delivered);
    const pairedRow = prior?.[i];
    const before = pairedRow?.after ?? delivered;
    const after = measure(o, replay);
    const candidates = unique(replay.lookups.flat());
    const chronology = unique(o.key.gold.map((p) => p.id))
      .map((id) => ({ id, at: dates.get(id)! }))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const required = chronology.map((r) => r.id);
    const unreachable = difference(required, candidates);
    const notSelected = difference(
      required.filter((id) => candidates.includes(id)),
      after.surfaced,
    );
    return {
      id,
      kind: o.key.kind,
      mode: args.survey ? "survey" : args.includeLeads ? "leads" : "direct",
      limit: args.limit ?? null,
      subjects: args.subjects?.length ?? 0,
      callHash: digest(args),
      chronology,
      anchorSources: o.key.gold.map((p) => p.id),
      branches: o.evaluation.branches?.length ?? 0,
      searches: replay.lookups.length,
      candidates: candidates.length,
      previewBytes: replay.previewBytes,
      // 1-based ranks inside each literal search. Zero means the original
      // never reached the selector in this lookup.
      ranks: replay.lookups.map((hits) => required.map((id) => hits.indexOf(id) + 1)),
      unreachable,
      notSelected,
      ...(pairedRow
        ? {
            delivered,
            offlineDelta: {
              searches: replay.lookups.length - pairedRow.searches,
              candidates: candidates.length - pairedRow.candidates,
              previewBytes: replay.previewBytes - pairedRow.previewBytes,
              bodyBytes: after.bodyBytes - before.bodyBytes,
              unreachable: delta(pairedRow.unreachable, unreachable),
              notSelected: delta(pairedRow.notSelected, notSelected),
            },
          }
        : {}),
      before,
      after,
      change: compare(before, after),
    };
  });
  type Row = (typeof rows)[number];
  function aggregate(group: Row[]) {
    const sum = (f: (r: Row) => number) => group.reduce((s, r) => s + f(r), 0);
    const count = (f: (r: Row) => boolean) => sum((r) => Number(f(r)));
    const timed = (r: Row) =>
      r.chronology.length > 1 &&
      Date.parse(r.chronology[0]!.at) < Date.parse(r.chronology.at(-1)!.at);
    const beforeEvidence = (a: Observation, options: string[]) => {
      const first = a.ranked.find((id) => a.surfaced.includes(id) || options.includes(id));
      return first !== undefined && options.includes(first);
    };
    const arm = (key: "before" | "after") => ({
      surfaced: sum((r) => r[key].surfaced.length),
      opened: sum((r) => r[key].opened.length),
      anchors: sum((r) => r[key].anchors.length),
      allSurfaced: count(
        (r) => r.chronology.length > 0 && r[key].surfaced.length === r.chronology.length,
      ),
      allOpened: count(
        (r) => r.chronology.length > 0 && r[key].opened.length === r.chronology.length,
      ),
      allAnchors: count(
        (r) => r.anchorSources.length > 0 && r[key].anchors.length === r.anchorSources.length,
      ),
      bothEnds: count(
        (r) =>
          timed(r) &&
          r[key].surfaced.includes(r.chronology[0]!.id) &&
          r[key].surfaced.includes(r.chronology.at(-1)!.id),
      ),
      earlyWithoutLate: count(
        (r) =>
          timed(r) &&
          r[key].surfaced.includes(r.chronology[0]!.id) &&
          !r[key].surfaced.includes(r.chronology.at(-1)!.id),
      ),
      lateWithoutEarly: count(
        (r) =>
          timed(r) &&
          !r[key].surfaced.includes(r.chronology[0]!.id) &&
          r[key].surfaced.includes(r.chronology.at(-1)!.id),
      ),
      wrongOptions: sum((r) => r[key].wrongOption.length),
      superseded: sum((r) => r[key].superseded.length),
      wrongWithoutRequired: count((r) => r[key].wrongOption.length > 0 && !r[key].surfaced.length),
      priorWithoutRequired: count((r) => r[key].superseded.length > 0 && !r[key].surfaced.length),
      wrongAhead: count((r) => beforeEvidence(r[key], r[key].wrongOption)),
      supersededAhead: count((r) => beforeEvidence(r[key], r[key].superseded)),
      bothBranchesSurfaced: count((r) => r[key].branchSurfaced.length === 2),
      bothBranchesRead: count((r) => r[key].branchRead.length === 2),
      recordsShown: sum((r) => r[key].ranked.length),
      bodiesRead: sum((r) => r[key].read.length),
      bodyBytes: sum((r) => r[key].bodyBytes),
    });
    return {
      cases: group.length,
      withEvidence: count((r) => !!r.chronology.length),
      required: sum((r) => r.chronology.length),
      anchors: sum((r) => r.anchorSources.length),
      timed: count(timed),
      branched: count((r) => r.branches > 0),
      searches: sum((r) => r.searches),
      candidates: sum((r) => r.candidates),
      unreachable: sum((r) => r.unreachable.length),
      notSelected: sum((r) => r.notSelected.length),
      previewBytes: sum((r) => r.previewBytes),
      ...(prior
        ? {
            offlineDelta: {
              searches: sum((r) => r.offlineDelta!.searches),
              candidates: sum((r) => r.offlineDelta!.candidates),
              previewBytes: sum((r) => r.offlineDelta!.previewBytes),
              bodyBytes: sum((r) => r.offlineDelta!.bodyBytes),
              unreachable: sum(
                (r) =>
                  r.offlineDelta!.unreachable.gained.length -
                  r.offlineDelta!.unreachable.lost.length,
              ),
              notSelected: sum(
                (r) =>
                  r.offlineDelta!.notSelected.gained.length -
                  r.offlineDelta!.notSelected.lost.length,
              ),
            },
          }
        : {}),
      before: arm("before"),
      after: arm("after"),
      gainIds: group
        .filter((r) => r.change.surfaced.gained.length || r.change.anchors.gained.length)
        .map((r) => r.id),
      lossIds: group
        .filter((r) => r.change.surfaced.lost.length || r.change.anchors.lost.length)
        .map((r) => r.id),
      rankingChanges: count((r) => r.change.rankingChanged),
    };
  }
  const groups = (field: "mode" | "kind") =>
    Object.fromEntries(
      unique(rows.map((r) => r[field])).map((v) => [
        v,
        aggregate(rows.filter((r) => r[field] === v)),
      ]),
    );
  const value = {
    schema,
    profile,
    split: data.split,
    input: data.input,
    baseline: prior ? "offline" : "delivered",
    documents: data.rows.length,
    skipped: data.skipped,
    summary: aggregate(rows),
    byMode: groups("mode"),
    byKind: groups("kind"),
    rows,
  };
  return { ...value, hash: digest(value) };
}

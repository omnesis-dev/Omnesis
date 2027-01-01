// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Keep the same reader, current-day inputs, order and four earlier slots.
 * Freeze the entire schedule before opening any of the captured answers. */
import { contract, hash, type Packet, type Plan } from "../packet-study.mjs";
import { deliver, type Vectors } from "../sleep/rank.mjs";
import { reader, packetId, type Response } from "../sleep/reader.mjs";
import { arms, type DayPlan, type MorningPlan } from "../sleep/study.mjs";
import { associate } from "./walk.mjs";

export const variants = [
  "hybrid",
  "contrast",
  "scene",
  "float",
  "pooled",
  "one",
  "two",
  "unguided",
  "shuffled",
  "walk",
] as const;
type Variant = (typeof variants)[number];

export function planStudy(inputs: MorningPlan, day: DayPlan, vectors: Vectors) {
  const prior = new Map(day.plan.packets.map((p) => [p.id, p]));
  if (prior.size !== day.plan.packets.length || day.plan.packets.some((p) => packetId(p) !== p.id))
    throw Error("Invalid baseline roster");
  const fresh = new Map<string, Packet<Response>>();
  const used = new Set<string>();
  const bytes = { original: 0, pooled: 0, graph: 0 };
  const cases = inputs.requests.map((req, i) => {
    const base = day.orders[i]!;
    const result = associate(req, vectors);
    for (const k of ["original", "pooled", "graph"] as const) bytes[k] += result.bytes[k];
    const shown = (method: Variant) => {
      if (method === "hybrid" || method === "contrast") return deliver(req, base, method);
      return deliver(req, { ...base, hybrid: result.orders[method] }, "hybrid");
    };
    for (const method of arms) {
      const id = packetId(reader(req.id, req.reader, deliver(req, base, method), req.at));
      if (!prior.has(id) || day.ids[i]!.get(method) !== id)
        throw Error("Baseline delivery changed");
      used.add(id);
    }
    const packet = reader(req.id, req.reader, shown("walk"), req.at);
    const id = packetId(packet);
    if (!prior.has(id)) fresh.set(id, { ...packet, id });
    return { id, shown };
  });
  if (used.size !== prior.size) throw Error("Unassigned baseline answer");
  const packets = [...fresh.values()].sort((a, b) => a.id.localeCompare(b.id));
  const previous = cases.filter((c) => prior.has(c.id));
  const basis = hash([day.plan.packets.map((p) => p.id), cases.map((c) => c.id)]);
  const plan: Plan<Response> = {
    version: "associative-dev-v1",
    packets,
    source: () =>
      hash([
        day.plan.source(),
        basis,
        contract([
          "associative/run.mts",
          "associative/study.mts",
          "associative/walk.mts",
          "associative/report.mts",
        ]),
      ]),
  };
  return {
    cases,
    bytes,
    plan,
    sharing: {
      assigned: cases.length,
      prior: previous.length,
      distinctPrior: new Set(previous.map((c) => c.id)).size,
      newCalls: packets.length,
    },
  };
}
export type Study = ReturnType<typeof planStudy>;

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hash, type Packet, type Plan, type Reading } from "../packet-study.mjs";
import { deliver, openingSize } from "../sleep/rank.mjs";
import { reader, packetId, type Response } from "../sleep/reader.mjs";
import { arms, type DayPlan, type MorningPlan } from "../sleep/study.mjs";
import { protocol, type bind } from "./proposal.mjs";
import { choose, routing, type Method, type Routing } from "./route.mjs";
import { lexical, support } from "./corroboration.mjs";
import type { Bank } from "./pairing.mjs";

export const evaluated = ["paired", "linked", "shuffled"] as const satisfies readonly Method[];
export const measured = [...arms, ...evaluated] as const;
export const local = ["terms", "context", "sparse", "naive", "filtered", ...measured] as const;
export type Policy = (typeof local)[number];
export type PolicyId = (typeof measured)[number];
type Request = MorningPlan["requests"][number];
type Order = DayPlan["orders"][number];
type Routes = Routing & {
  context: ReturnType<typeof lexical>;
  support: ReturnType<typeof support>;
};

export function open(
  req: Request,
  order: Order,
  routes: Routes,
  method: Policy,
  cap = openingSize,
) {
  if (method === "terms" || method === "hybrid" || method === "contrast" || method === "all")
    return deliver(req, order, method, cap);
  if (method === "context") return deliver(req, { ...order, terms: routes.context }, "terms", cap);
  const starting = method === "sparse" ? routes.context : order.contrast;
  const corroboration = method === "sparse" || method === "naive" ? undefined : routes.support;
  const chosen = choose(starting, routes.edges[method], cap, corroboration);
  return deliver(req, { ...order, contrast: chosen }, "contrast", cap);
}

function digest(p: Packet<Response>) {
  if (packetId(p) !== p.id) throw Error("Changed reader packet");
  return p.id;
}
function register(packets: Packet<Response>[]) {
  const byId = new Map(packets.map((p) => [digest(p), p]));
  if (byId.size !== packets.length) throw Error("Repeated reader packet");
  return byId;
}

// Compute every selection before opening the answers from the original
// experiment. Only immutable packet identities participate in scheduling.
export function readers(
  inputs: MorningPlan,
  day: DayPlan,
  bound: ReturnType<typeof bind>,
  queries: Bank,
  cues: { docs: Bank; stamp: string },
  writerOrigin: string,
) {
  const prior = register(day.plan.packets);
  const extra = new Map<string, Packet<Response>>();
  const used = new Set<string>();
  const cases = inputs.requests.map((req, i) => {
    const history = req.history.map((item) => item.row);
    const active = bound.active(req.id, req.at, history);
    const routes = {
      ...routing(active, req, queries, cues.docs),
      context: lexical(req.context, history),
      support: support(day.orders[i]!),
    };
    const ids = new Map<PolicyId, string>();
    for (const method of measured) {
      const rows = open(req, day.orders[i]!, routes, method);
      const packet = reader(req.id, req.reader, rows, req.at);
      const id = packetId(packet);
      const earlier = prior.get(id);
      if (method === "hybrid" || method === "contrast" || method === "all") {
        if (!earlier || day.ids[i]!.get(method) !== id) throw Error("Changed v2 delivery");
      }
      if (earlier) {
        if (
          earlier.input !== packet.input ||
          earlier.system !== packet.system ||
          JSON.stringify(earlier.schema) !== JSON.stringify(packet.schema)
        )
          throw Error("Different prior bytes");
        used.add(id);
      } else extra.set(id, { ...packet, id });
      ids.set(method, id);
    }
    return { active, routes, ids };
  });
  if (used.size !== prior.size) throw Error("Unexpected prior capture");
  const packets = [...extra.values()].sort((a, b) => a.id.localeCompare(b.id));
  const basis = hash([writerOrigin, cues.stamp, cases.map((c) => [...c.ids])]);
  const additional = cases.flatMap((c) => evaluated.map((name) => c.ids.get(name)!));
  const reused = additional.filter((id) => prior.has(id));
  const sharing = {
    assigned: additional.length,
    fromPrior: reused.length,
    distinctPrior: new Set(reused).size,
    sharedNew: additional.length - reused.length - packets.length,
    newPackets: packets.length,
  };
  return { cases, sharing, packets, basis };
}
export type Readers = ReturnType<typeof readers>;

// Freeze the old receipts too, including failures. A failed identical
// packet cannot be retried via a different ranker or a new trial directory.
export function answerPlan(day: DayPlan, study: Readers, origin: string): Plan<Response> {
  return {
    version: "consolidation-reader-v1",
    packets: study.packets,
    source: () => hash([protocol(), day.plan.source(), origin, study.basis]),
  };
}

export function responses(
  day: DayPlan,
  study: Readers,
  previous: Reading<Response>[],
  fresh: Reading<Response>[],
) {
  const all = [...day.plan.packets, ...study.packets];
  const roster = register(all);
  const assigned = new Set(study.cases.flatMap((c) => measured.map((name) => c.ids.get(name))));
  if (assigned.size !== roster.size || [...assigned].some((id) => !id || !roster.has(id)))
    throw Error("Different decision roster");
  const logs = [...previous, ...fresh];
  if (
    previous.length !== day.plan.packets.length ||
    fresh.length !== study.packets.length ||
    logs.some(
      (r, i) => !r.reserved || r.id !== all[i]!.id || Boolean(r.output) === Boolean(r.failure),
    )
  )
    throw Error("Incomplete decision ledger");
  return new Map(logs.map((r) => [r.id, r]));
}

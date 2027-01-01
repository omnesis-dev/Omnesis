// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hash, type Reading, type Packet, type Plan } from "../packet-study.mjs";
import { protocol } from "./writer.mjs";
import { board, inventory } from "./catalog.mjs";
import { packetId, reader, type Response } from "./reader.mjs";
import { deliver, rank, type Method, type Vectors } from "./rank.mjs";
import type { Notes } from "./author.mjs";
import type { Split } from "../sleep-world/prefix.mjs";

export function morningPlan(split: Split, logs: Reading<Notes>[]) {
  const data = board(split, logs);
  const entries = inventory(data.requests);
  return { ...data, entries };
}
export type MorningPlan = ReturnType<typeof morningPlan>;
export const arms = ["hybrid", "contrast", "all"] as const satisfies readonly Method[];

export function dayPlan(data: MorningPlan, vectors: Vectors & { stamp: string }, origin: string) {
  const orders = data.requests.map((r) => rank(r, vectors));
  const unique = new Map<string, Packet<Response>>();
  const ids = data.requests.map((req, i) => {
    const byMethod = new Map<Method, string>();
    for (const method of arms) {
      const rows = deliver(req, orders[i]!, method);
      const packet = reader(req.id, req.reader, rows, req.at);
      // If two policies or two worlds show identical evidence, make
      // exactly one model decision. Their score can still differ.
      const id = packetId(packet);
      unique.set(id, { ...packet, id });
      byMethod.set(method, id);
    }
    return byMethod;
  });
  const packets = [...unique.values()].sort((a, b) => a.id.localeCompare(b.id));
  const basis = hash([origin, vectors.stamp, orders, ids.map((m) => [...m])]);
  return {
    orders,
    ids,
    plan: {
      version: "morning-transfer-v2",
      packets,
      source: () => hash([protocol(), basis]),
    } satisfies Plan<Response>,
  };
}
export type DayPlan = ReturnType<typeof dayPlan>;

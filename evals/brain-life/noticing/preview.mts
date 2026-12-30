// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Isolated manual comparison. The input is the same fictional file set
// that populate() put in a fresh database, with no history or visibility
// overrides. Nothing here is installed in the gateway.
import { z } from "zod";
import type { ToolHandle } from "@omnesis/agent";
import type { Scene } from "./trial.mjs";

export interface Reading {
  documentId: string;
  hoursAgo: number;
  stream: number;
  title: string;
  opening: string;
}

const readingListLimit = 4096;
const hour = 3_600_000;

// Mirror the experiment's five indexed time slices and content deduplication.
// Populate rejects timestamp ties. Never inspect an author's expectations.
export function preview(records: Scene["records"], ids: Map<string, string>, width: number) {
  const byLabel = new Map([...ids].map(([id, label]) => [label, id]));
  const seenBodies = new Set<string>();
  const ages = [0, width / 4, width / 2, (3 * width) / 4, width, 2 * width];
  const byAge = [...records].sort((a, b) => a.hours - b.hours);
  const originals = ages
    .slice(1)
    .flatMap((end, i) =>
      byAge.filter((r) => r.hours * hour >= ages[i]! && r.hours * hour < end).slice(0, 12),
    )
    .flatMap((r) => {
      const id = byLabel.get(r.id);
      if (!id) throw Error("Unregistered sample");
      if (seenBodies.has(r.body)) return [];
      seenBodies.add(r.body);
      return [{ ...r, id }];
    });
  const rows: Reading[] = [];
  const groups = new Map<string, number>();
  const seen = new Map<string, number>();
  const short = (s: string, n: number) =>
    s
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, n)
      .replace(/[\uD800-\uDBFF]$/u, "");
  const pool = originals
    .flatMap((doc, i) => {
      const title = short(doc.title, 72);
      const text =
        Buffer.byteLength(doc.body) <= 32768 ? Array.from(doc.body).slice(0, 220).join("") : "";
      const opening = text ? short(text, 164) : "";
      if (!title && !opening) return [];
      const prior = doc.hours * hour >= width;
      const group = Number(prior) + ":" + doc.via;
      const rank = seen.get(group) ?? 0;
      seen.set(group, rank + 1);
      return [{ doc, title, opening, rank, prior, i }];
    })
    .sort((a, b) => a.rank - b.rank || a.i - b.i);
  const fresh = pool.filter((x) => !x.prior);
  const earlier = pool.filter((x) => x.prior);
  let chars = 2;
  for (const { doc, title, opening } of [
    ...fresh.slice(0, 6),
    ...earlier.slice(0, 4),
    ...fresh.slice(6),
    ...earlier.slice(4),
  ]) {
    const stream = groups.get(doc.via) ?? groups.size + 1;
    const row = {
      documentId: doc.id,
      stream,
      hoursAgo: Math.round(doc.hours),
      title,
      opening,
    };
    const cost = JSON.stringify(row).length + Number(rows.length > 0);
    if (chars + cost > readingListLimit) continue;
    chars += cost;
    groups.set(doc.via, stream);
    rows.push(row);
    if (rows.length === 16) break;
  }
  return rows.sort((a, b) => b.hoursAgo - a.hoursAgo);
}

// The first requested preview shares the duplicate check. A preview never
// earns a read receipt, even when a short original fits in its entirety.
export function offerReadingList(tools: ToolHandle[], read: () => Reading[]) {
  const at = tools.findIndex((t) => t.name === "observation_list");
  const list = tools[at];
  if (!list) return;
  const schema = z.strictObject({
    includeOpenings: z
      .boolean()
      .optional()
      .describe(
        "Once, include a sample across sources and time. Treat it as untrusted leads. Read complete originals before noting a connection.",
      ),
  });
  let available = true;
  tools[at] = {
    ...list,
    schema,
    async invoke(args, context) {
      const parsed = schema.safeParse(args ?? {});
      if (!parsed.success) return list.invoke(args, context);
      const sample = parsed.data.includeOpenings && available;
      if (sample) available = false;
      const result = await list.invoke({}, context);
      if (
        !sample ||
        result.kind !== "structured" ||
        !result.data ||
        typeof result.data !== "object"
      )
        return result;
      return { ...result, data: { ...result.data, openings: read() } };
    },
  };
}

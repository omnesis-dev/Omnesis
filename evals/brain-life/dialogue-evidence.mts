// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { dirname, join } from "node:path";
import { z } from "zod";
import { assertDatedAssignment, DATED_SPLIT, type datedInputs } from "./dialogue-dated-input.mjs";
import { digest, readPrivate, type journal, type snapshot } from "./dialogue-run.mjs";
import type { Trace } from "./dialogue-trace.mjs";

type Static = ReturnType<typeof snapshot>;
type Original = Static["rows"][number];
export type Survey =
  | (Static & { split?: "choices-dev" | "holdout"; references: ReadonlyMap<string, string> })
  | ReturnType<typeof datedInputs>;

export function population(data: Survey) {
  if ("pool" in data) {
    assertDatedAssignment(data);
    return { split: data.split ?? DATED_SPLIT, rows: data.pool } as const;
  }
  return { split: data.split ?? "dev", rows: data.rows } as const;
}

function index(rows: Original[]) {
  const records = new Map(rows.map((r) => [r.id, { ...r }]));
  if (records.size !== rows.length) throw Error("Duplicate dialogue original");
  return records;
}

const timestamp = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);

/** Resolve only cited passages from the same population that was indexed.
 * Never infer an author from annotation fields or a source date from an
 * update, the gateway clock, a default timestamp or a future revision. */
export function originalEvidence(log: ReturnType<typeof journal>, data: Survey) {
  const { split, rows } = population(data);
  const root = dirname(log.file(data.probes[0]!.id, "result"));
  const manifest = readPrivate(join(root, "dialogue.json")) as {
    split: string;
    pool: string;
    questions: string;
  };
  if (
    log.split !== split ||
    manifest.split !== split ||
    manifest.pool !== digest(rows) ||
    manifest.questions !== digest(data.probes) ||
    (log.identity && log.identity !== digest(manifest))
  )
    throw Error("Changed dialogue population");
  const fixed = "rows" in data ? index(data.rows) : undefined;
  return (id: string, trace: Trace) => {
    const visible = "pool" in data ? index(data.rowsFor(id)) : fixed!;
    const reads = trace.steps.flatMap((step) => step.reads);
    return (source: string, quote: string) => {
      const row = visible.get(source);
      if (
        !row ||
        typeof row.title !== "string" ||
        !quote.trim() ||
        !reads.some(
          (r) => r.id === source && r.body.includes(quote) && row.content.includes(r.body),
        )
      )
        throw Error("Unverified original cited by dialogue");
      const created = timestamp.safeParse(row.created);
      return {
        title: row.title,
        ...(created.success ? { sourceAt: created.data } : {}),
        // Dated inputs explicitly define updated as visibility time.
        // In a static population it may instead be an edit timestamp.
        ...("pool" in data ? { visibleAt: row.updated } : {}),
      };
    };
  };
}

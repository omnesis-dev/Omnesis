// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { z } from "zod";
import { episodes } from "./cases.js";
import { selectPool } from "./gateway.mjs";
import { daily } from "./queries/daily.js";
import { connections } from "./queries/connections.js";
import { uncertainty } from "./queries/uncertainty.js";
import { records } from "./queries/records.js";
import { synthesis } from "./queries/synthesis.js";
import { expected } from "./recall.mjs";
import { database, populate } from "./replay.mjs";
import type { Pool, Split } from "./captured-recall-input.mjs";

// Diagnostics only. An old instruction can be useful alongside its correction.
// Only label explicit other contexts and earlier instructions. Unkeyed rows
// are not presumed wrong. Both valid branches count in clarification cases.
const other = new Set([
  "fair-cafe-awning",
  "chair-workshop-pass",
  "essai-stage-long",
  "moon-trailer-cue",
  "pedidos-catalogo",
  "bike-bramble-ad",
  "almanac-stall",
  "drawer-stock-ad",
  "dienst-sonntag",
  "loft-keys",
  "boots-general-rule",
  "boots-std-return",
  "cena-banco",
  "cena-domenica",
  "puppet-front",
  "quilt-pillow",
  "quilt-backing",
  "survey-day",
  "survey-revision",
  "survey-pin",
  "seed-wet-table",
  "seed-pea-update",
]);
const stale = new Set([
  "fair-produce-loan",
  "chair-dine-quote",
  "chair-rock-quote",
  "essai-gravure-liste",
  "moon-light-cue",
  "pedidos-sobres",
  "bike-minnow-hold",
  "almanac-lines",
  "drawer-hob-first",
  "dienst-kuchen",
  "loft-singers-hold",
  "boots-wide-slip",
  "cena-bozza",
  "puppet-matinee-old",
  "quilt-swatch",
  "seed-first-sheet",
]);
const text = z.string().trim().min(1);
const proof = z
  .array(z.object({ id: text, quote: text }))
  .min(1)
  .transform((items) => items.map(({ id, quote: anchor }) => ({ id, anchor })));
const story = z.object({
  records: z.array(z.object({ id: text, at: z.iso.datetime(), title: text, body: text })),
  first: z.object({ question: text, decision: z.enum(["clarify", "answer"]), proof }),
  branches: z.array(z.object({ reply: text, proof })).length(2),
});

// Recreate the same ordered projection as dialogue-choices without loading
// live entry points. The journal binds the entire pool AND both-turn keys.
function appendChoices(pool: Pool) {
  const stories = z
    .array(story)
    .parse(JSON.parse(readFileSync(new URL("./choices.json", import.meta.url), "utf8")));
  const classified = new Set<string>();
  for (const [i, { records, first, branches }] of stories.entries()) {
    const ids = records.map((r) => r.id);
    const wrongOption = ids.filter((id) => other.has(id));
    const superseded = ids.filter((id) => stale.has(id));
    for (const id of [...wrongOption, ...superseded]) {
      if (classified.has(id) || first.proof.some((g) => g.id === id))
        throw Error("Invalid option label");
      classified.add(id);
    }
    for (const { id, at, title, body } of records)
      pool.rows.push({ id, created: at, updated: at, title, content: body });
    for (const [j, b] of branches.entries()) {
      const root = "c" + String(i + 1).padStart(2, "0") + (j ? "b" : "a");
      pool.probes.push(
        {
          id: root + "1",
          question: first.question,
          kind: first.decision === "clarify" ? "ambiguous" : "joint",
          gold: first.proof,
        },
        {
          id: root + "2",
          question: first.question + "\nOwner follow-up: " + b.reply,
          kind: "joint",
          gold: b.proof,
        },
      );
      pool.openings.set(root + "1", {
        wrongOption,
        superseded,
        branches: branches.map((b) => b.proof),
      });
    }
  }
  if (classified.size !== other.size + stale.size) throw Error("Missing choice label");
}

export function development(split: Split): Pool {
  const db = database();
  try {
    const replay = populate(db, episodes, true);
    const pool: Pool = { split, rows: selectPool(db), probes: [], openings: new Map() };
    if (split === "choices-dev") appendChoices(pool);
    else
      for (const q of [...daily, ...connections, ...uncertainty, ...records, ...synthesis]) {
        if (q.holdout) throw Error("Expected development question");
        const gold = expected(replay, q);
        pool.probes.push({ id: q.id, question: q.question, kind: q.kind, gold });
        // A distraction is sometimes REQUIRED for a genuine ambiguity.
        const wrong = new Set<string>();
        for (const { key, part } of q.evidence) {
          if (part === "native") continue;
          const id = replay.cases.find((c) => c.e.key === key)!.docs[2]!.id;
          if (!gold.some((g) => g.id === id)) wrong.add(id);
        }
        pool.openings.set(q.id, { wrongOption: [...wrong], superseded: [] });
      }
    return pool;
  } finally {
    db.close();
  }
}

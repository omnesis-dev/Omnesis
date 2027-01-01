// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { episodes } from "../cases.js";
import { daily } from "../queries/daily.js";
import { connections } from "../queries/connections.js";
import { synthesis } from "../queries/synthesis.js";
import { uncertainty } from "../queries/uncertainty.js";
import { database, populate } from "../replay.mjs";
import { transfer } from "./transfer.js";
import { forks, stories, incidental, split, type Story } from "./cases.js";

type Row = { id: string; title: string; body: string; at: string; channel: string };
export interface Probe {
  id: string;
  question: string;
  kind: Story["kind"] | "control" | "fork" | "incidental" | "filed" | "split";
  required: Map<string, string>;
  distractors: Set<string>;
}

// Never pass the scoring key or the story order into the live selector.
// Use the same ids, timestamps and channels for both sides of each fork.
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
export function inputs(world: "base" | "noise" | "filed" | { fork: string }) {
  const switched = typeof world === "object" ? world.fork : undefined;
  const db = database();
  const cases = populate(db, episodes, false).cases;
  db.close();
  const rows = new Map<string, Row>();
  const add = (row: Row) => {
    if (rows.has(row.id)) throw Error("Repeated fixture id");
    rows.set(row.id, row);
  };
  const arcs = new Map(cases.map(({ e, docs }) => [e.key, docs]));
  for (const { docs } of cases) for (const doc of docs) add(doc);
  const probes: Probe[] = [];
  if (world === "base") {
    for (const q of [...daily, ...connections, ...synthesis, ...uncertainty]) {
      if (q.holdout || q.asOf || !q.evidence.length || q.evidence.some((e) => e.part === "native"))
        continue;
      const required = new Map<string, string>();
      for (const { key, part, anchor } of q.evidence) {
        const doc = arcs.get(key)?.[["early", "bridge", "distraction", "late"].indexOf(part)];
        if (!doc) throw Error("Unmapped development reference " + q.id);
        if (required.has(doc.id)) throw Error("Duplicate control document " + q.id);
        required.set(doc.id, anchor);
      }
      probes.push({
        id: q.id,
        question: q.question,
        kind: "control",
        required,
        distractors: new Set(),
      });
    }
  }
  const branches = forks(false).map((branch, i) =>
    branch.key === switched ? forks(true)[i]! : branch,
  );
  for (const story of [...stories, ...split, ...transfer, ...branches]) {
    const required = new Map<string, string>();
    const distractors = new Set<string>();
    const seed = parseInt(hash(story.key).slice(0, 6), 16);
    const start = Date.parse("2026-04-01") + (seed % 160) * 86400000;
    const replacement = world === "noise" ? incidental.get(story.key) : undefined;
    const filed = world === "filed" && incidental.has(story.key);
    story.records.forEach(([heading, text, passage], i) => {
      const title = filed && i ? (i % 2 ? "Re: " : "Copy of ") + heading : heading;
      const body = replacement && i === 0 ? replacement : text;
      const anchor = replacement ? (i === 0 ? replacement : undefined) : passage;
      const id = hash(story.key + "." + i).slice(0, 12);
      const at = new Date(start + ((i * 173) % 241) * 3600000).toISOString();
      const channel = ["register", "journal", "correspondence", "archive", "fieldbook"][
        (seed + i) % 5
      ]!;
      add({ id, title, body, at, channel });
      if (anchor) required.set(id, anchor);
      else distractors.add(id);
    });
    let kind: Probe["kind"] = story.kind;
    if (branches.includes(story)) kind = "fork";
    if (split.includes(story)) kind = "split";
    if (filed) kind = "filed";
    if (replacement) kind = "incidental";
    if (world === "base" || switched === story.key || replacement || filed)
      probes.push({ id: story.key, question: story.question, kind, required, distractors });
  }
  for (const q of probes)
    for (const [id, anchor] of q.required)
      if (!anchor || !rows.get(id)?.body.includes(anchor))
        throw Error("Unmatched anchor in " + q.id);
  return { rows: new Map([...rows].sort(([a], [b]) => a.localeCompare(b))), probes };
}

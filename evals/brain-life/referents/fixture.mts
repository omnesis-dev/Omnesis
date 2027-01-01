// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { readQualifiedKnowledgeSupport } from "@omnesis/gateway/src/brain/knowledge/qualified-support.js";
import { knowledgeClaimFingerprint } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { publishPage, writeSource } from "../awareness/replay.mjs";
import { now, type Store } from "../passages/library.mjs";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";

export interface Archive {
  pages: { title: string; facts: string[] }[];
  updates: string[];
}
type Db = Store["db"];

function publish(
  db: Db,
  id: string,
  kind: "wiki" | "root",
  title: string,
  claims: { ref: string; body: string; version: string | number }[],
  at: number,
) {
  const input: SaveKnowledgeNodeInput = {
    id,
    kind,
    title,
    expectedRevision: 0,
    markdown: claims
      .map(({ ref, body }, i) => `<claim id="s${i}" refs="${ref}">${body}</claim>`)
      .join("\n"),
    inputVersions: Object.fromEntries(claims.map(({ ref, version }) => [ref, version])),
  };
  const context = knowledgeClaimContexts(input);
  input.claims = parseClaimMarkup(input.markdown).claims.map((c, i) => {
    const state = context.get(c.id);
    if (!state) throw Error("Claim missing from sample");
    const { ref, version } = claims[i]!;
    return {
      id: c.id,
      verification: {
        status: "verified" as const,
        verifier: CONTEXTUAL_VERIFIER,
        fingerprint: knowledgeClaimFingerprint(c, { [ref]: version }, undefined, state),
      },
    };
  });
  // Script only the initial verification outcome. Projections, support,
  // reading, transport admission and citation receipts use real code.
  publishPage(db, input, at);
  if (readQualifiedKnowledgeSupport(db, id, { now }).verifiedSupport.length !== claims.length)
    throw Error("Sample has incomplete support");
}

export type Condition = "ordinary" | "reversed" | "crowded" | "unfiled" | "withdrawn";
const busy = [
  "The ceramic planters are dry, except for the ones on the lowest shelf.",
  "Seat the early arrivals in the smaller lecture room.",
  "Charge the relay team's clock before packing it away.",
  "Four entries to the dragon costume exhibition have arrived.",
  "Today's rehearsal will now start in the atrium.",
  "The repair club has borrowed the long rulers.",
  "New material for Saturday's walk is in the fourth crate.",
  "Only the white curtain came back from cleaning.",
];
export function fixture({ pages, updates }: Archive, condition: Condition, archiveDays = 41) {
  const db = createFreshTestMemoryDatabase();
  try {
    const old = now - archiveDays * 86400000;
    const order = <T,>(items: T[]) => (condition === "reversed" ? [...items].reverse() : items);
    const ids: string[][] = pages.map(() => []);
    const originals: { body: string; id: string }[] = [];
    function note(key: string, title: string, label: string, at: number, source: string) {
      const doc = writeSource(
        db,
        { form: "page", id: key, source, date: new Date(at).toISOString(), title, label },
        at,
      );
      const version = readKnowledgeSourceRevision(db, doc.id);
      if (!version) throw Error("Missing current version");
      originals.push({ body: label, id: doc.id });
      return { ref: "source:" + doc.id, body: label, id: doc.id, version };
    }
    db.transaction(() => {
      const root = [];
      for (const [i, p] of order([...pages.entries()])) {
        const key = "chapter" + i;
        const claims = p.facts.map((fact, j) =>
          note(key + "_" + j, p.title, fact, old - j * 86400000, "example-notes:library"),
        );
        ids[i] = claims.map((c) => c.id);
        publish(db, key, "wiki", p.title, claims, old + i * 1000);
        root.push({ ref: "wiki:" + key + "#claim:s0", body: p.facts[0]!, version: 1 });
      }
      // No answer key is used to choose the contents of the overview.
      publish(db, "overview", "root", "Current context", root, old + 86400000);
      const arrivals: string[] = [];
      for (const [i, value] of order([...updates.entries()]).concat(
        (condition === "crowded" ? busy : []).map((s, j): [number, string] => [
          j + updates.length,
          s,
        ]),
      )) {
        const j = condition === "reversed" ? updates.length - 1 - i : i;
        const at = now - (25 - j) * 60000;
        const key = "arrival" + j;
        const row = note(key, "Notice", value, at, "example-notes:new");
        arrivals[i] = row.id;
        if (condition !== "unfiled") publish(db, key, "wiki", "Notice " + j, [row], at);
      }
      ids.push(arrivals);
      for (let pass = 0; pass < 12; pass++) {
        const cues = prepareKnowledgeCues(db);
        if (!cues.length) return;
        publishKnowledgeCues(db, cues);
      }
      throw Error("Sample directory never settled");
    })();
    const edit = () =>
      db
        .prepare(
          "INSERT OR IGNORE INTO removed_sources(id,removed_at) VALUES('example-notes:library',?)",
        )
        .run(now);
    if (condition === "withdrawn") edit();
    return { db, ids, edit, originals };
  } catch (error) {
    db.close();
    throw error;
  }
}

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
import { clock, type History, type Note } from "./cases.mjs";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";

type DB = ReturnType<typeof createFreshTestMemoryDatabase>;
const day = 86400000;
function save(
  db: DB,
  id: string,
  kind: "wiki" | "root",
  title: string,
  statement: string,
  proof: { id: string; version: string | number }[],
  at: number,
) {
  const inputVersions = Object.fromEntries(proof.map((p) => ["source:" + p.id, p.version]));
  const input: SaveKnowledgeNodeInput = {
    id,
    kind,
    title,
    expectedRevision: 0,
    inputVersions,
    markdown:
      '<claim id="entry" refs="' +
      Object.keys(inputVersions).join(" ") +
      '">' +
      statement +
      "</claim>",
  };
  const context = knowledgeClaimContexts(input).get("entry");
  const [claim] = parseClaimMarkup(input.markdown).claims;
  if (!claim || !context) throw Error("Unusable fixture claim");
  // Simulate admission even for a mistaken editorial decision. Grade its
  // support separately. A citation receipt is no proof of entailment.
  input.claims = [
    {
      id: claim.id,
      verification: {
        status: "verified",
        verifier: CONTEXTUAL_VERIFIER,
        fingerprint: knowledgeClaimFingerprint(claim, inputVersions, undefined, context),
      },
    },
  ];
  publishPage(db, input, at);
  if (readQualifiedKnowledgeSupport(db, id, { now: clock }).verifiedSupport.length !== 1)
    throw Error("Incomplete test publication");
}
export type Mode = "ordinary" | "reversed" | "crowded" | "withdrawn" | "counted" | "unrelated";
export function seed({ current, past }: History, note: Note | undefined, mode: Mode) {
  const db = createFreshTestMemoryDatabase();
  try {
    const add = (entry: { text: string; title: string }, key: string, age: number) => {
      const at = clock - age;
      const row = {
        form: "page" as const,
        source: "example-notes:journal",
        id: key,
        date: new Date(at).toISOString(),
        title: entry.title,
        label: entry.text,
      };
      const original = writeSource(db, row, at);
      const version = readKnowledgeSourceRevision(db, original.id);
      if (!version) throw Error("Unavailable evidence");
      return {
        id: original.id,
        version,
        edit: () => {
          writeSource(db, { ...row, label: "The owner corrected this entry." }, clock, original);
        },
      };
    };
    const docs = past.map((p, i) => add(p, "prior" + i, day * p.days));
    for (const i of [...docs.keys()].sort((a, b) => (mode === "reversed" ? b - a : a - b))) {
      const p = past[i]!;
      save(db, "journal-" + i, "wiki", p.page, p.text, [docs[i]!], clock - day * p.days + 1000);
    }
    // Publish a short routing index independent of the expected decision.
    const guide = {
      title: "Index",
      text: "Current subjects include " + past.map((p) => p.page).join(", ") + ".",
    };
    const extra: { id: string; text: string }[] = [];
    const addExtra = (entry: { title: string; text: string }, key: string, age: number) => {
      const record = add(entry, key, age);
      extra.push({ id: record.id, text: entry.text });
      return record;
    };
    save(
      db,
      "topics",
      "root",
      "Current context",
      guide.text,
      [addExtra(guide, "subjects", 2 * day)],
      clock - day,
    );
    const fresh = add(current, "recent", 20 * 60000);
    const chosen = [fresh, ...(note?.earlier ?? []).map((i) => docs[i]!)];
    save(
      db,
      "latest",
      "wiki",
      current.page,
      note?.claim ?? current.text,
      mode === "reversed" ? [...chosen].reverse() : chosen,
      clock - 30000,
    );
    if (mode === "crowded") {
      for (const [i, text] of [
        "The illustration club chose the charcoal cover and ordered six paper proofs for the letterpress class.",
        "A vertical stripe on the screen in the annex was traced to a loose cable. A spare is on the way.",
        "The new staircase in the festival model is complete. Only the balcony railing still needs painting.",
      ].entries()) {
        const title = "Design group " + i;
        save(
          db,
          "memo-" + i,
          "wiki",
          title,
          text,
          [addExtra({ title, text }, "update-" + i, (i + 1) * 60000)],
          clock - 5000,
        );
      }
    }
    for (let n = 0; n < 16; n++) {
      const batch = prepareKnowledgeCues(db);
      if (!batch.length) {
        const edit = () => chosen.at(-1)!.edit();
        if (mode === "withdrawn") edit();
        return {
          db,
          edit,
          extra,
          ids: [[fresh.id, ...docs.map((d) => d.id), ...extra.map((r) => r.id)]],
        };
      }
      publishKnowledgeCues(db, batch);
    }
    throw Error("Unsettled index");
  } catch (error) {
    db.close();
    throw error;
  }
}

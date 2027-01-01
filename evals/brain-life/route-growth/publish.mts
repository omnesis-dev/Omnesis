// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { readQualifiedKnowledgeSupport } from "@omnesis/gateway/src/brain/knowledge/qualified-support.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import {
  getKnowledgeNode,
  knowledgeClaimFingerprint,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { publishPage, writeSource, type Source } from "../awareness/replay.mjs";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";
import type { Page, Wave } from "./catalog.mjs";

const pageId = (slot: number) =>
  "b" +
  createHash("sha256")
    .update("folio " + slot)
    .digest("hex")
    .slice(0, 16);
const day = 86400000;

/** One writer and database per life. Keep slot identity and original
 * creation dates through revisions. The ordinary reader never receives gold. */
export function library() {
  const db = createFreshTestMemoryDatabase();
  const active = new Map<string, Page>();
  const sources = new Map<string, Source>();
  let now = 0;
  function write(wave: Wave, rows: Page[]) {
    now = Date.parse(["2026-02-14", "2026-03-21", "2026-04-18"][wave] + "T12:00:00Z");
    for (const page of rows) {
      const [, , slot, title, facts] = page;
      const id = pageId(slot);
      now += 1000;
      const inputVersions: Record<string, string> = {};
      const markdown = facts
        .map((text, i) => {
          const key = id + "-" + i;
          const previous = sources.get(key);
          const old = active.get("wiki:" + id);
          const src =
            previous && old?.[3] === title && old[4][i] === text
              ? previous
              : writeSource(
                  db,
                  {
                    form: "page",
                    source: "example-notes:shelf",
                    id: key,
                    title,
                    label: text,
                    date: new Date(now).toISOString(),
                  },
                  now,
                  previous,
                );
          sources.set(key, src);
          const revision = readKnowledgeSourceRevision(db, src.id);
          if (!revision) throw Error("Missing original");
          const ref = "source:" + src.id;
          inputVersions[ref] = revision;
          return '<claim id="entry' + i + '" refs="' + ref + '">' + text + "</claim>";
        })
        .join("\n\n");
      const input: SaveKnowledgeNodeInput = {
        id,
        kind: "wiki",
        title,
        markdown,
        inputVersions,
        expectedRevision: getKnowledgeNode(db, id)?.revision ?? 0,
      };
      const contexts = knowledgeClaimContexts(input);
      input.claims = parseClaimMarkup(markdown).claims.map((claim) => ({
        id: claim.id,
        verification: {
          status: "verified",
          verifier: CONTEXTUAL_VERIFIER,
          fingerprint: knowledgeClaimFingerprint(
            claim,
            inputVersions,
            undefined,
            contexts.get(claim.id),
          ),
        },
      }));
      publishPage(db, input, now);
      const proof = readQualifiedKnowledgeSupport(db, id, { now });
      if (proof.truncated || proof.verifiedSupport.length !== facts.length)
        throw Error("Invalid proof");
      active.set("wiki:" + id, page);
    }
    // Suppress an accidental "today" advantage during this wiki-only test.
    now += 14 * day;
  }
  function advance() {
    const batch = prepareKnowledgeCues(db);
    if (
      !batch.length ||
      batch.length > 12 ||
      batch.some((r) => r.keys.length > 48) ||
      publishKnowledgeCues(db, batch) !== batch.length
    )
      throw Error("Invalid cue batch");
  }
  function pending() {
    return new Set(
      db
        .prepare<[], { id: string }>("SELECT node_id id FROM knowledge_cue_pending")
        .all()
        .map(({ id }) => active.get("wiki:" + id)![2]),
    );
  }
  function settle() {
    for (let i = 0; i < active.size && pending().size; i++) advance();
    if (pending().size) throw Error("Incomplete publication");
    const postings = Number(db.prepare("SELECT COUNT(*) FROM knowledge_cues").pluck().get());
    const peak = Number(
      db
        .prepare("SELECT MAX(n) FROM (SELECT COUNT(*) n FROM knowledge_cues GROUP BY owner_key)")
        .pluck()
        .get(),
    );
    if (!postings || peak > 48) throw Error("Invalid cue budget");
    return { postings, peak, pages: active.size };
  }
  return { db, active, clock: () => now, write, pending, advance, settle, close: () => db.close() };
}
export type Library = ReturnType<typeof library>;

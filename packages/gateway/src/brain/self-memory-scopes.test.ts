// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { createCorpusAuthorization } from "../access/corpus-authorization.js";
import { CHAT_NOUN, publishProfile } from "../access/filter-test-utils.js";
import {
  createPersonAnnotation,
  DEFAULT_SELF_MEMORY_MAX_ANNOTATIONS,
} from "./storage/person-annotations.js";
import { resolveSelfMemory } from "./self-memory.js";
import { KNOWLEDGE_DOCUMENT_TYPE, KNOWLEDGE_SOURCE_ID } from "./knowledge/source-meta.js";
import { OPEN_LOOP_DOCUMENT_TYPE, OPEN_LOOP_SOURCE_ID } from "./open-loop-source/source-meta.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";
import type Database from "better-sqlite3";

/** Every record names the chat it belongs to. */
const CHAT_PROFILE = {
  documentTypes: ["day"],
  personRoles: ["participant"],
  metadataFields: [
    {
      path: "extra.chatId",
      type: "string",
      description: "Chat id.",
      filter: {
        capability: "membership",
        minVersion: 0,
        scope: "global",
        noun: CHAT_NOUN,
        picker: "search",
      },
    },
  ],
} as unknown as DocumentEventProfile;

describe("external self memory evidence boundaries", () => {
  let db: Database.Database;
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "omnesis-scoped-memory-"));
    db = createFreshTestDatabase(join(directory, "corpus.db"));
    db.exec(`INSERT INTO devices (id,name,kind,paired_at) VALUES ('00000000-0000-4000-8000-000000000001','Synthetic collector','collector',1);
      INSERT INTO sources (id,type,account_id,device_id,created_at,updated_at)
        VALUES ('fictional:one','fictional','one','00000000-0000-4000-8000-000000000001',1,1);
      INSERT INTO people (id,canonical_name,source,is_self,first_seen,last_seen,created_at,updated_at)
        VALUES ('self','Synthetic owner','test',1,'2026-01-01','2026-01-01','2026-01-01','2026-01-01');`);
    publishProfile(db, "fictional", 1, CHAT_PROFILE);
  });
  afterEach(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  /** A record of a chat, or of no known chat when `chat` is left out. */
  function document(id: string, chat?: string) {
    const metadata = { documentType: "day", ...(chat ? { extra: { chatId: chat } } : {}) };
    db.prepare(
      `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,
      source_created_at,source_updated_at,ingested_at,updated_at) VALUES (?, 'fictional','fictional:one',?,?,'Fictional evidence.','hash',?,'2026-01-01','2026-01-01','2026-01-01','2026-01-01')`,
    ).run(id, id, id, JSON.stringify(metadata));
  }
  function fact(
    id: string,
    evidenceDocId: string,
    now: number,
    extra?: string,
    claimType = "preference",
  ) {
    createPersonAnnotation(
      db,
      {
        id,
        personId: "self",
        claimType,
        claimText: `Fictional fact ${id}`,
        evidenceDocId,
        evidenceQuote: "Fictional evidence.",
        confidence: 0.8,
        claimBasis: "quoted",
        createdByRun: "test",
        ...(extra ? { additionalEvidence: [{ docId: extra, quote: "Fictional evidence." }] } : {}),
      },
      now,
      { maxFacts: 100, maxCharacters: 20_000 },
    );
  }
  function authorization(
    action: "share" | "hide" = "share",
    sourceMode: "all" | "allowlist" = "all",
  ) {
    return createCorpusAuthorization(
      {
        principalId: "principal",
        grantId: "grant",
        grantRevision: 1,
        credentialId: "credential",
        accessTokenId: "token",
      },
      [
        {
          capability: "answer",
          sourceMode,
          sourceIds: sourceMode === "all" ? [] : ["fictional:one"],
          releaseMode: "unreviewed",
          policyFamilyId: null,
          policyRevision: null,
          privacyPolicy: null,
          watches: "off" as const,
          agentAppApprovals: { cards: true, terminal: false, show: "answer" as const },
          filterRevision: 1,
          scopePolicies: [
            {
              sourceId: "fictional:one",
              audience: { accessLevel: "level", capability: "answer" },
              rules: [
                {
                  action,
                  match: [{ capability: "membership", field: "extra.chatId", id: "selected" }],
                },
              ],
              otherwise: action === "share" ? "hide" : "share",
            },
          ],
        },
      ],
      "answer",
    )!;
  }

  it.each(["share", "hide"] as const)(
    "filters self facts under %s mode and hides unknown evidence",
    (action) => {
      document("selected", "selected");
      document("other", "other");
      document("unknown");
      fact("selected-fact", "selected", 1);
      fact("other-fact", "other", 2);
      fact("unknown-fact", "unknown", 3);
      const result = resolveSelfMemory(db, true, authorization(action));
      expect(result.annotationIds).toEqual([action === "share" ? "selected-fact" : "other-fact"]);
      expect(result.selfMemory).not.toContain("unknown-fact");
      // The owner sees one standing preference by default. All three
      // match a targeted request, subject to the same evidence filters.
      expect(resolveSelfMemory(db, true).annotationIds).toEqual(["unknown-fact"]);
      const focus = { query: "Fictional fact" };
      expect(resolveSelfMemory(db, true, undefined, focus).annotationIds).toHaveLength(3);
      expect(resolveSelfMemory(db, true, authorization(action), focus).annotationIds).toEqual(
        result.annotationIds,
      );
    },
  );

  it("requires every live evidence atom of a blended fact to be visible", () => {
    document("allowed", "selected");
    document("denied", "other");
    fact("blended", "allowed", 1, "denied");
    fact("allowed-only", "allowed", 2);
    expect(resolveSelfMemory(db, true, authorization()).annotationIds).toEqual(["allowed-only"]);
    db.prepare("DELETE FROM documents WHERE id = ?").run("denied");
    expect(resolveSelfMemory(db, true, authorization()).annotationIds).toEqual(["allowed-only"]);
  });

  it("captures every grounding document of rendered facts in the same snapshot", () => {
    document("primary", "selected");
    document("secondary", "selected");
    document("hidden", "other");
    fact("visible-multi", "primary", 1, "secondary");
    fact("hidden-single", "hidden", 2);
    const memory = resolveSelfMemory(db, true, authorization());
    expect(memory.annotationIds).toEqual(["visible-multi"]);
    expect([...memory.evidenceDocumentIds!].sort()).toEqual(["primary", "secondary"]);
  });

  it("applies evidence authorization before the self memory cap", () => {
    document("allowed", "selected");
    document("denied", "other");
    fact("older-allowed", "allowed", 1);
    for (let i = 0; i < DEFAULT_SELF_MEMORY_MAX_ANNOTATIONS + 1; i++)
      fact(`recent-hidden-${i}`, "denied", i + 2);
    expect(resolveSelfMemory(db, true, authorization()).annotationIds).toEqual(["older-allowed"]);
  });

  it("can rank the oldest of 100 active facts on a merged identity without adding it to unrelated prompts", () => {
    document("primary", "selected");
    document("secondary", "selected");
    document("recent", "selected");
    fact("heliostats", "primary", 1, "secondary", "assignment");
    db.exec(`INSERT INTO people (id,canonical_name,source,is_self,merged_into,first_seen,last_seen,created_at,updated_at)
      VALUES ('alias','Synthetic alias','test',0,'self','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
      UPDATE person_annotations SET person_id='alias' WHERE id='heliostats';`);
    for (let i = 1; i < 100; i++) fact(`recent-${i}`, "recent", i + 1);
    const budget = { maxFacts: 1, maxCharacters: 500 };
    const query = "Which heliostats?";
    const read = (documentId: string) =>
      resolveSelfMemory(db, true, authorization(), { documentIds: [documentId], budget });
    expect(resolveSelfMemory(db, true, undefined, { query: "Orchard" }).annotationIds).toEqual([
      "recent-99",
    ]);
    expect(resolveSelfMemory(db, true, undefined, { query, budget }).annotationIds).toEqual([
      "heliostats",
    ]);
    expect(read("primary").annotationIds).toEqual(["heliostats"]);
    const linked = read("secondary");
    expect(linked.annotationIds).toEqual(["heliostats"]);
    expect(linked.selfMemory).toContain("reground: doc primary");
    expect([...linked.evidenceDocumentIds!].sort()).toEqual(["primary", "secondary"]);
    expect(
      resolveSelfMemory(db, true, undefined, { query, budget: { ...budget, maxCharacters: 12 } })
        .annotationIds,
    ).toEqual([]);
    expect(resolveSelfMemory(db, false, undefined, { query }).annotationIds).toEqual([]);
    db.exec(
      "UPDATE person_annotation_evidence SET broken_at=200 WHERE evidence_doc_id='secondary'",
    );
    expect(read("secondary").annotationIds).toEqual(["recent-99"]);
    db.exec("UPDATE person_annotations SET invalidated_at=201 WHERE id='heliostats'");
    expect(resolveSelfMemory(db, true, undefined, { query }).selfMemory).not.toContain(
      "heliostats",
    );
  });

  it("never recovers a topical old fact through a hidden or excluded secondary link", () => {
    document("primary", "selected");
    document("denied", "other");
    document("recent", "selected");
    fact("zeppelins", "primary", 1, "denied");
    for (let i = 0; i < DEFAULT_SELF_MEMORY_MAX_ANNOTATIONS; i++)
      fact(`current-${i}`, "recent", i + 2);
    const focus = {
      query: "zeppelins",
      documentIds: ["denied"],
      budget: { maxFacts: 1, maxCharacters: 500 },
    };
    expect(resolveSelfMemory(db, true, undefined, focus).annotationIds).toEqual(["zeppelins"]);
    const scoped = resolveSelfMemory(db, true, authorization(), focus);
    const newest = `current-${DEFAULT_SELF_MEMORY_MAX_ANNOTATIONS - 1}`;
    expect(scoped.annotationIds).toEqual([newest]);
    expect(scoped.evidenceDocumentIds).toEqual(["recent"]);
    db.exec("UPDATE documents SET source_id='fictional:two' WHERE id='denied'");
    expect(
      resolveSelfMemory(db, true, undefined, { ...focus, excludedSources: ["fictional:two"] })
        .annotationIds,
    ).toEqual([newest]);
  });

  it.each(["primary", "secondary"])(
    "withholds facts immediately when %s evidence is removed, before physical cleanup",
    (target) => {
      document("primary", "selected");
      document("secondary", "selected");
      document("surviving", "selected");
      db.exec(`INSERT INTO sources (id,type,account_id,device_id,created_at,updated_at)
        VALUES ('fictional:two','fictional','two','00000000-0000-4000-8000-000000000001',1,1)`);
      db.prepare("UPDATE documents SET source_id='fictional:two' WHERE id=?").run(target);
      fact("surviving", "surviving", 1);
      fact("shuttle", "primary", 2, "secondary");
      const focused = { query: "shuttle", budget: { maxFacts: 1, maxCharacters: 500 } };
      const read = () => resolveSelfMemory(db, true, undefined, focused).annotationIds;
      expect(read()).toEqual(["shuttle"]);
      db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('fictional:two',1)");
      expect(read()).toEqual(["surviving"]);
      const scoped = resolveSelfMemory(db, true, authorization(), focused);
      expect(scoped.annotationIds).toEqual(["surviving"]);
      expect(scoped.evidenceDocumentIds).toEqual(["surviving"]);
      db.exec("DELETE FROM removed_sources WHERE id='fictional:two'");
      expect(read()).toEqual(["shuttle"]);
      db.prepare(
        `INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at)
           VALUES(?,'hash',1,3) ON CONFLICT(document_id) DO UPDATE SET deleted=1`,
      ).run(target);
      expect(read()).toEqual(["surviving"]);
    },
  );

  it.each([
    [KNOWLEDGE_SOURCE_ID, KNOWLEDGE_DOCUMENT_TYPE],
    [OPEN_LOOP_SOURCE_ID, OPEN_LOOP_DOCUMENT_TYPE],
  ])("never injects facts grounded in a legacy %s projection", (sourceId, type) => {
    document("primary", "selected");
    document("secondary", "selected");
    fact("origami", "primary", 1, "secondary");
    const read = () => resolveSelfMemory(db, true, undefined, { query: "origami" });
    expect(read().annotationIds).toEqual(["origami"]);
    db.prepare("UPDATE documents SET source_id=? WHERE id='secondary'").run(sourceId);
    expect(read().annotationIds).toEqual([]);
    db.prepare(
      "UPDATE documents SET source_id='fictional:one',metadata=? WHERE id='secondary'",
    ).run(JSON.stringify({ documentType: type }));
    expect(read().annotationIds).toEqual([]);
  });

  it("keeps evidence from a source with no configuration out of every filtered grant", () => {
    document("allowed", "selected");
    fact("visible", "allowed", 1);
    db.prepare("UPDATE documents SET source_id = ? WHERE id = ?").run("unconfigured", "allowed");
    expect(resolveSelfMemory(db, true, authorization("share", "allowlist")).annotationIds).toEqual(
      [],
    );
    expect(resolveSelfMemory(db, true, authorization()).annotationIds).toEqual([]);
    // Another configured source stays whole under a filter on its sibling.
    db.exec(`INSERT INTO sources (id,type,account_id,device_id,created_at,updated_at)
      VALUES ('fictional:two','fictional','two','00000000-0000-4000-8000-000000000001',1,1)`);
    db.prepare("UPDATE documents SET source_id = ? WHERE id = ?").run("fictional:two", "allowed");
    expect(resolveSelfMemory(db, true, authorization()).annotationIds).toEqual(["visible"]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { upsertDocuments } from "../db.js";
import { getActivePriority, runWithPriority } from "../priority.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { beginLinkDeclarationUpdate, finishLinkDeclarationUpdate } from "../data/list-revisions.js";
import { getRecanonicalizeFingerprint } from "../data/repositories/CanonicalizationStateRepository.js";
import { computeLinkResolutions, upsertLinkResolutions } from "./LinkGraphService.js";
import { computeUrlOwnershipRepairs } from "./UrlOwnershipReconciliation.js";
import {
  SourceUrlRecanonicalizationService,
  applySourceUrlRecanonicalizationPage,
  fingerprintCanonicalizerSpecs,
  finishSourceUrlRecanonicalization,
  planSourceUrlRecanonicalization,
} from "./SourceUrlRecanonicalization.js";
import type { createDatabase } from "../db.js";
import type { UrlCanonicalizerSpec } from "@omnesis/core";

describe("source URL recanonicalization", () => {
  let path: string;
  let db: ReturnType<typeof createDatabase>;

  beforeEach(() => {
    path = fixtureJoin(fixtureTmpdir(), `omnesis-source-url-recanonicalization-${randomUUID()}.db`);
    db = createFreshTestDatabase(path);
  });

  afterEach(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      if (existsSync(path + suffix)) unlinkSync(path + suffix);
    }
  });

  const specs = (rules: UrlCanonicalizerSpec["rules"]): UrlCanonicalizerSpec[] => [
    { hosts: ["example.com"], rules },
  ];

  const doc = (index: number): DocumentInput => ({
    providerId: ProviderId("synthetic-provider"),
    sourceId: SourceId("synthetic-source"),
    externalId: `document-${index}`,
    title: `Synthetic document ${index}`,
    content: "Invented content.",
    contentHash: `hash-${index}`,
    metadata: { sourceUrl: `https://example.com/legacy/${index}` },
    sourceCreatedAt: "2026-01-01T00:00:00Z",
    sourceUpdatedAt: "2026-01-01T00:00:00Z",
  });

  test("fingerprints ignore spec/host set order but preserve first-match rule order", () => {
    const first = {
      match: "^https://example[.]com/(.*)$",
      replacement: "https://example.com/first/$1",
    };
    const second = {
      match: "^https://example[.]com/(.*)$",
      replacement: "https://example.com/second/$1",
    };
    const a = [
      { hosts: ["example.org", "example.com"], rules: [first, second] },
      { hosts: ["other.example"], rules: [] },
    ];
    const sameSetOrderChanged = [
      { hosts: ["other.example"], rules: [] },
      { hosts: ["example.com", "example.org"], rules: [first, second] },
    ];
    const rulesReordered = [
      { hosts: ["example.com", "example.org"], rules: [second, first] },
      { hosts: ["other.example"], rules: [] },
    ];

    expect(fingerprintCanonicalizerSpecs(a)).toBe(
      fingerprintCanonicalizerSpecs(sameSetOrderChanged),
    );
    expect(fingerprintCanonicalizerSpecs(a)).not.toBe(
      fingerprintCanonicalizerSpecs(rulesReordered),
    );
  });

  test("reordering first-match rules forces a rescan and changes the canonical URL", async () => {
    upsertDocuments(db, [doc(7)]);
    const first = {
      match: "^https://example[.]com/(.*)$",
      replacement: "https://example.com/first/$1",
    };
    const second = {
      match: "^https://example[.]com/(.*)$",
      replacement: "https://example.com/second/$1",
    };
    const service = new SourceUrlRecanonicalizationService({
      plan: async (input, cursor) => planSourceUrlRecanonicalization(db, input, cursor),
      apply: async (cursor, mutations) =>
        applySourceUrlRecanonicalizationPage(db, cursor, mutations),
      finish: async (cursor) => finishSourceUrlRecanonicalization(db, cursor),
    });

    await expect(service.recompute(specs([first, second]))).resolves.toEqual({
      scanned: 1,
      touched: 1,
    });
    expect(
      db.prepare("SELECT source_url FROM documents WHERE external_id = 'document-7'").pluck().get(),
    ).toBe("https://example.com/first/legacy/7");

    await expect(service.recompute(specs([second, first]))).resolves.toEqual({
      scanned: 1,
      touched: 1,
    });
    expect(
      db.prepare("SELECT source_url FROM documents WHERE external_id = 'document-7'").pluck().get(),
    ).toBe("https://example.com/second/legacy/7");
  });

  describe("url edges resolved to a recanonicalized document", () => {
    const DETAILS_URL = "https://example.com/notes/42/details";
    const CANONICAL_URL = "https://example.com/notes/42";
    const stripDetails = specs([
      { match: "^(https://example[.]com/notes/[0-9]+)/details$", replacement: "$1" },
    ]);

    const docId = (externalId: string): string =>
      db
        .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
        .get(externalId)!.id;

    const capture = (): DocumentInput => ({
      providerId: ProviderId("web"),
      sourceId: SourceId("web"),
      externalId: "capture-42",
      title: "Saved page",
      content: "Invented capture content.",
      contentHash: "hash-capture-42",
      metadata: { sourceUrl: DETAILS_URL },
      sourceCreatedAt: "2026-01-01T00:00:00Z",
      sourceUpdatedAt: "2026-01-01T00:00:00Z",
    });

    const citingDoc = (): DocumentInput => ({
      providerId: ProviderId("synthetic-provider"),
      sourceId: SourceId("synthetic-source"),
      externalId: "message-42",
      title: "Weekly digest",
      content: `Have a look at ${DETAILS_URL}`,
      contentHash: "hash-message-42",
      metadata: {},
      sourceCreatedAt: "2026-01-01T00:00:00Z",
      sourceUpdatedAt: "2026-01-01T00:00:00Z",
    });

    /** The url edge link extraction wrote before the canonicalizer existed. */
    function linkTo(target: string, normalizedTarget: string): void {
      db.prepare(
        `INSERT INTO document_links
           (source_doc_id, link_type, raw_target, normalized_target, target_doc_id, resolved_at, created_at)
         VALUES (?, 'url', ?, ?, ?, ?, ?)`,
      ).run(
        docId("message-42"),
        DETAILS_URL,
        normalizedTarget,
        target,
        "2026-01-01T00:00:00Z",
        "2026-01-01T00:00:00Z",
      );
    }

    async function recanonicalize(): Promise<void> {
      const service = new SourceUrlRecanonicalizationService({
        plan: async (input, cursor) => planSourceUrlRecanonicalization(db, input, cursor),
        apply: async (cursor, mutations) =>
          applySourceUrlRecanonicalizationPage(db, cursor, mutations),
        finish: async (cursor) => finishSourceUrlRecanonicalization(db, cursor),
      });
      await service.recompute(stripDetails);
    }

    const storedTargets = (): Array<{ normalized_target: string; target_doc_id: string | null }> =>
      db
        .prepare<[], { normalized_target: string; target_doc_id: string | null }>(
          "SELECT normalized_target, target_doc_id FROM document_links ORDER BY id",
        )
        .all();

    test("moves the edge's canonical form with the document's, so ownership repair can still reach it", async () => {
      upsertDocuments(db, [capture(), citingDoc()]);
      expect(
        db
          .prepare("SELECT source_url FROM documents WHERE external_id = 'capture-42'")
          .pluck()
          .get(),
      ).toBe(DETAILS_URL);
      linkTo(docId("capture-42"), DETAILS_URL);

      await recanonicalize();

      expect(
        db
          .prepare("SELECT source_url FROM documents WHERE external_id = 'capture-42'")
          .pluck()
          .get(),
      ).toBe(CANONICAL_URL);
      expect(storedTargets()).toEqual([
        { normalized_target: CANONICAL_URL, target_doc_id: docId("capture-42") },
      ]);

      // The owning source is added afterwards and claims the canonical URL. The
      // ownership repair only retargets an edge whose stored target text still
      // matches its target's `source_url`, so a stale edge would be skipped for
      // the life of the install.
      upsertDocuments(db, [
        {
          providerId: ProviderId("notes-provider"),
          sourceId: SourceId("notes-source"),
          externalId: "note-42",
          title: "Note 42",
          content: "Invented note content.",
          contentHash: "hash-note-42",
          metadata: { sourceUrl: CANONICAL_URL },
          sourceCreatedAt: "2026-01-02T00:00:00Z",
          sourceUpdatedAt: "2026-01-02T00:00:00Z",
        },
      ]);

      const plan = computeUrlOwnershipRepairs(db, 50, ["web"], [], true);
      expect(plan.retargets).toEqual([
        {
          linkId: 1,
          previousTargetDocId: docId("capture-42"),
          targetDocId: docId("note-42"),
          normalizedTarget: CANONICAL_URL,
          connectRepresentations: true,
        },
      ]);
    });

    test("drops the retired edge when the same document already holds the canonical one", async () => {
      upsertDocuments(db, [capture(), citingDoc()]);
      linkTo(docId("capture-42"), DETAILS_URL);
      // An additive-retention source never deletes on re-extraction, so the same
      // document can end up holding both flavours of one URL.
      linkTo(docId("capture-42"), CANONICAL_URL);

      await recanonicalize();

      expect(storedTargets()).toEqual([
        { normalized_target: CANONICAL_URL, target_doc_id: docId("capture-42") },
      ]);
    });

    test("leaves an edge resolved by url-pattern rather than by source_url alone", async () => {
      upsertDocuments(db, [capture(), citingDoc()]);
      // Resolved through strategy 2 (url-pattern → external_id): the target is
      // the capture, but the stored text was never its `source_url`.
      linkTo(docId("capture-42"), "https://example.com/notes/42/raw");

      await recanonicalize();

      expect(storedTargets()).toEqual([
        {
          normalized_target: "https://example.com/notes/42/raw",
          target_doc_id: docId("capture-42"),
        },
      ]);
    });
  });

  describe("unresolved url edges", () => {
    const CANONICAL = "https://example.com/notes/7";
    const declaration = specs([
      {
        match: "^https://example[.]com/(?:open|share)/([0-9]+).*$",
        replacement: "https://example.com/notes/$1",
      },
    ]);
    const input = (externalId: string, sourceUrl?: string): DocumentInput => ({
      ...doc(0),
      externalId,
      contentHash: `hash-${externalId}`,
      metadata: sourceUrl ? { sourceUrl } : {},
    });
    const idOf = (externalId: string): string =>
      db
        .prepare<[string], string>("SELECT id FROM documents WHERE external_id = ?")
        .pluck()
        .get(externalId)!;
    const store = (from: string, target: string): void => {
      db.prepare(
        `INSERT INTO document_links
           (source_doc_id, link_type, raw_target, normalized_target, created_at)
         VALUES (?, 'url', ?, ?, '2026-01-01T00:00:00Z')`,
      ).run(idOf(from), target, target);
    };
    const stored = () =>
      db
        .prepare<
          [],
          { source_doc_id: string; normalized_target: string; target_doc_id: string | null }
        >("SELECT source_doc_id, normalized_target, target_doc_id FROM document_links ORDER BY id")
        .all();
    const recompute = () =>
      new SourceUrlRecanonicalizationService({
        plan: async (specsIn, cursor) => planSourceUrlRecanonicalization(db, specsIn, cursor),
        apply: async (cursor, mutations) =>
          applySourceUrlRecanonicalizationPage(db, cursor, mutations),
        finish: async (cursor) => finishSourceUrlRecanonicalization(db, cursor),
      }).recompute(declaration);

    test("take the new canonical form, so the reconciler finds a target indexed long ago", async () => {
      // The target already carries the canonical URL: no document changes.
      upsertDocuments(db, [input("note-7", CANONICAL), input("message")]);
      store("message", "https://example.com/open/7?from=mail");
      store("message", "https://example.com/elsewhere");

      await recompute();

      expect(stored().map((edge) => edge.normalized_target)).toEqual([
        CANONICAL,
        "https://example.com/elsewhere",
      ]);
      upsertLinkResolutions(db, computeLinkResolutions(db, 50));
      expect(stored()[0]!.target_doc_id).toBe(idOf("note-7"));
    });

    test("collapse several URLs of one resource in one document to a single edge", async () => {
      upsertDocuments(db, [input("message"), input("other-message")]);
      store("message", "https://example.com/open/7?answer=yes");
      store("message", "https://example.com/open/7?answer=no");
      store("message", "https://example.com/share/7");
      store("other-message", "https://example.com/share/7");

      await recompute();

      expect(stored()).toEqual([
        { source_doc_id: idOf("message"), normalized_target: CANONICAL, target_doc_id: null },
        { source_doc_id: idOf("other-message"), normalized_target: CANONICAL, target_doc_id: null },
      ]);
    });

    test("are walked in bounded pages after the documents", async () => {
      upsertDocuments(
        db,
        Array.from({ length: 60 }, (_, index) => input(`message-${index}`)),
      );
      for (let index = 0; index < 60; index++) {
        store(`message-${index}`, `https://example.com/open/${index}`);
      }
      const pages: number[] = [];
      let cursor;
      for (let done = false; !done;) {
        const plan = planSourceUrlRecanonicalization(db, declaration, cursor);
        applySourceUrlRecanonicalizationPage(db, plan.cursor, plan.mutations);
        pages.push(plan.mutations.length);
        ({ cursor, done } = plan);
      }
      expect(pages).toEqual([0, 0, 50, 10]);
    });

    test("an edge that resolved or changed after planning is left alone", () => {
      upsertDocuments(db, [input("note-7", CANONICAL), input("message")]);
      store("message", "https://example.com/open/7");
      const documents = planSourceUrlRecanonicalization(db, declaration);
      const links = planSourceUrlRecanonicalization(db, declaration, documents.cursor);
      expect(links.mutations).toHaveLength(1);
      db.prepare("UPDATE document_links SET target_doc_id = ?").run(idOf("note-7"));
      expect(applySourceUrlRecanonicalizationPage(db, links.cursor, links.mutations)).toEqual({
        touched: 0,
        abandoned: false,
      });
      expect(stored()[0]!.normalized_target).toBe("https://example.com/open/7");
    });
  });

  test("writer apply is capped, OCC guarded, and abandons a changed declaration", () => {
    upsertDocuments(db, [doc(1)]);
    const declaration = specs([
      {
        match: "^https://example[.]com/legacy/([0-9]+)$",
        replacement: "https://example.com/items/$1",
      },
    ]);
    const plan = planSourceUrlRecanonicalization(db, declaration);
    expect(plan.mutations).toHaveLength(1);

    db.prepare("UPDATE documents SET updated_at = ? WHERE external_id = ?").run(
      "2030-01-01T00:00:00.000Z",
      "document-1",
    );
    expect(applySourceUrlRecanonicalizationPage(db, plan.cursor, plan.mutations)).toEqual({
      touched: 0,
      abandoned: false,
    });

    beginLinkDeclarationUpdate(db);
    expect(applySourceUrlRecanonicalizationPage(db, plan.cursor, plan.mutations)).toEqual({
      touched: 0,
      abandoned: true,
    });
    expect(finishSourceUrlRecanonicalization(db, plan.cursor)).toBe(false);
    finishLinkDeclarationUpdate(db);
  });

  test("a failed later page never stamps a half-complete fingerprint", async () => {
    upsertDocuments(
      db,
      Array.from({ length: 51 }, (_, index) => doc(index)),
    );
    const declaration = specs([
      {
        match: "^https://example[.]com/legacy/([0-9]+)$",
        replacement: "https://example.com/items/$1",
      },
    ]);
    let applyCalls = 0;
    const service = new SourceUrlRecanonicalizationService({
      plan: async (input, cursor) => planSourceUrlRecanonicalization(db, input, cursor),
      apply: async (cursor, mutations) => {
        applyCalls += 1;
        if (applyCalls === 2) throw new Error("injected second-page failure");
        return applySourceUrlRecanonicalizationPage(db, cursor, mutations);
      },
      finish: async (cursor) => finishSourceUrlRecanonicalization(db, cursor),
    });

    await expect(service.recompute(declaration)).rejects.toThrow("injected second-page failure");
    expect(getRecanonicalizeFingerprint(db)).toBeNull();
  });

  test("reuses compiled canonicalizers while advancing through bounded pages", () => {
    upsertDocuments(
      db,
      Array.from({ length: 101 }, (_, index) => doc(index)),
    );
    const declaration = specs([
      ...Array.from({ length: 7 }, (_, index) => ({
        match: `[?&]route${index}=[^#&]*`,
        replacement: "",
      })),
      { match: "/legacy/([0-9]+)$", replacement: "/items/$1" },
    ]);

    const first = planSourceUrlRecanonicalization(db, declaration);
    const second = planSourceUrlRecanonicalization(db, declaration, first.cursor);
    const third = planSourceUrlRecanonicalization(db, declaration, second.cursor);

    expect(first.cursor.scanned).toBe(50);
    expect(second.cursor.scanned).toBe(100);
    expect(third.cursor.scanned).toBe(101);
    expect(third.done).toBe(true);
  });

  test("retries declaration changes at final commit using the newest declarations", async () => {
    const seen: string[] = [];
    let finishes = 0;
    let current = specs([{ match: "^unused$", replacement: "first" }]);
    const service = new SourceUrlRecanonicalizationService(
      {
        plan: async (input) => {
          seen.push(input[0]!.rules[0]!.replacement);
          return {
            cursor: {
              fingerprint: "generation",
              expectedDeclarationRevision: 2,
              cycleMaxRowid: 0,
              afterRowid: 0,
              cycleMaxLinkId: 0,
              afterLinkId: 0,
              scanned: 0,
            },
            mutations: [],
            done: true,
            alreadyCurrent: false,
            abandoned: false,
          };
        },
        apply: async () => ({ touched: 0, abandoned: false }),
        finish: async () => {
          current = specs([{ match: "^unused$", replacement: "latest" }]);
          return ++finishes > 1;
        },
      },
      () => current,
    );
    await expect(service.recompute(current)).resolves.toEqual({ scanned: 0, touched: 0 });
    expect(seen).toEqual(["first", "latest"]);
  });

  test("runs repairs at background priority even when an interactive caller requests them", async () => {
    const priorities: Array<string | null> = [];
    const service = new SourceUrlRecanonicalizationService({
      plan: async () => {
        priorities.push(getActivePriority());
        await Promise.resolve();
        return {
          cursor: {
            fingerprint: "generation",
            expectedDeclarationRevision: 0,
            cycleMaxRowid: 0,
            afterRowid: 0,
            cycleMaxLinkId: 0,
            afterLinkId: 0,
            scanned: 0,
          },
          mutations: [],
          done: true,
          alreadyCurrent: false,
          abandoned: false,
        };
      },
      apply: async () => ({ touched: 0, abandoned: false }),
      finish: async () => {
        priorities.push(getActivePriority());
        return true;
      },
    });
    await runWithPriority("user", () => service.recompute([]));
    expect(priorities).toEqual(["background", "background"]);
  });

  test("acknowledges pending work before the first page completes and joins it on shutdown", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finished = false;
    const service = new SourceUrlRecanonicalizationService({
      plan: async () => {
        await held;
        return {
          cursor: {
            fingerprint: "generation",
            expectedDeclarationRevision: 0,
            cycleMaxRowid: 0,
            afterRowid: 0,
            cycleMaxLinkId: 0,
            afterLinkId: 0,
            scanned: 0,
          },
          mutations: [],
          done: true,
          alreadyCurrent: false,
          abandoned: false,
        };
      },
      apply: async () => ({ touched: 0, abandoned: false }),
      finish: async () => {
        finished = true;
        return true;
      },
    });
    expect(service.request(specs([]))).toEqual({ status: "pending" });
    let closed = false;
    const closing = service.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    expect(service.request(specs([]))).toEqual({ status: "unavailable", retryable: true });
    release();
    await closing;
    expect(finished).toBe(false);
  });

  test("coalesces concurrent collectors into one rerun with the latest declarations", async () => {
    const started: string[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const firstMayFinish = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const service = new SourceUrlRecanonicalizationService({
      plan: async (input) => {
        const label = input[0]!.rules[0]!.replacement;
        started.push(label);
        if (label === "first") {
          markFirstStarted();
          await firstMayFinish;
        }
        return {
          cursor: {
            fingerprint: label,
            expectedDeclarationRevision: 0,
            cycleMaxRowid: 0,
            afterRowid: 0,
            cycleMaxLinkId: 0,
            afterLinkId: 0,
            scanned: 0,
          },
          mutations: [],
          done: true,
          alreadyCurrent: true,
          abandoned: false,
        };
      },
      apply: async () => ({ touched: 0, abandoned: false }),
      finish: async () => true,
    });
    const generation = (label: string): UrlCanonicalizerSpec[] =>
      specs([{ match: "^unused$", replacement: label }]);

    const first = service.recompute(generation("first"));
    await firstStarted;
    const second = service.recompute(generation("second"));
    const third = service.recompute(generation("third"));
    await Promise.resolve();
    expect(started).toEqual(["first"]);
    releaseFirst();
    await expect(Promise.all([first, second, third])).resolves.toEqual([
      { scanned: 0, touched: 0 },
      { scanned: 0, touched: 0 },
      { scanned: 0, touched: 0 },
    ]);
    expect(started).toEqual(["first", "third"]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, normalizeUrl, type UrlCanonicalizerSpec } from "@omnesis/core";
import { runWithPriority } from "../priority.js";
import {
  collectorRosterRevisionMatches,
  collectorRosterSnapshot,
} from "../collector-declaration-roster.js";
import { markLinkStatsDirty } from "../data/DirtyMarks.js";
import { documentsMetadataCodec } from "../data/json-columns.js";
import {
  getRecanonicalizeFingerprint,
  setRecanonicalizeFingerprint,
} from "../data/repositories/CanonicalizationStateRepository.js";
import {
  fingerprintUrlCanonicalizerSpecs,
  getCachedSafeUrlCanonicalizerRegistry,
} from "../known-url-pattern-safety.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

export const SOURCE_URL_RECANONICALIZE_PAGE_SIZE = 50;

export interface SourceUrlRecanonicalizationCursor {
  fingerprint: string;
  expectedDeclarationRevision: number;
  cycleMaxRowid: number;
  afterRowid: number;
  /** Highest unresolved url edge when the cycle began; the edges follow the documents. */
  cycleMaxLinkId: number;
  afterLinkId: number;
  scanned: number;
}

export interface DocumentUrlMutation {
  id: string;
  expectedUpdatedAt: string;
  expectedSourceUrl: string | null;
  normalizedSourceUrl: string | null;
}

export interface UnresolvedLinkUrlMutation {
  linkId: number;
  expectedTarget: string;
  normalizedTarget: string;
}

export type SourceUrlRecanonicalizationMutation = DocumentUrlMutation | UnresolvedLinkUrlMutation;

export interface SourceUrlRecanonicalizationPlan {
  cursor: SourceUrlRecanonicalizationCursor;
  mutations: SourceUrlRecanonicalizationMutation[];
  done: boolean;
  alreadyCurrent: boolean;
  abandoned: boolean;
}

export interface SourceUrlRecanonicalizationApplyResult {
  touched: number;
  abandoned: boolean;
}

/** Specs and hosts are sets, but rule order is semantic: the first match wins. */
export function fingerprintCanonicalizerSpecs(specs: readonly UrlCanonicalizerSpec[]): string {
  return fingerprintUrlCanonicalizerSpecs(specs);
}

/** Plan one finite page on a read handle. Parsing and regex work never touch the writer. */
export function planSourceUrlRecanonicalization(
  db: Db,
  specs: readonly UrlCanonicalizerSpec[],
  prior?: SourceUrlRecanonicalizationCursor,
): SourceUrlRecanonicalizationPlan {
  const fingerprint = prior?.fingerprint ?? fingerprintCanonicalizerSpecs(specs);
  const expectedDeclarationRevision =
    prior?.expectedDeclarationRevision ?? collectorRosterSnapshot(db).revision;
  const cycleMaxRowid =
    prior?.cycleMaxRowid ??
    db
      .prepare<[], { maxRowid: number }>(
        "SELECT COALESCE(MAX(rowid), 0) AS maxRowid FROM documents",
      )
      .get()!.maxRowid;
  const cursor: SourceUrlRecanonicalizationCursor = {
    fingerprint,
    expectedDeclarationRevision,
    cycleMaxRowid,
    afterRowid: prior?.afterRowid ?? 0,
    cycleMaxLinkId:
      prior?.cycleMaxLinkId ??
      db
        .prepare<[], { id: number }>(
          `SELECT id FROM document_links
            WHERE link_type = 'url' AND target_doc_id IS NULL
            ORDER BY id DESC LIMIT 1`,
        )
        .get()?.id ??
      0,
    afterLinkId: prior?.afterLinkId ?? 0,
    scanned: prior?.scanned ?? 0,
  };

  if (
    specs.length === 0 ||
    getRecanonicalizeFingerprint(db) === fingerprint ||
    !collectorRosterRevisionMatches(db, expectedDeclarationRevision)
  ) {
    return {
      cursor,
      mutations: [],
      done: true,
      alreadyCurrent: getRecanonicalizeFingerprint(db) === fingerprint,
      abandoned: !collectorRosterRevisionMatches(db, expectedDeclarationRevision),
    };
  }

  const registry = getCachedSafeUrlCanonicalizerRegistry(specs, fingerprint);
  const page =
    cursor.afterRowid < cursor.cycleMaxRowid
      ? planDocumentPage(db, cursor, registry)
      : planUnresolvedLinkPage(db, cursor, registry);
  return {
    ...page,
    done:
      page.cursor.afterRowid >= cursor.cycleMaxRowid &&
      page.cursor.afterLinkId >= cursor.cycleMaxLinkId,
    alreadyCurrent: false,
    abandoned: false,
  };
}

type PlannedPage = Pick<SourceUrlRecanonicalizationPlan, "cursor" | "mutations">;
type CanonicalizerRegistry = ReadonlyMap<string, UrlCanonicalizerSpec>;

function planDocumentPage(
  db: Db,
  cursor: SourceUrlRecanonicalizationCursor,
  registry: CanonicalizerRegistry,
): PlannedPage {
  const rows = db
    .prepare<
      [number, number, number],
      { rowid: number; id: string; metadata: string; source_url: string | null; updated_at: string }
    >(
      `SELECT rowid, id, metadata, source_url, updated_at
         FROM documents
        WHERE rowid > ? AND rowid <= ?
        ORDER BY rowid
        LIMIT ?`,
    )
    .all(cursor.afterRowid, cursor.cycleMaxRowid, SOURCE_URL_RECANONICALIZE_PAGE_SIZE);
  const mutations: DocumentUrlMutation[] = [];
  for (const row of rows) {
    try {
      const metadata = documentsMetadataCodec.parseWithFallback(row.metadata, { rowId: row.id });
      const rawUrl = typeof metadata["sourceUrl"] === "string" ? metadata["sourceUrl"] : null;
      const normalizedSourceUrl = rawUrl ? normalizeUrl(rawUrl, registry) : null;
      if (normalizedSourceUrl !== row.source_url) {
        mutations.push({
          id: row.id,
          expectedUpdatedAt: row.updated_at,
          expectedSourceUrl: row.source_url,
          normalizedSourceUrl,
        });
      }
    } catch {
      // A malformed legacy row does not abort the bounded read page.
    }
  }
  const afterRowid = rows.at(-1)?.rowid ?? cursor.cycleMaxRowid;
  return {
    cursor: { ...cursor, afterRowid, scanned: cursor.scanned + rows.length },
    mutations,
  };
}

/**
 * An unresolved url edge waits for a document whose `source_url` equals its
 * stored target, so an edge left in a form the current declarations no longer
 * produce would wait forever. Resolved edges move with their document.
 */
function planUnresolvedLinkPage(
  db: Db,
  cursor: SourceUrlRecanonicalizationCursor,
  registry: CanonicalizerRegistry,
): PlannedPage {
  const rows = db
    .prepare<
      [number, number, number],
      { id: number; raw_target: string; normalized_target: string }
    >(
      `SELECT id, raw_target, normalized_target
         FROM document_links
        WHERE link_type = 'url' AND target_doc_id IS NULL AND id > ? AND id <= ?
        ORDER BY id
        LIMIT ?`,
    )
    .all(cursor.afterLinkId, cursor.cycleMaxLinkId, SOURCE_URL_RECANONICALIZE_PAGE_SIZE);
  const mutations: UnresolvedLinkUrlMutation[] = [];
  for (const row of rows) {
    const normalizedTarget = normalizeUrl(row.raw_target, registry);
    if (normalizedTarget !== row.normalized_target) {
      mutations.push({ linkId: row.id, expectedTarget: row.normalized_target, normalizedTarget });
    }
  }
  const afterLinkId = rows.at(-1)?.id ?? cursor.cycleMaxLinkId;
  return {
    cursor: { ...cursor, afterLinkId, scanned: cursor.scanned + rows.length },
    mutations,
  };
}

/** Apply at most one reader-planned page with cheap OCC checks only. */
export function applySourceUrlRecanonicalizationPage(
  db: Db,
  cursor: SourceUrlRecanonicalizationCursor,
  mutations: readonly SourceUrlRecanonicalizationMutation[],
): SourceUrlRecanonicalizationApplyResult {
  if (mutations.length > SOURCE_URL_RECANONICALIZE_PAGE_SIZE) {
    throw new Error(
      `source URL recanonicalization page exceeds ${SOURCE_URL_RECANONICALIZE_PAGE_SIZE}`,
    );
  }
  return db.transaction(() => {
    if (!collectorRosterRevisionMatches(db, cursor.expectedDeclarationRevision)) {
      return { touched: 0, abandoned: true };
    }
    const update = db.prepare<[string | null, string, string, string, string | null]>(
      `UPDATE documents
          SET source_url = ?, updated_at = ?
        WHERE id = ? AND updated_at = ? AND source_url IS ?`,
    );
    // A url edge's `normalized_target` is the same derived quantity as
    // `documents.source_url` — both are `normalizeUrl(rawUrl, registry)`. Moving
    // only the document side would leave every edge already resolved to this
    // document carrying the retired canonical form, and the URL-ownership repair
    // skips a link whose stored target text no longer equals its target's
    // `source_url`. That edge could then never be handed over to the owning
    // source's document once that source is added, so the two canonical forms
    // move together, under the document's own OCC check.
    //
    // Both statements are point lookups on `(target_doc_id, link_type)` and run
    // at most once per changed document, so a page stays bounded writer work.
    const dropSupersededEdge = db.prepare<[string, string, string]>(
      `DELETE FROM document_links
        WHERE target_doc_id = ? AND link_type = 'url' AND normalized_target = ?
          AND EXISTS (
            SELECT 1 FROM document_links canonical
             WHERE canonical.source_doc_id = document_links.source_doc_id
               AND canonical.link_type = 'url'
               AND canonical.normalized_target = ?
          )`,
    );
    const recanonicalizeEdge = db.prepare<[string, string, string]>(
      `UPDATE document_links SET normalized_target = ?
        WHERE target_doc_id = ? AND link_type = 'url' AND normalized_target = ?`,
    );
    const dropSupersededUnresolvedEdge = db.prepare<[number, string, string]>(
      `DELETE FROM document_links
        WHERE id = ? AND normalized_target = ? AND target_doc_id IS NULL
          AND EXISTS (
            SELECT 1 FROM document_links canonical
             WHERE canonical.source_doc_id = document_links.source_doc_id
               AND canonical.link_type = 'url'
               AND canonical.normalized_target = ?
          )`,
    );
    const recanonicalizeUnresolvedEdge = db.prepare<[string, number, string]>(
      `UPDATE document_links SET normalized_target = ?
        WHERE id = ? AND normalized_target = ? AND target_doc_id IS NULL`,
    );
    const now = new Date().toISOString();
    let touched = 0;
    let removedEdges = 0;
    for (const mutation of mutations) {
      if ("linkId" in mutation) {
        // One document often links the same resource under several URLs, which
        // now share a canonical form: the first edge takes it, the rest go.
        const { linkId, expectedTarget, normalizedTarget } = mutation;
        const dropped = dropSupersededUnresolvedEdge.run(
          linkId,
          expectedTarget,
          normalizedTarget,
        ).changes;
        removedEdges += dropped;
        touched +=
          dropped ||
          recanonicalizeUnresolvedEdge.run(normalizedTarget, linkId, expectedTarget).changes;
        continue;
      }
      const changes = update.run(
        mutation.normalizedSourceUrl,
        now,
        mutation.id,
        mutation.expectedUpdatedAt,
        mutation.expectedSourceUrl,
      ).changes;
      touched += changes;
      if (changes === 0) continue;
      const { expectedSourceUrl, normalizedSourceUrl } = mutation;
      if (expectedSourceUrl === null || normalizedSourceUrl === null) continue;
      // A source document holding both flavours of the URL (possible only on an
      // additive-retention source, whose extraction never deletes) would break
      // `UNIQUE(source_doc_id, link_type, normalized_target)` on the rewrite.
      // The canonical sibling already carries the relationship, so the retired
      // duplicate goes.
      removedEdges += dropSupersededEdge.run(
        mutation.id,
        expectedSourceUrl,
        normalizedSourceUrl,
      ).changes;
      recanonicalizeEdge.run(normalizedSourceUrl, mutation.id, expectedSourceUrl);
    }
    if (removedEdges > 0) markLinkStatsDirty(db);
    return { touched, abandoned: false };
  })();
}

/** Publish completion only if the exact declaration generation is still current. */
export function finishSourceUrlRecanonicalization(
  db: Db,
  cursor: SourceUrlRecanonicalizationCursor,
): boolean {
  return db.transaction(() => {
    if (!collectorRosterRevisionMatches(db, cursor.expectedDeclarationRevision)) return false;
    setRecanonicalizeFingerprint(db, cursor.fingerprint);
    return true;
  })();
}

export interface SourceUrlRecanonicalizationGates {
  plan(
    specs: readonly UrlCanonicalizerSpec[],
    cursor?: SourceUrlRecanonicalizationCursor,
  ): Promise<SourceUrlRecanonicalizationPlan>;
  apply(
    cursor: SourceUrlRecanonicalizationCursor,
    mutations: readonly SourceUrlRecanonicalizationMutation[],
  ): Promise<SourceUrlRecanonicalizationApplyResult>;
  finish(cursor: SourceUrlRecanonicalizationCursor): Promise<boolean>;
}

type RecanonicalizationResult = { scanned: number; touched: number };
const log = createLogger("gateway:url-recanonicalization");

/** One bounded-page sweep, with a single rerun for the latest declarations. */
export class SourceUrlRecanonicalizationService {
  private running: Promise<RecanonicalizationResult> | undefined;
  private latest: readonly UrlCanonicalizerSpec[] = [];
  private closed = false;

  constructor(
    private readonly gates: SourceUrlRecanonicalizationGates,
    private readonly currentSpecs?: () => readonly UrlCanonicalizerSpec[],
  ) {}

  /** A reconnect starts background repair without holding its HTTP request. */
  request(
    specs: readonly UrlCanonicalizerSpec[],
  ): { status: "pending" } | { status: "unavailable"; retryable: true } {
    if (this.closed) return { status: "unavailable", retryable: true };
    const wasRunning = this.running !== undefined;
    const result = this.recompute(specs);
    if (!wasRunning) {
      void result.then(
        ({ scanned, touched }) => log.info(`Recomputed source URLs: ${touched}/${scanned} rows`),
        (error: unknown) => {
          if (this.closed) log.debug(`Source URL repair stopped during shutdown`);
          else
            log.error(
              `Source URL repair failed: ${error instanceof Error ? error.message : String(error)}`,
            );
        },
      );
    }
    return { status: "pending" };
  }

  recompute(specs: readonly UrlCanonicalizerSpec[]): Promise<RecanonicalizationResult> {
    if (this.closed) return Promise.reject(new Error("source URL repair closed"));
    this.latest = specs;
    this.running ??= Promise.resolve(runWithPriority("background", () => this.drain()));
    return this.running;
  }

  /** Stop between pages and join owned work before its database handles close. */
  async close(): Promise<void> {
    this.closed = true;
    await this.running?.catch(() => undefined);
  }

  private async drain(): Promise<RecanonicalizationResult> {
    try {
      while (!this.closed) {
        const specs = this.currentSpecs?.() ?? this.latest;
        const result = await this.run(specs);
        const latest = this.currentSpecs?.() ?? this.latest;
        if (
          result &&
          fingerprintCanonicalizerSpecs(specs) === fingerprintCanonicalizerSpecs(latest)
        ) {
          return result;
        }
        // A changed roster invalidates OCC even when canonicalizer specs are identical.
        // Retry the current generation without exposing an expected race as an error.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      throw new Error("source URL repair closed");
    } finally {
      // Clear admission before settling the promise, so a request in the next
      // microtask cannot accidentally join an already completed generation.
      this.running = undefined;
    }
  }

  private async run(
    specs: readonly UrlCanonicalizerSpec[],
  ): Promise<RecanonicalizationResult | null> {
    let cursor: SourceUrlRecanonicalizationCursor | undefined;
    let touched = 0;
    while (!this.closed) {
      const plan = await this.gates.plan(specs, cursor);
      cursor = plan.cursor;
      if (plan.abandoned || this.closed) return null;
      if (plan.mutations.length > 0) {
        const applied = await this.gates.apply(cursor, plan.mutations);
        if (applied.abandoned) return null;
        touched += applied.touched;
      }
      if (!plan.done) continue;
      if (!plan.alreadyCurrent && !(await this.gates.finish(cursor))) return null;
      return { scanned: cursor.scanned, touched };
    }
    return null;
  }
}

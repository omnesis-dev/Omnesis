// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Runs a source's content passes: re-reads limited to its pictures or its
 * PDFs, asked for beside its ordinary syncs.
 *
 * A pass runs at the end of a sync, once the source has nothing new left to
 * read, under the same lease and write epoch, for {@link CONTENT_PASS_RUN_MS}
 * at most. A longer one goes on in the next sync, so what arrives meanwhile is
 * read first.
 *
 * The pass moves past a page once the gateway has stored its documents and
 * has taken its small copies. A page whose copies the gateway could not take
 * is read again at a later sync; after {@link MAX_PAGE_TRIES} the copies count
 * as failed and the pass goes on. A page that cannot be read keeps the pass
 * where it is, and after {@link MAX_FAILED_RUNS} syncs in a row the pass has
 * failed. Neither touches the result of the sync itself. An upstream limit or
 * a lost sign-in concerns the source rather than the pass, so it is thrown.
 */

import { createLogger, toErrorMessage } from "@omnesis/core";
import {
  classifySyncError,
  extractRateLimitDeferral,
  looksLikeAuthFailure,
} from "./error-classifier.js";
import type { DocumentInput, PendingContentPass } from "@omnesis/types";
import type { ContentPassProgress, GatewayClient, SyncCursor } from "@omnesis/source-sdk";
import type { PreviewPageGate } from "./previews/preview-outbox.js";
import type { RegisteredSource } from "./sync-engine-types.js";

const log = createLogger("collector:sync").child("content-pass");

/** How long one sync goes on with content passes. */
export const CONTENT_PASS_RUN_MS = 2 * 60_000;
/** Reads of one page whose copies the gateway could not take, before the pass goes on without them. */
export const MAX_PAGE_TRIES = 3;
/** Syncs in a row that could not read the pass's next page, before the pass has failed. */
export const MAX_FAILED_RUNS = 5;

export interface ContentPassRun {
  source: RegisteredSource;
  passes: readonly PendingContentPass[];
  signal: AbortSignal;
  /** The write epoch of the sync the passes end. */
  wipeEpoch: number | undefined;
  /** When the sync is cut short. */
  deadline: number;
  /** What the host adds to every document it sends. */
  prepare: (documents: DocumentInput[]) => DocumentInput[];
}

/** The reads of one page that the gateway did not take whole. */
interface PageTries {
  at: string;
  tries: number;
  /** The files they added, which a later read finds stored and adds no more. */
  added: Set<string>;
}

type PassEnd = "finished" | "out-of-time" | "later" | "superseded";

export class ContentPassRunner {
  /** What the reads of the page each pass is at came to, and failed syncs in a row, by pass. */
  private readonly pageTries = new Map<string, PageTries>();
  private readonly failedRuns = new Map<string, number>();

  constructor(
    private readonly gateway: GatewayClient,
    private readonly previews: PreviewPageGate | undefined,
    private readonly runMs = CONTENT_PASS_RUN_MS,
  ) {}

  /** Whether this source has passes of these to run here. */
  runnable(source: RegisteredSource, passes: readonly PendingContentPass[]): PendingContentPass[] {
    if (
      !source.instance.syncContent ||
      !this.gateway.commitContentPass ||
      !this.gateway.writeContentPassDocuments
    )
      return [];
    return passes.filter((pass) => source.narrowContents?.includes(pass.content));
  }

  /** Resolves to true when time ran out with more to read, so another sync should follow at once. */
  async run(run: ContentPassRun): Promise<boolean> {
    // Half of what is left at most: the sync must end well inside its limit.
    const now = Date.now();
    const until = now + Math.min(this.runMs, (run.deadline - now) / 2);
    for (const pass of run.passes) {
      const end = await this.runPass(run, pass, until);
      if (end === "out-of-time") return true;
      if (end === "superseded") return false;
    }
    return false;
  }

  private async runPass(
    run: ContentPassRun,
    pass: PendingContentPass,
    until: number,
  ): Promise<PassEnd> {
    const { source, signal } = run;
    const key = `${source.id}\u0000${pass.content}\u0000${pass.requestedAt}`;
    const total = { seen: 0, added: 0, failed: 0, gone: 0 };
    let cursor: SyncCursor | null = pass.cursor;
    if (cursor === null && pass.content === "pictures") {
      // Every copy is wanted again: the gateway may no longer have those sent before.
      this.previews?.begin?.(source.id, { fromStart: true });
    }
    for (;;) {
      if (signal.aborted) return "superseded";
      if (Date.now() >= until) {
        this.report(source, pass, total, "more to read");
        return "out-of-time";
      }
      let page;
      try {
        page = await source.instance.syncContent!(cursor, { content: pass.content, signal });
        if (page.hasMore && !page.wait && JSON.stringify(page.cursor) === JSON.stringify(cursor))
          throw new Error("the source did not move past a page of its content pass");
      } catch (error) {
        if (signal.aborted) return "superseded";
        if (
          extractRateLimitDeferral(error) ||
          looksLikeAuthFailure(error) ||
          classifySyncError(error) === "permission"
        )
          throw error;
        return await this.noteFailedRun(run, pass, key, error);
      }
      this.failedRuns.delete(key);
      if (signal.aborted) return "superseded";

      const { written, refused } = await this.gateway.writeContentPassDocuments!({
        providerId: source.providerId,
        sourceId: source.id,
        documents: run.prepare(page.documents),
        documentTemporalProjections: source.documentTemporalProjections,
        contentPass: { content: pass.content, requestedAt: pass.requestedAt },
        wipeEpoch: run.wipeEpoch,
        sourceVersion: source.sourceVersion,
      });
      if (refused) {
        // The sync this pass ends settles what is staged when it was superseded.
        if (refused.reason !== "content-pass") return "superseded";
        this.previews?.drop(source.id);
        this.report(source, pass, total, "stopped");
        return "finished";
      }
      const copies = (await this.previews?.settlePage?.(source.id, signal, pass.requestedAt)) ?? {
        stored: [],
        deferred: [],
      };
      if (signal.aborted) return "superseded";
      const tried = this.triesAt(key, cursor);
      for (const id of filesAdded(page.documents, written, copies.stored)) tried.added.add(id);
      if (copies.deferred.length > 0 && ++tried.tries < MAX_PAGE_TRIES) {
        this.report(source, pass, total, `${copies.deferred.length} copies wait for the gateway`);
        return "later";
      }
      this.pageTries.delete(key);

      const progress: ContentPassProgress = {
        requestedAt: pass.requestedAt,
        wipeEpoch: run.wipeEpoch,
        outcome: page.hasMore ? "running" : "done",
        cursor: page.cursor,
        seen: page.seen,
        added: tried.added.size,
        failed: (page.failed ?? 0) + copies.deferred.length,
        ...(page.gone ? { gone: page.gone } : {}),
      };
      if (!(await this.gateway.commitContentPass!(source.id, pass.content, progress))) {
        this.report(source, pass, total, "stopped");
        return "finished";
      }
      try {
        page.committed?.();
      } catch (error) {
        // The files stay recorded as before the pass, which reads them again at most.
        log.warn(`${source.id}: could not record a page of the pass: ${toErrorMessage(error)}`);
      }
      total.seen += progress.seen;
      total.added += progress.added;
      total.failed += progress.failed;
      total.gone += progress.gone ?? 0;
      cursor = page.cursor;
      if (!page.hasMore) {
        this.report(source, pass, total, "finished");
        return "finished";
      }
      if (page.wait) {
        this.report(source, pass, total, "the service asked to wait");
        return "later";
      }
    }
  }

  private triesAt(key: string, cursor: SyncCursor | null): PageTries {
    const at = JSON.stringify(cursor);
    const known = this.pageTries.get(key);
    if (known?.at === at) return known;
    const fresh: PageTries = { at, tries: 0, added: new Set() };
    this.pageTries.set(key, fresh);
    return fresh;
  }

  private async noteFailedRun(
    run: ContentPassRun,
    pass: PendingContentPass,
    key: string,
    error: unknown,
  ): Promise<PassEnd> {
    // The page never went out, so neither may the copies it staged.
    this.previews?.drop(run.source.id);
    const failures = (this.failedRuns.get(key) ?? 0) + 1;
    this.failedRuns.set(key, failures);
    log.warn(
      `${run.source.id}: could not read a page of the ${pass.content} pass (${failures}/${MAX_FAILED_RUNS}): ${toErrorMessage(error)}`,
    );
    if (failures < MAX_FAILED_RUNS) return "later";
    this.failedRuns.delete(key);
    await this.gateway.commitContentPass!(run.source.id, pass.content, {
      requestedAt: pass.requestedAt,
      wipeEpoch: run.wipeEpoch,
      outcome: "failed",
      seen: 0,
      added: 0,
      failed: 0,
      reason: toErrorMessage(error),
    });
    return "finished";
  }

  private report(
    source: RegisteredSource,
    pass: PendingContentPass,
    total: { seen: number; added: number; failed: number; gone: number },
    state: string,
  ): void {
    log.info(
      `${source.id}: ${pass.content} pass ${state} — ${total.seen} looked at, ${total.added} added, ${total.failed} failed (${total.gone} of them for good) in this sync`,
    );
  }
}

/** The files a page added something for: a document, whatever its number of parts, or a copy. */
function filesAdded(
  documents: readonly DocumentInput[],
  written: readonly string[],
  copies: readonly string[],
): Set<string> {
  const wholeOf = new Map(
    documents.map((document) => [
      document.externalId,
      document.continuation?.of ?? document.externalId,
    ]),
  );
  return new Set([...written.map((id) => wholeOf.get(id) ?? id), ...copies]);
}

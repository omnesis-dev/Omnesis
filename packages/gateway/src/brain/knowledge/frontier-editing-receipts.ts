// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { KnowledgeStorageError } from "./types.js";
import type { RouteExplanation, RouteRead } from "./route-outcomes.js";
import type { KnowledgeFrontierView } from "./engine.js";
import type { KnowledgeEditingSnapshot, KnowledgeReceiptProposal } from "./dependency-receipts.js";

/** No offered fingerprint and no frontier-then-editing read to supply one. */
export class FrontierReceiptMissing extends KnowledgeStorageError {
  constructor() {
    super(
      "claim_invalid",
      "Supply inputFingerprint at the top level beside node, or first read this node's current knowledge_next_frontier offer and then knowledge_fetch({id, editing:true}) in this run. Only a complete matching editing read supplies an omitted fingerprint; explicit blank or wrong fingerprints are never repaired.",
    );
  }
}

/** Run-local observations, never reconstructed from the database's current frontier. */
export class FrontierEditingReceipts {
  private readonly routes = new Map<string, ReadonlyMap<string, string | number | undefined>>();
  private readonly offers = new Map<string, string>();
  private readonly reads = new Map<
    string,
    {
      fingerprint: string;
      revision: number;
      kind: string;
      ownerId: string | null;
    }
  >();
  private generation: number | undefined;

  constructor(private readonly privacyGeneration: () => number) {}

  private refreshPrivacy(): void {
    const generation = this.privacyGeneration();
    if (generation !== this.generation) {
      this.offers.clear();
      this.routes.clear();
      this.reads.clear();
      this.generation = generation;
    }
  }

  offered(items: KnowledgeFrontierView["items"], deliver?: (commit: () => void) => void): void {
    this.refreshPrivacy();
    if (!deliver) return this.acceptOffers(items);
    const generation = this.generation;
    deliver(() => {
      if (generation === this.generation) this.acceptOffers(items);
    });
  }

  private acceptOffers(items: KnowledgeFrontierView["items"]): void {
    for (const item of items) {
      if (item.source || item.id.startsWith("source:")) continue;
      if (this.offers.get(item.id) !== item.inputFingerprint) this.reads.delete(item.id);
      this.offers.delete(item.id);
      this.offers.set(item.id, item.inputFingerprint);
      this.routes.delete(item.id);
      if (item.reconciliation?.length)
        this.routes.set(
          item.id,
          new Map(
            item.reconciliation.map(
              (r) =>
                [
                  JSON.stringify([r.sourceId, r.claimId]),
                  item.inputVersions["source:" + r.sourceId],
                ] as const,
            ),
          ),
        );
      while (this.offers.size > 64) {
        const oldest = this.offers.keys().next().value!;
        this.offers.delete(oldest);
        this.routes.delete(oldest);
        this.reads.delete(oldest);
      }
    }
  }

  /** An explicit fingerprint alone does not prove this run saw the pair.
   * A fresh source read is required to explain retaining an unchanged fact. */
  routeReads(
    id: string,
    fingerprint: string | undefined,
    notes: readonly RouteExplanation[],
    read: (sourceId: string) => string | number | undefined,
  ): RouteRead[] {
    this.refreshPrivacy();
    return notes.map((note) => {
      const pair = JSON.stringify([note.sourceId, note.claimId]);
      const routes = this.routes.get(id);
      if (!fingerprint || fingerprint !== this.offers.get(id))
        throw new KnowledgeStorageError(
          "revision_conflict",
          "No matching offered revision. Request knowledge_next_frontier before explaining a reconciliation.",
        );
      if (!routes?.has(pair))
        throw new KnowledgeStorageError(
          "reconciliation_not_offered",
          "No such pair was offered for this node. Use only its reconciliation entries. Omit other reconciliationReasons. Reading a source or copying inputVersions cannot add a pair.",
        );
      const sourceRevision = read(note.sourceId);
      if (typeof sourceRevision !== "string")
        throw new KnowledgeStorageError(
          "reconciliation_read_required",
          "Read this offered pair's current original with knowledge_reference or all pages of fetch_many before explaining the unchanged claim.",
        );
      // A compact descriptor can omit versions. The writer always compares
      // against the durable frontier, including for those descriptors.
      const expected = routes.get(pair);
      if (expected !== undefined && expected !== sourceRevision)
        throw new KnowledgeStorageError(
          "revision_conflict",
          "The routed source changed. Request knowledge_next_frontier again.",
        );
      return { ...note, sourceRevision };
    });
  }

  editing(snapshot: KnowledgeEditingSnapshot, assertCurrent: (fingerprint: string) => void): void {
    this.refreshPrivacy();
    const node = snapshot.node;
    this.reads.delete(node.id);
    const fingerprint = this.offers.get(node.id);
    if (!fingerprint || "contentTruncated" in node || "fetchRequired" in node) return;
    // A stale offer must not prevent an ordinary editing read, but grants no save receipt.
    try {
      assertCurrent(fingerprint);
    } catch (error) {
      if (error instanceof KnowledgeStorageError) return;
      throw error;
    }
    this.reads.set(node.id, {
      fingerprint,
      revision: node.revision,
      kind: node.kind,
      ownerId: node.ownerId,
    });
  }

  resolve(node: KnowledgeReceiptProposal, explicit: string | undefined): string {
    this.refreshPrivacy();
    if (explicit !== undefined) {
      if (explicit.trim()) return explicit;
    } else {
      const read = this.reads.get(node.id);
      if (
        read &&
        read.fingerprint === this.offers.get(node.id) &&
        read.revision === node.expectedRevision &&
        read.kind === node.kind &&
        read.ownerId === (node.ownerId ?? null)
      )
        return read.fingerprint;
    }
    throw new FrontierReceiptMissing();
  }
}

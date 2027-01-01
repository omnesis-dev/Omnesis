// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { knowledgeDocumentsReadable } from "./retrieval-fence.js";
import type { KnowledgeReferenceView } from "./reference-reader.js";
import type { KnowledgeClaim } from "./types.js";
import type Database from "better-sqlite3";

export type RecheckAction = "check_updates" | "check_dates";

interface Issue {
  nodeId: string;
  claimId: string;
  action: RecheckAction | undefined;
  via: Issue[];
}

export interface ProofRecheck {
  /** Omitted for a premise on the page already open. */
  documentId?: string;
  claimId: string;
  action: RecheckAction;
  affects: string[];
}

/** One focused read. Keep the failed portion of the actual proof as a DAG.
 * A reference view is shared only when the reader could reuse its proof.
 * Never store a challenging record, an excerpt or a reason for access denial. */
export class ProofRechecks {
  private readonly issues = new WeakMap<KnowledgeReferenceView, Issue>();
  private readonly roots: Issue[] = [];
  private readonly pages = new Set<string>();
  private remaining = 128;

  record(
    view: KnowledgeReferenceView,
    depth: number,
    claim: KnowledgeClaim,
    action: RecheckAction | undefined,
    failed: KnowledgeReferenceView[],
  ) {
    if (view.verified || view.stale || this.remaining <= 0) return;
    const via: Issue[] = [];
    for (const child of failed) {
      if (via.length >= this.remaining - 1) break;
      const issue = this.issues.get(child);
      if (issue) via.push(issue);
    }
    if (!action && !via.length) return;
    this.remaining -= 1 + via.length;
    const issue = { nodeId: claim.nodeId, claimId: claim.id, action, via };
    this.issues.set(view, issue);
    if (!depth) this.roots.push(issue);
    else this.pages.add(claim.nodeId);
  }

  /** A shortcut cannot jump over a hidden or lagging projection. Fence all
   * intermediate mirrors together under the existing ancestor-walk budget. */
  present(db: Database.Database, nodeId: string, resolve: (id: string) => string | null) {
    const reasons = new Map<string, RecheckAction>();
    const rows: ProofRecheck[] = [];
    if (!this.roots.length) return { rows, reasons };
    const pending = [...this.pages].slice(0, 16).flatMap((id) => {
      const documentId = resolve(id);
      return documentId ? [{ id, documentId }] : [];
    });
    const readable = knowledgeDocumentsReadable(db, pending, "page-hint");
    const docs = new Map<string, string>();
    pending.forEach((page, i) => {
      if (readable[i]) docs.set(page.id, page.documentId);
    });

    const grouped = new Map<string, ProofRecheck>();
    for (const root of this.roots) {
      // A diamond can share a prerequisite through several branches. Count
      // each selected conclusion just once, even at different proof depths.
      const seen = new Set<Issue>();
      const stack = [root];
      for (let issue = stack.pop(); issue; issue = stack.pop()) {
        if (seen.has(issue)) continue;
        seen.add(issue);
        const { nodeId: pageId, claimId, action } = issue;
        const documentId = docs.get(pageId);
        if (pageId !== nodeId && !documentId) continue;
        if (!action) {
          stack.push(...issue.via);
          continue;
        }
        const key = pageId + ":" + claimId;
        let entry = grouped.get(key);
        if (!entry) {
          entry = { ...(pageId !== nodeId ? { documentId } : {}), claimId, action, affects: [] };
          grouped.set(key, entry);
        }
        if (!entry.affects.includes(root.claimId)) entry.affects.push(root.claimId);
      }
    }
    // Charge one delimiter per record plus the opening array bracket.
    let remaining = 2048 - 1;
    for (const row of [...grouped.values()].sort((a, b) => b.affects.length - a.affects.length)) {
      for (const id of row.affects) if (!reasons.has(id)) reasons.set(id, row.action);
      if (rows.length === 8) continue;
      const bytes = Buffer.byteLength(JSON.stringify(row)) + 1;
      if (bytes > remaining) continue;
      remaining -= bytes;
      rows.push(row);
    }
    return { rows, reasons };
  }
}

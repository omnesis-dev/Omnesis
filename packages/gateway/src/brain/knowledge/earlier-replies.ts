// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { earlierReferenceReader, referenceSubject } from "./earlier-references.js";
import { messageReplies, prepareStandaloneMessage } from "./message-replies.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { joinedKnowledgeSourceRevisionSql } from "./source-revision.js";
import { LINK_WINDOW, originalHeader, replyRead } from "./reply-links.js";
import type Database from "better-sqlite3";

// An old reply may already have been gated before a page first cites
// the parent. Reuse the cue publication ticket as the page snapshot.
// Reader output carries no text and can only advance an existing deadline.
export interface EarlierReply {
  id: string;
  parent: string;
  revision: string;
  parentRevision: string;
  pageRevision: number;
  /** The short text followed a declared message header. Recheck the
   * profile on the writer without opening the body there. */
  rendered?: boolean;
  via: "graph" | "profile" | "reference";
  reviewed: number;
  due: number | null;
}
export const MAX_EARLIER_REPLIES = 2;

export const INBOUND_REPLY_SQL = `
  SELECT l.source_doc_id AS id FROM document_links AS l INDEXED BY idx_document_links_target_type
  WHERE l.target_doc_id=? AND l.link_type='replies-to' ORDER BY l.id DESC LIMIT ?`;

// This optional second path is revalidated on the writer. Confine it
// to small threads, including tombstones, duplicates and other streams.
// A larger thread is still navigable by the ordinary retrieval reader.
function incomingMessages(
  db: Database.Database,
  source: string,
  parent: string,
  candidate?: (ids: string[]) => boolean,
) {
  return messageReplies(db, source, parent, undefined, { candidate })
    .filter((peer) => peer.direction === "inbound")
    .map((peer) => peer.documentId);
}

// An explicit parent, even an unresolved declaration, outranks a
// matching title. Check only the original, without opening its thread.
export function standalone(db: Database.Database, excluded: readonly string[]) {
  const read = replyRead(db);
  let resolve: ReturnType<typeof prepareStandaloneMessage> | undefined;
  return (id: string, rendered?: boolean) =>
    read && !read.get(id, 1) && (resolve ??= prepareStandaloneMessage(db, excluded))(id, rendered);
}

export function earlierReplyReader(db: Database.Database, excluded: readonly string[]) {
  const read = replyRead(db);
  if (
    !read ||
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='knowledge_discovery_coverage'").get() ||
    !db.prepare("SELECT 1 FROM pragma_table_info('documents') WHERE name='metadata'").get()
  )
    return;
  if (
    !db
      .prepare(
        "SELECT 1 FROM knowledge_discovery_coverage WHERE phase='organization' AND policy_version=? AND status='gated' LIMIT 1",
      )
      .get(KNOWLEDGE_DISCOVERY_POLICY)
  )
    return;
  const header = originalHeader(db, excluded);
  const unlinked = standalone(db, excluded);
  let byReference: ReturnType<typeof earlierReferenceReader> | undefined;
  // Bound both legs before filtering.
  const dependencies = db.prepare<
    [string, string],
    { target_id: string; target_kind: string; input_version_json: string; relation: string }
  >(`
    SELECT target_id,target_kind,input_version_json,relation FROM knowledge_dependencies
    WHERE node_id=? AND claim_id=? LIMIT 6`);
  const inbound = db.prepare<[string, number], { id: string }>(INBOUND_REPLY_SQL);
  const gated = db.prepare<
    [string, string, number, string],
    { id: string; reviewed: number; due: number | null }
  >(`
    SELECT d.id,reviewed_at AS reviewed,reconsider_at AS due
    FROM json_each(?) links CROSS JOIN documents d ON d.id=links.value
    LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    CROSS JOIN knowledge_discovery_coverage c ON c.subject_id=d.id AND c.input_revision=${joinedKnowledgeSourceRevisionSql()}
    WHERE c.phase='organization' AND c.policy_version=?
      AND reviewed_at<=? AND status='gated' AND reconsider_at IS NOT 0
      AND NOT EXISTS(SELECT 1 FROM knowledge_discovery_targets t
        WHERE t.source_id=c.subject_id AND t.source_revision=c.input_revision AND t.node_id=?)`);
  return (
    node: string,
    pageRevision: number,
    changedAt: number,
    claims: readonly {
      id: string;
      question: number;
      terms: readonly string[];
      statement?: string;
    }[],
  ) => {
    const parents = new Set<string>();
    // Preserve the posting order. Only the bounded dependency walk needs
    // unsupported questions ahead of other unsettled claims.
    const sampled = claims
      .toSorted((a, b) => b.question - a.question)
      .slice(0, 12)
      .map((claim) => {
        const all = dependencies.all(node, claim.id);
        return {
          claim,
          single: all.length === 1,
          refs: all.filter((d) => d.target_kind === "source"),
        };
      });
    // A citation in another sampled claim already brought it to this page.
    const seen = new Set(sampled.flatMap(({ refs }) => refs.map((d) => d.target_id)));
    const result: EarlierReply[] = [];
    const independent: Array<() => void> = [];
    // One indexed join per small window. Return only eligible ids, in
    // input order, with the two timestamps the writer must still see.
    const screen = (ids: string[]) => {
      const next = ids.filter((id) => !seen.has(id));
      if (!next.length) return [];
      const eligible = new Map(
        gated
          .all(JSON.stringify(next), KNOWLEDGE_DISCOVERY_POLICY, changedAt, node)
          .map((row) => [row.id, row]),
      );
      return next.flatMap((id) => eligible.get(id) ?? []);
    };
    sample: for (const { claim, single, refs } of sampled) {
      for (const dep of refs) {
        if (dep.relation !== "supports" && !(claim.question && dep.relation === "context"))
          continue;
        const parent = dep.target_id;
        if (!parents.has(parent) && parents.size >= LINK_WINDOW) break sample;
        const original = header(parent);
        if (!original || JSON.stringify(original.revision) !== dep.input_version_json) continue;
        const consider = (
          { id, ...entry }: ReturnType<typeof screen>[number],
          via: EarlierReply["via"],
          rendered?: boolean,
        ) => {
          const current = header(id)?.revision;
          if (
            !current ||
            (via === "graph" && !read.all(id, LINK_WINDOW).some((r) => r.target_doc_id === parent))
          )
            return;
          seen.add(id);
          result.push({
            id,
            parent,
            via,
            ...(rendered && { rendered }),
            revision: current,
            parentRevision: original.revision,
            pageRevision,
            ...entry,
          });
        };
        if (
          single &&
          ((claim.question && dep.relation === "context") ||
            (claim.statement && dep.relation === "supports")) &&
          independent.length < MAX_EARLIER_REPLIES
        ) {
          // A generic question cannot identify an unlinked reply. Use its
          // existing cue terms before spending either title lookup.
          const asked = referenceSubject(claim.terms);
          if (asked)
            independent.push(() => {
              const hit = (byReference ??= earlierReferenceReader(db, header))(
                asked,
                parent,
                claim.statement,
              );
              if (hit && unlinked(hit.id, hit.rendered))
                for (const entry of screen([hit.id])) consider(entry, "reference", hit.rendered);
            });
        }
        if (parents.has(parent)) continue;
        parents.add(parent);
        for (const entry of screen(inbound.all(parent, LINK_WINDOW).map((row) => row.id))) {
          consider(entry, "graph");
          if (result.length === MAX_EARLIER_REPLIES) return result;
        }
        const messages = incomingMessages(
          db,
          original.source,
          parent,
          (ids) => screen(ids).length > 0,
        );
        for (const entry of screen(messages)) {
          consider(entry, "profile");
          if (result.length === MAX_EARLIER_REPLIES) return result;
        }
      }
    }
    // Explicit replies take priority. At most one unlinked record may
    // wake a page. Open questions get both lookups before any assertions.
    for (const attempt of independent) {
      if (result.length) break;
      attempt();
    }
    return result;
  };
}

/** Writer. A concurrent admission or re-grade owns the new deadline.
 * A changed edge or endpoint invalidates this particular suggestion. */
export function earlierReplyWriter(db: Database.Database, excluded: readonly string[] = []) {
  const header = originalHeader(db, excluded);
  const unlinked = standalone(db, excluded);
  const read = replyRead(db);
  const due = db.prepare(`UPDATE knowledge_discovery_coverage SET reconsider_at=0
    WHERE subject_id=? AND input_revision=? AND phase='organization' AND policy_version=?
      AND status='gated' AND reviewed_at=? AND reconsider_at IS ?
      AND EXISTS(SELECT 1 FROM knowledge_nodes WHERE id=? AND kind='wiki' AND validity='current' AND revision=?)
      AND NOT EXISTS(SELECT 1 FROM knowledge_discovery_targets
        WHERE source_id=? AND source_revision=? AND node_id=?)`);
  return (node: string, r: EarlierReply, expectedSource?: string) => {
    const parent = header(r.parent);
    if (
      !parent ||
      (expectedSource !== undefined && expectedSource !== parent.source) ||
      parent.revision !== r.parentRevision ||
      header(r.id)?.revision !== r.revision
    )
      return;
    // The ticket and both original revisions bind the question, titles,
    // event order and one-word answer. A new parent can still supersede it.
    const current =
      r.via === "reference"
        ? unlinked(r.id, r.rendered)
        : r.via === "profile"
          ? incomingMessages(db, parent.source, r.parent).includes(r.id)
          : read?.all(r.id, LINK_WINDOW).some((row) => row.target_doc_id === r.parent);
    if (current)
      due.run(
        r.id,
        r.revision,
        KNOWLEDGE_DISCOVERY_POLICY,
        r.reviewed,
        r.due,
        node,
        r.pageRevision,
        r.id,
        r.revision,
        node,
      );
  };
}

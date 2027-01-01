// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { prepareMessageParents, type MessageParent } from "./message-replies.js";
import { deferredQuestion, type DeferredQuestion, originalHeader } from "./reply-links.js";
import { MAX_RENDERED_REPLY_BYTES, shortReplyText } from "./reply-content.js";
import { routingTransition } from "./routing-values.js";
import { routingReferences } from "./routing-terms.js";
import { isKnowledgeNodeReadable } from "./storage-fence.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import type { KnowledgeFrontierView } from "./engine.js";
import type { ReconciliationMatch } from "./world-routing.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
const subject = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^(?:re:\s*)+/u, "")
    .trim();

// Keep the whole reply. A leading word in a longer record may be
// qualified by a condition or belong to a quoted exchange.
function decision(text: string) {
  const word = text.replace(/[.!。！]$/u, "");
  return (
    routingTransition.exec(word)?.[0] === word || /^(?:yes|no|oui|non|ja|nein|sí|sì)$/iu.test(word)
  );
}

/** Require exactly one current contextual question, with no other input
 * or competing use for either reply. Thread membership and an older
 * deferral never supply the answer. */
function currentQuestion(db: Db, id: string, lead: DeferredQuestion) {
  return !!db
    .prepare(
      `SELECT 1 FROM knowledge_nodes n
     CROSS JOIN knowledge_claims c ON c.node_id=n.id AND c.id=?
     CROSS JOIN knowledge_dependencies k ON k.node_id=c.node_id AND k.claim_id=c.id AND k.ref=?
     WHERE n.id=? AND n.kind='wiki' AND n.revision=? AND n.validity='current'
       AND CASE WHEN octet_length(n.fields_json)<=16384
         THEN json_extract(n.fields_json,'$.withdrawn') IS NOT 1 ELSE 0 END
       AND c.parent_id IS NULL AND c.valid_from IS NULL AND c.valid_until IS NULL
       AND c.verification!='stale'
       AND c.modality='question' AND c.epistemic_status='unsupported'
       AND k.relation='context' AND k.input_version_json=json_quote(?)
       AND NOT EXISTS(SELECT 1 FROM knowledge_dependencies
         WHERE node_id=c.node_id AND claim_id=c.id LIMIT 1 OFFSET 1)
       AND NOT EXISTS(SELECT 1 FROM knowledge_dependencies INDEXED BY knowledge_source_context
         WHERE target_kind='source' AND target_id=? AND relation='context' LIMIT 1 OFFSET 1)
       AND NOT EXISTS(SELECT 1 FROM knowledge_dependencies INDEXED BY knowledge_dependents
         WHERE target_kind='source' AND target_id IN (?,?) LIMIT 1)`,
    )
    .get(
      lead.claimId,
      "source:" + lead.opening,
      lead.nodeId,
      lead.revision,
      lead.openingRevision,
      lead.opening,
      lead.via,
      id,
    );
}

function comparable(db: Db, id: string, lead: DeferredQuestion) {
  if (
    !isKnowledgeNodeReadable(db, lead.nodeId) ||
    !isKnowledgeEvidenceReadable(db, lead.opening) ||
    !isKnowledgeEvidenceReadable(db, lead.via) ||
    !currentQuestion(db, id, lead)
  )
    return false;
  const lookup = db.prepare<
    [string],
    { title: string; created: string; updated: string | null; content: string | null }
  >(`
    SELECT d.title,d.source_created_at created,d.source_updated_at updated,
      d.content
    FROM documents d WHERE d.id=? AND octet_length(d.content)<=${MAX_RENDERED_REPLY_BYTES}
      AND octet_length(d.source_created_at)<=64
      AND coalesce(octet_length(d.source_updated_at),0)<=64`);
  let previous = -Infinity;
  let common: string | undefined;
  for (const key of [lead.opening, lead.via, id]) {
    const row = lookup.get(key);
    if (!row) return false;
    const current = subject(row.title);
    if (!current || (common !== undefined && current !== common)) return false;
    common = current;
    const at = Date.parse(row.created);
    const edited = Date.parse(row.updated ?? row.created);
    if (!(at > previous && edited >= at)) return false;
    previous = edited;
    const body = shortReplyText(row.title, row.content, key === id ? 128 : 512);
    if (!body) return false;
    if (key === id) return decision(body);
    const questions = body.match(/[?？؟]/gu)?.length ?? 0;
    if (questions > (key === lead.opening ? 1 : 0) || routingReferences(body).size) return false;
  }
  return false;
}

export function followUp(
  db: Db,
  id: string,
  parent: MessageParent,
  excluded: readonly string[],
): ReconciliationMatch[] {
  const lead = deferredQuestion(db, id, parent, excluded);
  if (!lead || !comparable(db, id, lead)) return [];
  return [
    {
      nodeId: lead.nodeId,
      claimId: lead.claimId,
      revision: lead.revision,
      kind: "wiki",
      reason: "open_question",
      followUp: lead,
    },
  ];
}

/** The writer checks the prior decision again before scheduling review.
 * The intermediate message does not become a stored edge or evidence. */
export function followsCurrentReply(db: Db, id: string, expected: DeferredQuestion) {
  const parent = prepareMessageParents(db, [], "trio")(id);
  return (
    isDeepStrictEqual(deferredQuestion(db, id, parent), expected) &&
    currentQuestion(db, id, expected)
  );
}

/** Rebuild the comparison from current originals at delivery, even on
 * restart. Check at most one thread and spend only remaining space.
 * Returning pointers cannot grant dependency or reading receipts. */
export function withReplyComparison<T extends KnowledgeFrontierView>(
  db: Db,
  packet: T,
  excluded: readonly string[],
  limit: number,
): T {
  const item = packet.items.find((p) =>
    p.reconciliation?.some((h) => h.reason === "open_question"),
  );
  const hint = item?.reconciliation?.find((h) => h.reason === "open_question");
  if (!item || !hint || item.inputVersionsOmitted) return packet;
  const source = hint.sourceId;
  const revision = item.inputVersions["source:" + source];
  if (typeof revision !== "string") return packet;
  const replyCheck = db.transaction(() => {
    const parent = prepareMessageParents(db, excluded, "trio")(source);
    const lead = deferredQuestion(db, source, parent, excluded);
    if (
      !lead ||
      lead.nodeId !== item.id ||
      lead.claimId !== hint.claimId ||
      lead.revision !== item.inputVersions["node:" + item.id] ||
      originalHeader(db, excluded)(source)?.revision !== revision ||
      !comparable(db, source, lead)
    )
      return;
    return {
      claimId: hint.claimId,
      ref: [lead.opening, lead.via, source].map((id) => "source:" + id),
      check:
        "Read all three originals with knowledge_reference. Does the short reply address the initial question or only the intervening message? Leave the question open if uncertain.",
    };
  })();
  if (!replyCheck) return packet;
  const data = {
    ...packet,
    items: packet.items.map((p) => (p === item ? { ...item, replyCheck } : p)),
  };
  return JSON.stringify({ kind: "structured", resultType: "knowledge_next_frontier", data })
    .length <= limit
    ? data
    : packet;
}

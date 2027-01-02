// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2027 Adrien Conrath

import { z } from "zod";
import { taskDocumentHidden } from "../../lab/document-policy.js";
import {
  isBulkMailDocument,
  isLowSignalDocument,
  isAutomatedSenderDocument,
  isRollingAggregateDocument,
  WAKER_SKIP_DOC_TYPES,
} from "../waker/doc-classes.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { knowledgeCueLookup, isRoutingReference, routingTerms } from "./cue-index.js";
import { KNOWLEDGE_SOURCE_ID } from "./source-meta.js";
import { isDeclaredMessage, prepareStandaloneMessage, routingParent } from "./message-replies.js";
import { isDistinctRoutingReference } from "./routing-terms.js";
import { orientationObservation, orientationSourceBudget } from "./orientation-claims.js";
import { readQualifiedKnowledgeSupport } from "./qualified-support.js";
import { shortReplyText, MAX_RENDERED_REPLY_BYTES } from "./reply-content.js";
import { originalHeader, replyRead, replySupports } from "./reply-links.js";
import { rootHintScope } from "./root-inputs.js";
import { knowledgeNodeFences } from "./storage-fence.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import type { KnowledgeFrontierView } from "./engine.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
type Original = { id: string; revision: string };
type Lead = { source: Original; parent?: string; page: string; revision: number; claim: string };
type Selection = {
  originals: Original[];
  excluded: readonly string[];
  tasks: boolean;
  now: number;
};
const overlap = (one: string[], terms: Set<string>) => one.filter((t) => terms.has(t));

const markers = z.object({
  lowSignal: z.boolean().nullish(),
  automatedSender: z.boolean().nullish(),
  bulkMail: z.boolean().nullish(),
  rollingAggregate: z.boolean().nullish(),
});

function incoming(db: Db, { excluded, tasks, now }: Omit<Selection, "originals">) {
  const header = originalHeader(db, excluded);
  const edges = replyRead(db);
  const standalone = prepareStandaloneMessage(db, excluded);
  const sameStream = db.prepare(`SELECT 1 FROM documents a JOIN documents b
    ON a.source_id=b.source_id AND a.provider_id=b.provider_id AND a.stream_id IS b.stream_id
    WHERE a.id=? AND b.id=?`);
  const read = db.prepare<
    [string, string],
    { title: string; content: string; created: string; updated: string; metadata: string }
  >(`
     SELECT COALESCE(title,'') title, content,source_created_at created,source_updated_at updated,metadata
     FROM documents d WHERE id=? AND octet_length(content) BETWEEN 1 AND ${MAX_RENDERED_REPLY_BYTES}
       AND coalesce(octet_length(title),0)<=512 AND octet_length(metadata)<=8192
       AND NOT EXISTS (SELECT 1 FROM document_continuations WHERE document_id=d.id)
       AND NOT EXISTS (SELECT 1 FROM knowledge_discovery_targets
                         WHERE source_id=d.id AND source_revision=?)`);
  const live = (id: string) =>
    isKnowledgeEvidenceReadable(db, id) && (tasks || !taskDocumentHidden(db, id));
  return ({ id, revision }: Original) => {
    const current = header(id);
    if (
      !current ||
      current.revision !== revision ||
      WAKER_SKIP_DOC_TYPES.has(current.kind ?? "") ||
      !live(id)
    )
      return;
    const doc = read.get(id, revision);
    if (!doc || !(Date.parse(doc.created) <= now)) return;
    const metadata = markers.safeParse(JSON.parse(doc.metadata)).data;
    if (!metadata) return;
    const flags = { metadata };
    if (
      isBulkMailDocument(flags) ||
      isAutomatedSenderDocument(flags) ||
      isLowSignalDocument(flags) ||
      isRollingAggregateDocument(flags)
    )
      return;
    if (doc.content.startsWith("# ") && !isDeclaredMessage(db, id)) return;
    const body = shortReplyText(doc.title, doc.content, 1024);
    if (!body) return;
    const direct = edges?.all(id, 2) ?? [];
    const declared = routingParent(db, current.source, id)?.id;
    const explicit = direct[0]?.target_doc_id;
    if (direct.length > 1 || explicit === null || (declared && explicit && declared !== explicit))
      return;
    // A missing declared parent can also mean ambiguous metadata or a
    // draft. A graph link cannot override an unresolved declaration.
    if (!declared && !standalone(id)) return;
    const parent = declared ?? explicit;
    if (parent && (!sameStream.get(id, parent) || !header(parent) || !live(parent))) return;
    return { ...doc, body, parent };
  };
}

/** At most one selection per run, using only complete originals already
 * in the packet. Never displace a read or crowd out a precise reply. */
export function comparisonOriginals(packet: KnowledgeFrontierView) {
  if (packet.done || packet.interrupted || packet.heldUntil !== undefined) return [];
  const result: Original[] = [];
  for (const item of packet.items) {
    const { source } = item;
    if (
      !source ||
      item.id !== "source:" + source.id ||
      item.inputVersions[item.id] !== source.sourceRevision ||
      source.contentTruncated ||
      item.inputVersionsOmitted ||
      item.possibleReplies?.length ||
      !source.sourceCreatedAt ||
      !source.content ||
      Buffer.byteLength(source.content) > MAX_RENDERED_REPLY_BYTES
    )
      continue;
    result.push({ id: source.id, revision: source.sourceRevision });
    if (result.length === 2) break;
  }
  return result;
}

/** Reader only. Compare a short new original with prior assertions even
 * when there is no explicit change verb. This search cannot add a route,
 * modify a worth decision or take a statement out of the owner's view. */
export function selectEarlierFact(db: Db, { originals, ...scope }: Selection): Lead | undefined {
  if (
    !originals.length ||
    originals.length > 2 ||
    isBrainExcludedSource(scope.excluded, KNOWLEDGE_SOURCE_ID)
  )
    return;
  return db.transaction(() => {
    const inspect = incoming(db, scope);
    const hits = knowledgeCueLookup(db);
    const refs = replySupports(db);
    const node = db.prepare<
      [string],
      { title: string; revision: number }
    >(`SELECT title, revision FROM knowledge_nodes
   WHERE id=? AND kind='wiki' AND validity='current' AND octet_length(title)<=384 AND octet_length(markdown)<=65536 AND coalesce(json_extract(fields_json,'$.withdrawn'),0)=0`);
    const assertions = db.prepare<[string, string], { id: string; text: string }>(`
      SELECT id, substr(text,1,513) text FROM (
        SELECT id,text,modality,verification,epistemic_status,attribution,parent_id
        FROM knowledge_claims WHERE node_id=? ORDER BY id LIMIT 24
      ) WHERE modality='observation' AND verification='verified' AND epistemic_status='asserted'
          AND attribution IS NULL AND parent_id IS NULL
          AND id NOT IN (SELECT parent_id FROM knowledge_claims WHERE node_id=? AND parent_id IS NOT NULL)`);
    let first: Lead | undefined;
    let top = 0;
    let hasReply = false;
    for (const source of originals) {
      const doc = inspect(source);
      if (!doc) continue;
      const { body, parent } = doc;
      const content = routingTerms(body);
      if (!content.length) continue;
      const title = routingTerms(doc.title);
      // Check the entire bounded body before limiting lookups. A reused
      // subject line may carry a different record's identifier.
      const codes = new Set([...title, ...content].filter(isRoutingReference));
      if (codes.size > 1) continue;
      const terms = new Set([...new Set([...codes, ...title, ...content])].slice(0, 24));
      const linked = new Map<string, Set<string>>();
      const scores = new Map<string, number>();
      if (parent) {
        for (const index of refs.all(parent)) {
          const set = linked.get(index.node_id) ?? new Set<string>();
          set.add(index.claim_id);
          linked.set(index.node_id, set);
          scores.set(index.node_id, 0);
        }
      }
      // Prefer uncommon terms. Common postings are already capped by the
      // question index. Do not fan out from a generic subject line.
      const weights = new Map<string, number>();
      for (const term of terms) {
        const ids = hits(term);
        if (!ids.length || ids.length > 32) continue;
        const weight = codes.has(term) ? 8 : 1 + Math.log(33 / ids.length);
        weights.set(term, weight);
        for (const id of ids) scores.set(id, (scores.get(id) ?? 0) + weight);
      }
      const ranked = [...scores]
        .sort(
          ([a, x], [b, y]) =>
            Number(linked.has(b)) - Number(linked.has(a)) || y - x || a.localeCompare(b),
        )
        .slice(0, 4);
      for (const [page] of ranked) {
        const topic = node.get(page);
        if (!topic) continue;
        const heading = routingTerms(topic.title);
        const titled = overlap(heading, new Set(title)).length >= 2;
        for (const claim of assertions.all(page, page)) {
          if (claim.text.length > 512 || body.includes(claim.text)) continue;
          const tokens = routingTerms(claim.text);
          const mentions = [...new Set([...heading, ...tokens])];
          // A shared page code cannot outweigh a different item code.
          const links = tokens.filter(isRoutingReference);
          const identifiers = links.length ? links : heading.filter(isRoutingReference);
          if (codes.size && identifiers.some((t) => !codes.has(t))) continue;
          const reply = linked.get(page)?.has(claim.id) ?? false;
          if (hasReply && !reply) continue;
          const common = overlap(mentions, terms);
          const detail = overlap(tokens, terms);
          if (
            !reply &&
            !common.some((t) => codes.has(t) && isDistinctRoutingReference(t)) &&
            !(
              detail.some((t) => !heading.includes(t)) &&
              (titled || (common.length >= 3 && detail.length >= 2))
            )
          )
            continue;
          const score = common.reduce((n, t) => n + (weights.get(t) ?? 0), 0) + detail.length;
          if ((reply && !hasReply) || score > top) {
            top = score;
            hasReply = reply;
            first = { source, parent, page, revision: topic.revision, claim: claim.id };
          } else if (score === top) first = undefined;
        }
      }
    }
    return first;
  })();
}

/** Show the whole earlier assertion under the current controls. No source
 * text travels back from ranking. This never records a read receipt. */
export function withEarlierFact<T extends KnowledgeFrontierView>(
  db: Db,
  packet: T,
  lead: Lead,
  excluded: readonly string[],
  tasks: boolean,
  now: number,
  limit: number,
): T {
  const { source, page, revision, claim } = lead;
  if (isBrainExcludedSource(excluded, KNOWLEDGE_SOURCE_ID)) return packet;
  const ref = "wiki:" + page + "#claim:" + claim;
  const check = "Earlier wiki lead only. Compare scope and read originals before relying on it.";
  const remaining =
    limit -
    JSON.stringify({ kind: "structured", resultType: "knowledge_next_frontier", data: packet })
      .length;
  if (remaining < ref.length + check.length) return packet;
  const item = packet.items.find(
    (i) =>
      i.source?.id === source.id &&
      i.id === "source:" + source.id &&
      i.inputVersions[i.id] === source.revision &&
      !i.possibleReplies?.length &&
      !i.inputVersionsOmitted &&
      !i.source.contentTruncated &&
      i.source.sourceRevision === source.revision,
  );
  if (!item) return packet;
  const compareEarlier = db.transaction(() => {
    const header = originalHeader(db, excluded);
    const live = (id: string) =>
      header(id) && isKnowledgeEvidenceReadable(db, id) && (tasks || !taskDocumentHidden(db, id));
    const doc = incoming(db, { excluded, tasks, now })(source);
    if (
      !doc ||
      doc.parent !== lead.parent ||
      doc.content !== item.source?.content ||
      doc.title !== item.source.title ||
      doc.created !== item.source.sourceCreatedAt ||
      doc.updated !== item.source.sourceUpdatedAt
    )
      return;
    const pageRow = db
      .prepare(
        "SELECT 1 FROM knowledge_nodes WHERE id=? AND kind='wiki' AND revision=? AND validity='current' AND coalesce(json_extract(fields_json,'$.withdrawn'),0)=0 AND octet_length(markdown)<=65536",
      )
      .get(page, revision);
    if (!pageRow) return;
    const allowTasks = tasks && !isBrainExcludedSource(excluded, OPEN_LOOP_SOURCE_ID);
    if (!rootHintScope(db, allowTasks, excluded)(page)) return;
    const fence = knowledgeNodeFences(db, [{ id: page }], "page-hint")[0];
    if (!fence || fence.hidden || fence.stale) return;
    if (
      db
        .prepare("SELECT 1 FROM knowledge_claims WHERE node_id=? AND parent_id=? LIMIT 1")
        .get(page, claim)
    )
      return;
    const citations = db
      .prepare<[string, string], { id: string; kind: string; relation: string }>(
        `SELECT target_id id,target_kind kind,relation FROM knowledge_dependencies
      WHERE node_id=? AND claim_id=? LIMIT 4`,
      )
      .all(page, claim);
    if (citations.length === 0 || citations.length > 3) return;
    const stamp = db.prepare<[string], { created: string; updated: string }>(
      "SELECT source_created_at created,source_updated_at updated FROM documents WHERE id=?",
    );
    const received = Date.parse(doc.created);
    for (const citation of citations) {
      if (
        citation.kind !== "source" ||
        citation.relation !== "supports" ||
        citation.id === source.id ||
        !live(citation.id)
      )
        return;
      const old = stamp.get(citation.id);
      if (!old || !(received > Math.max(Date.parse(old.created), Date.parse(old.updated)))) return;
    }
    const [fact] = readQualifiedKnowledgeSupport(db, page, {
      capturedRefs: [ref],
      now,
      allowSourceRead: orientationSourceBudget(db, () => undefined, excluded),
    }).verifiedSupport;
    const line = fact && orientationObservation(fact);
    if (
      !line ||
      line.text.length > 512 ||
      line.attribution ||
      line.topic.length > 160 ||
      line.validFrom !== undefined ||
      line.validUntil !== undefined
    )
      return;
    return {
      ref,
      topic: line.topic,
      statement: line.text,
      check,
    };
  })();
  // Appending a field to a nonempty item costs one comma in place of
  // the braces around the field. Include both the label and JSON escapes.
  if (!compareEarlier || JSON.stringify({ compareEarlier }).length - 1 > Math.min(720, remaining))
    return packet;
  return {
    ...packet,
    items: packet.items.map((i) => (i === item ? { ...i, compareEarlier } : i)),
  };
}

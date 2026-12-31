// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { decodePageCursor, encodePageCursor } from "../../http/pagination-cursor.js";
import { labFeatureEnabled } from "../../lab/store.js";
import { createBrainSourceFence } from "../source-exclusion.js";
import { cueKey, knowledgeCueLookup, routingTerms } from "./cue-index.js";
import { projectionId } from "./document-context.js";
import { inspectIndexLeads, type IndexLead } from "./index-inspection-leads.js";
import { isHistoricalKnowledgeOwner } from "./owner-maintenance.js";
import { knowledgeLookup, withKnowledgeLookups } from "./read-lookups.js";
import { isClaimIdentifier } from "./references.js";
import { knowledgeDocumentsReadable } from "./retrieval-fence.js";
import { cuePrefix } from "./routing-terms.js";
import { KNOWLEDGE_SOURCE_ID } from "./source-meta.js";
import { knowledgeHash } from "./storage-validation.js";
import { inspectionDependencies, prepareInspectionEvidence } from "./verification-visibility.js";
import { provisionalWording, unresolvedForRouting } from "./world-routing.js";
import type { KnowledgeClaim, KnowledgeValidity } from "./types.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
const WINDOW = 24;
const QUERY_TERMS = 12;
const INDEX_KINDS = ["wiki", "loop", "doc_annotation", "person_annotation"] as const;
type IndexKind = (typeof INDEX_KINDS)[number];

export interface IndexInspectionOptions {
  view?: "all" | "questions" | "pending" | "leads";
  kind?: IndexKind;
  q?: string;
  id?: string;
  cursor?: string;
  limit?: number;
}

interface IndexClaim extends Pick<KnowledgeClaim, "epistemicStatus" | "verification" | "modality"> {
  claimId: string;
  followUp: boolean;
  wording?: string;
  text: string;
  truncated: boolean;
  cues: string[];
}

interface IndexPage {
  id: string;
  kind: IndexKind;
  historical: boolean;
  title: string;
  revision: number;
  updatedAt: number;
  validity: KnowledgeValidity;
  state: "pending" | "indexed" | "empty";
  cueCount: number | null;
  cues: string[];
  matched: string[];
  questions: IndexClaim[];
  assertions: IndexClaim[];
  claimsTruncated: boolean;
  leads: IndexLead[];
  leadsTruncated: boolean;
  nextLeadCursor?: string;
}

export interface IndexInspection {
  items: IndexPage[];
  nextCursor: string | null;
  terms: string[];
  commonTerms: string[];
  truncated: boolean;
}

/** Validate the cursor on the HTTP side so malformed input keeps its 400
 * response even when the read is dispatched to a separate worker. */
export function indexInspectionRequest(options: IndexInspectionOptions) {
  const view = options.view ?? "all";
  const q = options.q?.trim() ?? "";
  const scope = "knowledge-index:" + knowledgeHash([view, options.kind, options.id, q]);
  const cursor = decodePageCursor(options.cursor, scope, (raw) => {
    if (!raw || typeof raw !== "object") return null;
    const { slot, mark, offset } = raw as Record<string, unknown>;
    if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot <= 0) return null;
    if (typeof mark !== "string" || mark.length !== 64) return null;
    if (
      offset !== undefined &&
      (!options.id ||
        typeof offset !== "number" ||
        !Number.isSafeInteger(offset) ||
        offset < 1 ||
        offset > 1024)
    )
      return null;
    return { slot, mark, offset };
  });
  const limit = Math.max(1, Math.min(12, options.limit ?? 8));
  return { view, kind: options.kind, q, id: options.id, limit, scope, cursor };
}
export type IndexInspectionRequest = ReturnType<typeof indexInspectionRequest>;
interface Candidate {
  id: string;
  kind: IndexKind;
  slot: number;
  updatedAt: number;
}

/** A privacy-filtered window can end on a hidden page. Never put its ID,
 * title or timestamp into a cursor. Validate a row locator before using
 * the recovered edit-time key, including after a deletion or VACUUM. */
function mark(row: Candidate) {
  return knowledgeHash([row.slot, row.id, row.updatedAt]);
}

function candidates(db: Db, request: IndexInspectionRequest, matches: Set<string> | undefined) {
  const { id, cursor, view, kind } = request;
  const count = WINDOW + 1;
  if (id) {
    if (matches && !matches.has(id)) return [];
    return db
      .prepare<[string], Candidate>(
        "SELECT id,kind,rowid slot,updated_at updatedAt FROM knowledge_nodes WHERE id=?",
      )
      .all(id);
  }
  if (view === "pending") {
    // A queued edit has no current postings to match.
    if (matches) return [];
    return db
      .prepare<[number, number], Candidate>(
        `SELECT p.node_id id,n.kind,p.ticket slot,0 updatedAt FROM knowledge_cue_pending p
         CROSS JOIN knowledge_nodes n ON n.id=p.node_id
         WHERE p.ticket>? ORDER BY p.ticket LIMIT ?`,
      )
      .all(cursor?.slot ?? 0, count);
  }
  const anchor = cursor
    ? db
        .prepare<[number], Candidate>(
          "SELECT id,kind,rowid slot,updated_at updatedAt FROM knowledge_nodes WHERE rowid=?",
        )
        .get(cursor.slot)
    : undefined;
  if (
    cursor &&
    (!anchor ||
      !INDEX_KINDS.includes(anchor.kind) ||
      (kind && kind !== anchor.kind) ||
      mark(anchor) !== cursor.mark)
  )
    return null;
  if (matches) {
    // At most 12 * 32 IDs, including any ineligible owners, before paging.
    return db
      .prepare<[string, string | null, string | null, number, number, string, number], Candidate>(
        `SELECT n.id,n.kind,n.rowid slot,n.updated_at updatedAt FROM json_each(?) hit
          CROSS JOIN knowledge_nodes n ON n.id=hit.value
          WHERE (? IS NULL OR n.kind=?) AND (n.updated_at<? OR (n.updated_at=? AND n.id>?))
          ORDER BY n.updated_at DESC,n.id LIMIT ?`,
      )
      .all(
        JSON.stringify([...matches]),
        kind ?? null,
        kind ?? null,
        anchor?.updatedAt ?? Number.MAX_SAFE_INTEGER,
        anchor?.updatedAt ?? Number.MAX_SAFE_INTEGER,
        anchor?.id ?? "",
        count,
      );
  }
  // Most recent pages first. The remaining indexed records have their
  // own (kind,id) tree. Seek into each kind, without a full-table sort.
  const rows: Candidate[] = [];
  for (const group of INDEX_KINDS.slice(anchor ? INDEX_KINDS.indexOf(anchor.kind) : 0)) {
    if (kind && group !== kind) continue;
    if (group === "wiki") rows.push(...latestPages(db, anchor, count));
    else
      rows.push(
        ...db
          .prepare<[string, string, number], Candidate>(
            `SELECT id,kind,rowid slot,updated_at updatedAt FROM knowledge_nodes
        WHERE kind=? AND id>? ORDER BY id LIMIT ?`,
          )
          .all(group, anchor?.kind === group ? anchor.id : "", count - rows.length),
      );
    if (rows.length >= count) break;
  }
  return rows;
}

function latestPages(db: Db, anchor: Candidate | undefined, count: number) {
  // Two seeks preserve the mixed descending/ascending key, including a
  // large import where every page received exactly the same timestamp.
  const recent = `SELECT id,kind,rowid slot,updated_at updatedAt
    FROM knowledge_nodes INDEXED BY knowledge_wiki_recency WHERE kind='wiki'`;
  const same = anchor
    ? db
        .prepare<[number, string, number], Candidate>(
          `${recent} AND updated_at=? AND id>? ORDER BY updated_at DESC,id LIMIT ?`,
        )
        .all(anchor.updatedAt, anchor.id, count)
    : [];
  if (same.length === count) return same;
  const earlier = db
    .prepare<[number, number], Candidate>(
      `${recent} AND updated_at<? ORDER BY updated_at DESC,id LIMIT ?`,
    )
    .all(anchor?.updatedAt ?? Number.MAX_SAFE_INTEGER, count - same.length);
  return same.concat(earlier);
}

/** The projection fence checks effective validity. Before returning any
 * prose, also check exclusions, context links and pending removals that
 * may still be waiting for the next invalidation pass. */
function readablePage(db: Db, { id, kind }: Candidate, visible: (id: string) => boolean) {
  if (!isClaimIdentifier(id) || !INDEX_KINDS.includes(kind)) return;
  const documentId = projectionId(db, id, "nested");
  if (
    !documentId ||
    !knowledgeDocumentsReadable(db, [{ documentId }], "page-hint")[0] ||
    !visible(id)
  )
    return;
  return knowledgeLookup<
    [string, string],
    {
      id: string;
      title: string;
      revision: number;
      updatedAt: number;
      validity: KnowledgeValidity;
      pending: number;
    }
  >(
    db,
    `SELECT n.id,substr(n.title,1,4096) title,n.revision,n.updated_at updatedAt,
        json_extract(d.metadata,'$.extra.knowledgeValidity') validity,
        EXISTS(SELECT 1 FROM knowledge_cue_pending WHERE node_id=n.id) pending
       FROM knowledge_nodes n JOIN documents d ON d.id=? WHERE n.id=?`,
  ).get(documentId, id);
}

/** The stored posting is per page. Re-tokenize only the same title and
 * priority spans used during publication. Report shared words, never
 * attribute a posting to the one claim that supposedly caused it. */
function inspectPage(
  db: Db,
  candidate: Candidate,
  evidence: ReturnType<typeof prepareInspectionEvidence>,
  visible: (id: string) => boolean,
  request: IndexInspectionRequest,
  terms: string[],
): IndexPage | undefined | null {
  const { id, kind } = candidate;
  if (request.kind && request.kind !== kind) return;
  const page = readablePage(db, candidate, visible);
  if (!page || (request.view === "pending" && !page.pending)) return;
  const keys = new Set(
    page.pending
      ? []
      : knowledgeLookup<[string], { key: string }>(
          db,
          `SELECT lower(hex(term)) AS key FROM knowledge_cues WHERE owner_key=(
            SELECT owner_key FROM knowledge_cue_owners WHERE node_id=?) LIMIT 48`,
        )
          .all(id)
          .map((row) => row.key),
  );
  const { pending, ...header } = page;
  const item: IndexPage = {
    ...header,
    kind,
    historical: isHistoricalKnowledgeOwner(db, { id, kind, ownerId: id, canonicalFields: {} }, 0),
    title: page.validity === "current" ? page.title : "",
    state: pending ? "pending" : keys.size ? "indexed" : "empty",
    cueCount: pending ? null : keys.size,
    cues: [],
    matched: [],
    questions: [],
    assertions: [],
    claimsTruncated: false,
    leads: [],
    leadsTruncated: false,
  };
  if (page.validity !== "current")
    return !request.q && (request.view === "all" || request.view === "pending") ? item : undefined;
  const detail = !!request.id;
  const words = (text: string) =>
    keys.size ? routingTerms(text).filter((term) => keys.has(cueKey(term))) : [];
  const found = new Set(words(page.title));
  const claims = knowledgeLookup<
    [string],
    Omit<IndexClaim, "cues" | "truncated" | "followUp"> & { clipped: number }
  >(
    db,
    `SELECT id claimId,substr(text,1,768) text,length(text)>768 clipped,
        modality,epistemic_status epistemicStatus,verification
       FROM knowledge_claims WHERE node_id=?
       ORDER BY (modality='question' OR epistemic_status!='asserted') DESC,span_start LIMIT 49`,
  ).all(id);
  item.claimsTruncated = claims.length > 48;
  for (const { clipped, ...claim } of claims.slice(0, 48)) {
    if (claim.verification === "stale") {
      item.claimsTruncated = true;
      continue;
    }
    const cues = words(claim.text);
    for (const term of cues) found.add(term);
    const question = claim.modality === "question" && claim.epistemicStatus === "unsupported";
    const rows = question ? item.questions : item.assertions;
    const followUp =
      !question && unresolvedForRouting(claim.text, claim.modality, claim.epistemicStatus);
    const wording = followUp ? provisionalWording(claim.text) : undefined;
    rows.push({ ...claim, cues, followUp, ...(wording && { wording }), truncated: !!clipped });
  }
  item.cues = [...found];
  item.matched = terms.filter((term) => found.has(term));
  if (request.q && !item.matched.length) return;
  if (
    request.view === "questions" &&
    !item.questions.length &&
    !item.assertions.some((row) => row.followUp)
  )
    return;
  const matches = inspectIndexLeads(db, evidence, id, page.revision, request);
  if (!matches) return null;
  Object.assign(item, matches);
  if (request.view === "leads" && !item.leads.length && !item.leadsTruncated) return;
  // Keep the matching or routed claim beside its clue on a compact card.
  // The detail read preserves the indexer's original priority order.
  if (!detail) {
    const priority = (row: IndexClaim) =>
      4 * Number(row.cues.some((term) => item.matched.includes(term))) +
      2 * Number(request.view === "questions" && row.followUp) +
      Number(item.leads.some((lead) => lead.claimId === row.claimId));
    for (const rows of [item.questions, item.assertions]) {
      if (rows.length <= 3) continue;
      rows.sort((a, b) => priority(b) - priority(a)).splice(3);
      item.claimsTruncated = true;
    }
  }
  return item;
}

/** Read the actual inverted index in a single snapshot. Search shows term
 * membership, not the router's later ranking or evidence decisions. */
export function readKnowledgeQuestionIndex(
  db: Db,
  request: IndexInspectionRequest,
  excludedSources: readonly string[],
): IndexInspection | null {
  return db.transaction(() => withKnowledgeLookups(db, inspect))();

  function inspect(): IndexInspection | null {
    const fence = createBrainSourceFence(db, () => excludedSources);
    const result: IndexInspection = {
      items: [],
      nextCursor: null,
      terms: [],
      commonTerms: [],
      truncated: false,
    };
    if (fence.excludesSource(KNOWLEDGE_SOURCE_ID)) return result;
    const matches = request.q ? new Set<string>() : undefined;
    if (matches) {
      const terms = routingTerms(cuePrefix(request.q, 1024));
      const lookup = knowledgeCueLookup(db);
      result.truncated = request.q.length > 1024 || terms.length > QUERY_TERMS;
      for (const term of terms.slice(0, QUERY_TERMS)) {
        const hits = lookup(term);
        if (hits.length > 32) result.commonTerms.push(term);
        else {
          result.terms.push(term);
          for (const id of hits) matches.add(id);
        }
      }
    }
    const rows = candidates(db, request, matches);
    if (!rows) return null;
    const evidence = prepareInspectionEvidence(db, fence);
    let retryCandidate = false;
    const visible = inspectionDependencies(
      db,
      fence,
      labFeatureEnabled(db, "tasks"),
      256,
      (id) => !!evidence(id),
      (scope) => {
        result.truncated = true;
        retryCandidate = scope === "snapshot";
      },
    );
    for (const [index, row] of rows.slice(0, WINDOW).entries()) {
      const item = inspectPage(db, row, evidence, visible, request, result.terms);
      if (item === null) return null;
      // A prior candidate used part of this read's allowance. Leave the
      // current row for the next request, even at the very end of the list.
      if (retryCandidate) {
        const previous = rows[index - 1]!;
        result.nextCursor = encodePageCursor(request.scope, {
          slot: previous.slot,
          mark: mark(previous),
        });
        break;
      }
      if (item) result.items.push(item);
      if (result.items.length < request.limit && index + 1 < WINDOW) continue;
      if (index + 1 < rows.length) {
        result.nextCursor = encodePageCursor(request.scope, { slot: row.slot, mark: mark(row) });
        if (result.items.length < request.limit) result.truncated = true;
      }
      break;
    }
    return result;
  }
}

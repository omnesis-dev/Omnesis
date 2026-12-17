// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isCognitionAuthoredDocument } from "../brain/cognition-authored.js";
import { isBrainExcludedSource } from "../brain/source-exclusion.js";
import { DOCUMENTS_SOURCE_CREATED_REVISION_INDEX } from "../data/migration-208-documents-source-created-revision-index.js";
import { sourceMatchesAnyPrefix } from "../data/source-addressing.js";
import { directReadPort, type ReadPort } from "../scheduler/read-port.js";
import type { Db } from "../data/types.js";

// A search is a recent, bounded sample. Absence from that sample cannot prove absence.
const MAX_CANDIDATES = 512;
const MAX_RESULTS = 8;
const MAX_TEXT = 8_000;
const query = z.object({ query: z.string().trim().min(1).max(256) }).strict();
const byId = z.object({ id: z.string().min(1).max(256) }).strict();
const callSchema = z.discriminatedUnion("tool", [
  z.object({
    tool: z.literal("search"),
    args: query.extend({ match: z.enum(["phrase", "all"]).optional() }),
  }),
  z.object({ tool: z.literal("open_document"), args: byId }),
  z.object({ tool: z.literal("find_people"), args: query }),
  z.object({ tool: z.literal("related"), args: byId }),
  z.object({
    tool: z.literal("analytics"),
    args: z.object({ group_by: z.enum(["day", "source"]) }).strict(),
  }),
]);
export type Call = z.infer<typeof callSchema>;

export interface Scope {
  readonly sinceMs: number;
  readonly untilMs: number;
  readonly sources?: readonly string[];
  readonly maxDocuments: number;
}
export interface ToolReply {
  document_ids: string[];
  rows: Record<string, string | number>[];
  partial: boolean;
}
interface DocumentRow {
  id: string;
  source: string;
  title: string;
  created: string;
  modified: string;
  ingested: string;
  updated: string;
  kind: string | null;
}

/**
 * Seek each source once and use its covering date index. An unrelated busy
 * source cannot consume the whole search window of a narrowly scoped Watch.
 * The sample and the number of account seeks are both bounded.
 */
function recentCandidates(db: Db, scope: Scope, excluded: readonly string[]) {
  const nextSource = db.prepare<[string], { source_id: string }>(
    "SELECT source_id FROM documents INDEXED BY idx_documents_source_id WHERE source_id > ? ORDER BY source_id LIMIT 1",
  );
  const candidates = db.prepare<[string, string, string, number], { id: string; at: string }>(
    `SELECT id, source_created_at AS at FROM documents INDEXED BY ${DOCUMENTS_SOURCE_CREATED_REVISION_INDEX}
     WHERE source_id = ? AND source_created_at >= ? AND source_created_at <= ?
     ORDER BY source_created_at DESC, id DESC LIMIT ?`,
  );
  const since = new Date(scope.sinceMs).toISOString();
  const until = new Date(scope.untilMs).toISOString();
  const recent: { id: string; at: string }[] = [];
  let cursor = "";
  for (let account = 0; account < 256; account++) {
    const source = nextSource.get(cursor)?.source_id;
    if (!source) break;
    cursor = source;
    if (
      isCognitionAuthoredDocument(source) ||
      isBrainExcludedSource(excluded, source) ||
      (scope.sources && !sourceMatchesAnyPrefix(source, scope.sources))
    )
      continue;
    recent.push(...candidates.all(source, since, until, MAX_CANDIDATES));
    recent.sort((a, b) => (a.at === b.at ? 0 : a.at > b.at ? -1 : 1));
    if (recent.length > MAX_CANDIDATES) recent.length = MAX_CANDIDATES;
  }
  return recent;
}

/**
 * One SQLite read snapshot for both the membership check and the words.
 * Even a model-supplied id, and both ends of a link, must pass the same
 * check. Each subsequent tool call checks the current revision again.
 */
function readTool(
  db: Db,
  call: Call,
  scope: Scope,
  prior: string[],
  excluded: readonly string[],
): ToolReply {
  const { sinceMs, untilMs, maxDocuments } = scope;
  const read = db.prepare<[string], DocumentRow>(
    `SELECT id, source_id AS source, substr(title,1,256) AS title,
            source_created_at AS created, source_updated_at AS modified,
            ingested_at AS ingested, updated_at AS updated,
            json_extract(metadata,'$.documentType') AS kind
       FROM documents WHERE id = ? AND json_valid(metadata)`,
  );
  const outside = db.prepare<[string, number, number]>(
    "SELECT 1 FROM document_items WHERE document_id = ? AND (at_ms < ? OR at_ms > ?) LIMIT 1",
  );
  const eligible = (id: string) => {
    const doc = read.get(id);
    if (
      !doc ||
      isCognitionAuthoredDocument(doc.source, doc.kind) ||
      isBrainExcludedSource(excluded, doc.source) ||
      (scope.sources && !sourceMatchesAnyPrefix(doc.source, scope.sources))
    )
      return;
    const created = Date.parse(doc.created);
    if (!(
      created >= sinceMs &&
      created <= untilMs &&
      Date.parse(doc.modified) <= untilMs &&
      Date.parse(doc.ingested) <= untilMs &&
      Date.parse(doc.updated) <= untilMs
    ))
      return;
    // The document may be a container. A single out-of-window item makes
    // the whole body unavailable, including for literal search.
    if (outside.get(id, sinceMs, untilMs)) return;
    return doc;
  };
  const ids = new Set<string>();
  const seen = new Set(prior);
  const rows: ToolReply["rows"] = [];
  const reply = (partial = true): ToolReply => ({
    document_ids: rows.length ? [...ids] : [],
    rows,
    partial,
  });
  const take = (id: string) => {
    if (!seen.has(id) && seen.size >= maxDocuments) return false;
    seen.add(id);
    ids.add(id);
    return true;
  };
  const body = db.prepare<[number, string], { text: string }>(
    "SELECT substr(content,1,?) AS text FROM documents WHERE id = ?",
  );
  const summary = ({ id, title, source, created }: DocumentRow) => ({ id, title, source, created });
  if (call.tool === "open_document") {
    const doc = eligible(call.args.id);
    if (!doc || !take(doc.id)) return reply();
    const { text } = body.get(MAX_TEXT + 1, doc.id)!;
    rows.push({ ...summary(doc), text: text.slice(0, MAX_TEXT) });
    return reply(text.length > MAX_TEXT);
  }

  const groups = new Map<string, number>();
  let candidates: { id: string }[];
  if (call.tool === "related") {
    const origin = eligible(call.args.id);
    if (!origin || !take(origin.id)) return reply();
    // Bound each direction independently. Never return raw or unresolved targets.
    const links = db
      .prepare<
        [string, number, string, number],
        { id: string; created_at: string; resolved_at: string | null }
      >(
        `SELECT * FROM (SELECT target_doc_id AS id,created_at,resolved_at FROM document_links INDEXED BY idx_document_links_source
                       WHERE source_doc_id = ? LIMIT ?)
       UNION ALL SELECT * FROM (SELECT source_doc_id AS id,created_at,resolved_at FROM document_links INDEXED BY idx_document_links_target
                       WHERE target_doc_id = ? LIMIT ?)`,
      )
      .all(origin.id, MAX_CANDIDATES / 2, origin.id, MAX_CANDIDATES / 2);
    candidates = links.filter(
      (link) =>
        link.id &&
        link.id !== origin.id &&
        Date.parse(link.created_at) <= untilMs &&
        (!link.resolved_at || Date.parse(link.resolved_at) <= untilMs),
    );
  } else {
    candidates = recentCandidates(db, scope, excluded);
  }
  const people = db.prepare<[string], { id: string; name: string; updated: string }>(
    `SELECT p.id,substr(p.canonical_name,1,256) AS name,p.updated_at AS updated
       FROM document_people AS dp CROSS JOIN people AS p ON p.id = dp.person_id
      WHERE dp.document_id = ? AND p.merged_into IS NULL LIMIT 32`,
  );
  // Keep the default literal contract. For explicit multi-term searches
  // require every term in this one permitted document. No regex or SQL from
  // the model, and the same source, time and document limits in both modes.
  const terms =
    call.tool === "search" && call.args.match === "all"
      ? [...new Set(call.args.query.toLowerCase().split(/\s+/u))]
      : [];
  if (terms.length > 12) throw new Error("Use at most 12 search terms");
  for (const { id } of candidates) {
    if (ids.has(id) || (!seen.has(id) && seen.size >= maxDocuments)) continue;
    const doc = eligible(id);
    if (!doc) continue;
    if (call.tool === "analytics") {
      const key =
        call.args.group_by === "day"
          ? new Date(doc.created).toISOString().slice(0, 10)
          : doc.source;
      groups.set(key, (groups.get(key) ?? 0) + 1);
    } else if (call.tool === "related") {
      rows.push(summary(doc));
    } else {
      const needle = call.args.query.toLowerCase();
      const text = doc.title + "\n" + body.get(MAX_TEXT, id)!.text;
      const folded = text.toLowerCase();
      if (terms.length ? !terms.every((term) => folded.includes(term)) : !folded.includes(needle))
        continue;
      if (call.tool === "search") {
        const start = Math.max(0, folded.indexOf(terms[0] ?? needle) - 80);
        rows.push({ ...summary(doc), excerpt: text.slice(start, start + 384) });
      } else {
        // A global people entry may have been learned elsewhere. Only
        // disclose a name that also occurs in this permitted document.
        const match = people
          .all(id)
          .find(
            (p) =>
              Date.parse(p.updated) <= untilMs &&
              p.name.toLowerCase().includes(needle) &&
              folded.includes(p.name.toLowerCase()),
          );
        if (!match) continue;
        rows.push({ id: match.id, name: match.name, document_id: id });
      }
    }
    take(id);
    if (rows.length >= MAX_RESULTS) break;
  }
  for (const [group, count] of groups) rows.push({ group, count });
  return reply();
}

export const INVESTIGATION_READS = {
  watchInvestigation(
    db: Db,
    call: Call,
    scope: Scope,
    prior: string[],
    excluded: readonly string[],
  ) {
    return db.transaction(() => readTool(db, call, scope, prior, excluded))();
  },
};
export type InvestigationReads = ReadPort<typeof INVESTIGATION_READS>;

/** One distinct-document allowance shared by all calls of one investigation. */
export function createInvestigationTools(
  db: Db,
  reads: InvestigationReads = directReadPort(INVESTIGATION_READS, db),
  exclusions: () => readonly string[] = () => [],
) {
  return ({ sinceMs, untilMs, sources, maxDocuments }: Scope) => {
    const scope = { sinceMs, untilMs, maxDocuments, ...(sources ? { sources: [...sources] } : {}) };
    if (
      !Number.isSafeInteger(scope.maxDocuments) ||
      scope.maxDocuments < 1 ||
      scope.maxDocuments > 100 ||
      !Number.isSafeInteger(scope.sinceMs) ||
      !Number.isSafeInteger(scope.untilMs) ||
      scope.sinceMs > scope.untilMs
    )
      throw new Error("Invalid investigation scope");
    // The transcript is cumulative. A narrowing policy must discard the
    // whole run before another prompt can replay an earlier tool result.
    const excluded = [...exclusions()];
    const checkAccess = () => {
      if (exclusions().some((entry) => !excluded.includes(entry)))
        throw new Error("Investigation access changed");
    };
    const seen = new Set<string>();
    let busy = false;
    return async (tool: string, args: unknown): Promise<ToolReply> => {
      const call = callSchema.safeParse({ tool, args });
      if (!call.success || busy) throw new Error("Invalid investigation tool call");
      busy = true;
      try {
        checkAccess();
        const result = await reads.watchInvestigation(call.data, scope, [...seen], excluded);
        checkAccess();
        for (const id of result.document_ids) seen.add(id);
        return result;
      } finally {
        busy = false;
      }
    };
  };
}

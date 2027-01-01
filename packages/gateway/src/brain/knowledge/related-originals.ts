// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readCaptionVisibility } from "../../data/document-captions.js";
import { boundedOriginalHeaderSql, isCognitionAuthoredDocument } from "../cognition-authored.js";
import { focusClaimGroups, MAX_KNOWLEDGE_FOCUS_CHARS } from "./document-context-focus.js";
import { topicRoute, type TopicRoute } from "./topic-originals.js";
import { messageReplies } from "./message-replies.js";
import { originalBridge, type OriginalPath } from "./original-bridge.js";
import { rankPageCues } from "./page-directory.js";
import { knowledgeLookup } from "./read-lookups.js";
import { joinedKnowledgeSourceRevisionSql } from "./source-revision.js";
import { knowledgeNodeFences } from "./storage-fence.js";
import { unsuppressedOriginalSql } from "./storage-source-fence.js";
import type { DocRef } from "@omnesis/core";
import type Database from "better-sqlite3";

const edges = [
  "replies-to",
  "succeeds",
  "part-of-thread",
  "calendar-event",
  "contains",
  "accompanies",
] as const;
export const MAX_ORIGINAL_SEEDS = 3;
const EDGE_WINDOW = 4;
// A six-source claim has five peers after the seed. A popular thread
// cannot take this last slot, reserved for completing a group.
export const MAX_RELATED = 5;
export const MAX_CLAIM_LEADS = 6;
export interface RecallFocus {
  question: string;
  at: number;
  /** A direct read can seek a missing premise. Page cues requested by
   * includeLeads are separate, unopened alternatives like survey hits. */
  direct?: { candidates: string[]; compare?: true; topic?: true; leadQuery?: string };
}
export type LinkedOriginal = (
  | { from: string; edge: (typeof edges)[number] | "co-support" }
  | { edge: "claim"; from?: never }
  | { edge: "topic"; from: string; route: TopicRoute; snapshot: string }
  | ({ edge: "mention"; snapshot: string } & OriginalPath)
) & {
  ref: DocRef;
  /** Complete all-of groups. Each member is this seed or one of its returned links. */
  joint?: string[][];
};
export type RelatedOriginals = (
  ids: string[],
  focus: RecallFocus | undefined,
  signal: AbortSignal,
) => Promise<LinkedOriginal[]>;

/** A constant number of indexed seeks per id. Catch removals even while
 * their document rows await cleanup, and include the source identity so
 * a moved document cannot inherit another record's read authority. */
function originalLookup(db: Database.Database) {
  const source = knowledgeLookup<
    [string],
    {
      source: string;
      kind: string | null;
      title: string | null;
      created: string | null;
      revision: string;
    }
  >(
    db,
    `SELECT d.source_id source,json_extract(d.metadata,'$.documentType') kind,substr(d.title,1,192) title,
       d.source_created_at created,${joinedKnowledgeSourceRevisionSql()} revision
      FROM documents d LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
     WHERE d.id=? AND COALESCE(r.deleted,0)=0
       AND ${boundedOriginalHeaderSql}
       AND NOT EXISTS(SELECT 1 FROM removed_sources WHERE id=d.source_id)
       AND ${unsuppressedOriginalSql}`,
  );
  return (id: string) => {
    if (id.startsWith("wiki:")) return;
    const row = source.get(id);
    return row && !isCognitionAuthoredDocument(row.source, row.kind) ? row : undefined;
  };
}

/** Deduplicate only within this synchronous snapshot. Delivery must perform
 * a fresh lookup after every asynchronous search or document read. */
export function liveOriginals(db: Database.Database, ids: readonly string[]) {
  const read = originalLookup(db);
  const collect = () => {
    const rows = new Map<string, NonNullable<ReturnType<typeof read>>>();
    for (const id of new Set(ids)) {
      const row = read(id);
      if (row) rows.set(id, row);
    }
    return rows;
  };
  return db.inTransaction ? collect() : db.transaction(collect)();
}

export function originalSnapshot(db: Database.Database, ids: readonly string[]): string | null {
  const capture = () => {
    const live = liveOriginals(db, ids);
    const captions = readCaptionVisibility(db, live.keys());
    // A repeated hit occupies its own position but shares this read's eligibility check.
    const rows = ids.map((id) => {
      const row = live.get(id);
      return (
        row && {
          ...row,
          captioned: Number(captions.has(id)),
          captionVisible: captions.get(id) ?? false,
        }
      );
    });
    return rows.every(Boolean) ? JSON.stringify(rows) : null;
  };
  return db.inTransaction ? capture() : db.transaction(capture)();
}

/** An original can be named together with another original by a wiki
 * claim. This gives us a lookup hint, never a proof or text to quote.
 * This grouping stays on the same assertion. A survey can look up other
 * independently eligible assertions, never nested claims or loop projections.
 * Bound both reverse lookup and forward fan-out before eligibility checks. */
function sharedEvidence(
  db: Database.Database,
  read: ReturnType<typeof originalLookup>,
  check?: () => void,
) {
  // Only support can lead to a peer. Keep newer context links out of the
  // reverse window, then check every relation on the selected claim below.
  const anchors = db.prepare<[string, number], { node_id: string; claim_id: string }>(
    `SELECT node_id,claim_id FROM knowledge_dependencies INDEXED BY knowledge_source_support
      WHERE target_kind='source' AND target_id=? AND relation='supports'
      ORDER BY rowid DESC LIMIT ?`,
  );
  const eligible = db.prepare<[string, string], { logic: string }>(
    `SELECT c.support_logic AS logic FROM knowledge_nodes n JOIN knowledge_claims c ON c.node_id=n.id
      WHERE n.id=? AND c.id=? AND n.kind='wiki' AND n.validity='current'
        AND json_extract(n.fields_json,'$.withdrawn') IS NOT 1 AND c.parent_id IS NULL
        AND c.epistemic_status='asserted' AND c.verification IN ('unverified','verified')`,
  );
  const support = db.prepare<[string, string], { id: string; kind: string; relation: string }>(
    "SELECT target_id id,target_kind kind,relation FROM knowledge_dependencies WHERE node_id=? AND claim_id=? LIMIT 7",
  );
  function current(candidates: { node_id: string; claim_id: string }[], min: number) {
    const groups = candidates.flatMap(({ node_id, claim_id }) => {
      check?.();
      const claim = eligible.get(node_id, claim_id);
      if (!claim) return [];
      const rows = support.all(node_id, claim_id);
      if (
        rows.length < min ||
        rows.length > 6 ||
        rows.some((r) => r.kind !== "source" || r.relation !== "supports" || !read(r.id))
      )
        return [];
      return [
        {
          id: node_id,
          selector: { kind: "claim" as const, id: claim_id },
          joint: claim.logic === "all",
          ids: rows.map((r) => r.id),
        },
      ];
    });
    check?.();
    const fences = knowledgeNodeFences(db, groups);
    return groups.filter((_, i) => !fences[i]!.hidden && !fences[i]!.stale);
  }
  // Gather hints only from the exact current assertion naming a leading
  // original. No recursive widening, even when another hit uses the same page.
  const linked = new Map<string, Set<string>>();
  return {
    together(from: string, survey: boolean) {
      const groups = current(anchors.all(from, EDGE_WINDOW), survey ? 1 : 2);
      if (survey) {
        for (const group of groups) {
          if (!group.ids.includes(from)) continue;
          const matches = linked.get(group.id) ?? new Set<string>();
          matches.add(group.selector.id);
          linked.set(group.id, matches);
        }
      }
      return groups.filter((g) => g.ids.length >= 2);
    },
    // A question can name a fact using the page's vocabulary even if
    // none of the first search hits was cited by that fact. Recover the
    // underlying records only, with the same proof and visibility fences.
    focused({ question, at, direct }: RecallFocus, seeds: readonly string[]) {
      const query = (direct?.leadQuery ?? question).slice(0, MAX_KNOWLEDGE_FOCUS_CHARS);
      const candidates = [...new Set([...linked.keys(), ...rankPageCues(db, query, [], check)])];
      if (!candidates.length) return [];
      check?.();
      const nodes = db
        .prepare<[string], { id: string }>(
          `
        SELECT n.id FROM json_each(?) wanted CROSS JOIN knowledge_nodes n ON n.id=wanted.value
        WHERE n.kind='wiki' AND n.validity='current' AND json_extract(n.fields_json,'$.withdrawn') IS NOT 1
          AND NOT EXISTS(SELECT 1 FROM knowledge_cue_pending p WHERE p.node_id=n.id)
        ORDER BY wanted.key LIMIT 2`,
        )
        .all(JSON.stringify(candidates));
      // A leading hit can supply the name of an object or its alias even
      // when the question uses neither. Expand only inside the same page.
      const phrase = db.prepare<[string, string], { excerpt: string }>(
        "SELECT substr(text,1,180) excerpt FROM knowledge_claims WHERE node_id=? AND id=?",
      );
      const selected = nodes.flatMap(({ id: node_id }) => {
        check?.();
        const examples = [...(linked.get(node_id) ?? [])]
          .slice(0, 3)
          .map((id) => phrase.get(node_id, id)!.excerpt);
        const focus = [query, ...examples].join(" ");
        return focusClaimGroups(db, node_id, focus, at, 14, false, 2, check).ids.map(
          (claim_id) => ({ node_id, claim_id }),
        );
      });
      // Rank by how early a record arises in these matches. Appearing
      // in more than one matters for navigation only, never for truth.
      const scores = new Map<string, number>();
      for (const [i, g] of current(selected, 1).entries()) {
        for (const id of g.ids) {
          if (!seeds.includes(id)) scores.set(id, (scores.get(id) ?? 0) + 1 / (3 + i));
        }
      }
      return [...scores].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    },
  };
}

/** Owner-only reader worker. Follow one resolved structural link or a single
 * jointly supported clause. Bound work *before* reading
 * metadata. Each (endpoint, link_type) index ends in the link rowid so even
 * a very popular thread needs only two small reverse seeks per edge kind.
 * Within those windows prefer the most recent source date. These pointers
 * still require an authorized document fetch to deliver or cite anything. */
export function relatedOriginals(
  db: Database.Database,
  ids: string[],
  focus?: RecallFocus,
  check?: () => void,
): LinkedOriginal[] {
  // Read the grouping, every source version and the returned metadata in
  // the same snapshot. The caller separately rechecks the delivered reads.
  return db.transaction(() => readRelated(db, ids, focus, check))();
}
function readRelated(
  db: Database.Database,
  ids: string[],
  focus?: RecallFocus,
  check?: () => void,
) {
  const lookup = originalLookup(db);
  const cache = new Map<string, ReturnType<typeof lookup>>();
  function source(id: string) {
    check?.();
    if (!cache.has(id)) cache.set(id, lookup(id));
    return cache.get(id);
  }
  const inbound = db.prepare<[string, string, number], { id: string }>(
    "SELECT source_doc_id id FROM document_links WHERE target_doc_id=? AND link_type=? ORDER BY document_links.id DESC LIMIT ?",
  );
  const outbound = db.prepare<[string, string, number], { id: string | null }>(
    "SELECT target_doc_id id FROM document_links WHERE source_doc_id=? AND link_type=? ORDER BY document_links.id DESC LIMIT ?",
  );
  const evidence = sharedEvidence(db, source, check);
  const suggest = !!focus && (!focus.direct || !!focus.direct.leadQuery);
  const links: LinkedOriginal[] = [];
  function ref(id: string): DocRef | undefined {
    const doc = source(id);
    if (!doc) return;
    const ts = Date.parse(doc.created ?? "");
    return {
      documentId: id,
      sourceId: doc.source,
      sourceType: doc.source.split(":", 1)[0]!,
      title: doc.title ?? undefined,
      documentType: doc.kind ?? undefined,
      ...(Number.isFinite(ts) ? { ts } : {}),
    };
  }
  for (const from of new Set(ids.slice(0, MAX_ORIGINAL_SEEDS))) {
    const origin = source(from);
    if (!origin) continue;
    const selected = new Map<string, LinkedOriginal>();
    function link(
      id: string | null,
      edge: Exclude<LinkedOriginal["edge"], "claim" | "mention" | "topic">,
    ): LinkedOriginal | undefined {
      if (!id || id === from || selected.has(id)) return;
      const target = ref(id);
      return target && { from, edge, ref: target };
    }
    function append(ranked: LinkedOriginal[], limit: number) {
      for (const hit of ranked.sort(
        (a, b) =>
          (b.ref.ts ?? 0) - (a.ref.ts ?? 0) || a.ref.documentId.localeCompare(b.ref.documentId),
      )) {
        if (selected.size >= limit) break;
        selected.set(hit.ref.documentId, hit);
      }
    }
    for (const edge of edges) {
      check?.();
      const peers = [
        ...(edge === "replies-to"
          ? messageReplies(db, origin.source, from, check).map(({ documentId }) => ({
              id: documentId,
            }))
          : []),
        ...inbound.all(from, edge, EDGE_WINDOW),
        ...outbound.all(from, edge, EDGE_WINDOW),
      ];
      append(
        peers.flatMap(({ id }) => link(id, edge) ?? []),
        EDGE_WINDOW,
      );
      if (selected.size === EDGE_WINDOW) break;
    }
    // Never label the visible half of a joint claim a complete group.
    // Alternative witnesses do not compete with a joint claim for space.
    const alternatives: LinkedOriginal[] = [];
    check?.();
    for (const group of evidence.together(from, suggest)) {
      const peers = group.ids.flatMap((id) => link(id, "co-support") ?? []);
      if (!group.joint) {
        alternatives.push(...peers);
        continue;
      }
      if (selected.size + peers.length > MAX_RELATED) continue;
      append(peers, MAX_RELATED);
      const carrier = group.ids.find((id) => id !== from);
      if (carrier && group.ids.every((id) => id === from || selected.has(id))) {
        const member = selected.get(carrier)!;
        (member.joint ??= []).push(group.ids);
      }
    }
    append(
      alternatives.filter((hit) => !selected.has(hit.ref.documentId)),
      EDGE_WINDOW,
    );
    links.push(...selected.values());
  }
  if (focus?.direct) {
    if (links.length < MAX_ORIGINAL_SEEDS * MAX_RELATED) {
      const path = originalBridge(
        db,
        ids.slice(0, MAX_ORIGINAL_SEEDS),
        focus.question,
        focus.direct.candidates,
        ref,
        check,
        focus.direct.compare,
      );
      if (path) {
        const chain = [path.from, ...(path.via ? [path.via.documentId] : []), path.ref.documentId];
        const snapshot = originalSnapshot(db, path.alternative?.window ?? chain);
        if (snapshot) links.push({ edge: "mention", ...path, snapshot });
      }
    }
    const from = ids[0];
    if (!links.length && from && focus.direct.topic) {
      check?.();
      const seed = ref(from);
      const route = seed && topicRoute(db, from, focus.question, focus.at, check);
      if (seed && route) {
        const snapshot = originalSnapshot(db, route.sources);
        if (snapshot) links.push({ edge: "topic", from, route, snapshot, ref: seed });
      }
    }
  }
  if (suggest) {
    check?.();
    const leads = evidence
      .focused(focus, ids.slice(0, MAX_ORIGINAL_SEEDS))
      .slice(0, MAX_CLAIM_LEADS);
    for (const id of leads) {
      const original = ref(id);
      if (original) links.push({ edge: "claim", ref: original });
    }
  }
  return links;
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { OMNESIS_CHAT_SOURCE_ID } from "../../sources/omnesis-chat/ids.js";
import { recentRetrievalOutcomes } from "../../sources/omnesis-chat/retrieval-outcomes.js";
import { boundedOriginalHeaderSql, isCognitionAuthoredDocument } from "../cognition-authored.js";
import {
  isDistinctRoutingReference,
  isRoutingReference,
  routingReferences,
  routingTerms,
} from "../knowledge/routing-terms.js";
import { wordOverlap } from "../interest/lookup.js";
import { originalVisibilityClause } from "../knowledge/storage-source-fence.js";
import { knowledgeOwnerReadPredicate } from "../knowledge/storage-fence.js";
import { brainSourceInclusionSql, isBrainExcludedSource } from "../source-exclusion.js";
import { knowledgeSourceRevisionSql } from "../knowledge/source-revision.js";
import { staleObservationSql } from "../storage/observations.js";
import { reflectionOpenings } from "./changes.js";
import { reflectionBudget } from "./budget.js";
import type { RecentComparisons } from "./recent.js";
import type { ResolvedBrainSettings } from "../config.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
interface Sample {
  id: string;
  source: string;
  at: string;
  arrived: string | null;
  hash: string;
  revision: string;
  title: string;
  titleBytes: number;
  kind: string | null;
  harness: string | null;
}

// A short title could name a competing subject even when the term
// tokenizer drops it. Only consider blank or generic headings here.
const genericTitle =
  /^(?:re:\s*)?(?:fyi|reply|message|notice|notification|status(?: update)?|updated?)?[:.!]?$/iu;

/** Bounded index seeks in equal time slices keep one busy afternoon from
 * eclipsing the whole window. The final slice supplies an earlier baseline.
 * Filter after sampling, so an excluded stream cannot force an unbounded scan.
 * No title or search phrase is ever rendered into the prompt. */
function documents(db: Db, now: number, cfg: ResolvedBrainSettings, missedAt?: number) {
  const included = brainSourceInclusionSql(cfg.excludedSources, "d.source_id");
  // The gateway stamps ingested_at on insert and preserves it on upsert.
  // Initial inventories and rewritten rows cannot revive an unanswered request.
  const arrival =
    missedAt === undefined
      ? "NULL"
      : `CASE WHEN NOT EXISTS(SELECT 1 FROM source_inventory_documents WHERE document_id=d.id)
          AND NOT EXISTS(SELECT 1 FROM knowledge_source_revisions WHERE document_id=d.id AND generation>0)
          THEN d.ingested_at END`;
  const visible = originalVisibilityClause(db);
  const sample = (selection: string) =>
    db.prepare<string[], Sample>(
      `WITH sample AS MATERIALIZED (${selection})
     SELECT d.id,d.source_id AS source,d.source_created_at AS at,d.content_hash AS hash, ${knowledgeSourceRevisionSql()} AS revision,
       ${arrival} AS arrived,
       substr(d.title,1,240) AS title,octet_length(d.title) AS titleBytes,json_extract(d.metadata,'$.documentType') AS kind,
       json_extract(d.metadata,'$.extra.harness') AS harness
     FROM sample s CROSS JOIN documents d ON d.rowid=s.rid
     WHERE ${included.sql} AND ${boundedOriginalHeaderSql}${visible} AND NOT EXISTS(SELECT 1 FROM removed_sources WHERE id=d.source_id)
       AND NOT EXISTS(SELECT 1 FROM knowledge_source_revisions WHERE document_id=d.id AND deleted=1)`,
    );
  const read = sample(
    `SELECT rowid AS rid FROM documents INDEXED BY idx_documents_source_created_at
     WHERE source_created_at>? AND source_created_at<=?
     ORDER BY source_created_at DESC LIMIT 12`,
  );
  const seen = new Set<string>();
  const width = cfg.synthesisLookbackMs;
  const ages = [0, width / 4, width / 2, (3 * width) / 4, width, 2 * width];
  const rows = ages
    .slice(1)
    .flatMap((age, index) =>
      read.all(
        new Date(now - age).toISOString(),
        new Date(now - ages[index]!).toISOString(),
        ...included.params,
      ),
    );
  const chronological = rows.length;
  if (missedAt !== undefined) {
    // Sample the insert tail only on a miss. Rowid bounds the work, never
    // establishes arrival time. Extra rows cannot enter event comparisons.
    rows.push(
      ...sample(
        "SELECT rowid AS rid FROM documents WHERE rowid>0 ORDER BY rowid DESC LIMIT 48",
      ).all(...included.params),
    );
  }
  const unnamed = new Map<
    string,
    Pick<Sample, "id" | "source" | "revision" | "hash"> & { at: number; arrived: number }
  >();
  const named = rows
    .flatMap((row, i) => {
      if (isCognitionAuthoredDocument(row.source, row.kind) || row.harness) return [];
      if (!row.hash || seen.has(row.hash)) return [];
      const at = Date.parse(row.at);
      const arrived = row.arrived ? Date.parse(row.arrived) : NaN;
      if (!Number.isFinite(at) || at > now) return [];
      const extra = i >= chronological;
      if (extra && !(missedAt !== undefined && arrived > missedAt && arrived <= now)) return [];
      if (!extra && at <= now - 2 * width) return [];
      const subject = topic(words(row.title));
      if (subject.terms.size < 2 && (missedAt === undefined || !subject.references.length)) {
        // Retain separate records even when their contents are identical.
        // Seeing the same row via both indexes still counts only once.
        if (
          missedAt !== undefined &&
          arrived > missedAt &&
          arrived <= now &&
          Buffer.byteLength(row.title) === row.titleBytes &&
          genericTitle.test(row.title.normalize("NFKC").trim())
        )
          unnamed.set(row.id, {
            id: row.id,
            hash: row.hash,
            source: row.source,
            revision: row.revision,
            at,
            arrived,
          });
        return [];
      }
      seen.add(row.hash);
      return [
        { id: row.id, source: row.source, revision: row.revision, ...subject, at, arrived, extra },
      ];
    })
    .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  // A titled copy can point elsewhere. The result must not depend on
  // which of the title and insertion samples saw that copy first.
  for (const [id, row] of unnamed) if (seen.has(row.hash)) unnamed.delete(id);
  return { named, unnamed };
}

function words(text: string) {
  return new Set(routingTerms(text).filter((w) => /\p{L}/u.test(w) || isRoutingReference(w)));
}

// The reference scanner recognizes selected suffixes. Never promote the
// recognized part of a longer name (such as an unrecognized subpart) to
// an exact owner request.
function requestTerms(text: string) {
  const terms = words(text);
  const code = [...terms].find(isRoutingReference);
  if (!code) return terms;
  const normalized = text.normalize("NFKC").toLowerCase();
  const spelling = routingReferences(normalized).get(code);
  if (!spelling) return new Set<string>();
  const parts = normalized.split(spelling);
  const joined = parts.some(
    (s, i) =>
      (i > 0 && /^[-_/‐.][\p{L}\p{N}]/u.test(s)) ||
      (i < parts.length - 1 && /[\p{L}\p{N}][-_/‐.]$/u.test(s)),
  );
  return joined ? new Set<string>() : terms;
}

interface Topic {
  terms: Set<string>;
  references: string[];
}

function topic(terms: Set<string>): Topic {
  return { terms, references: [...terms].filter(isRoutingReference) };
}

/** Current explicit votes only. Delivered, held, ignored and silently dropped
 * items are never approvals. Do not learn from an owner whose supporting
 * documents might be out of scope. No model judges its own work here.
 * A stale finding cannot count as coverage of a corrected source. Keep
 * its explicit feedback independent of the old citations. */
function history(db: Db, now: number, cfg: ResolvedBrainSettings, tasksEnabled: boolean) {
  const rows = db
    .prepare<
      [number, number],
      { id: string; action: string | null; cited: string | null; creator: string | null }
    >(
      `WITH sample AS MATERIALIZED (
      SELECT id,user_action,created_by_run,close_reason,created_at,temporal_pair_json FROM observations INDEXED BY idx_observations_created_page
      WHERE created_at BETWEEN ? AND ? ORDER BY created_at DESC,id DESC LIMIT 48
    )
    SELECT s.id,s.user_action AS action,a.workflow_id AS creator,
        CASE WHEN ${staleObservationSql("s")} THEN NULL ELSE (
          SELECT json_group_array(doc_id) FROM observation_citations WHERE observation_id=s.id
        ) END AS cited
    FROM sample s LEFT JOIN cognition_run_attribution a ON a.run_id=s.created_by_run
    WHERE ${knowledgeOwnerReadPredicate(db, "s.id")}
    ${tasksEnabled ? "" : "AND NOT EXISTS (SELECT 1 FROM observation_related_loops WHERE observation_id=s.id)"}`,
    )
    .all(now - 4 * cfg.synthesisLookbackMs, now);
  const used = new Set<string>();
  let up = 0,
    down = 0,
    disputed = 0;
  for (const row of rows) {
    const ids = JSON.parse(row.cited ?? "[]") as string[];
    for (const id of ids) used.add(id);
    if (!cfg.interest.enabled || cfg.excludedSources.length || row.creator !== "noticing") continue;
    if (row.action === "thumbs_up") up++;
    if (row.action === "not_interested") down++;
    if (row.action === "disputed") disputed++;
  }
  return { used, up, down, disputed };
}

function feedback(db: Db, now: number, cfg: ResolvedBrainSettings, tasksEnabled: boolean) {
  if (!cfg.interest.enabled || cfg.excludedSources.length) return [];
  // Bound the indexed sample before hiding task reactions. A history made
  // entirely of disabled reactions must not turn this into a full scan.
  const rows = db
    .prepare<[number, number], { polarity: number; subject: string; at: number }>(
      `SELECT polarity, subject_text AS subject,created_at AS at FROM (
        SELECT kind,loop_id,observation_id,polarity,subject_text,created_at FROM interest_signals INDEXED BY idx_interest_signals_live
        WHERE superseded_at IS NULL AND created_at BETWEEN ? AND ? ORDER BY created_at DESC LIMIT 32
      ) s ${
        tasksEnabled
          ? ""
          : `WHERE kind IN ('statement','observation') AND loop_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM observation_related_loops WHERE observation_id=s.observation_id)`
      }`,
    )
    .all(now - 4 * cfg.synthesisLookbackMs, now);
  return rows.map((r) => ({ ...topic(words(r.subject)), sign: r.polarity, at: r.at }));
}

interface Lead {
  ids: string[];
  mode: "compare" | "change" | "revisit";
  score: number;
  subject: Topic;
  repeated?: boolean;
}

/** Match only independently sampled documents. A mixed or successful
 * retrieval removes boost from an older miss on the same topic. Negative
 * votes suppress similar leads, without treating absence as dislike. */
export function planReflection(
  db: Db,
  now: number,
  cfg: ResolvedBrainSettings,
  tasksEnabled = false,
  recent?: RecentComparisons,
) {
  return db.transaction(() => {
    const budget = reflectionBudget(db, now, cfg.budget);
    const past = history(db, now, cfg, tasksEnabled);
    const compact =
      budget.low ||
      budget.repeatFailure ||
      budget.repeatedErrors ||
      past.disputed > 0 ||
      past.down > past.up;
    const votes = feedback(db, now, cfg, tasksEnabled);
    const attempts =
      cfg.interest.enabled && !isBrainExcludedSource(cfg.excludedSources, OMNESIS_CHAT_SOURCE_ID)
        ? recentRetrievalOutcomes(db, now - cfg.synthesisLookbackMs, now, requestTerms)
            .map(({ at, missed, terms }) => ({ at, missed, ...topic(terms) }))
            .filter((v) => v.references.length === 1 || (!v.references.length && v.terms.size >= 2))
            .sort((a, b) => b.at - a.at || Number(a.missed) - Number(b.missed))
        : [];
    const floor = cfg.interest.lookup.overlapFloor;
    const matches = (a: Topic, b: Topic) => {
      // A specific reference in the request must match unambiguously. A
      // shared subject line alone cannot substitute a different ticket.
      if (b.references.length)
        return (
          b.references.length === 1 &&
          a.references.length === 1 &&
          a.references[0] === b.references[0]
        );
      const overlap = wordOverlap(a.terms, b.terms);
      return overlap > 0 && overlap >= floor;
    };
    const missedAt = attempts.findLast((v) => v.missed)?.at;
    const leads: Lead[] = [];
    const identities = new Map<string, string>();
    const { changed, statuses } = reflectionOpenings(db);
    const { named, unnamed } = documents(db, now, cfg, missedAt);
    const consider = (d: (typeof named)[number]) => {
      const interest = votes.find((v) => matches(d, v));
      const vote = interest?.sign;
      if (vote === -1) return;
      const retrieval = attempts.find((v) => matches(d, v));
      if (recent)
        identities.set(
          d.id,
          JSON.stringify([
            d.id,
            d.source,
            d.at,
            d.revision,
            vote,
            interest?.at,
            retrieval?.at,
            retrieval?.missed,
            tasksEnabled,
          ]),
        );
      const revisit = retrieval?.missed === true && d.arrived > retrieval.at && d.arrived <= now;
      const boost = Number(revisit) + Number(vote === 1);
      return { ...d, boost, revisit: revisit && !past.used.has(d.id) };
    };
    const docs = named.flatMap((d) => {
      const row = consider(d);
      if (!row) return [];
      if (row.revisit) leads.push({ ids: [d.id], mode: "revisit", subject: d, score: row.boost });
      return row.extra || row.terms.size < 2 ? [] : [row];
    });
    const frequency = new Map<string, number>();
    for (const doc of docs)
      for (const word of doc.terms) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    for (const [i, a] of docs.entries()) {
      if (a.at < now - cfg.synthesisLookbackMs || past.used.has(a.id)) continue;
      for (const b of docs.slice(i + 1)) {
        const cross = a.source !== b.source;
        if (!cross && a.at - b.at < cfg.synthesisLookbackMs / 4) continue;
        const shared = [...a.terms].filter((w) => b.terms.has(w));
        if (shared.length < 2) continue;
        // A recurring title can span unrelated tickets. As in evidencePairs,
        // when both sides name references, require at least one in common.
        if (a.references.length && b.references.length && !shared.some(isRoutingReference))
          continue;
        const repeated = shared.length === a.terms.size && shared.length === b.terms.size;
        if (repeated && !changed(a.id, b.id)) continue;
        const specificity =
          shared.reduce((sum, w) => sum + Math.log(docs.length / frequency.get(w)!), 0) /
          Math.sqrt(a.terms.size * b.terms.size);
        leads.push({
          ids: [a.id, b.id],
          mode: cross && !repeated ? "compare" : "change",
          repeated,
          subject: a,
          score: a.boost + Number(cross && !repeated) + specificity,
        });
      }
    }
    // Diverse shortlist, with a separate unconstrained search left to the model.
    const selected: Lead[] = [];
    const exposed: Pick<Lead, "ids" | "mode">[] = [];
    const limit = compact ? 1 : 3;
    function select(lead: Lead) {
      if (
        selected.some(
          (p) =>
            (p.repeated && lead.repeated) ||
            p.ids.some((id) => lead.ids.includes(id)) ||
            matches(p.subject, lead.subject),
        )
      )
        return false;
      const pair = { ids: lead.ids, mode: lead.mode };
      if (
        recent &&
        !recent.offer(
          pair,
          lead.ids.map((id) => identities.get(id)!),
          now,
        )
      )
        return false;
      selected.push(lead);
      exposed.push(pair);
      return true;
    }
    for (const lead of leads.sort((a, b) => b.score - a.score)) {
      select(lead);
      if (selected.length >= limit) break;
    }
    // Only a unique short status for an unresolved, specific request
    // can occupy one spare slot. Never displace a title comparison.
    if (selected.length < limit && unnamed.size) {
      const pending = attempts.filter((a) => {
        const [code] = a.references;
        return (
          a.missed &&
          code &&
          isDistinctRoutingReference(code) &&
          attempts.find((b) => matches(a, b)) === a &&
          votes.find((v) => matches(a, v))?.sign !== -1 &&
          !named.some((d) => d.arrived > a.at && d.arrived <= now && d.references.includes(code))
        );
      });
      const earliest = pending.at(-1)?.at;
      if (earliest !== undefined) {
        const ids = [...unnamed.values()].filter((d) => d.arrived > earliest).map((d) => d.id);
        const candidates = statuses(ids);
        for (const attempt of pending) {
          const code = attempt.references[0]!;
          const hit = candidates.get(code);
          if (!hit || (hit.subject && !attempt.terms.has(hit.subject))) continue;
          const subject = topic(new Set([code]));
          const row = consider({ ...unnamed.get(hit.id)!, ...subject, extra: true });
          if (row?.revisit && select({ ids: [row.id], mode: "revisit", subject, score: row.boost }))
            break;
        }
      }
    }
    return {
      compact,
      repeatedErrors: budget.repeatedErrors || budget.repeatFailure,
      disputed: past.disputed > 0,
      leads: exposed,
    };
  })();
}

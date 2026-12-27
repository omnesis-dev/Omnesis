// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { OMNESIS_CHAT_SOURCE_ID } from "../../sources/omnesis-chat/ids.js";
import { recentRetrievalOutcomes } from "../../sources/omnesis-chat/retrieval-outcomes.js";
import { isCognitionAuthoredDocument } from "../cognition-authored.js";
import { cueTerms } from "../knowledge/cue-index.js";
import { wordOverlap } from "../interest/lookup.js";
import { knowledgeOwnerReadPredicate } from "../knowledge/storage-fence.js";
import { brainSourceInclusionSql, isBrainExcludedSource } from "../source-exclusion.js";
import { reflectionBudget } from "./budget.js";
import type { ResolvedBrainSettings } from "../config.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
interface Sample {
  id: string;
  source: string;
  at: string;
  hash: string;
  title: string;
  kind: string | null;
  harness: string | null;
}

/** Bounded index seeks in equal time slices keep one busy afternoon from
 * eclipsing the whole window. The final slice supplies an earlier baseline.
 * Filter after sampling, so an excluded stream cannot force an unbounded scan.
 * No title or search phrase is ever rendered into the prompt. */
function documents(db: Db, now: number, cfg: ResolvedBrainSettings) {
  const included = brainSourceInclusionSql(cfg.excludedSources, "d.source_id");
  const read = db.prepare<string[], Sample>(
    `WITH sample AS MATERIALIZED (
       SELECT id FROM documents INDEXED BY idx_documents_source_created_at
       WHERE source_created_at>? AND source_created_at<=?
       ORDER BY source_created_at DESC LIMIT 12
     )
     SELECT d.id,d.source_id AS source,d.source_created_at AS at,d.content_hash AS hash,
       substr(d.title,1,240) AS title,json_extract(d.metadata,'$.documentType') AS kind,
       json_extract(d.metadata,'$.extra.harness') AS harness
     FROM sample s CROSS JOIN documents d ON d.id=s.id
     WHERE ${included.sql} AND NOT EXISTS(SELECT 1 FROM removed_sources WHERE id=d.source_id)
       AND NOT EXISTS(SELECT 1 FROM knowledge_source_revisions WHERE document_id=s.id AND deleted=1)`,
  );
  const seen = new Set<string>();
  const width = cfg.synthesisLookbackMs;
  const ages = [0, width / 4, width / 2, (3 * width) / 4, width, 2 * width];
  return ages
    .slice(1)
    .flatMap((age, index) =>
      read
        .all(
          new Date(now - age).toISOString(),
          new Date(now - ages[index]!).toISOString(),
          ...included.params,
        )
        .flatMap((row) => {
          if (isCognitionAuthoredDocument(row.source, row.kind) || row.harness) return [];
          if (!row.hash || seen.has(row.hash)) return [];
          const at = Date.parse(row.at);
          if (!Number.isFinite(at) || at > now || at <= now - 2 * width) return [];
          const terms = words(row.title);
          if (terms.size < 2) return [];
          seen.add(row.hash);
          return [{ id: row.id, source: row.source, terms, at }];
        }),
    )
    .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

function words(text: string) {
  return new Set(cueTerms(text).filter((w) => /\p{L}/u.test(w)));
}

/** Current explicit votes only. Delivered, held, ignored and silently dropped
 * items are never approvals. Do not learn from an owner whose supporting
 * documents might be out of scope. No model judges its own work here. */
function history(db: Db, now: number, cfg: ResolvedBrainSettings) {
  const rows = db
    .prepare<
      [number, number],
      { id: string; action: string | null; cited: string | null; creator: string | null }
    >(
      `WITH sample AS MATERIALIZED (
      SELECT id,user_action,created_by_run FROM observations INDEXED BY idx_observations_created_page
      WHERE created_at BETWEEN ? AND ? ORDER BY created_at DESC,id DESC LIMIT 48
    )
    SELECT s.id,s.user_action AS action,a.workflow_id AS creator,
        (SELECT json_group_array(doc_id) FROM observation_citations WHERE observation_id=s.id) AS cited
    FROM sample s LEFT JOIN cognition_run_attribution a ON a.run_id=s.created_by_run
    WHERE ${knowledgeOwnerReadPredicate(db, "s.id")}`,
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

function feedback(db: Db, now: number, cfg: ResolvedBrainSettings) {
  if (!cfg.interest.enabled || cfg.excludedSources.length) return [];
  const rows = db
    .prepare<[number, number], { polarity: number; subject: string }>(
      `SELECT polarity, subject_text AS subject FROM interest_signals INDEXED BY idx_interest_signals_live
     WHERE superseded_at IS NULL AND created_at BETWEEN ? AND ? ORDER BY created_at DESC LIMIT 32`,
    )
    .all(now - 4 * cfg.synthesisLookbackMs, now);
  return rows.map((r) => ({ terms: words(r.subject), sign: r.polarity }));
}

interface Lead {
  ids: string[];
  mode: "compare" | "change" | "revisit";
  score: number;
  terms: Set<string>;
}

/** Match only independently sampled documents. A mixed or successful
 * retrieval removes boost from an older miss on the same topic. Negative
 * votes suppress similar leads, without treating absence as dislike. */
export function planReflection(db: Db, now: number, cfg: ResolvedBrainSettings) {
  return db.transaction(() => {
    const budget = reflectionBudget(db, now, cfg.budget);
    const past = history(db, now, cfg);
    const compact =
      budget.low ||
      budget.repeatFailure ||
      budget.repeatedErrors ||
      past.disputed > 0 ||
      past.down > past.up;
    const votes = feedback(db, now, cfg);
    const attempts =
      cfg.interest.enabled && !isBrainExcludedSource(cfg.excludedSources, OMNESIS_CHAT_SOURCE_ID)
        ? recentRetrievalOutcomes(db, now - cfg.synthesisLookbackMs, now, words).sort(
            (a, b) => b.at - a.at,
          )
        : [];
    const floor = cfg.interest.lookup.overlapFloor;
    const matches = (a: Set<string>, b: Set<string>) => {
      const overlap = wordOverlap(a, b);
      return overlap > 0 && overlap >= floor;
    };
    const docs = documents(db, now, cfg)
      .map((d) => ({
        ...d,
        vote: votes.find((v) => matches(d.terms, v.terms))?.sign,
      }))
      .filter((d) => d.vote !== -1);
    const frequency = new Map<string, number>();
    for (const doc of docs)
      for (const word of doc.terms) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    const leads: Lead[] = [];
    for (const [i, a] of docs.entries()) {
      if (a.at < now - cfg.synthesisLookbackMs || past.used.has(a.id)) continue;
      const retrieval = attempts.find((v) => matches(a.terms, v.terms));
      const revisit = retrieval?.outcome === "empty" && a.at > retrieval.at;
      const boost = Number(revisit) + Number(a.vote === 1);
      if (revisit) leads.push({ ids: [a.id], mode: "revisit", terms: a.terms, score: boost });
      for (const b of docs.slice(i + 1)) {
        const cross = a.source !== b.source;
        if (!cross && a.at - b.at < cfg.synthesisLookbackMs / 4) continue;
        const shared = [...a.terms].filter((w) => b.terms.has(w));
        if (shared.length < 2 || (shared.length === a.terms.size && shared.length === b.terms.size))
          continue;
        const specificity =
          shared.reduce((sum, w) => sum + Math.log(docs.length / frequency.get(w)!), 0) /
          Math.sqrt(a.terms.size * b.terms.size);
        leads.push({
          ids: [a.id, b.id],
          mode: cross ? "compare" : "change",
          terms: a.terms,
          score: boost + Number(cross) + specificity,
        });
      }
    }
    // Diverse shortlist, with a separate unconstrained search left to the model.
    const selected: Lead[] = [];
    for (const lead of leads.sort((a, b) => b.score - a.score)) {
      if (
        selected.some(
          (p) => p.ids.some((id) => lead.ids.includes(id)) || matches(p.terms, lead.terms),
        )
      )
        continue;
      selected.push(lead);
      if (selected.length >= (compact ? 1 : 3)) break;
    }
    return {
      compact,
      repeatedErrors: budget.repeatedErrors || budget.repeatFailure,
      disputed: past.disputed > 0,
      leads: selected.map(({ ids, mode }) => ({ ids, mode })),
    };
  })();
}

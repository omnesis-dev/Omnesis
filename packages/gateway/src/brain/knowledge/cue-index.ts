// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

type Db = Database.Database;

/** The ordinary reverse index interleaves context, contradiction and
 * support. A heavily referenced original must still have a bounded seek
 * for supporting claims, regardless of how many context links came first. */
export function createKnowledgeSourceSupportIndex(db: Db): void {
  db.exec(`CREATE INDEX IF NOT EXISTS knowledge_source_support ON knowledge_dependencies(target_id)
    WHERE target_kind='source' AND relation='supports'`);
}

/** A derived lookup, never evidence. Keep neither quotations nor a second profile.
 * A generation is a queue ticket, not a wall clock or a reusable node revision. */
export function createKnowledgeCueIndex(db: Db): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS knowledge_wiki_recency ON knowledge_nodes(updated_at DESC,id) WHERE kind='wiki';
    CREATE TABLE IF NOT EXISTS knowledge_routing_hints (
      source_id TEXT NOT NULL,source_revision TEXT NOT NULL,node_id TEXT NOT NULL,
      node_revision INTEGER NOT NULL,claim_id TEXT NOT NULL,reason TEXT NOT NULL,
      ordinal INTEGER NOT NULL DEFAULT 0,
      disposition TEXT CHECK(disposition IN ('revise','preserve','retire','conflict','defer')),
      basis TEXT,
      result_revision INTEGER,
      PRIMARY KEY(source_id,source_revision,node_id,claim_id),
      FOREIGN KEY(source_id,source_revision,node_id)
        REFERENCES knowledge_discovery_targets(source_id,source_revision,node_id) ON DELETE CASCADE
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS knowledge_routing_node ON knowledge_routing_hints(node_id,node_revision);
    CREATE TABLE IF NOT EXISTS knowledge_cue_pending (
      ticket INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id TEXT NOT NULL UNIQUE REFERENCES knowledge_nodes(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS knowledge_cues (
      term TEXT NOT NULL,
      node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
      PRIMARY KEY(term,node_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS knowledge_cues_node ON knowledge_cues(node_id);
    CREATE TRIGGER IF NOT EXISTS knowledge_cues_new AFTER INSERT ON knowledge_nodes
      WHEN NEW.kind NOT IN ('root','observation') BEGIN
        INSERT INTO knowledge_cue_pending(node_id) VALUES(NEW.id);
      END;
    CREATE TRIGGER IF NOT EXISTS knowledge_cues_changed AFTER UPDATE OF meaning_hash,title,markdown ON knowledge_nodes
      WHEN NEW.kind NOT IN ('root','observation') AND (NEW.meaning_hash!=OLD.meaning_hash OR NEW.title!=OLD.title OR NEW.markdown!=OLD.markdown) BEGIN
        DELETE FROM knowledge_cue_pending WHERE node_id=OLD.id;
        INSERT INTO knowledge_cue_pending(node_id) VALUES(NEW.id);
      END;
    CREATE TRIGGER IF NOT EXISTS knowledge_cues_delete BEFORE DELETE ON knowledge_nodes BEGIN
      DELETE FROM knowledge_cue_pending WHERE node_id=OLD.id;
      DELETE FROM knowledge_cues WHERE node_id=OLD.id;
    END;
  `);
  createKnowledgeSourceSupportIndex(db);
  migrateKnowledgeAnswerRoutes(db);
}

// Keep this predicate identical in the bounded lookup and its partial index.
// A source-cited outcome is conditional on the source staying a witness.
export const unresolvedAnswerRoute = `(disposition IS NULL OR disposition='defer' OR basis='source_cited')
  AND reason IN ('linked_evidence','open_question','subject_update')`;

/** Seek one source ID at a time, skipping all older generations of that
 * source in the index. The caller probes only its current generation.
 * An answer can fall back to evidence reads on overflow. Maintenance must
 * still account for every source that might need a review. */
export function routedSourcesSql(scope: "answer" | "maintenance"): string {
  const answer = scope === "answer";
  const seek = answer
    ? `SELECT source_id FROM knowledge_routing_hints WHERE node_id=page AND claim_id=@claim AND ${unresolvedAnswerRoute}`
    : "SELECT source_id FROM knowledge_discovery_targets WHERE node_id=page";
  return `WITH RECURSIVE sources(page,id) AS (
    SELECT page,(${seek} ORDER BY source_id LIMIT 1) FROM (SELECT ${answer ? "@node" : "?"} AS page)
    UNION ALL
    SELECT page,(${seek} AND source_id>sources.id ORDER BY source_id LIMIT 1)
    FROM sources WHERE id IS NOT NULL ${answer ? "LIMIT @limit" : ""}
  )`;
}

export function migrateKnowledgeAnswerRoutes(db: Db): void {
  // A trial store may still have the single-route table. Its replacement
  // above installs this index when the claim-pair migration runs.
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('knowledge_routing_hints') WHERE name='disposition'",
      )
      .get()
  )
    return;
  const columns = "node_id,claim_id,source_id,source_revision";
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE name='knowledge_answer_routes' AND type='index' AND (instr(sql,?)=0 OR instr(sql,'source_cited')=0)",
      )
      .get(columns)
  )
    db.exec("DROP INDEX knowledge_answer_routes");
  db.exec(`CREATE INDEX IF NOT EXISTS knowledge_answer_routes
    ON knowledge_routing_hints(${columns})
    WHERE ${unresolvedAnswerRoute}`);
}

/** The first form of the derived index kept one match per page. Upgrade
 * existing installations without losing pending reviews. This table has
 * outgoing foreign keys only, so it can be replaced within the migration. */
export function migrateRoutingPairs(db: Db): void {
  const columns = db
    .prepare<[], { name: string }>("PRAGMA table_info(knowledge_routing_hints)")
    .all();
  if (!columns.length) {
    createKnowledgeCueIndex(db);
    return;
  }
  if (columns.some((row) => row.name === "ordinal")) return;
  db.exec(`DROP INDEX IF EXISTS knowledge_routing_node;
    ALTER TABLE knowledge_routing_hints RENAME TO previous_routing_hints;`);
  createKnowledgeCueIndex(db);
  db.exec(`INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
     SELECT source_id,source_revision,node_id,node_revision,claim_id,reason FROM previous_routing_hints;
     DROP TABLE previous_routing_hints;`);
}

export function migrateKnowledgeCues(db: Db): void {
  createKnowledgeCueIndex(db);
  db.exec(`INSERT OR IGNORE INTO knowledge_cue_pending(node_id)
    SELECT id FROM knowledge_nodes n WHERE kind NOT IN ('root','observation')
      AND NOT EXISTS (SELECT 1 FROM knowledge_cues c WHERE c.node_id=n.id)
    ORDER BY kind='wiki' DESC,updated_at DESC,id`);
}

const filler = new Set(
  "about above after before been being could email from have into more must other over record records should some than that their them then there these they this those through under update updated what when where which will with would your yours sent subject reply message https http www example".split(
    " ",
  ),
);
const segments = new Intl.Segmenter("und", { granularity: "word" });

/** Use word boundaries across scripts. A short product code can be much more
 * informative than another sentence of quoted boilerplate. */
export function cueTerms(input: string): string[] {
  const text = input.slice(0, 4096).normalize("NFKC").toLowerCase();
  return segmentTerms(text, new Set());
}

function segmentTerms(text: string, words: Set<string>): string[] {
  for (const { segment, isWordLike } of segments.segment(text)) {
    if (!isWordLike || segment.length > 64 || filler.has(segment)) continue;
    if (
      /^\p{N}+$/u.test(segment)
        ? segment.length < 5
        : segment.length < 4 &&
          !/[\p{N}\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Thai}]/u.test(
            segment,
          )
    )
      continue;
    words.add(segment);
    if (words.size === 64) break;
  }
  return [...words];
}

/**
 * Ticket punctuation varies across sources. Canonicalize the separator between
 * a prefix and its number while keeping leading zeros, letter suffixes and
 * numeric sub-parts. A sub-part cannot collapse into the longer parent number.
 * Scan the bounded input for references before collecting ordinary terms so
 * that a long introduction cannot use up the entire term budget.
 */
export function routingTerms(input: string): string[] {
  const { text, references } = scanReferences(input);
  return segmentTerms(text, references);
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase();

function scanReferences(
  input: string,
  capture?: (term: string, spelling: string, offset: number) => void,
) {
  const references = new Set<string>();
  const remember = (term: string, spelling: string, offset: number) => {
    if (references.size >= 16 || references.has(term)) return;
    references.add(term);
    capture?.(term, spelling, offset);
  };
  const text = normalize(input.slice(0, 4096))
    .replace(
      /(?<![\p{L}\p{N}])#\s*(\p{Nd}{5,16})(?![\p{L}\p{N}])/gu,
      (match: string, digits: string, offset: number) => {
        remember("#" + digits, match, offset);
        // Keep offsets stable for the second pass.
        return " ".repeat(match.length);
      },
    )
    .replace(
      /(?<![\p{L}\p{N}])(\p{L}{1,16})[-_/‐]?(\p{Nd}{2,16}[\p{L}\p{Nd}]{0,6})(?:[-_/‐](\p{L}{1,2}|\p{Nd}{1,8}))?(?![\p{L}\p{N}])/gu,
      (
        match: string,
        prefix: string,
        number: string,
        suffix: string | undefined,
        offset: number,
      ) => {
        const term =
          prefix + number + (suffix ? (/^\p{Nd}/u.test(suffix) ? "_" : "") + suffix : "");
        if (isRoutingReference(term)) remember(term, match, offset);
        return term;
      },
    );
  return { text, references };
}

const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });

/** First original spelling per canonical reference for literal search. The
 * normalizer can change string length before a match (e.g. a ligature). */
export function routingReferences(input: string): Map<string, string> {
  const raw = input.slice(0, 4096);
  const result = new Map<string, string>();
  let boundaries: Map<number, number> | undefined;
  scanReferences(raw, (key, match, offset) => {
    const direct = raw.slice(offset, offset + match.length);
    if (normalize(direct) === match) {
      result.set(key, direct);
      return;
    }
    if (!boundaries) {
      boundaries = new Map([[0, 0]]);
      let position = 0;
      for (const { index, segment } of graphemes.segment(raw)) {
        position += normalize(segment).length;
        boundaries.set(position, index + segment.length);
      }
    }
    const start = boundaries.get(offset);
    const end = boundaries.get(offset + match.length);
    if (start === undefined || end === undefined) return;
    const source = raw.slice(start, end);
    if (normalize(source) === match) result.set(key, source);
  });
  return result;
}

export function isRoutingReference(term: string): boolean {
  return (
    /^#\p{Nd}{5,16}$/u.test(term) ||
    (term.length >= 5 && /^\p{L}+\p{Nd}{2}[\p{L}\p{Nd}_]*$/u.test(term))
  );
}

export function cueKey(term: string): string {
  return createHash("sha256").update(term).digest("hex").slice(0, 24);
}

interface CueUpdate {
  ticket: number;
  id: string;
  keys: string[];
}
const PER_NODE = 48;
const PER_BATCH = 12;

/** The last issued ticket survives publication and withdrawal. A negative
 * discovery decision is safe to commit only if the queue was empty before
 * matching and remains empty at the same ticket inside the writer. */
export function knowledgeCueTicket(db: Db): string | null {
  return db
    .prepare<[], { ticket: string | null }>(
      `SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM knowledge_cue_pending)
      THEN COALESCE((SELECT CAST(seq AS TEXT) FROM sqlite_sequence WHERE name='knowledge_cue_pending'),'0')
      END AS ticket`,
    )
    .get()!.ticket;
}

/** Read worker. Prioritize the page subject and open questions on long pages. */
export function prepareKnowledgeCues(db: Db): CueUpdate[] {
  return db.transaction(() => {
    const pending = db
      .prepare<[number], { ticket: number; id: string; title: string; withdrawn: number }>(
        `SELECT q.ticket,q.node_id AS id,n.title,COALESCE(json_extract(n.fields_json,'$.withdrawn'),0) AS withdrawn
      FROM knowledge_cue_pending q CROSS JOIN knowledge_nodes n ON n.id=q.node_id
      ORDER BY q.ticket LIMIT ?`,
      )
      .all(PER_BATCH);
    const claims = db.prepare<
      [string],
      { text: string }
    >(`SELECT substr(text,1,768) AS text FROM knowledge_claims WHERE node_id=?
      ORDER BY (modality='question' OR epistemic_status!='asserted') DESC,span_start LIMIT 48`);
    return pending.map(({ ticket, id, title, withdrawn }) => {
      if (withdrawn) return { ticket, id, keys: [] };
      const keys = new Set(routingTerms(title).slice(0, 12));
      const rows = claims
        .all(id)
        .map((row) =>
          routingTerms(row.text).sort(
            (a, b) =>
              Number(isRoutingReference(b)) - Number(isRoutingReference(a)) || b.length - a.length,
          ),
        );
      for (let i = 0; i < 64 && keys.size < PER_NODE; i++) {
        let found = false;
        for (const terms of rows) {
          const term = terms[i];
          if (!term) continue;
          found = true;
          keys.add(term);
          if (keys.size === PER_NODE) break;
        }
        if (!found) break;
      }
      return { ticket, id, keys: [...keys].map(cueKey) };
    });
  })();
}

export function publishKnowledgeCues(db: Db, updates: CueUpdate[]): number {
  if (updates.length > PER_BATCH || updates.some((u) => u.keys.length > PER_NODE))
    throw new Error("Oversized knowledge cue batch");
  return db.transaction(() => {
    const accept = db.prepare("DELETE FROM knowledge_cue_pending WHERE ticket=? AND node_id=?");
    const clear = db.prepare("DELETE FROM knowledge_cues WHERE node_id=?");
    const add = db.prepare(
      "INSERT OR IGNORE INTO knowledge_cues(term,node_id) SELECT value,? FROM json_each(?)",
    );
    let published = 0;
    for (const { ticket, id, keys } of updates) {
      if (!accept.run(ticket, id).changes) continue;
      clear.run(id);
      add.run(id, JSON.stringify(keys));
      published++;
    }
    return published;
  })();
}

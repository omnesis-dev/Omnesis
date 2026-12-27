// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

type Db = Database.Database;

/** A derived lookup, never evidence. Keep neither quotations nor a second profile.
 * A generation is a queue ticket, not a wall clock or a reusable node revision. */
export function createKnowledgeCueIndex(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_routing_hints (
      source_id TEXT NOT NULL,source_revision TEXT NOT NULL,node_id TEXT NOT NULL,
      node_revision INTEGER NOT NULL,claim_id TEXT NOT NULL,reason TEXT NOT NULL,
      PRIMARY KEY(source_id,source_revision,node_id),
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
      WHEN NEW.kind!='root' BEGIN
        INSERT INTO knowledge_cue_pending(node_id) VALUES(NEW.id);
      END;
    CREATE TRIGGER IF NOT EXISTS knowledge_cues_changed AFTER UPDATE OF meaning_hash,title ON knowledge_nodes
      WHEN NEW.kind!='root' AND (NEW.meaning_hash!=OLD.meaning_hash OR NEW.title!=OLD.title) BEGIN
        DELETE FROM knowledge_cue_pending WHERE node_id=OLD.id;
        INSERT INTO knowledge_cue_pending(node_id) VALUES(NEW.id);
      END;
    CREATE TRIGGER IF NOT EXISTS knowledge_cues_delete BEFORE DELETE ON knowledge_nodes BEGIN
      DELETE FROM knowledge_cue_pending WHERE node_id=OLD.id;
      DELETE FROM knowledge_cues WHERE node_id=OLD.id;
    END;
  `);
}

export function migrateKnowledgeCues(db: Db): void {
  createKnowledgeCueIndex(db);
  db.exec(`INSERT OR IGNORE INTO knowledge_cue_pending(node_id)
    SELECT id FROM knowledge_nodes n WHERE kind!='root'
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
  const words = new Set<string>();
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

/** Read worker. Prioritize the page subject and open questions on long pages. */
export function prepareKnowledgeCues(db: Db): CueUpdate[] {
  return db.transaction(() => {
    const pending = db
      .prepare<[number], { ticket: number; id: string; title: string }>(
        `SELECT q.ticket,q.node_id AS id,n.title
      FROM knowledge_cue_pending q CROSS JOIN knowledge_nodes n ON n.id=q.node_id
      ORDER BY q.ticket LIMIT ?`,
      )
      .all(PER_BATCH);
    const claims = db.prepare<
      [string],
      { text: string }
    >(`SELECT substr(text,1,512) AS text FROM knowledge_claims WHERE node_id=?
      ORDER BY (modality='question' OR epistemic_status!='asserted') DESC,span_start LIMIT 48`);
    return pending.map(({ ticket, id, title }) => {
      const keys = new Set(cueTerms(title).slice(0, 12));
      const rows = claims
        .all(id)
        .map((row) => cueTerms(row.text).sort((a, b) => b.length - a.length));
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

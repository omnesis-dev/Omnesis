// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import {
  createKnowledgeTables,
  saveKnowledgeNode,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { matchWorldChanges } from "@omnesis/gateway/src/brain/knowledge/world-routing.js";
import { createDocumentCaptionsTable } from "@omnesis/gateway/src/data/document-captions.js";
import { history, inventory, type Entry } from "./history.js";
import type { Episode } from "./types.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function validate(episodes: Episode[]) {
  const bodies = new Set<string>();
  const keys = new Set<string>();
  for (const e of episodes) {
    if (!/^[A-Z]+[0-9]+$/.test(e.key) || keys.has(e.key))
      throw Error("Bad or duplicate key " + e.key);
    keys.add(e.key);
    for (const text of [e.early, e.bridge, e.late, e.distraction, e.question]) {
      if (text.length < 20 || bodies.has(text))
        throw Error(e.key + " duplicate or too short " + text);
      bodies.add(text);
    }
    for (const [field, value] of [
      [e.early, e.before],
      [e.bridge, e.proof],
      [e.late, e.after],
    ] as const)
      if (!value.trim() || !field.includes(value)) throw Error(e.key + " missing " + value);
    if (e.before === e.after) throw Error("Indistinguishable " + e.key);
  }
}

export function database(): Database.Database {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE documents(id TEXT PRIMARY KEY,source_id TEXT NOT NULL,content_hash TEXT NOT NULL,content TEXT NOT NULL,title TEXT NOT NULL,source_created_at TEXT,source_updated_at TEXT);
 -- Keep the forced source and title access paths used by originalBridge.
 CREATE INDEX idx_documents_source_id ON documents(source_id);
 CREATE INDEX idx_documents_title_source ON documents(source_id, LOWER(title)) WHERE title IS NOT NULL;
 CREATE VIRTUAL TABLE shelf USING fts5(id UNINDEXED,title,content,tokenize='unicode61');
 CREATE TABLE days(date TEXT PRIMARY KEY, summary TEXT);`);
  createDocumentCaptionsTable(db);
  createKnowledgeTables(db);
  return db;
}
type Db = ReturnType<typeof database>;
export function populate(db: Db, episodes: Episode[], full: boolean | "records" = true) {
  validate(episodes);
  const hash = createHash("sha256");
  const put = db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)");
  const index = db.prepare("INSERT INTO shelf VALUES(?,?,?)");
  const channels: Record<string, number> = {};
  function add(row: Entry) {
    const { id, title, body, at, channel } = row;
    hash.update(JSON.stringify(row)).update("\n");
    put.run(id, channel, digest(body), body, title, at, at);
    index.run(id, title, body);
    channels[channel] = (channels[channel] ?? 0) + 1;
  }
  let original = 0;
  const summaries = db.prepare("INSERT INTO days VALUES (?,?)");
  if (full)
    db.transaction(() => {
      for (const row of inventory()) {
        add(row);
        original++;
      }
      if (full === "records") return;
      for (const { events, summary } of history()) {
        for (const row of events) add(row);
        summaries.run(summary.date, JSON.stringify(summary));
      }
    })();
  const base = Date.parse("2024-07-01");
  const day = 86400000;
  const cases = episodes.map((e, i) => {
    const start = base + i * 4 * day;
    const docs = [e.early, e.bridge, e.distraction, e.late].map((body, j) => {
      const offset = [0, 1 + (i % 4), 4 + (i % 7), 8 + (i % 35)][j]!;
      const at = new Date(start + offset * day + 3600000 * (9 + j)).toISOString();
      const title =
        j === 2
          ? e.subject
          : j === 3 && i % 5 === 1
            ? e.key
            : j === 3 && i % 5 === 2
              ? e.subject
              : e.key + " " + e.subject;
      const channel = ["correspondence", "fieldbook", "archive", "dispatch"][(i + j) % 4]!;
      return { id: digest(body).slice(0, 12), body, title, channel, at };
    });
    return { e, docs, start };
  });
  const pending = () => {
    for (;;) {
      const rows = prepareKnowledgeCues(db);
      if (!rows.length) return;
      publishKnowledgeCues(db, rows);
    }
  };
  const match = (doc: Entry) =>
    matchWorldChanges(db, { id: doc.id, revision: digest(doc.body), tasks: true, excluded: [] });
  const routed = new Map<string, Set<string>>();
  const trace: Array<{
    key: string;
    id: string;
    targets: string[];
    required: string[];
    rank: number;
  }> = [];
  // Clock order across arcs. No target may use a future page or future text.
  for (const { e, doc, j } of cases
    .flatMap(({ e, docs }) => docs.map((doc, j) => ({ e, doc, j })))
    .sort((a, b) => a.doc.at.localeCompare(b.doc.at))) {
    add(doc);
    if (j === 0) {
      saveKnowledgeNode(
        db,
        {
          kind: "wiki",
          title: e.thread + " / " + e.subject,
          id: e.key,
          expectedRevision: 0,
          markdown: `<claim id="open" refs="">${e.key} · ${e.subject} · ${doc.body.replaceAll("<", "‹")}</claim>`,
          inputVersions: {},
          claims: [{ id: "open", modality: "question", epistemicStatus: "unsupported" }],
        },
        Date.parse(doc.at),
      );
      pending();
    } else {
      const matches = match(doc);
      const required = matches.filter((m) => m.reason !== "possible_reply").map((m) => m.nodeId);
      const targets = matches.map((m) => m.nodeId);
      trace.push({ key: e.key, id: doc.id, targets, required, rank: targets.indexOf(e.key) });
      for (const target of targets) {
        const set = routed.get(target) ?? new Set<string>();
        set.add(doc.id);
        routed.set(target, set);
      }
    }
  }
  const lookup = db.prepare<[string], { id: string; title: string; content: string; at: string }>(
    "SELECT id,title,content,source_created_at at FROM documents WHERE id=?",
  );
  const baseline = db.prepare<[string], { id: string }>(
    "SELECT id FROM shelf WHERE shelf MATCH ? ORDER BY rank LIMIT 4",
  );
  const queries = cases.map(({ e, docs }) => {
    const selected = routed.get(e.key) ?? new Set<string>();
    const retrieval = baseline.all('"' + e.key + '"').map((r) => r.id);
    const ids = new Set([docs[0]!.id, ...selected, ...retrieval, docs[2]!.id]);
    const packet = [...ids]
      .map((id) => lookup.get(id)!)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((row) => [row.id, row.at, row.title, row.content.slice(0, 900)]);
    return {
      key: e.key,
      thread: e.thread,
      subject: e.subject,
      question: e.question,
      packet,
      retrieval,
    };
  });
  const legacy = JSON.parse(
    readFileSync(new URL("../universes/sacha-bellamy/demo-facts.json", import.meta.url), "utf8"),
  ) as { scenarios: Array<{ id: string; evidence: string[] }> };
  const controls = full
    ? legacy.scenarios.map(({ id, evidence }) => ({
        id,
        total: evidence.length,
        located: evidence.filter((key) => baseline.get('"' + key.replaceAll('"', '""') + '"'))
          .length,
      }))
    : [];
  return { channels, original, controls, fingerprint: hash.digest("hex"), cases, trace, queries };
}

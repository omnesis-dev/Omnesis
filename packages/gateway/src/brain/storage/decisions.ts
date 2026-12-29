// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The decision ledger: one row per typed decision asked of the decision
 * model, keyed to the run it was asked for when there is one.
 *
 * It is the audit trail of the worth gate — the exact request sent (state and
 * questions), the answers, the score, the threshold, the verdict, the model and
 * the latency — so `/debug/cognition/runs` can show what the decision model
 * did for a run even when it stopped the run before any agent turn. A
 * worth-gate call that returns a score is also recorded as the email's shared
 * worth answer (`worth/answers.ts`); a later decision that reuses a stored
 * answer names it in `reused_from` instead of paying for a second call.
 *
 * Attachments are judged by their parent email: `document_id` is the run's own
 * document, `subject_document_id` the one that was actually scored. Both
 * cascade: deleting a document deletes every judgement that quotes it. A
 * judgement about something no document anchors (a task, an observation the
 * user wrote, a search query) leaves both null, and one made outside any
 * Brain run (a date mention, a search) leaves `run_id` null; its exact input
 * is kept in the decision payload store under the subjects it was read from.
 * Past the activity-retention window the request and answer text is cleared
 * (see the `cognitionDecisions` retention phase); verdicts and scores stay.
 */

import { recordWorthAnswers } from "../../worth/answers.js";
import {
  recordDecisionPayload,
  type DecisionPayloadCapture,
  type DecisionPayload,
} from "../decision-payload.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

export type DecisionVerdict = "pass" | "skip" | "unavailable";

/**
 * What a decision was asked for: `worth-gate` judges a run's document before
 * the run, `record-check` a record a run is about to save,
 * `observation-salience` whether an observation belongs in a morning brief,
 * `task-check` a Brain write to one of the user's own tasks, or whether a
 * task is over now its day has passed, `task-propose`
 * whether a new Brain suggestion is withheld, suggested or adopted, `mention-worth`
 * whether an email's date mentions are worth recording, `find-route`
 * whether a search needs agent research, and `merge-judge` whether a people
 * merge candidate's two sides are one person (`record_id` is the candidate).
 */
export type DecisionPurpose =
  | "worth-gate"
  | "record-check"
  | "observation-salience"
  | "task-check"
  | "task-propose"
  | "mention-worth"
  | "find-route"
  | "merge-judge";

/** Every purpose, in the order the audit lists them. */
export const DECISION_PURPOSES: readonly DecisionPurpose[] = [
  "worth-gate",
  "record-check",
  "observation-salience",
  "task-check",
  "task-propose",
  "mention-worth",
  "find-route",
  "merge-judge",
];

export interface CognitionDecisionRecord {
  /** Optional exact input snapshot, stored separately under its full privacy ancestry. */
  payloadCapture?: DecisionPayloadCapture;
  payload?: DecisionPayload;
  id: string;
  /** The Brain run that asked; null for a decision made outside any run. */
  runId: string | null;
  /** The run's document; null when no document anchors the decision. */
  documentId: string | null;
  /** The document actually judged; null when no document anchors the decision. */
  subjectDocumentId: string | null;
  purpose: DecisionPurpose;
  lane: string;
  rubricVersion: string;
  contentHash: string | null;
  /** The model the gate asked (the assignment's pinned id); keys reuse. */
  requestedModelId: string;
  /** The model that answered, as the backend reported it. */
  modelId: string | null;
  requestJson: string | null;
  responseJson: string | null;
  score: number | null;
  threshold: number;
  verdict: DecisionVerdict;
  error: string | null;
  reusedFrom: string | null;
  /**
   * The Brain record the decision was about (an annotation, task or
   * observation id), when it judged a record rather than a document; null for
   * document judgements.
   */
  recordId: string | null;
  /**
   * Whether the check acts on its verdicts: false for a record check in shadow
   * mode, whose skip never stopped anything. A worth-gate decision always is.
   */
  enforced: boolean;
  latencyMs: number | null;
  inputTokens: number | null;
  createdAt: number;
}

export function createCognitionDecisionsTable(db: Db): void {
  db.exec(cognitionDecisionsDdl("cognition_decisions"));
  for (const statement of COGNITION_DECISIONS_INDEXES) db.exec(statement);
}

/**
 * Rebuild the table under the current DDL, keeping every row. Run inside a
 * transaction; nothing references the table, so foreign keys can stay on.
 */
export function rebuildCognitionDecisionsTable(db: Db): void {
  db.exec(cognitionDecisionsDdl("cognition_decisions_rebuild"));
  db.exec(`INSERT INTO cognition_decisions_rebuild (${DECISION_COLUMNS})
    SELECT ${DECISION_COLUMNS} FROM cognition_decisions`);
  db.exec("DROP TABLE cognition_decisions");
  db.exec("ALTER TABLE cognition_decisions_rebuild RENAME TO cognition_decisions");
  for (const statement of COGNITION_DECISIONS_INDEXES) db.exec(statement);
}

const DECISION_COLUMNS = `id, run_id, document_id, subject_document_id, purpose, lane, rubric_version,
  content_hash, requested_model_id, model_id, score, threshold, verdict, error, reused_from,
  record_id, enforced, latency_ms, input_tokens, created_at, request_json, response_json`;

const cognitionDecisionsDdl = (table: string) => `
  CREATE TABLE IF NOT EXISTS ${table} (
    id TEXT PRIMARY KEY,
    run_id TEXT,
    document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
    subject_document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL,
    lane TEXT NOT NULL,
    rubric_version TEXT NOT NULL,
    content_hash TEXT,
    requested_model_id TEXT NOT NULL,
    model_id TEXT,
    score REAL,
    threshold REAL NOT NULL,
    verdict TEXT NOT NULL,
    error TEXT,
    reused_from TEXT,
    record_id TEXT,
    enforced INTEGER NOT NULL DEFAULT 1,
    latency_ms INTEGER,
    input_tokens INTEGER,
    created_at INTEGER NOT NULL,
    -- The audit text, last so reads of the small columns stay on the row's
    -- first page; retention clears it after the activity window.
    request_json TEXT,
    response_json TEXT
  )
`;

const COGNITION_DECISIONS_INDEXES = [
  "CREATE INDEX IF NOT EXISTS idx_cognition_decisions_run ON cognition_decisions(run_id)",
  // The reuse lookup: newest answered decision for a subject under one rubric.
  "CREATE INDEX IF NOT EXISTS idx_cognition_decisions_subject ON cognition_decisions(subject_document_id, rubric_version, created_at DESC)",
  // Bootstrap coverage bands read the newest worth-gate verdict per document;
  // covering, so the lookup never touches the audit text.
  "CREATE INDEX IF NOT EXISTS idx_cognition_decisions_document ON cognition_decisions(document_id, purpose, created_at DESC, verdict)",
  // Retention walks old rows by age.
  "CREATE INDEX IF NOT EXISTS idx_cognition_decisions_created ON cognition_decisions(created_at)",
  // A Brain record's own judgements (an observation's salience history).
  "CREATE INDEX IF NOT EXISTS idx_cognition_decisions_record ON cognition_decisions(record_id, purpose, created_at DESC) WHERE record_id IS NOT NULL",
  // One purpose's newest judgements across every record (the Interest tab's gate verdicts).
  "CREATE INDEX IF NOT EXISTS idx_cognition_decisions_purpose ON cognition_decisions(purpose, created_at DESC)",
];

interface DecisionRow {
  id: string;
  run_id: string | null;
  document_id: string | null;
  subject_document_id: string | null;
  purpose: string;
  lane: string;
  rubric_version: string;
  content_hash: string | null;
  requested_model_id: string;
  model_id: string | null;
  request_json: string | null;
  response_json: string | null;
  score: number | null;
  threshold: number;
  verdict: string;
  error: string | null;
  reused_from: string | null;
  record_id: string | null;
  enforced: number;
  latency_ms: number | null;
  input_tokens: number | null;
  created_at: number;
}

function fromRow(row: DecisionRow): CognitionDecisionRecord {
  return {
    id: row.id,
    runId: row.run_id,
    documentId: row.document_id,
    subjectDocumentId: row.subject_document_id,
    purpose: row.purpose as DecisionPurpose,
    lane: row.lane,
    rubricVersion: row.rubric_version,
    contentHash: row.content_hash,
    requestedModelId: row.requested_model_id,
    modelId: row.model_id,
    requestJson: row.request_json,
    responseJson: row.response_json,
    score: row.score,
    threshold: row.threshold,
    verdict: row.verdict as DecisionVerdict,
    error: row.error,
    reusedFrom: row.reused_from,
    recordId: row.record_id,
    enforced: row.enforced === 1,
    latencyMs: row.latency_ms,
    inputTokens: row.input_tokens,
    createdAt: row.created_at,
  };
}

/**
 * Writer side: append one decision. Idempotent on `id`. A worth-gate call
 * that returned a score becomes the email's shared worth answer in the same
 * transaction.
 */
export function insertCognitionDecision(db: Db, record: CognitionDecisionRecord): void {
  db.transaction(() => {
    const inserted = insertDecisionRow(db, record);
    if (inserted && record.payloadCapture && record.payload)
      recordDecisionPayload(db, record.id, record.payloadCapture, record.payload, record.createdAt);
    if (
      record.purpose === "worth-gate" &&
      record.subjectDocumentId !== null &&
      record.score !== null &&
      record.reusedFrom === null &&
      record.contentHash !== null
    ) {
      recordWorthAnswers(db, [
        {
          id: record.id,
          subjectDocumentId: record.subjectDocumentId,
          contentHash: record.contentHash,
          rubricVersion: record.rubricVersion,
          requestedModelId: record.requestedModelId,
          modelId: record.modelId ?? record.requestedModelId,
          score: record.score,
          answeredAt: record.createdAt,
        },
      ]);
    }
  })();
}

function insertDecisionRow(db: Db, record: CognitionDecisionRecord): boolean {
  return (
    db
      .prepare(
        `INSERT INTO cognition_decisions (
       id, run_id, document_id, subject_document_id, purpose, lane, rubric_version,
       content_hash, requested_model_id, model_id, request_json, response_json, score,
       threshold, verdict, error, reused_from, record_id, enforced, latency_ms, input_tokens,
       created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        record.id,
        record.runId,
        record.documentId,
        record.subjectDocumentId,
        record.purpose,
        record.lane,
        record.rubricVersion,
        record.contentHash,
        record.requestedModelId,
        record.modelId,
        record.requestJson,
        record.responseJson,
        record.score,
        record.threshold,
        record.verdict,
        record.error,
        record.reusedFrom,
        record.recordId,
        record.enforced ? 1 : 0,
        record.latencyMs,
        record.inputTokens,
        record.createdAt,
      ).changes > 0
  );
}

/** The decisions made for one run, oldest first. */
export function listDecisionsForRun(db: Db, runId: string): CognitionDecisionRecord[] {
  return db
    .prepare<[string], DecisionRow>(
      `SELECT * FROM cognition_decisions WHERE run_id = ? ORDER BY created_at, id`,
    )
    .all(runId)
    .map(fromRow);
}

/** The newest rows of one purpose across every record, newest first. */
export function listDecisionsForPurpose(
  db: Db,
  purpose: DecisionPurpose,
  limit: number,
): CognitionDecisionRecord[] {
  return db
    .prepare<[DecisionPurpose, number], DecisionRow>(
      `SELECT * FROM cognition_decisions WHERE purpose = ?
        ORDER BY created_at DESC, id LIMIT ?`,
    )
    .all(purpose, limit)
    .map(fromRow);
}

/**
 * The newest answered decision of one lane about one record, for exactly the
 * content, rubric and model asked about. Outages do not count as answers.
 */
export function latestAnsweredDecision(
  db: Db,
  key: Pick<CognitionDecisionRecord, "purpose" | "lane" | "rubricVersion" | "requestedModelId"> & {
    recordId: string;
    contentHash: string;
  },
): CognitionDecisionRecord | null {
  const row = db
    .prepare<string[], DecisionRow>(
      `SELECT * FROM cognition_decisions
        WHERE record_id = ? AND purpose = ? AND lane = ? AND content_hash = ?
          AND rubric_version = ? AND requested_model_id = ? AND score IS NOT NULL
        ORDER BY created_at DESC, id LIMIT 1`,
    )
    .get(
      key.recordId,
      key.purpose,
      key.lane,
      key.contentHash,
      key.rubricVersion,
      key.requestedModelId,
    );
  return row ? fromRow(row) : null;
}

/** The latest decisions of one purpose about one Brain record, newest first. */
export function listDecisionsForRecord(
  db: Db,
  purpose: DecisionPurpose,
  recordId: string,
  limit: number,
): CognitionDecisionRecord[] {
  return db
    .prepare<[DecisionPurpose, string, number], DecisionRow>(
      `SELECT * FROM cognition_decisions WHERE purpose = ? AND record_id = ?
        ORDER BY created_at DESC, id LIMIT ?`,
    )
    .all(purpose, recordId, limit)
    .map(fromRow);
}

/** The worth-gate verdict of each listed run that has one (the newest wins). */
export function decisionVerdictsForRuns(
  db: Db,
  runIds: readonly string[],
): Map<string, DecisionVerdict> {
  const out = new Map<string, DecisionVerdict>();
  if (runIds.length === 0) return out;
  const rows = db
    .prepare<string[], { run_id: string; verdict: string }>(
      `SELECT run_id, verdict FROM cognition_decisions
        WHERE run_id IN (${runIds.map(() => "?").join(",")}) AND purpose = 'worth-gate'
        ORDER BY created_at`,
    )
    .all(...runIds);
  for (const row of rows) out.set(row.run_id, row.verdict as DecisionVerdict);
  return out;
}

/**
 * What a decision card needs to show one ledger row without its request and
 * answer text, which the card loads on demand. `kind: "legacy"` and an ordinal
 * score scale mark it as a run-ledger row to the shared card.
 */
export interface DecisionCardMetadata {
  id: string;
  kind: "legacy";
  scoreScale: "ordinal";
  purpose: DecisionPurpose;
  lane: string;
  verdict: DecisionVerdict;
  score: number | null;
  threshold: number;
  modelId: string | null;
  rubricVersion: string;
  recordId: string | null;
  runId: string | null;
  enforced: boolean;
  error: string | null;
  latencyMs: number | null;
  inputTokens: number | null;
  createdAt: number;
  inputInspection: true;
}

/** Ids per IN list, well under SQLite's bound-parameter limit. */
const RECORD_ID_CHUNK = 500;

/**
 * The newest row of one purpose for each listed record, as card metadata.
 * Served by the record index; records with no row are absent from the map.
 */
export function latestDecisionsForRecords(
  db: Db,
  purpose: DecisionPurpose,
  recordIds: readonly string[],
): Map<string, DecisionCardMetadata> {
  const out = new Map<string, DecisionCardMetadata>();
  const unique = [...new Set(recordIds)];
  for (let i = 0; i < unique.length; i += RECORD_ID_CHUNK) {
    const chunk = unique.slice(i, i + RECORD_ID_CHUNK);
    const rows = db
      .prepare<string[], Omit<DecisionRow, "request_json" | "response_json">>(
        `SELECT id, run_id, document_id, subject_document_id, purpose, lane, rubric_version,
                content_hash, requested_model_id, model_id, score, threshold, verdict, error,
                reused_from, record_id, enforced, latency_ms, input_tokens, created_at
           FROM cognition_decisions
          WHERE purpose = ? AND record_id IN (${chunk.map(() => "?").join(",")})
          ORDER BY created_at, id`,
      )
      .all(purpose, ...chunk);
    // Oldest first, so the newest row of each record is the one left standing.
    for (const row of rows)
      out.set(row.record_id!, {
        id: row.id,
        kind: "legacy",
        scoreScale: "ordinal",
        purpose,
        lane: row.lane,
        verdict: row.verdict as DecisionVerdict,
        score: row.score,
        threshold: row.threshold,
        modelId: row.model_id,
        rubricVersion: row.rubric_version,
        recordId: row.record_id,
        runId: row.run_id,
        enforced: row.enforced === 1,
        error: row.error,
        latencyMs: row.latency_ms,
        inputTokens: row.input_tokens,
        createdAt: row.created_at,
        inputInspection: true,
      });
  }
  return out;
}

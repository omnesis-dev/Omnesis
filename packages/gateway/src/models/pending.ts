// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The work waiting for each model that enriches the library: documents to
 * embed, pictures to read and describe, recordings to transcribe, files to
 * read text from.
 *
 * Each figure is read where that work is queued, so they are not all of one
 * kind. Documents and pictures are counted against everything there is, which
 * gives a `total`. Recordings wait in queues of their own and have none. Files
 * are read while a source syncs and wait nowhere before that, so theirs is
 * only what the gateway has been handed and not answered yet.
 */

import { countPendingVoiceNotes } from "../voice-notes/storage.js";
import { countPendingRecordingChunks } from "../recordings/storage.js";
import { countSourceClipsAwaitingTranscription } from "../data/repositories/SourceSyncIssueRepository.js";
import {
  getIndexedDocumentCount,
  getIndexErrorCountsBySource,
  getIndexGenerationStatus,
} from "../indexer/db.js";
import { configMaxAgeResolver, indexableCountsBySource } from "../indexer/indexable-documents.js";
import { computeIndexingProgress } from "../indexer/indexing-progress.js";
import { scope } from "../http/scope.js";
import type { CapabilityRole, ResolvedAssignment } from "@omnesis/core";
import type { OmnesisConfig } from "@omnesis/config";
import type { ImageCaptionStatus } from "../image-captions/service.js";
import type { ImageSearchStatus } from "../image-search/service.js";
import type { IndexerReadiness } from "../indexer/indexer-status.js";
import type { RouteApp } from "../http/routes/types.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

export interface ModelPending {
  role: CapabilityRole;
  /**
   * `off`: no model is chosen. `idle`: nothing waits. `working`: the model is
   * at it. `paused`: work waits and the model cannot run now.
   */
  state: "off" | "idle" | "working" | "paused";
  pending: number;
  unit: "document" | "picture" | "recording" | "file";
  /** Everything the model is to go through, done or not; absent where that is not known. */
  total?: number;
}

export interface ModelPendingDeps {
  db: Db;
  indexDb?: Db;
  getConfig: () => OmnesisConfig;
  /** The model a role is given, and whether it can run now. */
  resolveModel: (role: CapabilityRole) => ResolvedAssignment;
  indexerReadiness?: () => IndexerReadiness;
  /** Absent while Image Understanding is off; the two roles are then left out. */
  imageSearch?: () => ImageSearchStatus | undefined;
  imageCaptions?: () => ImageCaptionStatus | undefined;
  /** Clips sources have sent to be transcribed and are waiting for; absent without a transcriber. */
  sourceClipsInHand?: () => number;
  /** Files sent to have their text read and not answered yet; absent without OCR. */
  ocrFilesInHand?: () => number;
}

export function readModelPending(deps: ModelPendingDeps): ModelPending[] {
  return [
    documents(deps),
    pictures("image-embedder", deps.imageSearch?.(), (status) => ({
      pending: status.images - status.embedded - status.failed,
      total: status.images,
    })),
    pictures("image-captioner", deps.imageCaptions?.(), (status) => ({
      pending: status.waiting,
      total: status.described + status.nothing + status.failed + status.waiting,
    })),
    deps.sourceClipsInHand && {
      ...waiting("transcriber", deps, recordingsWaiting(deps.db, deps.sourceClipsInHand())),
      unit: "recording" as const,
    },
    deps.ocrFilesInHand && {
      ...waiting("ocr", deps, deps.ocrFilesInHand()),
      unit: "file" as const,
    },
  ].filter((entry) => entry !== undefined);
}

function waiting(role: CapabilityRole, deps: ModelPendingDeps, pending: number) {
  const model = deps.resolveModel(role);
  if (model.kind === "disabled") return { role, state: "off" as const, pending };
  return { role, state: stateOf(pending, canRun(model)), pending };
}

function canRun(model: ResolvedAssignment): boolean {
  return model.kind !== "unresolved" && (!("available" in model) || model.available);
}

function stateOf(pending: number, runs: boolean): "idle" | "working" | "paused" {
  if (pending === 0) return "idle";
  return runs ? "working" : "paused";
}

/**
 * Documents the index has yet to take in. One that failed for good is done,
 * as on the Sources page. While the library moves to another model, the
 * documents that model has not embedded yet are what waits.
 */
function documents(deps: ModelPendingDeps): ModelPending | undefined {
  const { db, indexDb } = deps;
  if (!indexDb) return undefined;
  const base = { role: "embedder", unit: "document" } as const;
  const model = deps.resolveModel("embedder");
  // Without a model the index is built from words alone, which is not this role's work.
  if (model.kind === "disabled") return { ...base, state: "off", pending: 0 };

  const stored = Object.fromEntries(
    db.prepare<[], [string, number]>("SELECT source_id, doc_count FROM source_stats").raw().all(),
  );
  const indexable = sum(
    indexableCountsBySource(db, stored, configMaxAgeResolver(deps.getConfig())),
  );
  const { remaining } = computeIndexingProgress(
    getIndexedDocumentCount(indexDb),
    sum(getIndexErrorCountsBySource(indexDb)),
    indexable,
  );
  const { building } = getIndexGenerationStatus(indexDb);
  const rebuilding = building ? building.docsTotal - building.docsBuilt : 0;
  const { pending, total } =
    building && rebuilding > remaining
      ? { pending: rebuilding, total: building.docsTotal }
      : { pending: remaining, total: indexable };

  const indexer = deps.indexerReadiness?.().status;
  const runs = canRun(model) && indexer !== "failed" && indexer !== "disabled";
  return { ...base, state: stateOf(pending, runs), pending, total };
}

function sum(counts: Record<string, number>): number {
  return Object.values(counts).reduce((a, b) => a + b, 0);
}

function pictures<S extends ImageSearchStatus | ImageCaptionStatus>(
  role: "image-embedder" | "image-captioner",
  status: S | undefined,
  count: (status: S) => { pending: number; total: number },
): ModelPending | undefined {
  if (!status) return undefined;
  const base = { role, unit: "picture" } as const;
  if (status.state === "off") return { ...base, state: "off", pending: 0 };
  const { total, ...counted } = count(status);
  const pending = Math.max(0, counted.pending);
  return { ...base, state: stateOf(pending, status.state !== "unavailable"), pending, total };
}

/**
 * Voice notes and recorded conversations in the gateway's queues, and the
 * clips of sources. A source says how many wait when a sync of it ends, and
 * those it is sending right now are among them, so the larger figure counts.
 */
function recordingsWaiting(db: Db, clipsInHand: number): number {
  return (
    countPendingVoiceNotes(db) +
    countPendingRecordingChunks(db) +
    Math.max(countSourceClipsAwaitingTranscription(db), clipsInHand)
  );
}

export function mountModelPendingRoute(app: RouteApp, deps: ModelPendingDeps): void {
  app.get("/admin/models/pending", scope.admin(), (c) => c.json({ roles: readModelPending(deps) }));
}

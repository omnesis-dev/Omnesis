// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isResource } from "./resources.js";
import type { SourceStateSpec } from "@omnesis/source-sdk";
import type { Resource } from "./resources.js";

/** An export Google is still building, or has built and this source has not fetched. */
interface ExportJob {
  id: string;
  /** When the export was requested, ISO 8601. */
  requestedAt: string;
  /** How many times Google has been asked to run it again after failing. */
  retries: number;
  /** When Google was last asked how the export is going, ISO 8601. */
  checkedAt?: string;
  /**
   * Google already had this export when it was asked for, so the time it was
   * asked for says nothing about what it covers.
   */
  existing?: true;
}

/** A downloaded export being stored a page at a time. */
interface StagedExport {
  /** Names the staged files on disk. */
  stageId: string;
  /** How many files there are, and the next one to store. */
  chunks: number;
  next: number;
  /** The time this export covers the resource up to; empty when nothing says. */
  coversThrough: string;
}

/** Where one resource's data stands. */
export interface ResourceState {
  /**
   * The export in flight. Kept until everything it produced is stored, so
   * staged files that go missing can be downloaded again.
   */
  job?: ExportJob;
  staged?: StagedExport;
  /**
   * The resource is stored up to this time. The next export of a resource
   * Google can filter by time starts shortly before it.
   */
  storedThrough?: string;
  /** Google accepts the next export request from this time. */
  nextExportAt?: string;
  /** The last export of this resource could not be read or failed for good. */
  lastFailure?: string;
  /**
   * Set beside `lastFailure`: whether Google said the owner did not share this
   * resource, or an export of it failed. Absent on a failure recorded without
   * one, which counts as a failed export.
   */
  lastFailureKind?: "not-shared" | "export";
}

export interface GoogleActivityCursor {
  [key: string]: unknown;
  resources: Partial<Record<Resource, ResourceState>>;
  /** Documents that are out of date, each as its family and that family's key. */
  pendingDocuments: string[];
  /**
   * The time last reported as the one every resource is stored through.
   * Cleared while a resource could not be read, so the first cycle that reads
   * them all again reports it.
   */
  reportedThrough?: string;
  /** Records written since the source was added, counting one again each time it is exported. */
  stored: number;
}

export function emptyCursor(): GoogleActivityCursor {
  return { resources: {}, pendingDocuments: [], stored: 0 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isResourceState(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { job, staged } = value;
  if (job !== undefined) {
    if (!isRecord(job)) return false;
    if (typeof job.id !== "string" || typeof job.requestedAt !== "string") return false;
    if (typeof job.retries !== "number" || !optionalString(job.checkedAt)) return false;
  }
  if (staged !== undefined) {
    if (!isRecord(staged)) return false;
    if (typeof staged.stageId !== "string" || typeof staged.coversThrough !== "string") {
      return false;
    }
    if (typeof staged.chunks !== "number" || typeof staged.next !== "number") return false;
  }
  return (
    optionalString(value.storedThrough) &&
    optionalString(value.nextExportAt) &&
    optionalString(value.lastFailure)
  );
}

export const googleActivityStateSpec: SourceStateSpec<GoogleActivityCursor> = {
  version: 1,

  decode(value: unknown): GoogleActivityCursor | null {
    if (!isRecord(value)) return null;
    if (!isRecord(value.resources)) return null;
    for (const [resource, state] of Object.entries(value.resources)) {
      if (!isResource(resource) || !isResourceState(state)) return null;
    }
    if (!Array.isArray(value.pendingDocuments)) return null;
    if (!value.pendingDocuments.every((key) => typeof key === "string")) return null;
    if (typeof value.stored !== "number") return null;
    if (!optionalString(value.reportedThrough)) return null;
    return value as unknown as GoogleActivityCursor;
  },

  /**
   * A runaway guard. `pendingDocuments` is the one field that grows with
   * history: a first export of many years marks every day of every product
   * before the documents phase drains them, which is tens of thousands of
   * short strings at the outside.
   */
  maxBytes: 4 * 1024 * 1024,

  /**
   * A lost cursor costs one full export per resource, which Google rebuilds on
   * request. Stored rows are keyed by content, so reading them again changes
   * nothing.
   */
  onUnreadable: "rebootstrap",
};

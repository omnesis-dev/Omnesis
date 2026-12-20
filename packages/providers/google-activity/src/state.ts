// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isProduct } from "./products.js";
import type { SourceStateSpec } from "@omnesis/source-sdk";
import type { Product } from "./products.js";

/** An export Google is still building, or has built and this source has not fetched. */
interface ExportJob {
  id: string;
  /** When the export was requested, ISO 8601. */
  requestedAt: string;
  /** How many times Google has been asked to run it again after failing. */
  retries: number;
  /** When Google was last asked how the export is going, ISO 8601. */
  checkedAt?: string;
}

/** A downloaded export being stored a page at a time. */
interface StagedExport {
  /** Names the staged files on disk. */
  stageId: string;
  /** How many files there are, and the next one to store. */
  chunks: number;
  next: number;
  /** The time this export covers activity up to. */
  coversThrough: string;
}

/** Where one product's activity stands. */
export interface ProductState {
  /**
   * The export in flight. Kept until everything it produced is stored, so
   * staged files that go missing can be downloaded again.
   */
  job?: ExportJob;
  staged?: StagedExport;
  /** Activity up to this time is stored; the next export starts shortly before it. */
  storedThrough?: string;
  /** Google accepts the next export request from this time. */
  nextExportAt?: string;
  /** The last export of this product could not be read or failed for good. */
  lastFailure?: string;
}

export interface GoogleActivityCursor {
  [key: string]: unknown;
  products: Partial<Record<Product, ProductState>>;
  /** Days whose document is out of date, as `<product>|<YYYY-MM-DD>`. */
  pendingDays: string[];
  /** Activity records stored since the source was added. */
  stored: number;
}

export function emptyCursor(): GoogleActivityCursor {
  return { products: {}, pendingDays: [], stored: 0 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isProductState(value: unknown): boolean {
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
    if (!isRecord(value.products)) return null;
    for (const [product, state] of Object.entries(value.products)) {
      if (!isProduct(product) || !isProductState(state)) return null;
    }
    if (!Array.isArray(value.pendingDays)) return null;
    if (!value.pendingDays.every((day) => typeof day === "string")) return null;
    if (typeof value.stored !== "number") return null;
    return value as unknown as GoogleActivityCursor;
  },

  /**
   * A runaway guard. `pendingDays` is the one field that grows with history:
   * a first export of many years marks every day of every product before the
   * documents phase drains them, which is tens of thousands of short strings
   * at the outside.
   */
  maxBytes: 4 * 1024 * 1024,

  /**
   * A lost cursor costs one full export per product, which Google rebuilds on
   * request. Stored rows are keyed by content, so reading them again changes
   * nothing.
   */
  onUnreadable: "rebootstrap",
};

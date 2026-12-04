// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A bounded mutation of one fresh, whole-source membership enumeration. */
export interface MembershipInventoryPage {
  /** UUID of this fresh upstream enumeration, also its sole sealed observation identity. */
  id: string;
  /** Contiguous page number, starting at zero. Retries retain the exact page body. */
  sequence: number;
  /** Server-issued scope generation, copied from the negotiated context. */
  generation: string;
  /** Immutable factory parameter/import-policy digest, stamped before durable preparation. */
  paramsFingerprint?: string;
  /** Opaque hash of one actual upstream pagination input, never a raw token. */
  checkpoint?: string;
  /** Raw upstream identifiers, before content/import-window filtering. */
  additions: string[];
  /** Identifiers the upstream change bridge positively removed from this enumeration. */
  removals: string[];
  /**
   * Complete raw enumeration across all history and its change bridge.
   * A date-filtered listing cannot seal. Allowed only on a terminal sync
   * page; the gateway seals immutable membership and corroborates absence once.
   * Replaying a seal never creates a fresh absence observation.
   */
  seal?: true;
}

/** Scoped gateway checkpoint. Missing state never means an empty membership set. */
export interface MembershipInventoryState {
  id: string;
  nextSequence: number;
  sealed: boolean;
}

/**
 * Supplied only after the gateway positively negotiates staged inventories.
 * A source compares this with its optional inventory cursor; a missing or
 * mismatched stage restarts only enumeration, preserving content checkpoints.
 */
export interface MembershipInventoryContext {
  supported: true;
  /** Rotates when a stage starts or its source scope is invalidated, even without a current stage. */
  generation: string;
  current?: MembershipInventoryState;
}

/** Treat malformed capability replies conservatively, without enabling inventory reads. */
export function isMembershipInventoryContext(value: unknown): value is MembershipInventoryContext {
  if (!value || typeof value !== "object") return false;
  const context = value as Record<string, unknown>;
  if (
    context.supported !== true ||
    typeof context.generation !== "string" ||
    context.generation.length === 0 ||
    context.generation.length > 256
  )
    return false;
  if (context.current === undefined) return true;
  if (!context.current || typeof context.current !== "object") return false;
  const state = context.current as Record<string, unknown>;
  return (
    typeof state.id === "string" &&
    state.id.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(state.id) &&
    typeof state.nextSequence === "number" &&
    Number.isSafeInteger(state.nextSequence) &&
    state.nextSequence >= 0 &&
    typeof state.sealed === "boolean"
  );
}

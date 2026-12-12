// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export type AccessMutationError =
  | "not-found"
  | "expired"
  | "already-decided"
  | "authorization-pending"
  | "invalid-selection"
  | "source-filter-review-required"
  | "inactive-grant"
  | "stale-revision"
  | "level-name-taken"
  | "level-managed"
  | "level-in-use"
  | "host-not-bound"
  | "host-agent-exists"
  | "default-would-apply"
  | "device-not-integration"
  | "invalid-code"
  | "invalid-client"
  | "invalid-request"
  | "invalid-binding"
  | "invalid-redirect-uri"
  | "invalid-pkce"
  | "invalid-scope"
  | "invalid-resource"
  | "invalid-grant"
  | "invalid-secret";

/**
 * The outcome of an access change. A refusal may carry `message`, a sentence
 * for the owner, when the reason is one they can act on.
 */
export type AccessMutationResult<T> =
  { ok: true; value: T } | { ok: false; error: AccessMutationError; message?: string };

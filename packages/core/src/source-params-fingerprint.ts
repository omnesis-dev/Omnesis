// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";

/**
 * Bind a source factory to its raw parameters and effective import policy without exposing them on the
 * wire. Omitted parameters and an empty object have the same meaning; object
 * key order is irrelevant, while array order remains part of the settings.
 * Bind the configured duration, never its rolling cutoff timestamp.
 */
export function sourceParamsFingerprint(params: unknown, maxAge?: string): string {
  const serialized = JSON.stringify(params ?? {}, (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, (value as Record<string, unknown>)[key]]),
    );
  });
  if (serialized === undefined) throw new TypeError("Source parameters must be JSON-serializable");
  const policy = maxAge && maxAge !== "unlimited" ? maxAge : "unlimited";
  return createHash("sha256")
    .update(JSON.stringify([policy, serialized]))
    .digest("hex");
}

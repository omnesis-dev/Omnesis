// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { sourceParamsFingerprint, resolveSourceMaxAge } from "@omnesis/core";
import { effectiveSourceConfig } from "../data/repositories/SourceRepository.js";
import { sourcesConfigCodec, sourceDeviceConfigOverrideCodec } from "../data/json-columns.js";
import { effectiveAbsenceImportConfig, type AbsenceImportPolicy } from "./import-window.js";
import type { Db } from "../data/types.js";

/** Captured before the collector constructs its source, never refreshed from mutable settings. */
export interface SnapshotParamsBinding {
  importPolicy?: AbsenceImportPolicy;
  fingerprint: string;
  deviceId: string;
}

/** Missing bindings retain the snapshot contract used by legacy collectors. */
export function snapshotParamsMatch(
  db: Db,
  sourceId: string,
  binding?: SnapshotParamsBinding,
): boolean {
  if (!binding) return true;
  const authority = binding.importPolicy?.authority;
  if (authority && Atomics.load(new Int32Array(authority.buffer), 0) !== authority.revision)
    return false;
  const source = db
    .prepare<[string], { config: string | null }>("SELECT config FROM sources WHERE id=?")
    .get(sourceId);
  const member = db
    .prepare<[string, string], { config_override: string | null }>(
      "SELECT config_override FROM source_devices WHERE source_id=? AND device_id=?",
    )
    .get(sourceId, binding.deviceId);
  const config = source?.config
    ? sourcesConfigCodec.parseWithFallback(source.config, { rowId: sourceId })
    : {};
  const override = member?.config_override
    ? sourceDeviceConfigOverrideCodec.parseWithFallback(member.config_override, { rowId: sourceId })
    : {};
  return (
    sourceParamsFingerprint(
      effectiveSourceConfig(config, override).params,
      resolveSourceMaxAge(
        effectiveAbsenceImportConfig(
          binding.importPolicy?.config ?? {},
          sourceId,
          config,
          override,
        ),
        sourceId,
      ),
    ) === binding.fingerprint
  );
}

/** Read only the immutable factory hash; do not materialize a structured page's row arrays. */
export function snapshotReceiptMatches(
  db: Db,
  sourceId: string,
  cursorRow: string,
  pageId: string,
  fingerprint: string | undefined,
): boolean {
  const pending = db
    .prepare<[string, string], { page_id: string; fingerprint: string | null }>(
      "SELECT page_id,json_extract(payload_json,'$.result.snapshotParamsFingerprint') AS fingerprint FROM pending_source_pages WHERE source_id=? AND cursor_row=?",
    )
    .get(sourceId, cursorRow);
  return pending?.page_id !== pageId || (pending.fingerprint ?? undefined) === fingerprint;
}

/** A factory view lost authority before its writer transaction could commit. */
export class SnapshotParamsChangedError extends Error {}
export function assertSnapshotParamsCurrent(
  db: Db,
  sourceId: string,
  binding?: SnapshotParamsBinding,
): void {
  if (!snapshotParamsMatch(db, sourceId, binding))
    throw new SnapshotParamsChangedError("Source constructor settings changed during page commit");
}

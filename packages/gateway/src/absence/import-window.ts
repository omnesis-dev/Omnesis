// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { getSourceCutoffDate } from "@omnesis/core";
import { sourcesConfigCodec, sourceDeviceConfigOverrideCodec } from "../data/json-columns.js";
import type { ConfigRevisionFence } from "../config-store.js";
import type { Db } from "../data/types.js";

/** Import limits cannot turn unobserved history into deletion evidence. */
export interface AbsenceImportPolicy {
  config: Parameters<typeof getSourceCutoffDate>[0];
  authority?: ConfigRevisionFence;
}

/** Reader-resolved authority; the writer only checks its revision and one indexed source row. */
export interface AbsenceImportWindow {
  sourceId: string;
  cutoff: string | null;
  sourceConfig: string | null;
  deviceId: string;
  memberConfig: string | null;
  authority?: ConfigRevisionFence;
}

/** Only import settings cross the worker boundary, not unrelated runtime configuration. */
export function captureAbsenceImportPolicy(
  config: AbsenceImportPolicy["config"],
  authority?: ConfigRevisionFence,
): AbsenceImportPolicy {
  return {
    config: {
      dataRetention: config.dataRetention,
      sources:
        config.sources &&
        Object.fromEntries(
          Object.entries(config.sources).map(([id, settings]) => [id, { maxAge: settings.maxAge }]),
        ),
    },
    authority,
  };
}

/** Resolve factory import settings with the same source/member precedence as ingestion. */
export function effectiveAbsenceImportConfig(
  config: AbsenceImportPolicy["config"],
  sourceId: string,
  row: Record<string, unknown>,
  member: Record<string, unknown>,
): AbsenceImportPolicy["config"] {
  const maxAge = typeof member.maxAge === "string" ? member.maxAge : row.maxAge;
  return typeof maxAge === "string"
    ? {
        ...config,
        sources: { ...config.sources, [sourceId]: { ...config.sources?.[sourceId], maxAge } },
      }
    : config;
}

export function resolveAbsenceImportWindow(
  db: Db,
  sourceId: string,
  policy: AbsenceImportPolicy,
  deviceId = "",
): AbsenceImportWindow {
  const sourceConfig =
    db
      .prepare<[string], { config: string }>("SELECT config FROM sources WHERE id = ?")
      .get(sourceId)?.config ?? null;
  const memberConfig = deviceId
    ? (db
        .prepare<[string, string], { config_override: string }>(
          "SELECT config_override FROM source_devices WHERE source_id = ? AND device_id = ?",
        )
        .get(sourceId, deviceId)?.config_override ?? null)
    : null;
  const member =
    memberConfig === null
      ? {}
      : sourceDeviceConfigOverrideCodec.parseWithFallback(memberConfig, { rowId: sourceId });
  const row =
    sourceConfig === null
      ? {}
      : sourcesConfigCodec.parseWithFallback(sourceConfig, { rowId: sourceId });
  const config = effectiveAbsenceImportConfig(policy.config, sourceId, row, member);
  return {
    sourceId,
    cutoff: getSourceCutoffDate(config, sourceId),
    sourceConfig,
    memberConfig,
    deviceId,
    authority: policy.authority,
  };
}

export function importWindowIsCurrent(db: Db, window: AbsenceImportWindow): boolean {
  if (
    window.authority &&
    Atomics.load(new Int32Array(window.authority.buffer), 0) !== window.authority.revision
  )
    return false;
  const config =
    db
      .prepare<[string], { config: string }>("SELECT config FROM sources WHERE id = ?")
      .get(window.sourceId)?.config ?? null;
  if (config !== window.sourceConfig) return false;
  const memberConfig = window.deviceId
    ? (db
        .prepare<[string, string], { config_override: string }>(
          "SELECT config_override FROM source_devices WHERE source_id = ? AND device_id = ?",
        )
        .get(window.sourceId, window.deviceId)?.config_override ?? null)
    : null;
  return memberConfig === window.memberConfig;
}

/** Contacts remain observable regardless of the import window, as on ingestion. */
export function protectedByImportWindow(
  window: AbsenceImportWindow | undefined,
  createdAt: string,
  documentType: string | null,
): boolean {
  return (
    window?.cutoff !== undefined &&
    window.cutoff !== null &&
    documentType !== "contact" &&
    createdAt < window.cutoff
  );
}

/** A queued config authority was revoked while its writer transaction was running. */
export class AbsenceImportWindowChangedError extends Error {
  constructor() {
    super("Import window changed during snapshot reconciliation; retry the page");
  }
}

export function assertImportWindowAuthority(window: AbsenceImportWindow | undefined): void {
  if (
    window?.authority &&
    Atomics.load(new Int32Array(window.authority.buffer), 0) !== window.authority.revision
  )
    throw new AbsenceImportWindowChangedError();
}

export const IMPORT_PROTECTED_IDS_SQL = `
    SELECT d.id FROM documents d INDEXED BY idx_documents_source_created_revision
    WHERE d.source_id = ? AND d.source_created_at < ?
      AND (SELECT json_extract(t.metadata, '$.documentType')
             FROM documents t INDEXED BY idx_documents_id_document_type WHERE t.id = d.id) IS NOT 'contact'
  `;

/** Covering indexes keep this reader-side date scan out of document content overflow pages. */
export function readImportProtectedIds(
  db: Db,
  window: AbsenceImportWindow | undefined,
): Set<string> {
  if (!window?.cutoff) return new Set();
  return new Set(
    db
      .prepare<[string, string], { id: string }>(IMPORT_PROTECTED_IDS_SQL)
      .all(window.sourceId, window.cutoff)
      .map((row) => row.id),
  );
}

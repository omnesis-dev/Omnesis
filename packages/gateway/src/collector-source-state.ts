// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** What a collector is told about the sources it hosts, read from the database. */

import { getDevice } from "./data/repositories/DeviceRepository.js";
import { deviceSupportsExistingSourceExecution } from "./data/repositories/SourceMemberConfigContractRepository.js";
import {
  getSourceForMember,
  listSourcesForMember,
  type SourceRecord,
} from "./data/repositories/SourceRepository.js";
import { labFeatureEnabled } from "./lab/store.js";
import type { WsRequestPayload } from "@omnesis/core";
import type { DeviceId, SourceId } from "@omnesis/types";
import type Database from "better-sqlite3";

type Db = Database.Database;

/**
 * The full statement of what this collector hosts, or null for any other
 * device: phones and the browser extension push their own sources and have no
 * use for it. An empty list is a statement too. A collector whose last source
 * was removed or reassigned learns from it to stop running that source.
 */
export function collectorSourcesSnapshot(
  db: Db,
  deviceId: DeviceId,
): WsRequestPayload<"sources.snapshot"> | null {
  const device = getDevice(db, deviceId);
  if (device?.kind !== "collector") return null;
  return {
    sources: listSourcesForMember(db, deviceId).filter((source) =>
      deviceSupportsExistingSourceExecution(db, source, device),
    ),
    ...(labFeatureEnabled(db, "imageUnderstanding") ? { lab: { imageUnderstanding: true } } : {}),
  };
}

/** One source with this device's effective settings; null when the device does not run it. */
export function sourceRunBy(db: Db, deviceId: DeviceId, sourceId: SourceId): SourceRecord | null {
  const device = getDevice(db, deviceId);
  const source = getSourceForMember(db, sourceId, deviceId);
  return device && source && deviceSupportsExistingSourceExecution(db, source, device)
    ? source
    : null;
}

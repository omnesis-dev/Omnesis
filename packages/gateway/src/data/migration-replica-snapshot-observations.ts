// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/** Shared by fresh schema creation and the additive membership migration. */
export function createReplicaSnapshotObservationsTable(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS replica_snapshot_observations (
        namespace TEXT NOT NULL,
        source_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        stream_id TEXT NOT NULL,
        observation_id TEXT NOT NULL,
        observed_at INTEGER NOT NULL,
        matured_keys TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (namespace, source_id, device_id, stream_id, observation_id)
      );
      CREATE INDEX IF NOT EXISTS idx_replica_snapshot_observations_at
        ON replica_snapshot_observations(observed_at);
      CREATE INDEX IF NOT EXISTS idx_replica_snapshot_observations_source_device
        ON replica_snapshot_observations(source_id, device_id);`);
}

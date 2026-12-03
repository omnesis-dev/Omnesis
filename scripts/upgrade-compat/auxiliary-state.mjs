// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const schema = {
  tableName: "upgrade_metrics",
  displayName: "Upgrade metrics",
  description: "Invented historical upgrade records",
  columns: [
    { name: "id", type: "VARCHAR", description: "Stable record identity" },
    { name: "value", type: "DOUBLE", description: "Invented measurement" },
  ],
  primaryKey: ["id"],
};

async function configuration(checkout, output) {
  const { ConfigStore } = await import(
    pathToFileURL(join(checkout, "packages/gateway/src/config-store.ts")).href
  );
  const store = new ConfigStore({ filePath: join(output, "omnesis.json") });
  try {
    await store.load();
    const config = store.get();
    return {
      cycleInterval: config.indexer?.cycleInterval,
      sourceSyncInterval: config.sources?.["maildir:upgrade-fixture"]?.syncInterval,
    };
  } finally {
    store.stop();
  }
}

async function analytics(checkout, output, seed, encryptionKeyHex) {
  const { AnalyticsDb } = await import(
    pathToFileURL(join(checkout, "packages/gateway/src/analytics-db.ts")).href
  );
  const path = join(output, "analytics.db");
  if (!seed && encryptionKeyHex) {
    const unkeyed = new AnalyticsDb(path);
    try {
      await assert.rejects(() => unkeyed.open(), "Encrypted analytics must refuse an unkeyed open");
    } finally {
      await unkeyed.close();
    }
  }
  const db = new AnalyticsDb(path, { encryptionKeyHex });
  try {
    await db.open();
    if (seed) {
      await db.ensureTable(schema, "upgrade:fixture");
      await db.insertRecords(schema.tableName, [{ id: "historical", value: 37 }], ["id"]);
    }
    const rows = (await db.executeQuery("SELECT id, value FROM upgrade_metrics ORDER BY id")).rows;
    if (!seed) {
      assert.deepEqual(rows, [["historical", 37]], "Historical analytics records changed");
      await db.ensureTable(schema, "upgrade:fixture");
      await db.insertRecords(schema.tableName, [{ id: "historical", value: 38 }], ["id"]);
      assert.deepEqual(
        (await db.executeQuery("SELECT id, value FROM upgrade_metrics ORDER BY id")).rows,
        [["historical", 38]],
        "Analytics continuation must update its existing identity",
      );
    }
    return rows;
  } finally {
    await db.close();
  }
}

export async function seedAuxiliaryState(checkout, output, encryptionKeyHex) {
  writeFileSync(
    join(output, "omnesis.json"),
    JSON.stringify({
      indexer: { cycleInterval: "43s" },
      sources: { "maildir:upgrade-fixture": { syncInterval: "47s" } },
    }),
    { mode: 0o600 },
  );
  const historicalConfig = await configuration(checkout, output);
  assert.deepEqual(historicalConfig, { cycleInterval: "43s", sourceSyncInterval: "47s" });
  return {
    configuration: historicalConfig,
    analytics: await analytics(checkout, output, true, encryptionKeyHex),
  };
}

export async function verifyAuxiliaryState(checkout, output, historical, encryptionKeyHex) {
  assert.deepEqual(
    await configuration(checkout, output),
    historical.configuration,
    "Historical source settings and indexer configuration changed",
  );
  assert.deepEqual(
    await analytics(checkout, output, false, encryptionKeyHex),
    historical.analytics,
  );
  return ["historical-config-preservation", "historical-analytics-preservation-and-continuation"];
}

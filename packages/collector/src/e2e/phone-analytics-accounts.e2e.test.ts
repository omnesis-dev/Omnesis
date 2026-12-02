// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Two accounts of one phone source on one gateway.
 *
 * The universe's synthetic iPhone hosts `apple-health:<synthetic account>`
 * and fills the HealthKit tables. A second iPhone then pairs and pushes
 * `apple-health:local`, the account a real phone uses, into the same tables.
 * Every HealthKit table names `account_id` as its account column, so both
 * accounts' rows land side by side and the second phone's tombstones reach
 * only its own rows.
 *
 * A table whose schema names no account column — what an older app declares
 * — cannot keep the accounts apart, so a second account's deleting page into
 * it is refused deliberately: 409 `ANALYTICS_TABLE_NOT_SHAREABLE`, nothing
 * written, and the refusal shown as that source's sync error.
 */
import "./synth-env.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SyntheticE2EHarness, type HarnessDevice } from "./synth-harness.js";

const SYNTHETIC = "apple-health:ios-synth-johnsmith";
const SYNTHETIC_ACCOUNT = "ios-synth-johnsmith";
const PHONE = "apple-health:local";

describe("two apple-health accounts on one gateway", () => {
  let harness: SyntheticE2EHarness;
  let syntheticPhone: HarnessDevice;
  let phoneToken: string;

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({ gatewayMode: "stable" });
    await harness.start();
    syntheticPhone = harness.deviceForSource(SYNTHETIC);
    await harness.triggerSyncAndWait(SYNTHETIC, 60_000, syntheticPhone);

    // A second iPhone, holding only the write scope its HealthKit source needs.
    const created = await harness.gatewayJson<{ device: { id: string }; token: string }>(
      "/admin/devices",
      {
        method: "POST",
        body: JSON.stringify({
          name: "Second iPhone",
          kind: "ios",
          scopes: ["write:apple-health"],
        }),
      },
    );
    phoneToken = created.token;
    const source = await harness.gatewayFetch("/admin/sources", {
      method: "POST",
      body: JSON.stringify({
        type: "apple-health",
        accountId: "local",
        deviceId: created.device.id,
      }),
    });
    expect(source.status).toBe(200);
  }, 180_000);

  afterAll(async () => {
    await harness.destroy();
  }, 15_000);

  const ingest = (token: string, body: Record<string, unknown>) =>
    fetch(`${harness.gatewayUrl}/analytics/ingest`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const query = async (sql: string): Promise<unknown[][]> =>
    (
      await harness.gatewayJson<{ rows: unknown[][] }>("/analytics/sql", {
        method: "POST",
        body: JSON.stringify({ sql }),
      })
    ).rows;

  const statusOf = async (id: string) =>
    harness.gatewayJson<{ state: string; errorMessage?: string }>(
      `/admin/sync/status/${encodeURIComponent(id)}`,
    );

  test("the second account's rows land beside the first's and its tombstones stay its own", async () => {
    const [[syntheticCount, syntheticId]] = (await query(
      `SELECT COUNT(*), MIN(id) FROM health_body WHERE account_id = '${SYNTHETIC_ACCOUNT}'`,
    )) as [[number | string, string]];
    expect(Number(syntheticCount)).toBeGreaterThan(0);

    // A page that adds a sample and names one of the other account's.
    const res = await ingest(phoneToken, {
      tableName: "health_body",
      sourceId: PHONE,
      records: [
        {
          id: "e2e-second-phone-sample-1",
          account_id: "local",
          metric: "HKQuantityTypeIdentifierBodyMass",
          metric_slug: "body_mass",
          value: 64.2,
          unit: "kg",
          start_time: "2026-03-02T07:00:00.000Z",
          end_time: "2026-03-02T07:00:00.000Z",
        },
      ],
      deletedIds: [syntheticId],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ingested: 1, deleted: 0 });

    const byAccount = await query(
      "SELECT account_id, COUNT(*) FROM health_body GROUP BY account_id ORDER BY account_id",
    );
    expect(byAccount.map(([account, count]) => [account, Number(count)])).toEqual([
      [SYNTHETIC_ACCOUNT, Number(syntheticCount)],
      ["local", 1],
    ]);
    expect(await query(`SELECT id FROM health_body WHERE id = '${syntheticId}'`)).toEqual([
      [syntheticId],
    ]);
    expect((await statusOf(PHONE)).state).not.toBe("error");
  }, 60_000);

  test("a table without an account column refuses the second account and says so", async () => {
    // A schema that names no account column, as an older app sends.
    const legacy = {
      tableName: "health_legacy_probe",
      displayName: "Legacy probe",
      description: "Invented readings under a schema that names no account column",
      columns: [
        { name: "id", type: "VARCHAR", description: "Sample id" },
        { name: "account_id", type: "VARCHAR", description: "Source account" },
        { name: "value", type: "DOUBLE", description: "Reading" },
      ],
      primaryKey: ["id"],
      semanticTimeColumn: null,
      record: { titleColumns: ["id"], keyColumns: ["id", "value"] },
    };
    const first = await ingest(syntheticPhone.token, {
      tableName: legacy.tableName,
      sourceId: SYNTHETIC,
      schema: legacy,
      records: [{ id: "legacy-1", account_id: SYNTHETIC_ACCOUNT, value: 1 }],
    });
    expect(first.status).toBe(200);

    const refused = await ingest(phoneToken, {
      tableName: legacy.tableName,
      sourceId: PHONE,
      schema: legacy,
      records: [{ id: "legacy-2", account_id: "local", value: 2 }],
      deletedIds: ["legacy-1"],
    });
    expect(refused.status).toBe(409);
    const envelope = (await refused.json()) as { error: string; code: string };
    expect(envelope.code).toBe("ANALYTICS_TABLE_NOT_SHAREABLE");
    expect(envelope.error).toContain(PHONE);

    // Nothing of the refused page was written, and the other account is untouched.
    expect(await query(`SELECT id FROM ${legacy.tableName} ORDER BY id`)).toEqual([["legacy-1"]]);
    const status = await statusOf(PHONE);
    expect(status.state).toBe("error");
    expect(status.errorMessage).toBe(envelope.error);
    expect((await statusOf(SYNTHETIC)).state).not.toBe("error");
  }, 60_000);
});

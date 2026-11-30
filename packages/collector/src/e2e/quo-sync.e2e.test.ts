// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Gateway-level E2E driving the REAL Quo source through the full collector →
 * gateway → indexer → search pipeline, on a stable gateway: Quo is offered
 * without experimental mode, so nothing here may depend on it.
 *
 * The `e2e-minimal` universe ships a Quo workspace, so the synth twin runs the
 * real client, newest-first walk, contact lookup and normalizer over the
 * in-memory Quo API; only the API key, the network and the clock the first
 * history window is measured from are replaced. Asserts, through a spawned
 * gateway:
 *   - the first sync lands one document per text, titled with the contact
 *     names the workspace's Quo contacts give, threaded by conversation, with
 *     a group text naming every other party;
 *   - the workspace's own side resolves to the operator's self person through
 *     the descriptor's `selfIdentity` alias, never a person of its own;
 *   - a later sync picks up exactly a new text and one Quo listed late, below
 *     the watermark, through the overlap re-read — and nothing is duplicated.
 *
 * The controller is reached through a dynamic import: a static one would load
 * the synth package, and cache the active universe, before the harness sets
 * `OMNESIS_SYNTH_UNIVERSE`.
 */

import "./synth-env.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import Database from "better-sqlite3";
import { SyntheticE2EHarness } from "./synth-harness.js";
import type { QuoWrapsRealController } from "@omnesis/provider-quo-synth";

const ORG = "ORexample01";
const SOURCE_ID = `quo-messages:${ORG}`;
const SELF_LID = `quo:${ORG}`;
const MAYA = "+15550100431";
const FIRST_SYNC = [
  "ACexample0001",
  "ACexample0002",
  "ACexample0003",
  "ACexample0004",
  "ACexample0005",
  "ACexample0006",
  "ACexample0007",
];

interface DocRow {
  id: string;
  external_id: string;
  title: string;
  content: string;
  metadata: string;
}

async function controller(): Promise<QuoWrapsRealController> {
  const mod = await import("@omnesis/provider-quo-synth");
  const ctrl = mod.getQuoWrapsRealController(SOURCE_ID);
  if (!ctrl) throw new Error(`no wraps-real controller registered for ${SOURCE_ID}`);
  return ctrl;
}

async function waitFor<T>(
  probe: () => T | undefined | Promise<T | undefined>,
  what: string,
  timeoutMs = 60_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

describe("Quo wraps-real: texts, contact names, self identity, late and new texts", () => {
  let harness: SyntheticE2EHarness;
  let db: InstanceType<typeof Database>;

  const docs = (): DocRow[] =>
    db
      .prepare(
        "SELECT id, external_id, title, content, metadata FROM documents WHERE source_id = ? ORDER BY external_id",
      )
      .all(SOURCE_ID) as DocRow[];
  const doc = (externalId: string): DocRow => {
    const row = docs().find((d) => d.external_id === externalId);
    if (!row) throw new Error(`no document ${externalId}`);
    return row;
  };
  const peopleOf = (externalId: string) =>
    db
      .prepare(
        `SELECT dp.role AS role, p.is_self AS isSelf, p.canonical_name AS name
         FROM document_people dp
         JOIN documents d ON d.id = dp.document_id
         JOIN people p ON p.id = dp.person_id
         WHERE d.source_id = ? AND d.external_id = ?
         ORDER BY dp.role, p.canonical_name`,
      )
      .all(SOURCE_ID, externalId) as Array<{ role: string; isSelf: number; name: string }>;
  const aliasOwner = (type: string, alias: string) =>
    db
      .prepare(
        `SELECT p.is_self AS isSelf, p.canonical_name AS name FROM person_aliases a
         JOIN people p ON p.id = a.person_id
         WHERE a.alias_type = ? AND a.alias = ? AND p.merged_into IS NULL`,
      )
      .get(type, alias) as { isSelf: number; name: string } | undefined;

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({
      gatewayMode: "stable",
      universe: "e2e-minimal",
      extraGatewayConfig: {
        // The install-level operator: the self person the alias attaches to.
        // A self is only created with an identifier, not from a name alone.
        self: { name: "John Smith", emails: ["john.smith@example.com"] },
      },
    });
    await harness.start();
    expect(harness.getSourceIds()).toContain(SOURCE_ID);
    db = new Database(harness.getDbPath(), { readonly: true });
    // The self person is bootstrapped from the config after boot, and the
    // collector's self-identity push pairs the workspace's alias onto it;
    // both happen before the first sync, as on a real install.
    await waitFor(
      () => (aliasOwner("lid", SELF_LID)?.isSelf === 1 ? true : undefined),
      "the Quo self alias on the self person",
      120_000,
    );
    await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    await harness.waitForPeopleResolution(60_000);
  }, 240_000);

  afterAll(async () => {
    db?.close();
    await harness?.destroy();
  }, 30_000);

  test("the first sync lands one document per text in the history window", () => {
    expect(docs().map((d) => d.external_id)).toEqual(FIRST_SYNC);
    // The two texts the workspace lists only later are not there yet.
    expect(docs().some((d) => d.external_id === "ACexample0008")).toBe(false);
  });

  test("titles and From/To lines carry the workspace's contact names", () => {
    expect(doc("ACexample0001").title).toBe(`Text from ${MAYA} (Maya Reeves)`);
    expect(doc("ACexample0002").title).toBe(`Text to ${MAYA} (Maya Reeves)`);
    expect(doc("ACexample0003").content).toContain("From: +15550100432 (Jamie Lopez)");
    // A number no contact names is shown as the number alone.
    expect(doc("ACexample0006").title).toBe("Text from +15550100434");
    expect(doc("ACexample0007").content).toContain("_1 attachment (image/jpeg)_");
  });

  test("texts are threaded by conversation, and a group text names every party", () => {
    const meta = (id: string) => JSON.parse(doc(id).metadata);
    expect(meta("ACexample0001").extra).toMatchObject({
      direction: "incoming",
      fromSelf: false,
      threadId: "CNexamplemaya",
      isGroup: false,
      quoNumber: "+15550100410",
      quoNumberName: "Main line",
    });
    expect(meta("ACexample0002").extra).toMatchObject({
      direction: "outgoing",
      fromSelf: true,
      threadId: "CNexamplemaya",
    });
    expect(meta("ACexample0004").extra).toMatchObject({
      fromSelf: true,
      isGroup: true,
      threadId: "CNexamplesite",
      counterparts: [MAYA, "+15550100432", "+15550100433"],
    });
    expect(meta("ACexample0005").extra).toMatchObject({ isGroup: true, threadId: "CNexamplesite" });
    expect(meta("ACexample0004").sourceUrl).toBe(
      "https://my.quo.com/inbox/PNexample01/c/CNexamplesite?at=ACexample0004",
    );
  });

  test("the workspace's own side resolves to the self person, not a new one", () => {
    expect(aliasOwner("lid", SELF_LID)).toEqual({ isSelf: 1, name: "John Smith" });
    expect(peopleOf("ACexample0002")).toEqual([
      { role: "recipient", isSelf: 0, name: "Maya Reeves" },
      { role: "sender", isSelf: 1, name: "John Smith" },
    ]);
    expect(peopleOf("ACexample0005")).toEqual([
      { role: "recipient", isSelf: 0, name: "Jamie Lopez" },
      { role: "recipient", isSelf: 1, name: "John Smith" },
      { role: "recipient", isSelf: 0, name: "Maya Reeves" },
      { role: "sender", isSelf: 0, name: "David Lin" },
    ]);
    // The counterpart carries the contact's name and number on one person.
    expect(aliasOwner("phone", MAYA)).toEqual({ isSelf: 0, name: "Maya Reeves" });
  });

  test("texts are searchable", async () => {
    await harness.refreshSearchSnapshot();
    const res = (await harness.gatewayJson(
      `/documents/search?q=${encodeURIComponent("moisture meter")}&limit=50`,
    )) as { results?: Array<{ source_id: string; title: string }> };
    expect(res.results ?? []).toContainEqual(
      expect.objectContaining({
        source_id: SOURCE_ID,
        title: "Group text from +15550100433 (David Lin)",
      }),
    );
  });

  test("a later sync adds exactly a new text and one listed late, and nothing twice", async () => {
    const ctrl = await controller();
    const released = ctrl.releaseListedLater();
    // One text created after the watermark, and one Quo lists only now although
    // it was created minutes before the newest text the first sync read.
    expect(released.map((m) => [m.id, m.createdAt])).toEqual([
      ["ACexample0008", "2026-11-20T15:35:00.000Z"],
      ["ACexample0009", "2026-11-20T17:10:00.000Z"],
    ]);
    await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    const after = await waitFor(() => {
      const rows = docs();
      return rows.length >= FIRST_SYNC.length + 2 ? rows : undefined;
    }, "the new and the late text");
    expect(after.map((d) => d.external_id)).toEqual([
      ...FIRST_SYNC,
      "ACexample0008",
      "ACexample0009",
    ]);
    expect(doc("ACexample0008").title).toBe(`Text from ${MAYA} (Maya Reeves)`);
    expect(doc("ACexample0009").title).toBe("Text to +15550100434");

    // Nothing new upstream: another sync re-reads the overlap and adds nothing.
    await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    const settled = docs();
    expect(settled.map((d) => d.external_id)).toEqual(after.map((d) => d.external_id));
    expect(settled.map((d) => d.id)).toEqual(after.map((d) => d.id));
  });
});

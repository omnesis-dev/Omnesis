// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Gateway-level E2E for a Beeper chat day too long for one document. The
 * `oversized-days` universe holds a WhatsApp chat with 1,600 messages on one
 * day; the synth twin runs the real Beeper client and normalizer over the
 * in-memory Beeper server. Asserts, through a spawned gateway, that the day is
 * stored as the day document and two continuation parts, each within the
 * content cap, that the gateway presents them as one whole, and that every
 * message is stored once.
 *
 * The suite has a file of its own because the synth twin keeps the universe it
 * first loaded for the life of the test process.
 */

import "./synth-env.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import Database from "better-sqlite3";
import { SyntheticE2EHarness } from "./synth-harness.js";

const SOURCE_ID = "beeper:whatsapp";
const DAY = "!whatsapp-example-inventory:beeper.example:2026-11-08";
/** The cap on one document's content, in characters. */
const MAX_DOCUMENT_CHARS = 200_000;

interface DocumentView {
  continuation?: { part: number; parts: number; documents: { id: string; part: number }[] };
  items?: { id: string }[];
}

describe("Beeper: a day too long for one document", () => {
  let harness: SyntheticE2EHarness;
  let db: InstanceType<typeof Database>;

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({ gatewayMode: "experimental", universe: "oversized-days" });
    await harness.start();
    expect(harness.getSourceIds()).toContain(SOURCE_ID);
    db = new Database(harness.getDbPath(), { readonly: true });
    await harness.triggerSyncAndWait(SOURCE_ID, 120_000);
  }, 240_000);

  afterAll(async () => {
    db?.close();
    await harness?.destroy();
  }, 30_000);

  test("is stored as the day and two continuation parts, each within the cap, every message once", async () => {
    const rows = db
      .prepare(
        "SELECT id, external_id, content FROM documents WHERE source_id = ? ORDER BY external_id",
      )
      .all(SOURCE_ID) as Array<{ id: string; external_id: string; content: string }>;
    expect(rows.map((r) => r.external_id)).toEqual([DAY, `${DAY}#part-2`, `${DAY}#part-3`]);
    const members = rows.map((r, i) => ({ id: r.id, part: i + 1 }));
    const views: DocumentView[] = [];
    for (const [i, row] of rows.entries()) {
      expect(row.content.length, row.external_id).toBeLessThanOrEqual(MAX_DOCUMENT_CHARS);
      const view = await harness.gatewayJson<DocumentView>(`/documents/${row.id}`);
      expect(view.continuation, row.external_id).toEqual({
        part: i + 1,
        parts: 3,
        documents: members,
      });
      views.push(view);
    }
    const itemIds = views.flatMap((view) => (view.items ?? []).map((item) => item.id));
    expect(itemIds).toHaveLength(1600);
    expect(new Set(itemIds).size).toBe(1600);
  });
});

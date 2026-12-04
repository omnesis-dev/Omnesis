// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * Gateway-level E2E driving the REAL Beeper source through the full collector →
 * gateway → indexer → search pipeline. Beeper is experimental, so the gateway
 * runs in experimental mode; a second, stable gateway proves it is not offered
 * without that mode.
 *
 * The `e2e-minimal` universe ships a Beeper inbox, so the synth twin runs the
 * real client, chat walk and normalizer over the in-memory Beeper server; only
 * the sign-in, the network and the clock the first history window is measured
 * from are replaced. Asserts, through a spawned gateway:
 *   - the first sync lands one document per chat per day across three networks,
 *     each labelled with its network, archived and group chats included;
 *   - the inbox owner resolves to the operator's self person, and a cast member
 *     is the person their email already names;
 *   - a closed Beeper is a transient failure naming the fix, never a sign-in
 *     problem, that keeps the cursor;
 *   - a later sync re-renders the changed chat's days in place and duplicates
 *     nothing;
 *   - nothing but read requests ever reached Beeper.
 *
 * People are read from the universe's cast, never spelled out here. The
 * controller is reached through a dynamic import: a static one would load the
 * synth package, and cache the active universe, before the harness sets
 * `OMNESIS_SYNTH_UNIVERSE`.
 */

import "./synth-env.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import Database from "better-sqlite3";
import { getSyncState } from "./helpers.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import type { BeeperWrapsRealController } from "@omnesis/provider-beeper-synth";
import type { StatusChangeEvent } from "../sync-engine-types.js";

const ACCOUNT = "demo-beeper.example";
const SOURCE_ID = `beeper:${ACCOUNT}`;
const JANE_CHAT = "!linkedin-example-jane:beeper.example";
const GROUP_CHAT = "!whatsapp-example-climbing:beeper.example";
const FIRST_SYNC = [
  "!instagram-example-alex:beeper.example:2026-11-15",
  "!linkedin-example-carol:beeper.example:2026-10-02",
  `${JANE_CHAT}:2026-11-18`,
  `${JANE_CHAT}:2026-11-19`,
  `${GROUP_CHAT}:2026-11-10`,
];

interface CastPerson {
  id: string;
  name: string;
  emails?: string[];
}
const cast = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../evals/universes/e2e-minimal/cast.json",
    ),
    "utf8",
  ),
) as { self: string; people: CastPerson[] };
const person = (id: string): CastPerson => cast.people.find((p) => p.id === id)!;
const SELF = person(cast.self);
const JANE = person("p_jane");

interface DocRow {
  id: string;
  external_id: string;
  title: string;
  content: string;
  content_hash: string;
  metadata: string;
}

async function controller(): Promise<BeeperWrapsRealController> {
  const mod = await import("@omnesis/provider-beeper-synth");
  const ctrl = mod.getBeeperWrapsRealController(SOURCE_ID);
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

describe("Beeper wraps-real: chats per day across networks, people, a closed app, later messages", () => {
  let harness: SyntheticE2EHarness;
  let db: InstanceType<typeof Database>;

  const docs = (): DocRow[] =>
    db
      .prepare(
        "SELECT id, external_id, title, content, content_hash, metadata FROM documents WHERE source_id = ? ORDER BY external_id",
      )
      .all(SOURCE_ID) as DocRow[];
  const doc = (externalId: string): DocRow => {
    const row = docs().find((d) => d.external_id === externalId);
    if (!row) throw new Error(`no document ${externalId}`);
    return row;
  };
  const meta = (externalId: string) =>
    JSON.parse(doc(externalId).metadata) as { tags?: string[]; extra: Record<string, unknown> };
  const peopleOf = (externalId: string) =>
    db
      .prepare(
        `SELECT p.is_self AS isSelf, p.canonical_name AS name
         FROM document_people dp
         JOIN documents d ON d.id = dp.document_id
         JOIN people p ON p.id = dp.person_id
         WHERE d.source_id = ? AND d.external_id = ?
         ORDER BY p.is_self DESC, p.canonical_name`,
      )
      .all(SOURCE_ID, externalId) as Array<{ isSelf: number; name: string }>;
  const cursorText = async () =>
    JSON.stringify(
      ((await getSyncState(harness.gatewayUrl, harness.apiKey, SOURCE_ID)) as { cursor?: unknown })
        .cursor,
    );

  /** One triggered sync that must fail; returns the status it failed with. */
  const failingSync = async () => {
    let failure: StatusChangeEvent | undefined;
    const stop = harness.onStatusChange((change) => {
      if (change.sourceId === SOURCE_ID && change.event === "sync.error") failure ??= change;
    });
    try {
      await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    } finally {
      stop();
    }
    if (!failure) throw new Error("the sync did not fail");
    return failure.status;
  };

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      universe: "e2e-minimal",
      extraGatewayConfig: {
        // The install-level operator: the self person an `isSelf` mention resolves to.
        self: { name: SELF.name, emails: [SELF.emails![0]] },
      },
    });
    await harness.start();
    expect(harness.getSourceIds()).toContain(SOURCE_ID);
    db = new Database(harness.getDbPath(), { readonly: true });
    await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    await harness.waitForPeopleResolution(60_000);
  }, 240_000);

  afterAll(async () => {
    db?.close();
    await harness?.destroy();
  }, 30_000);

  test("the first sync lands one document per chat per day, labelled with its network", () => {
    expect(docs().map((d) => d.external_id)).toEqual([...FIRST_SYNC].sort());
    expect(doc(`${JANE_CHAT}:2026-11-18`).title).toBe(
      `LinkedIn chat with ${JANE.name} — 2026-11-18`,
    );
    expect(doc(`${GROUP_CHAT}:2026-11-10`).title).toBe(
      "WhatsApp group chat Climbing wall regulars — 2026-11-10",
    );
    expect(doc(`${JANE_CHAT}:2026-11-18`).content).toContain(
      `${SELF.name}: Happy to talk. Thursday afternoon is open.`,
    );
    expect(meta(`${JANE_CHAT}:2026-11-19`)).toMatchObject({
      tags: ["linkedin", "Follow up"],
      extra: { network: "LinkedIn", bridgeType: "linkedin", accountId: "linkedin" },
    });
    expect(meta("!instagram-example-alex:beeper.example:2026-11-15")).toMatchObject({
      tags: ["instagram"],
      extra: { network: "Instagram", isGroup: false, direction: "sent" },
    });
    expect(meta("!linkedin-example-carol:beeper.example:2026-10-02").extra).toMatchObject({
      archived: true,
    });
    expect(meta(`${GROUP_CHAT}:2026-11-10`).extra).toMatchObject({
      isGroup: true,
      messageCount: 3,
      network: "WhatsApp",
    });
  });

  test("the inbox owner is the self person, and a cast member is the person their email names", () => {
    const people = peopleOf(`${JANE_CHAT}:2026-11-18`);
    expect(people).toEqual([
      { isSelf: 1, name: SELF.name },
      { isSelf: 0, name: JANE.name },
    ]);
    const byEmail = db
      .prepare(
        `SELECT p.canonical_name AS name FROM person_aliases a
         JOIN people p ON p.id = a.person_id
         WHERE a.alias_type = 'email' AND a.alias = ? AND p.merged_into IS NULL`,
      )
      .get(JANE.emails![0]) as { name: string } | undefined;
    expect(byEmail?.name).toBe(JANE.name);
    expect(peopleOf(`${GROUP_CHAT}:2026-11-10`).map((p) => p.isSelf)).toEqual([1, 0, 0]);
  });

  test("chats are searchable", async () => {
    await harness.refreshSearchSnapshot();
    const res = (await harness.gatewayJson(
      `/documents/search?q=${encodeURIComponent("spare harness")}&limit=50`,
    )) as { results?: Array<{ source_id: string; title: string }> };
    expect(res.results ?? []).toContainEqual(
      expect.objectContaining({
        source_id: SOURCE_ID,
        title: "WhatsApp group chat Climbing wall regulars — 2026-11-10",
      }),
    );
  });

  test("a closed Beeper is a transient failure naming the fix, and keeps the cursor", async () => {
    const ctrl = await controller();
    const before = await cursorText();
    ctrl.server.down = true;
    try {
      const status = await failingSync();
      expect(status.state).toBe("error");
      expect(status.lastError).toMatch(/beeper is not answering/i);
      expect(status.remediation?.summary).toMatch(/^open beeper/i);
      expect(await cursorText()).toBe(before);
    } finally {
      ctrl.server.down = false;
    }
    expect(docs().map((d) => d.external_id)).toEqual([...FIRST_SYNC].sort());
  });

  test("later messages re-render their chat's days in place and duplicate nothing", async () => {
    const ctrl = await controller();
    const first = docs();
    expect(ctrl.postLater().map((m) => [m.chatId, m.time])).toEqual([
      [JANE_CHAT, "2026-11-19T15:10:00.000Z"],
      [JANE_CHAT, "2026-11-20T16:40:00.000Z"],
    ]);

    await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    const after = await waitFor(() => {
      const rows = docs();
      return rows.length > first.length ? rows : undefined;
    }, "the new chat day");
    expect(after.map((d) => d.external_id)).toEqual(
      [...FIRST_SYNC, `${JANE_CHAT}:2026-11-20`].sort(),
    );
    // The changed day is the same document, updated in place.
    const changed = doc(`${JANE_CHAT}:2026-11-19`);
    const was = first.find((d) => d.external_id === `${JANE_CHAT}:2026-11-19`)!;
    expect(changed.id).toBe(was.id);
    expect(changed.content).toContain("Accepted, see you then.");
    expect(changed.content_hash).not.toBe(was.content_hash);
    // Every other chat-day is untouched.
    for (const row of first.filter((d) => d.external_id !== was.external_id)) {
      expect(doc(row.external_id)).toEqual(row);
    }

    // Nothing new upstream: another cycle reads no chat and changes nothing.
    await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    expect(docs()).toEqual(after.map((row) => doc(row.external_id)));
    expect(docs().map((d) => d.id)).toEqual(after.map((d) => d.id));
  });

  test("nothing but read requests ever reached Beeper", async () => {
    const ctrl = await controller();
    expect(ctrl.server.writes()).toEqual([]);
    expect(new Set(ctrl.server.requests.map((r) => r.method))).toEqual(new Set(["GET"]));
    expect(ctrl.server.requests.some((r) => r.path.endsWith("/messages"))).toBe(true);
  });
});

describe("Beeper on a stable gateway", () => {
  let harness: SyntheticE2EHarness;

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({ gatewayMode: "stable", universe: "e2e-minimal" });
    await harness.start();
  }, 180_000);

  afterAll(async () => {
    await harness?.destroy();
  }, 30_000);

  test("is not offered without experimental mode, although the universe seeds it", async () => {
    const descriptor = harness.getDescriptors().find((d) => String(d.id) === "beeper");
    expect(descriptor?.experimental).toBe(true);
    expect(harness.getSourceIds()).not.toContain(SOURCE_ID);
    const { items } = await harness.gatewayJson<{ items: Array<{ id: string }> }>("/admin/sources");
    expect(items.map((s) => s.id)).not.toContain(SOURCE_ID);
    // Its siblings in the same universe are there.
    expect(items.map((s) => s.id)).toContain("quo-messages:ORexample01");
  });
});

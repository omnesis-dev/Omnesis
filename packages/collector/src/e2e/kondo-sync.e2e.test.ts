// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Gateway-level E2E driving the REAL Kondo source through the full collector →
 * gateway → indexer → search pipeline. Kondo is experimental, so the gateway
 * runs in experimental mode; a second, stable gateway proves it is not offered
 * without that mode.
 *
 * The `e2e-minimal` universe ships a Kondo inbox, so the synth twin runs the
 * real MCP client, inbox walk and normalizer over the in-memory Kondo server;
 * only the sign-in, the network and the clock the first history window is
 * measured from are replaced. Asserts, through a spawned gateway:
 *   - the first sync lands one document per chat per day, inbox and archive
 *     alike, titled by the other people in the chat, with Kondo labels as tags;
 *   - the inbox owner resolves to the operator's self person through the
 *     descriptor's `selfIdentity` alias, and every other member is a person
 *     keyed by their LinkedIn member id and public-profile handle;
 *   - a closed Kondo tab is a transient failure naming the fix, never a
 *     sign-in problem, that keeps the cursor — and a cycle it interrupts
 *     resumes where it stopped once the tab is open again;
 *   - a later sync re-renders exactly the changed chat's days, in place, and
 *     duplicates nothing;
 *   - only Kondo's read-only tools are ever called.
 *
 * The controller is reached through a dynamic import: a static one would load
 * the synth package, and cache the active universe, before the harness sets
 * `OMNESIS_SYNTH_UNIVERSE`.
 */

import "./synth-env.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import Database from "better-sqlite3";
import { READ_ONLY_TOOLS } from "@omnesis/provider-kondo";
import { getSyncState } from "./helpers.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import type { KondoWrapsRealController } from "@omnesis/provider-kondo-synth";
import type { StatusChangeEvent } from "../sync-engine-types.js";

const OWNER = "900000101";
const SOURCE_ID = `kondo:${OWNER}`;
/**
 * Every document of the first sync, in external-id order. The audit chat's one
 * day is long enough to continue in two further parts.
 */
const FIRST_SYNC = [
  "thread-example-audit:2026-11-07",
  "thread-example-audit:2026-11-07#part-2",
  "thread-example-audit:2026-11-07#part-3",
  "thread-example-leo:2026-11-12",
  "thread-example-leo:2026-11-13",
  "thread-example-leo:2026-11-14",
  "thread-example-nora:2026-10-02",
  "thread-example-offsite:2026-11-15",
  "thread-example-sarah:2026-11-18",
  "thread-example-sarah:2026-11-19",
  "thread-example-unnamed:2026-11-10",
];

interface DocRow {
  id: string;
  external_id: string;
  title: string;
  content: string;
  content_hash: string;
  metadata: string;
}

async function controller(): Promise<KondoWrapsRealController> {
  const mod = await import("@omnesis/provider-kondo-synth");
  const ctrl = mod.getKondoWrapsRealController(SOURCE_ID);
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

describe("Kondo wraps-real: chats per day, people, labels, a closed tab, later messages", () => {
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
  const aliasOwner = (alias: string) =>
    db
      .prepare(
        `SELECT p.id AS id, p.is_self AS isSelf, p.canonical_name AS name FROM person_aliases a
         JOIN people p ON p.id = a.person_id
         WHERE a.alias_type = 'lid' AND a.alias = ? AND p.merged_into IS NULL`,
      )
      .get(alias) as { id: string; isSelf: number; name: string } | undefined;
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
        // The install-level operator: the self person the alias attaches to.
        // A self is only created with an identifier, not from a name alone.
        self: { name: "John Smith", emails: ["john.smith@example.com"] },
      },
    });
    await harness.start();
    expect(harness.getSourceIds()).toContain(SOURCE_ID);
    db = new Database(harness.getDbPath(), { readonly: true });
    // The collector's self-identity push pairs the inbox owner's member id
    // onto the self person before the first sync, as on a real install.
    await waitFor(
      () => (aliasOwner(`linkedin:${OWNER}`)?.isSelf === 1 ? true : undefined),
      "the LinkedIn self alias on the self person",
      120_000,
    );
    await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    await harness.waitForPeopleResolution(60_000);
  }, 240_000);

  afterAll(async () => {
    db?.close();
    await harness?.destroy();
  }, 30_000);

  test("the first sync lands one document per chat per day, archived chats included", () => {
    expect(docs().map((d) => d.external_id)).toEqual(FIRST_SYNC);
    expect(doc("thread-example-sarah:2026-11-18").title).toBe(
      "LinkedIn chat with Sarah Mendez — 2026-11-18",
    );
    expect(doc("thread-example-offsite:2026-11-15").title).toBe(
      "LinkedIn chat with Sarah Mendez, Nora Patel, Leo Martins — 2026-11-15",
    );
    // LinkedIn's placeholder for a member it will not name is not a name.
    expect(doc("thread-example-unnamed:2026-11-10").title).toBe("LinkedIn chat — 2026-11-10");
    expect(doc("thread-example-sarah:2026-11-18").content).toContain(
      "John Smith: Thanks Sarah, happy to talk.",
    );
  });

  test("labels become tags, and the archive and groups are marked", () => {
    expect(meta("thread-example-sarah:2026-11-19").tags).toEqual(["Hiring"]);
    expect(meta("thread-example-nora:2026-10-02")).toMatchObject({
      tags: ["Advisors"],
      extra: { archived: true, isGroup: false, direction: "sent", inboxProfileId: OWNER },
    });
    expect(meta("thread-example-offsite:2026-11-15").extra).toMatchObject({
      archived: false,
      isGroup: true,
      messageCount: 3,
      participantProfileIds: ["900000102", "900000103", "900000104"],
    });
    expect(meta("thread-example-unnamed:2026-11-10").extra).toMatchObject({
      direction: "received",
      participants: [],
    });
  });

  test("the inbox owner is the self person, and members are keyed by LinkedIn id and handle", () => {
    expect(aliasOwner(`linkedin:${OWNER}`)).toMatchObject({ isSelf: 1, name: "John Smith" });
    const sarah = aliasOwner("linkedin:900000102");
    expect(sarah).toMatchObject({ isSelf: 0, name: "Sarah Mendez" });
    expect(aliasOwner("linkedin-in:sarah-mendez-example")?.id).toBe(sarah?.id);
    expect(peopleOf("thread-example-sarah:2026-11-18")).toEqual([
      { isSelf: 1, name: "John Smith" },
      { isSelf: 0, name: "Sarah Mendez" },
    ]);
    expect(peopleOf("thread-example-offsite:2026-11-15")).toEqual([
      { isSelf: 1, name: "John Smith" },
      { isSelf: 0, name: "Leo Martins" },
      { isSelf: 0, name: "Nora Patel" },
      { isSelf: 0, name: "Sarah Mendez" },
    ]);
  });

  test("chats are searchable", async () => {
    await harness.refreshSearchSnapshot();
    const res = (await harness.gatewayJson(
      `/documents/search?q=${encodeURIComponent("pricing slide")}&limit=50`,
    )) as { results?: Array<{ source_id: string; title: string }> };
    expect(res.results ?? []).toContainEqual(
      expect.objectContaining({
        source_id: SOURCE_ID,
        title: "LinkedIn chat with Nora Patel — 2026-10-02",
      }),
    );
  });

  test("a closed Kondo tab is a transient failure naming the fix, and keeps the cursor", async () => {
    const ctrl = await controller();
    const before = await cursorText();
    ctrl.server.tabConnected = false;
    try {
      const status = await failingSync();
      expect(status.state).toBe("error");
      expect(status.lastError).toContain("Open Kondo in one Chrome tab");
      expect(status.remediation?.summary).toBe("Open Kondo in one Chrome tab");
      expect(await cursorText()).toBe(before);
    } finally {
      ctrl.server.tabConnected = true;
    }
    expect(docs().map((d) => d.external_id)).toEqual(FIRST_SYNC);
  });

  test("later messages re-render exactly their chat's days, resuming a cycle the tab cut short", async () => {
    const ctrl = await controller();
    const first = docs();
    const posted = ctrl.postLater();
    expect(posted.map((m) => [m.threadKey, m.time])).toEqual([
      ["thread-example-sarah", "2026-11-19T15:10:00.000Z"],
      ["thread-example-sarah", "2026-11-20T16:40:00.000Z"],
    ]);

    // The tab closes after the cycle has listed both inboxes, before it reads
    // the changed chat: the cycle stops with the chat still queued.
    ctrl.server.closeTabAfter(3);
    await failingSync();
    expect(await cursorText()).toContain("thread-example-sarah");
    expect(docs().map((d) => d.external_id)).toEqual(FIRST_SYNC);

    ctrl.server.tabConnected = true;
    await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    const after = await waitFor(() => {
      const rows = docs();
      return rows.length > first.length ? rows : undefined;
    }, "the new chat day");
    expect(after.map((d) => d.external_id)).toEqual(
      [...FIRST_SYNC, "thread-example-sarah:2026-11-20"].sort(),
    );
    // The changed day is the same document, updated in place.
    const changed = doc("thread-example-sarah:2026-11-19");
    const was = first.find((d) => d.external_id === "thread-example-sarah:2026-11-19")!;
    expect(changed.id).toBe(was.id);
    expect(changed.content).toContain("Accepted, see you Thursday.");
    expect(changed.content_hash).not.toBe(was.content_hash);
    // Every other chat-day is untouched.
    for (const row of first.filter((d) => d.external_id !== was.external_id)) {
      expect(doc(row.external_id)).toEqual(row);
    }
    expect(doc("thread-example-sarah:2026-11-20").title).toBe(
      "LinkedIn chat with Sarah Mendez — 2026-11-20",
    );

    // Nothing new upstream: another cycle reads no chat and changes nothing.
    await harness.triggerSyncAndWait(SOURCE_ID, 60_000);
    expect(docs()).toEqual(after.map((row) => doc(row.external_id)));
    expect(docs().map((d) => d.id)).toEqual(after.map((d) => d.id));
  });

  test("only Kondo's read-only tools were ever called", async () => {
    const ctrl = await controller();
    expect(ctrl.server.forbidden).toEqual([]);
    const called = new Set(ctrl.server.calls.map((c) => c.name));
    expect(
      [...called].filter((name) => !(READ_ONLY_TOOLS as readonly string[]).includes(name)),
    ).toEqual([]);
    expect(called).toContain("read_chat");
  });
});

describe("Kondo on a stable gateway", () => {
  let harness: SyntheticE2EHarness;

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({ gatewayMode: "stable", universe: "e2e-minimal" });
    await harness.start();
  }, 180_000);

  afterAll(async () => {
    await harness?.destroy();
  }, 30_000);

  test("is not offered without experimental mode, although the universe seeds it", async () => {
    const descriptor = harness.getDescriptors().find((d) => String(d.id) === "kondo");
    expect(descriptor?.experimental).toBe(true);
    expect(harness.getSourceIds()).not.toContain(SOURCE_ID);
    const { items } = await harness.gatewayJson<{ items: Array<{ id: string }> }>("/admin/sources");
    expect(items.map((s) => s.id)).not.toContain(SOURCE_ID);
    // Its siblings in the same universe are there.
    expect(items.map((s) => s.id)).toContain("quo-messages:ORexample01");
  });
});

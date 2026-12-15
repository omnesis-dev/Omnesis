// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the state store keeps about items: which a node has looked at, which
 * are waiting for a judge, and which a firing was reached through.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import DatabaseConstructor from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { watchDslSchema } from "../dsl/schema.js";
import { readWatchState } from "./state-view.js";
import { WatchStateStore, type ItemKey } from "./state.js";

const WATCH = "watch-a";
const DOC = "d0c00005-0000-4000-8000-000000000001";
const OTHER_DOC = "d0c00005-0000-4000-8000-000000000002";

let store: WatchStateStore;

beforeEach(() => {
  store = new WatchStateStore();
});

afterEach(() => {
  store.close();
});

/** An item of the `chat` source's one stream, unless told otherwise. */
function key(itemId: string, sourceId = "chat", streamId = ""): ItemKey {
  return { sourceId, streamId, itemId };
}

function look(
  itemId: string,
  extra: Partial<Parameters<WatchStateStore["recordItemLook"]>[0]> = {},
) {
  store.recordItemLook({
    watchId: WATCH,
    nodeId: "msg",
    item: key(itemId),
    docId: DOC,
    revision: "r1",
    seq: 1,
    matched: false,
    ...extra,
  });
}

function event(itemId: string, docId = DOC) {
  return {
    docId,
    sourceId: "chat",
    providerId: "example",
    documentType: "chat",
    title: "A chat",
    metadata: {},
    people: [],
    item: {
      id: itemId,
      at: "2026-06-01T09:00:00.000Z",
      change: "added",
      author: null,
      flags: [],
      fingerprint: `${itemId}-1`,
      hasText: true,
    },
  };
}

function park(itemId: string, seq: number, extra: Record<string, unknown> = {}) {
  store.parkItemNomination({
    watchId: WATCH,
    nodeId: "msg",
    item: key(itemId),
    seq,
    atMs: seq * 1000,
    observedAt: "2026-06-01T09:00:00.000Z",
    retryAtMs: 5_000,
    event: event(itemId),
    ...extra,
  });
}

describe("what a node remembers of an item", () => {
  it("knows nothing of an item it has not looked at", () => {
    expect(store.itemLook(WATCH, "msg", key("m1"))).toBeNull();
    expect(store.itemLookCount(WATCH)).toBe(0);
  });

  it("keeps the latest look", () => {
    look("m1");
    look("m1", { revision: "r2", seq: 9 });
    expect(store.itemLook(WATCH, "msg", key("m1"))).toEqual({
      revision: "r2",
      lookedOn: 9,
      matched: false,
    });
    expect(store.itemLookCount(WATCH)).toBe(1);
  });

  it("never unlearns that it fired", () => {
    look("m1", { matched: true });
    look("m1", { revision: "r2", seq: 2, matched: false });
    expect(store.itemLook(WATCH, "msg", key("m1"))?.matched).toBe(true);
  });

  it("keeps looks apart by watch, node, source and item", () => {
    look("m1", { matched: true });
    expect(store.itemLook("watch-b", "msg", key("m1"))).toBeNull();
    expect(store.itemLook(WATCH, "other", key("m1"))).toBeNull();
    expect(store.itemLook(WATCH, "msg", key("m1", "team-chat"))).toBeNull();
    expect(store.itemLook(WATCH, "msg", key("m2"))).toBeNull();
  });

  it("takes ids exactly as a source writes them", () => {
    for (const id of ["💬", "メッセージ:42", "رسالة", "a'b\"c;--", " ", "1700000000.000100"]) {
      look(id, { revision: id });
      expect(store.itemLook(WATCH, "msg", key(id))?.revision).toBe(id);
    }
    expect(store.itemLookCount(WATCH)).toBe(6);
  });

  it("forgets a removed item it never fired on, and keeps one it did", () => {
    look("quiet");
    look("fired", { matched: true });
    store.forgetItem(WATCH, "msg", key("quiet"));
    store.forgetItem(WATCH, "msg", key("fired"));

    expect(store.itemLook(WATCH, "msg", key("quiet"))).toBeNull();
    expect(store.itemLook(WATCH, "msg", key("fired"))?.matched).toBe(true);
  });

  it("keeps the same id on two streams of one source as two items", () => {
    const onPhoneA = key("m1", "chat", "phone-a");
    const onPhoneB = key("m1", "chat", "phone-b");
    look("m1", { item: onPhoneA, revision: "a", matched: true });

    expect(store.itemLook(WATCH, "msg", onPhoneB)).toBeNull();
    expect(store.itemLook(WATCH, "msg", key("m1"))).toBeNull();

    look("m1", { item: onPhoneB, revision: "b" });
    expect(store.itemLook(WATCH, "msg", onPhoneA)).toMatchObject({ revision: "a", matched: true });
    expect(store.itemLook(WATCH, "msg", onPhoneB)).toMatchObject({ revision: "b", matched: false });

    store.forgetItem(WATCH, "msg", onPhoneB);
    expect(store.itemLook(WATCH, "msg", onPhoneB)).toBeNull();
    expect(store.itemLook(WATCH, "msg", onPhoneA)?.matched).toBe(true);
  });

  it("forgetting touches no other node's or source's memory of the same id", () => {
    look("m1");
    look("m1", { nodeId: "other" });
    look("m1", { item: key("m1", "team-chat") });
    store.forgetItem(WATCH, "msg", key("m1"));

    expect(store.itemLookCount(WATCH)).toBe(2);
  });
});

describe("item nominations waiting for a judge", () => {
  it("parks one slot per item and reads them back in journal order", () => {
    park("b", 7);
    park("a", 3);

    expect(store.itemNominationParked(WATCH, "msg", key("a"))).toBe(true);
    expect(store.itemNominationParked(WATCH, "msg", key("zzz"))).toBe(false);
    const pending = store.pendingItemNominations(WATCH, 10);
    expect(pending.map((p) => [p.item.itemId, p.seq, p.atMs, p.retryAtMs])).toEqual([
      ["a", 3, 3000, 5000],
      ["b", 7, 7000, 5000],
    ]);
    expect(pending[0]!.event).toEqual(event("a"));
    expect(store.pendingItemNominations(WATCH, 1)).toHaveLength(1);
  });

  it("parks the same id on two streams of one source as two nominations", () => {
    park("a", 3, { item: key("a", "chat", "phone-a") });
    park("a", 4, { item: key("a", "chat", "phone-b") });

    expect(store.pendingItemNominations(WATCH, 10).map((row) => row.item.streamId)).toEqual([
      "phone-a",
      "phone-b",
    ]);
    store.clearItemNomination(WATCH, "msg", key("a", "chat", "phone-a"));
    expect(store.itemNominationParked(WATCH, "msg", key("a", "chat", "phone-a"))).toBe(false);
    expect(store.itemNominationParked(WATCH, "msg", key("a", "chat", "phone-b"))).toBe(true);
  });

  it("keeps the later event when an item is parked twice, whichever arrives second", () => {
    park("a", 3);
    park("a", 8, { event: event("a", OTHER_DOC), retryAtMs: 9_000 });
    park("a", 5, { event: event("a"), retryAtMs: 1 });

    const [only] = store.pendingItemNominations(WATCH, 10);
    expect(store.pendingItemNominations(WATCH, 10)).toHaveLength(1);
    expect(only!.seq).toBe(8);
    expect((only!.event as { docId: string }).docId).toBe(OTHER_DOC);
    expect(only!.retryAtMs).toBe(9_000);
  });

  it("moves a retry time without touching the nomination", () => {
    park("a", 3);
    store.rescheduleItemNomination(WATCH, "msg", key("a"), 77_000);
    expect(store.pendingItemNominations(WATCH, 10)[0]).toMatchObject({ seq: 3, retryAtMs: 77_000 });
  });

  it("counts with document nominations as one queue, and clears one at a time", () => {
    park("a", 3);
    park("b", 4);
    expect(store.pendingCount(WATCH)).toBe(2);

    store.clearItemNomination(WATCH, "msg", key("a"));
    expect(store.pendingCount(WATCH)).toBe(1);
    expect(store.itemNominationParked(WATCH, "msg", key("a"))).toBe(false);
  });

  it("drops a parked nomination with the item it was about", () => {
    park("a", 3);
    store.forgetItem(WATCH, "msg", key("a"));
    expect(store.pendingCount(WATCH)).toBe(0);
  });

  it("is shown in the watch's state with the item it is about", () => {
    const watch = watchDslSchema.parse({
      watch: {
        name: WATCH,
        firing_policy: "stays_active",
        nodes: [{ id: "msg", type: "source.document_item", filter: { source: "chat" } }],
        sink: { input: "msg" },
      },
    }).watch;
    park("b", 7);
    park("a", 3, { event: event("a", OTHER_DOC) });

    const { parked } = readWatchState({ watch, watchId: WATCH, store, parkedLimit: 10 });
    expect(parked).toEqual([
      { nodeId: "msg", docId: OTHER_DOC, itemId: "a", seq: 3, atMs: 3000 },
      { nodeId: "msg", docId: DOC, itemId: "b", seq: 7, atMs: 7000 },
    ]);
    expect(readWatchState({ watch, watchId: WATCH, store, parkedLimit: 1 }).parked).toHaveLength(1);
  });
});

describe("the items a firing was reached through", () => {
  const items = [
    { id: "m1", docId: DOC, at: "2026-06-01T09:00:00.000Z" },
    { id: "💬", docId: OTHER_DOC, at: "2026-06-01T09:01:00.000Z" },
  ];

  it("are recorded with the firing and read back in order", () => {
    store.recordFiring(
      WATCH,
      4,
      "msg",
      "k:0",
      "2026-06-01T09:01:00.000Z",
      {},
      null,
      [DOC],
      false,
      items,
    );
    expect(store.firings(WATCH)[0]!.items).toEqual(items);
  });

  it("are an empty list for a firing reached through none", () => {
    store.recordFiring(WATCH, 4, "msg", "k:0", "2026-06-01T09:01:00.000Z", {}, null, [DOC]);
    expect(store.firings(WATCH)[0]!.items).toEqual([]);
  });

  it("do not let one firing be recorded twice", () => {
    const record = () =>
      store.recordFiring(
        WATCH,
        4,
        "msg",
        "k:0",
        "2026-06-01T09:01:00.000Z",
        {},
        null,
        [DOC],
        false,
        items,
      );
    expect(record()).toBe(true);
    expect(record()).toBe(false);
    expect(store.firings(WATCH)).toHaveLength(1);
  });
});

describe("item state on disk", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-watch-item-state-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("survives closing and reopening the store", () => {
    const path = join(dir, "state.db");
    const first = new WatchStateStore(path);
    first.recordItemLook({
      watchId: WATCH,
      nodeId: "msg",
      item: key("m1"),
      docId: DOC,
      revision: "r1",
      seq: 2,
      matched: true,
    });
    first.close();

    const second = new WatchStateStore(path);
    try {
      expect(second.itemLook(WATCH, "msg", key("m1"))).toEqual({
        revision: "r1",
        lookedOn: 2,
        matched: true,
      });
    } finally {
      second.close();
    }
  });

  it("reads a firing whose item list was damaged as a firing with none", () => {
    const path = join(dir, "state.db");
    const first = new WatchStateStore(path);
    first.recordFiring(WATCH, 4, "msg", "k:0", "2026-06-01T09:01:00.000Z", {}, null, [DOC], false, [
      { id: "m1", docId: DOC, at: "2026-06-01T09:00:00.000Z" },
    ]);
    first.close();
    const meddled = new DatabaseConstructor(path);
    meddled.prepare("UPDATE watch_firings SET items_json = ?").run('[{"id": 7}, "x", null]');
    meddled.close();

    const second = new WatchStateStore(path);
    try {
      expect(second.firings(WATCH)[0]!.items).toEqual([]);
    } finally {
      second.close();
    }
  });

  it("is removed with the watch, and only that watch's", () => {
    look("m1");
    park("m2", 3);
    store.recordItemLook({
      watchId: "watch-b",
      nodeId: "msg",
      item: key("m1"),
      docId: DOC,
      revision: "r1",
      seq: 1,
      matched: false,
    });
    store.forget(WATCH);

    expect(store.itemLookCount(WATCH)).toBe(0);
    expect(store.pendingCount(WATCH)).toBe(0);
    expect(store.itemLookCount("watch-b")).toBe(1);
  });
});

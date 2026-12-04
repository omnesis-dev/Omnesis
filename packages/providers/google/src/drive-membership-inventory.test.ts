// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import type { MembershipInventoryContext, SyncResult } from "@omnesis/source-sdk";
import { appendDriveMembership, type DriveMembershipApi } from "./drive-membership-inventory.js";
import type { DriveSyncCursor } from "./drive.js";

const NOW = Date.UTC(2026, 5, 10);
const DAY = 86_400_000;

function fixture(overrides: Partial<DriveMembershipApi> = {}) {
  const api: DriveMembershipApi = {
    pinChanges: vi.fn(async () => "inventory-anchor"),
    listFiles: vi.fn(async () => ({ ids: [] })),
    listChanges: vi.fn(async () => ({ changes: [], newStartPageToken: "inventory-terminal" })),
    ...overrides,
  };
  let cursor: DriveSyncCursor = { phase: "incremental", startPageToken: "content-anchor" };
  let context: MembershipInventoryContext = { supported: true, generation: "initial-scope" };
  let held = new Set<string>();
  const observations: string[] = [];
  let maxCursorBytes = 0;
  let transportBytes = 0;
  return {
    api,
    observations,
    get cursor() {
      return cursor;
    },
    set cursor(value: DriveSyncCursor) {
      cursor = value;
    },
    get context() {
      return context;
    },
    set context(value: MembershipInventoryContext) {
      context = value;
    },
    get held() {
      return held;
    },
    get maxCursorBytes() {
      return maxCursorBytes;
    },
    get transportBytes() {
      return transportBytes;
    },
    async step(now = NOW, normal: Partial<SyncResult> = {}) {
      const result = await appendDriveMembership(
        cursor,
        {
          documents: [],
          deletedExternalIds: [],
          hasMore: false,
          cursor: { phase: "incremental", startPageToken: "content-anchor" },
          ...normal,
        },
        { membershipInventory: context },
        api,
        now,
      );
      const page = result.inventoryPage;
      if (page) {
        expect(page.generation).toBe(context.generation);
        expect(page.additions.length).toBeLessThanOrEqual(100);
        expect(page.removals.length).toBeLessThanOrEqual(100);
        if (page.sequence === 0) held = new Set();
        else expect(page.sequence).toBe(context.current?.nextSequence);
        for (const id of page.additions) held.add(id);
        for (const id of page.removals) held.delete(id);
        context = {
          supported: true,
          generation: page.sequence === 0 ? `scope-${page.id}` : context.generation,
          current: { id: page.id, nextSequence: page.sequence + 1, sealed: page.seal === true },
        };
        if (page.seal) observations.push(page.id);
        transportBytes += Buffer.byteLength(JSON.stringify(page));
      }
      const serialized = JSON.stringify(result.cursor);
      maxCursorBytes = Math.max(maxCursorBytes, Buffer.byteLength(serialized));
      cursor = JSON.parse(serialized) as DriveSyncCursor;
      return result;
    },
    async finish(now = NOW, limit = 150) {
      const before = observations.length;
      for (let page = 0; page < limit; page++) {
        const result = await this.step(now);
        if (observations.length > before) return result;
      }
      throw new Error("Inventory did not finish within its bounded test page budget");
    },
  };
}

describe("Drive staged raw membership", () => {
  test("large metadata inventory keeps cursor constant and transport linear", async () => {
    const count = 50_000;
    const f = fixture({
      listFiles: vi.fn(async (pageToken) => {
        const offset = Number(pageToken ?? 0);
        return {
          ids: Array.from({ length: 100 }, (_, index) => `drive-file-${offset + index}`),
          nextPageToken: offset + 100 < count ? String(offset + 100) : undefined,
        };
      }),
    });
    await f.finish(NOW, count / 100 + 2);
    expect(f.held.size).toBe(count);
    expect(f.maxCursorBytes).toBeLessThan(3000);
    expect(f.transportBytes).toBeLessThan(count * 40);
    expect(f.api.pinChanges).toHaveBeenCalledTimes(1);
    expect(f.api.listFiles).toHaveBeenCalledTimes(count / 100);
    expect(f.api.listChanges).toHaveBeenCalledTimes(1);
    expect(f.cursor.startPageToken).toBe("content-anchor");
  });

  test("page-zero budget interruption resumes by ACK without storing IDs or generation", async () => {
    const f = fixture({
      listFiles: vi.fn(async (pageToken) =>
        pageToken ? { ids: ["second"] } : { ids: ["first"], nextPageToken: "next-page" },
      ),
    });
    const first = await f.step();
    expect(first.inventoryPage?.sequence).toBe(0);
    expect(first.hasMore).toBe(true);
    const serialized = JSON.stringify(f.cursor);
    expect(serialized).not.toContain('"additions"');
    expect(serialized).not.toContain('"generation"');
    await f.finish();
    expect(f.held).toEqual(new Set(["first", "second"]));
    expect(f.api.pinChanges).toHaveBeenCalledTimes(1);
  });

  test("changes bridge accounts for concurrent arrivals/removals in last-change order", async () => {
    const f = fixture({
      listFiles: vi.fn(async () => ({ ids: ["gone", "retained"] })),
      listChanges: vi.fn(async () => ({
        changes: [
          { id: "gone", present: false },
          { id: "arrived", present: true },
          { id: "restored", present: false },
          { id: "restored", present: true },
        ],
        newStartPageToken: "after-arrival",
      })),
    });
    const completed = await f.finish();
    expect(f.api.listChanges).toHaveBeenCalledWith("inventory-anchor");
    expect(f.held).toEqual(new Set(["retained", "arrived", "restored"]));
    expect(completed.inventoryPage?.removals).toEqual(["gone"]);
    expect(f.cursor.startPageToken).toBe("content-anchor");
  });

  test("a partial content page cannot seal and a later bridge refresh precedes sealing", async () => {
    const f = fixture();
    const listing = await f.step();
    expect(listing.inventoryPage?.checkpoint).toMatch(/^[a-f0-9]{64}$/);
    const partial = await f.step(NOW, { hasMore: true });
    expect(partial.inventoryPage?.seal).toBeUndefined();
    expect(partial.inventoryPage?.checkpoint).toBeUndefined();
    const quiet = await f.step(NOW, { hasMore: true });
    expect(quiet.inventoryPage?.checkpoint).toBeUndefined();
    expect(f.observations).toHaveLength(0);
    const final = await f.step();
    expect(final.inventoryPage?.seal).toBe(true);
    expect(final.inventoryPage?.checkpoint).toMatch(/^[a-f0-9]{64}$/);
    expect(final.inventoryPage?.checkpoint).not.toBe(listing.inventoryPage?.checkpoint);
    expect(f.api.listChanges).toHaveBeenNthCalledWith(3, "inventory-terminal");
  });

  test("checkpoint identifies the actual bridge input even when its token repeats the anchor", async () => {
    const f = fixture({
      listChanges: vi
        .fn()
        .mockResolvedValueOnce({ changes: [], nextPageToken: "inventory-anchor" })
        .mockResolvedValueOnce({ changes: [], newStartPageToken: "inventory-terminal" }),
    });
    const listing = await f.step();
    const firstBridge = await f.step();
    const repeatedInput = await f.step();
    expect(f.api.listChanges).toHaveBeenNthCalledWith(1, "inventory-anchor");
    expect(f.api.listChanges).toHaveBeenNthCalledWith(2, "inventory-anchor");
    expect(firstBridge.inventoryPage?.checkpoint).toMatch(/^[a-f0-9]{64}$/);
    expect(repeatedInput.inventoryPage?.checkpoint).toBe(firstBridge.inventoryPage?.checkpoint);
    expect(listing.inventoryPage?.checkpoint).not.toBe(firstBridge.inventoryPage?.checkpoint);
    // The real staged repository rejects this repeated input at the new
    // sequence; it cannot gain a seal by changing undefined to an anchor token.
  });

  test("completed stage suppression needs matching sealed ID; invalidation and rollback reread", async () => {
    const f = fixture();
    await f.finish();
    const original = f.observations[0];
    expect((await f.step(NOW + 1000)).inventoryPage).toBeUndefined();
    await f.finish(NOW + DAY);
    expect(f.observations[1]).not.toBe(original);
    f.context = { supported: true, generation: "after-gateway-restart" };
    await f.finish(NOW + DAY + 1000);
    expect(f.observations).toHaveLength(3);
    await f.finish(NOW - DAY);
    expect(f.observations).toHaveLength(4);
    expect(f.api.pinChanges).toHaveBeenCalledTimes(4);
  });

  test.each([
    { ids: ["visible"], incompleteSearch: true },
    { ids: [undefined] },
    { ids: Array.from({ length: 101 }, (_, index) => `oversized-${index}`) },
  ])("incomplete/malformed/oversized listing cannot certify membership: %j", async (listing) => {
    const f = fixture({ listFiles: vi.fn(async () => listing) });
    const result = await f.step();
    expect(result.inventoryPage).toBeUndefined();
    expect(result.hasMore).toBe(false);
    expect(result.issues).toEqual([expect.objectContaining({ code: "snapshot-withheld" })]);
    expect(f.cursor.startPageToken).toBe("content-anchor");
    expect(f.observations).toHaveLength(0);
  });

  test("a repeated list token discards its partial stage rather than certifying cached IDs", async () => {
    const f = fixture({
      listFiles: vi.fn(async () => ({ ids: ["visible"], nextPageToken: "stuck" })),
    });
    const first = await f.step();
    expect(first.inventoryPage?.sequence).toBe(0);
    const failed = await f.step();
    expect(failed.inventoryPage).toBeUndefined();
    expect(f.cursor.membership).toBeUndefined();
    expect(f.observations).toHaveLength(0);
    expect((await f.step(NOW + DAY)).inventoryPage?.id).not.toBe(first.inventoryPage!.id);
  });

  test("inventory-only rate limits preserve normal content and honor Retry-After", async () => {
    const f = fixture({
      listFiles: vi.fn(async () => {
        throw Object.assign(new Error("Quota exceeded"), {
          code: 429,
          response: { headers: { "retry-after": "1200" } },
        });
      }),
    });
    const result = await f.step(NOW, {
      deletedExternalIds: ["ordinary-real-deletion"],
      cursor: { phase: "incremental", startPageToken: "advanced-content" },
    });
    expect(result.deletedExternalIds).toEqual(["ordinary-real-deletion"]);
    expect(result.cursor.startPageToken).toBe("advanced-content");
    expect(result.hasMore).toBe(false);
    await f.step(NOW + 19 * 60_000, { hasMore: true });
    expect(f.api.listFiles).toHaveBeenCalledTimes(1);
    await f.step(NOW + 20 * 60_000);
    expect(f.api.listFiles).toHaveBeenCalledTimes(2);
  });

  test("missing bridge end token and rejected bridge history never seal", async () => {
    const missing = fixture({ listChanges: vi.fn(async () => ({ changes: [] })) });
    await missing.step();
    expect((await missing.step()).inventoryPage).toBeUndefined();
    expect(missing.observations).toHaveLength(0);
    const rejected = fixture({
      listChanges: vi.fn(async () => {
        throw Object.assign(new Error("invalid value"), { code: 400 });
      }),
    });
    await rejected.step();
    expect((await rejected.step()).inventoryPage).toBeUndefined();
    expect(rejected.cursor.membership).toBeUndefined();
    expect(rejected.cursor.startPageToken).toBe("content-anchor");
  });

  test("malformed optional metadata cursor restarts only inventory", async () => {
    const f = fixture();
    f.cursor.membership = { phase: "files", sequence: "broken" } as never;
    const result = await f.step();
    expect(result.inventoryPage?.sequence).toBe(0);
    expect(result.cursor.startPageToken).toBe("content-anchor");
  });

  test("missing capability makes no metadata request", async () => {
    const f = fixture();
    const result = await appendDriveMembership(
      f.cursor,
      { documents: [], deletedExternalIds: [], hasMore: false, cursor: f.cursor },
      undefined,
      f.api,
      NOW,
    );
    expect(result.inventoryPage).toBeUndefined();
    expect(f.api.pinChanges).not.toHaveBeenCalled();
    expect(f.api.listFiles).not.toHaveBeenCalled();
  });

  test("a pin consuming the request window pauses without spending the durable commit reserve", async () => {
    let clock = 0;
    const f = fixture({
      pinChanges: vi.fn(async () => {
        clock = 950;
        return "inventory-anchor";
      }),
    });
    const result = await appendDriveMembership(
      f.cursor,
      { documents: [], deletedExternalIds: [], hasMore: true, cursor: f.cursor },
      { membershipInventory: f.context },
      f.api,
      clock,
      { deadline: 1000, commitReserveMs: 100, pauseReserveMs: 500, now: () => clock },
    );
    expect(result.hasMore).toBe(false);
    expect(result.inventoryPage).toBeUndefined();
    expect(result.cursor.startPageToken).toBe("content-anchor");
    expect(f.api.listFiles).not.toHaveBeenCalled();
  });

  test("cancellation after a metadata response stops before the next API request", async () => {
    const controller = new AbortController();
    const f = fixture({
      pinChanges: vi.fn(async () => {
        controller.abort();
        return "inventory-anchor";
      }),
    });
    await expect(
      appendDriveMembership(
        f.cursor,
        { documents: [], deletedExternalIds: [], hasMore: false, cursor: f.cursor },
        { membershipInventory: f.context, signal: controller.signal },
        f.api,
        NOW,
      ),
    ).rejects.toThrow();
    expect(f.api.listFiles).not.toHaveBeenCalled();
  });
});

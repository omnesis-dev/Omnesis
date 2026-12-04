// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { appendGmailMembership, type GmailMembershipApi } from "./gmail-membership-inventory.js";
import type { GmailSyncCursor } from "./gmail-sync-state.js";
import type { MembershipInventoryContext, SyncResult } from "@omnesis/source-sdk";

const NOW = Date.UTC(2026, 5, 10);
const DAY = 86_400_000;
function fixture(overrides: Partial<GmailMembershipApi> = {}) {
  const api: GmailMembershipApi = {
    pinHistory: vi.fn(async () => "100"),
    listMessages: vi.fn(async () => ({ ids: [] })),
    listDrafts: vi.fn(async () => ({ ids: [] })),
    listHistory: vi.fn(async () => ({ changedIds: [], historyId: "100" })),
    messageLabels: vi.fn(async () => []),
    ...overrides,
  };
  let cursor: GmailSyncCursor = { phase: "incremental", historyId: "content-anchor" };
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
    set cursor(value: GmailSyncCursor) {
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
      const result = await appendGmailMembership(
        cursor,
        {
          documents: [],
          deletedExternalIds: [],
          hasMore: false,
          cursor: { phase: "incremental", historyId: "content-anchor" },
          ...normal,
        },
        { membershipInventory: context },
        api,
        now,
      );
      const page = result.inventoryPage;
      if (page) {
        expect(page.generation).toBe(context.generation);
        expect(page.additions.length).toBeLessThanOrEqual(500);
        expect(page.removals.length).toBeLessThanOrEqual(500);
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
      cursor = JSON.parse(serialized) as GmailSyncCursor;
      return result;
    },
    async finish(now = NOW, limit = 150) {
      const before = observations.length;
      for (let i = 0; i < limit; i++) {
        const result = await this.step(now);
        if (observations.length > before) return result;
      }
      throw new Error("Membership fixture did not finish within its bounded page budget");
    },
  };
}

describe("Gmail staged raw membership", () => {
  test("large metadata enumeration keeps cursor constant and transport linear", async () => {
    const count = 50_000;
    const ids = Array.from(
      { length: count },
      (_, i) => `raw-message-${i.toString(16).padStart(8, "0")}`,
    );
    const box = fixture({
      listMessages: vi.fn(async (token) => {
        const offset = Number(token ?? 0);
        return {
          ids: ids.slice(offset, offset + 500),
          nextPageToken: offset + 500 < count ? String(offset + 500) : undefined,
        };
      }),
    });
    await box.finish();
    expect(box.held.size).toBe(count);
    expect(box.maxCursorBytes).toBeLessThan(4096);
    expect(box.transportBytes).toBeLessThan(count * 80);
    expect(box.api.listMessages).toHaveBeenCalledTimes(100);
    expect(box.cursor.historyId).toBe("content-anchor");
    expect(box.observations).toHaveLength(1);
  });

  test("bridge keeps canonical draft containers and rechecks concurrent draft edits", async () => {
    let draftPass = 0;
    let bridgePass = 0;
    const box = fixture({
      listMessages: vi.fn(async () => ({
        ids: ["old-kept", "now-trashed"],
      })),
      listDrafts: vi.fn(async () => ({
        ids:
          ++draftPass === 1
            ? ["gmail-draft:stable-container"]
            : ["gmail-draft:stable-container", "gmail-draft:concurrent-container"],
      })),
      listHistory: vi.fn(async () => ({
        changedIds: ++bridgePass === 1 ? ["now-trashed", "draft-message-after"] : [],
        historyId: "101",
      })),
      messageLabels: vi.fn(async (id) => (id === "now-trashed" ? ["TRASH"] : ["DRAFT"])),
    });
    await box.finish();
    expect(box.held).toContain("old-kept");
    expect(box.held).not.toContain("now-trashed");
    expect(box.held).toContain("gmail-draft:stable-container");
    expect(box.held).toContain("gmail-draft:concurrent-container");
    expect(box.held).not.toContain("draft-message-after");
    expect(draftPass).toBe(2);
    expect(box.cursor.historyId).toBe("content-anchor");
  });

  test("a failed metadata page backs off without consuming content progress or certifying partial IDs", async () => {
    let calls = 0;
    const box = fixture({
      listMessages: vi.fn(async () => {
        if (++calls === 1) return { ids: ["one-item"], nextPageToken: "second" };
        if (calls === 2) throw Object.assign(new Error("Quota unavailable"), { code: 429 });
        return { ids: ["second-item"] };
      }),
    });
    await box.step();
    const failed = await box.step(NOW, {
      cursor: { phase: "incremental", historyId: "new-content-anchor", contentRevision: 7 },
      deletedExternalIds: ["explicit-deletion"],
    });
    expect(failed.inventoryPage).toBeUndefined();
    expect(failed.hasMore).toBe(false);
    expect(failed.cursor).toMatchObject({ historyId: "new-content-anchor", contentRevision: 7 });
    expect(failed.deletedExternalIds).toEqual(["explicit-deletion"]);
    expect(failed.issues?.[0]?.code).toBe("snapshot-withheld");
    await box.step(NOW + 1);
    expect(calls).toBe(2);
    expect(box.observations).toHaveLength(0);
    await box.finish(NOW + 300_001);
    expect(box.held).toEqual(new Set(["one-item", "second-item"]));
  });

  test("metadata Retry-After survives source recreation without confusing long backoff with rollback", async () => {
    const box = fixture({
      listMessages: vi.fn(async () => {
        throw Object.assign(new Error("metadata rate limit"), {
          code: 429,
          response: { headers: { "retry-after": "172800" } },
        });
      }),
    });
    await box.step();
    await box.step(NOW + DAY);
    expect(box.api.listMessages).toHaveBeenCalledTimes(1);
    expect(box.cursor.membershipRetryAt).toBe(NOW + 2 * DAY);
    await box.step(NOW - 1);
    expect(box.api.listMessages).toHaveBeenCalledTimes(2);
    expect(box.observations).toHaveLength(0);
  });

  test("fresh daily observations survive recreation and clock rollback", async () => {
    const box = fixture();
    await box.finish();
    await box.step(NOW + 1);
    expect(box.observations).toHaveLength(1);
    await box.finish(NOW + DAY);
    await box.finish(NOW - DAY);
    expect(new Set(box.observations).size).toBe(3);
  });

  test("a page-zero budget stop adopts the rotated server generation without restarting content", async () => {
    const box = fixture();
    const first = await box.step();
    expect(first.inventoryPage?.sequence).toBe(0);
    expect(box.context.generation).not.toBe(first.inventoryPage?.generation);
    const id = first.inventoryPage!.id;
    const second = await box.step();
    expect(second.inventoryPage).toMatchObject({
      id,
      sequence: 1,
      generation: box.context.generation,
    });
    expect(box.api.pinHistory).toHaveBeenCalledTimes(1);
    expect(box.cursor.historyId).toBe("content-anchor");
  });

  test("checkpoints distinguish deliberate draft refreshes but allow quiet unsealed bridge polls", async () => {
    const box = fixture();
    const first = await box.step();
    const second = await box.step();
    const waiting = await box.step(NOW, { hasMore: true });
    const waitingAgain = await box.step(NOW, { hasMore: true });
    const sealed = await box.step();
    expect(first.inventoryPage?.checkpoint).toMatch(/^[a-f0-9]{64}$/);
    expect(second.inventoryPage?.checkpoint).not.toBe(first.inventoryPage?.checkpoint);
    expect(waiting.inventoryPage?.checkpoint).toBeUndefined();
    expect(waitingAgain.inventoryPage?.checkpoint).toBeUndefined();
    expect(sealed.inventoryPage?.checkpoint).toMatch(/^[a-f0-9]{64}$/);
  });

  test("a scope invalidation rebuilds immediately despite a recent completion marker", async () => {
    const box = fixture();
    await box.finish();
    const oldId = box.observations[0];
    expect(box.cursor.membershipCompletedId).toBe(oldId);
    box.context = { supported: true, generation: "after-gateway-restart" };
    await box.finish(NOW + 1);
    expect(box.observations).toHaveLength(2);
    expect(box.observations[1]).not.toBe(oldId);
    expect(box.cursor.historyId).toBe("content-anchor");
  });

  test("malformed pagination and oversized pages cannot seal partial membership", async () => {
    for (const response of [
      { ids: ["one-item"], nextPageToken: "loop" },
      { ids: Array.from({ length: 501 }, (_, i) => `oversized-${i}`) },
    ]) {
      const box = fixture({ listMessages: vi.fn(async () => response) });
      await box.step();
      const withheld = await box.step();
      expect(withheld.inventoryPage?.seal).not.toBe(true);
      expect(box.observations).toHaveLength(0);
      expect(box.cursor.historyId).toBe("content-anchor");
    }
  });
});

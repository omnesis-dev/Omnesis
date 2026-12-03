// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { withVersionedState, type SyncResult } from "@omnesis/source-sdk";
import { createGmailSource, createMockGmail, makeGmailMessage } from "./testing/mock-google.js";
import { gmailStateSpec } from "./state.js";
import { isGmailSyncCursor, type GmailSyncCursor } from "./gmail.js";
import type { DocumentInput } from "@omnesis/types";

const START = Date.UTC(2026, 5, 10, 9);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const apiError = (code: number) => Object.assign(new Error(`HTTP ${code}`), { code });
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Historical listing stays pinned while mailbox history and current message bodies change. */
function mailbox(count = 12, historyPageSize = 2) {
  const gmail = createMockGmail();
  const older = Array.from({ length: count }, (_, i) => `old-${i}`);
  const messages = new Map<string, ReturnType<typeof makeGmailMessage>>();
  for (const [i, id] of older.entries()) {
    messages.set(id, makeGmailMessage(id, { internalDate: String(START - (10 + i) * DAY) }));
  }
  let id = 100;
  let expiredBelow = 0;
  const events: Array<{ id: number; history: Record<string, unknown> }> = [];
  gmail.users.getProfile = vi.fn(async () => ({
    data: { messagesTotal: count, historyId: String(id) },
  }));
  gmail.users.messages.list = vi.fn(async (params: { pageToken?: string; q: string }) => {
    const recovering = params.q.includes("after:");
    const listing = recovering ? [...messages.keys()].filter((m) => !older.includes(m)) : older;
    const start = params.pageToken ? Number(params.pageToken.split(":")[1]) : 0;
    return {
      data: {
        messages: listing.slice(start, start + 2).map((id) => ({ id })),
        nextPageToken:
          start + 2 < listing.length ? `${recovering ? "recent" : "old"}:${start + 2}` : undefined,
      },
    };
  });
  gmail.users.messages.get = vi.fn(async ({ id }: { id: string }) => {
    const message = messages.get(id);
    if (!message) throw apiError(404);
    return { data: json(message) };
  });
  gmail.users.history.list = vi.fn(
    async (params: { startHistoryId: string; pageToken?: string }) => {
      if (Number(params.startHistoryId) < expiredBelow) throw apiError(404);
      const pending = events.filter((e) => e.id > Number(params.startHistoryId));
      const start = Number(params.pageToken ?? 0);
      return {
        data: {
          history: pending.slice(start, start + historyPageSize).map((e) => e.history),
          historyId: String(id),
          nextPageToken:
            start + historyPageSize < pending.length ? String(start + historyPageSize) : undefined,
        },
      };
    },
  );
  return {
    gmail,
    older,
    messages,
    receive(messageId: string, receivedAt = Date.now()) {
      messages.set(messageId, makeGmailMessage(messageId, { internalDate: String(receivedAt) }));
      events.push({ id: ++id, history: { messagesAdded: [{ message: { id: messageId } }] } });
    },
    delete(messageId: string) {
      messages.delete(messageId);
      events.push({ id: ++id, history: { messagesDeleted: [{ message: { id: messageId } }] } });
    },
    label(messageId: string, labels: string[], removed = false) {
      const message = messages.get(messageId)!;
      message.labelIds = removed
        ? message.labelIds.filter((label: string) => !labels.includes(label))
        : [...message.labelIds, ...labels];
      events.push({
        id: ++id,
        history: {
          [removed ? "labelsRemoved" : "labelsAdded"]: [
            { message: { id: messageId }, labelIds: labels },
          ],
        },
      });
    },
    expire() {
      expiredBelow = id;
    },
  };
}

/** Recreate the collector-side source and round-trip the persisted envelope on every page. */
function collector(
  box: ReturnType<typeof mailbox>,
  installed: Record<string, unknown> | null = null,
  sourceOptions?: Parameters<typeof createGmailSource>[1],
) {
  let checkpoint = installed;
  const documents = new Map<string, DocumentInput>();
  const results: SyncResult[] = [];
  return {
    documents,
    results,
    get checkpoint() {
      return json(checkpoint);
    },
    get state(): GmailSyncCursor {
      return checkpoint && "state" in checkpoint
        ? (checkpoint.state as GmailSyncCursor)
        : (checkpoint as GmailSyncCursor);
    },
    async page() {
      const source = createGmailSource(box.gmail, sourceOptions);
      const wrapped = withVersionedState(source, gmailStateSpec, { sourceId: source.id });
      const before = JSON.stringify(checkpoint);
      const result = await wrapped.sync(checkpoint);
      expect(JSON.stringify(checkpoint)).toBe(before);
      expect(result.presentExternalIds).toBeUndefined();
      expect(result.presentClaims).toBeUndefined();
      for (const doc of result.documents) documents.set(doc.externalId, doc);
      for (const id of result.deletedExternalIds) documents.delete(id);
      checkpoint = json(result.cursor);
      results.push(result);
      return result;
    },
    async finish() {
      for (let i = 0; i < 150; i++) if (!(await this.page()).hasMore) return;
      throw new Error("Gmail did not finish within the fixture's bounded page count");
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => vi.useRealTimers());

describe("Gmail live mail during historical bootstrap", () => {
  test("new mail is committed on the next live page, before historical listing finishes", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    box.receive("new-1");
    vi.setSystemTime(START + HOUR);
    const live = await host.page();
    expect(live.documents.map((d) => d.externalId)).toEqual(["new-1"]);
    expect(host.state.phase).toBe("bootstrap");
    expect(host.state.pageToken).toBe("old:2");
    expect(live.progress).toMatchObject({ phase: "bootstrap", processed: 2, total: 12 });
    expect(host.state.lastSyncAt).toBeUndefined();
    await host.finish();
    expect([...host.documents.keys()].sort()).toEqual([...box.older, "new-1"].sort());
    expect(host.state).toMatchObject({ phase: "incremental", historyId: "101" });
    expect(host.state.bootstrapLive).toBeUndefined();
    expect(host.checkpoint).toMatchObject({ v: 1, m: 2 });
    expect((await host.page()).documents).toEqual([]);
  });

  test("history pagination retains its start and token while backfill makes progress", async () => {
    const box = mailbox(12, 1);
    const host = collector(box);
    await host.page();
    for (let i = 0; i < 5; i++) box.receive(`new-${i}`);
    await host.page();
    expect(host.state.bootstrapLive?.history).toMatchObject({
      historyId: "100",
      historyPageToken: "1",
    });
    await host.page();
    expect(host.state.pageToken).toBe("old:4");
    await host.page();
    expect(box.gmail.users.history.list.mock.calls[1]![0]).toMatchObject({
      startHistoryId: "100",
      pageToken: "1",
    });
    await host.finish();
    expect(host.documents.size).toBe(17);
    expect(host.state.historyId).toBe("105");
  });

  test("the final historical page preserves an unfinished history pagination", async () => {
    const box = mailbox(4, 1);
    const host = collector(box);
    await host.page();
    box.receive("new-1");
    box.receive("new-2");
    box.receive("new-3");
    await host.page();
    await host.page();
    expect(host.state).toMatchObject({
      phase: "incremental",
      historyId: "100",
      historyPageToken: "1",
    });
    expect(host.state.bootstrapLive).toBeUndefined();
    await host.finish();
    expect(host.documents.size).toBe(7);
  });

  test("deletions, trash, restores and labels stay current when the listing reaches them later", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    box.delete("old-0");
    box.delete("old-3");
    box.label("old-1", ["TRASH"]);
    box.label("old-4", ["STARRED"]);
    await host.page();
    await host.page();
    box.label("old-1", ["TRASH"], true);
    await host.finish();
    expect(host.documents.has("old-0")).toBe(false);
    expect(host.documents.has("old-3")).toBe(false);
    expect(host.documents.has("old-1")).toBe(true);
    expect(host.documents.get("old-4")?.metadata.tags).toContain("STARRED");
  });

  test("a failed history page changes no checkpoint and retries the same pagination", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    box.receive("new-1");
    const installed = host.checkpoint;
    box.gmail.users.history.list.mockRejectedValueOnce(apiError(429));
    await expect(host.page()).rejects.toMatchObject({ kind: "rate-limit" });
    expect(host.checkpoint).toEqual(installed);
    await host.page();
    expect(host.documents.has("new-1")).toBe(true);
    expect(host.state.pageToken).toBe("old:2");
  });

  test("a failed history message fetch retries without skipping the message", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    box.receive("new-1");
    const installed = host.checkpoint;
    box.gmail.users.messages.get.mockRejectedValueOnce(apiError(503));
    await expect(host.page()).rejects.toThrow();
    expect(host.checkpoint).toEqual(installed);
    await host.page();
    expect(host.documents.has("new-1")).toBe(true);
  });

  test("a replayed uncommitted live page uses the same IDs and does not duplicate mail", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    box.receive("new-1");
    const installed = host.checkpoint;
    const lost = await createGmailSource(box.gmail).sync(host.state);
    expect(lost.documents.map((d) => d.externalId)).toEqual(["new-1"]);
    expect(host.checkpoint).toEqual(installed);
    await host.page();
    await host.finish();
    expect(host.documents.size).toBe(13);
  });
});

describe("Gmail collector upgrade during bootstrap", () => {
  test("a single-page listing without an initial anchor recovers mail arriving before its final profile", async () => {
    const box = mailbox(2);
    box.gmail.users.getProfile = vi
      .fn()
      .mockResolvedValueOnce({ data: { messagesTotal: 2 } })
      .mockImplementation(async () => {
        box.receive("between-list-and-pin");
        return { data: { messagesTotal: 3, historyId: "101" } };
      });
    const host = collector(box);
    const first = await host.page();
    expect(first.hasMore).toBe(true);
    expect(host.state.bootstrapLive?.backfillComplete).toBe(true);
    expect(host.state.bootstrapLive?.recovery).toBeDefined();
    await host.finish();
    expect(host.documents.has("between-list-and-pin")).toBe(true);
    expect(host.documents.size).toBe(3);
    expect(host.state.coverage).toBe("unknown");
  });

  const paused = {
    phase: "bootstrap" as const,
    pageToken: "old:4",
    totalMessages: 12,
    processedDocs: 4,
    bootstrapHistoryId: "100",
    oldestListedAt: new Date(START - 13 * DAY).toISOString(),
  };
  test.each(["bare", "enveloped"])(
    "resumes an installed %s cursor without restarting its listing",
    async (shape) => {
      const box = mailbox();
      box.receive("new-1");
      const installed =
        shape === "bare" ? paused : { e: 1, v: 1, s: "gmail:test@example.com", state: paused };
      const host = collector(box, json(installed));
      await host.page();
      expect(host.documents.has("new-1")).toBe(true);
      expect(host.state).toMatchObject(paused);
      expect(box.gmail.users.messages.list).not.toHaveBeenCalled();
      await host.page();
      expect(box.gmail.users.messages.list.mock.calls[0]![0]).toMatchObject({ pageToken: "old:4" });
      await host.finish();
      expect([...host.documents.keys()].sort()).toEqual([...box.older.slice(4), "new-1"].sort());
    },
  );

  test.each([true, false])(
    "expired installed history retains backfill; recorded start=%s",
    async (recordedStart) => {
      const box = mailbox();
      box.receive("missed-1");
      box.expire();
      const host = collector(box, {
        ...paused,
        ...(recordedStart ? { bootstrapStartedAt: new Date(START - DAY).toISOString() } : {}),
      });
      await host.page();
      expect(host.state).toMatchObject(paused);
      const recovery = host.state.bootstrapLive?.recovery;
      expect(recovery?.recoveryVouched).toBe(recordedStart);
      expect(Date.parse(recovery!.recoverAfter!)).toBe(START - (recordedStart ? 3 : 30) * DAY);
      box.receive("fresh-1");
      await host.page(); // missing-window listing
      expect(host.documents.has("missed-1")).toBe(true);
      await host.page(); // retained historical position
      expect(box.gmail.users.messages.list.mock.calls[1]![0]).toMatchObject({ pageToken: "old:4" });
      await host.page();
      expect(host.documents.has("fresh-1")).toBe(true);
      await host.finish();
      expect(host.state.coverage).toBe(recordedStart ? "complete" : "unknown");
    },
  );

  test.each([4, 6])(
    "a delayed history anchor recovers arrivals before the pin (%s historical messages)",
    async (count) => {
      const box = mailbox(count);
      box.gmail.users.getProfile.mockResolvedValueOnce({ data: { messagesTotal: count } });
      const host = collector(box);
      await host.page();
      expect(host.state.bootstrapStartedAt).toBeUndefined();
      box.receive("new-1");
      await host.page(); // profile first supplies an anchor after this arrival
      expect(host.state.bootstrapLive?.recovery).toBeDefined();
      await host.finish();
      expect(host.documents.has("new-1")).toBe(true);
      expect(host.documents.size).toBe(count + 1);
      expect(host.state.coverage).toBe("unknown");
    },
  );
});

describe("Gmail live sync while history recovery runs", () => {
  test("configured cutoff bounds both listings and keeps its partial-coverage explanation", async () => {
    const box = mailbox();
    box.gmail.users.messages.list = vi.fn(async (params: { pageToken?: string; q: string }) => {
      const recovering = params.q.includes("after:2026/06/");
      const ids = recovering ? ["missed-1"] : box.older;
      const start = params.pageToken ? Number(params.pageToken.split(":")[1]) : 0;
      return {
        data: {
          messages: ids.slice(start, start + 2).map((id) => ({ id })),
          nextPageToken: start + 2 < ids.length ? `old:${start + 2}` : undefined,
        },
      };
    });
    const host = collector(box, null, { dataCutoff: new Date(START - 30 * DAY).toISOString() });
    await host.page();
    box.receive("missed-1");
    box.expire();
    await host.page();
    await host.finish();
    const queries = box.gmail.users.messages.list.mock.calls.map(([p]: [{ q: string }]) => p.q);
    expect(queries.some((q: string) => q.includes("after:2026/05/11"))).toBe(true);
    expect(queries.some((q: string) => q.includes("after:2026/06/08"))).toBe(true);
    expect(queries.every((q: string) => q.includes("after:"))).toBe(true);
    expect(host.state.coverage).toBe("partial");
    expect(host.results.every((r) => r.progress?.coverage !== "complete")).toBe(true);
    expect(
      host.results
        .filter((r) => r.progress?.coverage === "partial")
        .every((r) => r.progress?.detail === "Only mail after the configured cutoff was fetched."),
    ).toBe(true);
  });

  test("failed recent recovery retains all three lane checkpoints", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    box.receive("missed-1");
    box.expire();
    await host.page();
    const installed = host.checkpoint;
    box.gmail.users.messages.list.mockRejectedValueOnce(apiError(429));
    await expect(host.page()).rejects.toMatchObject({ kind: "rate-limit" });
    expect(host.checkpoint).toEqual(installed);
    box.receive("fresh-1");
    await host.finish();
    expect(host.documents.size).toBe(14);
  });

  test("a large missing window does not block new mail or the historical walk", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    for (let i = 0; i < 8; i++) box.receive(`missed-${i}`);
    box.expire();
    await host.page();
    box.receive("fresh-1");
    await host.page();
    expect(host.state.bootstrapLive?.recovery?.pageToken).toBe("recent:2");
    await host.page();
    expect(host.state.pageToken).toBe("old:4");
    await host.page();
    expect(host.documents.has("fresh-1")).toBe(true);
    expect(host.state.bootstrapLive?.recovery).toBeDefined();
    expect(host.state.phase).toBe("bootstrap");
    await host.finish();
    expect(host.documents.size).toBe(21);
    expect(host.state.coverage).toBe("complete");
  });

  test("another history expiry widens only recent recovery and never nests checkpoints", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    for (let i = 0; i < 6; i++) box.receive(`missed-${i}`);
    box.expire();
    await host.page();
    const floor = host.state.bootstrapLive?.recovery?.recoverAfter;
    await host.page();
    await host.page();
    vi.setSystemTime(START + 4 * DAY);
    box.receive("later-1");
    box.expire();
    await host.page();
    expect(host.state.pageToken).toBe("old:4");
    expect(host.state.bootstrapLive?.recovery?.recoverAfter).toBe(floor);
    expect(host.state.bootstrapLive?.recovery?.pageToken).toBeUndefined();
    expect(host.state.bootstrapLive?.recovery?.bootstrapLive).toBeUndefined();
    box.receive("later-2");
    await host.finish();
    expect(host.documents.size).toBe(20);
  });

  test("historical completion waits for recovery without restarting historical pages", async () => {
    const box = mailbox(4);
    const host = collector(box);
    await host.page();
    for (let i = 0; i < 10; i++) box.receive(`missed-${i}`);
    box.expire();
    await host.page();
    await host.page();
    await host.page();
    expect(host.state.bootstrapLive?.backfillComplete).toBe(true);
    expect(host.state.phase).toBe("bootstrap");
    box.receive("fresh-1");
    await host.finish();
    const historical = box.gmail.users.messages.list.mock.calls.filter(
      ([p]: [{ q: string }]) => !p.q.includes("after:"),
    );
    expect(historical).toHaveLength(2);
    expect(host.documents.size).toBe(15);
  });

  test("a failed fresh-anchor request retains the original history and backfill checkpoints", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    box.receive("missed-1");
    box.expire();
    const installed = host.checkpoint;
    box.gmail.users.getProfile.mockRejectedValueOnce(apiError(503));
    await expect(host.page()).rejects.toThrow();
    expect(host.checkpoint).toEqual(installed);
    await host.finish();
    expect(host.documents.size).toBe(13);
  });
});

describe("Gmail drafts alongside live bootstrap", () => {
  test("the installed draft map survives every lane and final handoff, then removal uses its stable id", async () => {
    const box = mailbox();
    for (let i = 0; i < 6; i++) box.receive(`missed-${i}`);
    box.expire();
    box.gmail.users.drafts.list = vi.fn(async () => ({
      data: {
        drafts: [{ id: "draft-1", message: { id: "draft-message-1" } }],
      },
    }));
    const known = { "draft-1": "draft-message-1" };
    const host = collector(box, {
      phase: "bootstrap",
      pageToken: "old:2",
      processedDocs: 2,
      totalMessages: 12,
      bootstrapHistoryId: "100",
      bootstrapStartedAt: new Date(START).toISOString(),
      drafts: known,
    });
    await host.finish();
    expect(
      host.results.every(
        (r) => (r.cursor.state as GmailSyncCursor).drafts?.["draft-1"] === "draft-message-1",
      ),
    ).toBe(true);
    expect(
      host.results.every(
        (r) => (r.cursor.state as GmailSyncCursor).bootstrapLive?.history.drafts === undefined,
      ),
    ).toBe(true);
    expect(host.state.drafts).toEqual(known);
    // The legacy bookmark has no expected body hash: repair it once before
    // using it as version admission evidence.
    expect(box.gmail.users.drafts.get).toHaveBeenCalledTimes(1);
    expect(box.gmail.users.drafts.get).toHaveBeenCalledWith(
      expect.objectContaining({ format: "full" }),
    );
    box.gmail.users.drafts.list.mockResolvedValue({ data: { drafts: [] } });
    expect((await host.page()).deletedExternalIds).toContain("gmail-draft:draft-1");
    expect(host.state.drafts).toBeUndefined();
    expect((await host.page()).deletedExternalIds).not.toContain("gmail-draft:draft-1");
  });

  test("disabling drafts while the next page is live deletes known drafts once", async () => {
    const box = mailbox();
    const host = collector(
      box,
      {
        phase: "bootstrap",
        pageToken: "old:2",
        processedDocs: 2,
        totalMessages: 12,
        bootstrapHistoryId: "100",
        drafts: { "draft-1": "draft-message-1" },
      },
      { indexDrafts: false },
    );
    expect((await host.page()).deletedExternalIds).toEqual(["gmail-draft:draft-1"]);
    expect(host.state.drafts).toBeUndefined();
    await host.finish();
    expect(
      host.results
        .flatMap((r) => r.deletedExternalIds)
        .filter((id) => id === "gmail-draft:draft-1"),
    ).toHaveLength(1);
    expect(box.gmail.users.drafts.list).not.toHaveBeenCalled();
  });

  test("completed backfill does not turn every remaining recovery page into a draft scan", async () => {
    const box = mailbox(4);
    const host = collector(box);
    await host.page();
    for (let i = 0; i < 10; i++) box.receive(`missed-${i}`);
    box.expire();
    await host.page();
    await host.page();
    await host.page();
    expect(host.state.bootstrapLive?.backfillComplete).toBe(true);
    expect(box.gmail.users.drafts.list).toHaveBeenCalledTimes(1);
    await host.page();
    await host.page();
    expect(box.gmail.users.drafts.list).toHaveBeenCalledTimes(1);
    await host.finish();
    expect(box.gmail.users.drafts.list).toHaveBeenCalledTimes(2);
  });

  test("history leaves raw draft identities for the draft lane to reconcile", async () => {
    const box = mailbox();
    const host = collector(box);
    await host.page();
    box.label("old-0", ["DRAFT"]);
    box.label("old-3", ["DRAFT"]);
    box.gmail.users.drafts.list = vi.fn(async () => ({
      data: {
        drafts: [
          { id: "draft-0", message: { id: "old-0" } },
          { id: "draft-3", message: { id: "old-3" } },
        ],
      },
    }));
    box.gmail.users.drafts.get = vi.fn(async ({ id }: { id: string }) => ({
      data: {
        message: { ...makeGmailMessage(id === "draft-0" ? "old-0" : "old-3"), labelIds: ["DRAFT"] },
      },
    }));
    const live = await host.page();
    expect(live.deletedExternalIds).toEqual([]);
    const historical = await host.page();
    expect(historical.deletedExternalIds).not.toContain("old-3");
    await host.finish();
    expect(host.documents.get("old-0")?.metadata.extra?.isDraft).toBe(true);
    expect(host.documents.get("old-3")?.metadata.extra?.isDraft).toBe(true);
  });
});

test("history recovery watermark precedes all pages and their concurrent arrivals", async () => {
  const box = mailbox(4, 1);
  box.receive("new-1");
  box.receive("new-2");
  const source = createGmailSource(box.gmail);
  const first = await source.sync({ phase: "incremental", historyId: "100" });
  vi.setSystemTime(START + HOUR);
  const second = await source.sync(first.cursor);
  expect(second.cursor.lastSyncAt).toBe(new Date(START).toISOString());
});

test.each([
  {},
  { next: "history" },
  { next: "other", history: { phase: "incremental" } },
  { next: "history", history: { phase: "incremental", bootstrapLive: {} } },
])("malformed optional live state is unreadable: %j", (bootstrapLive) => {
  expect(isGmailSyncCursor({ phase: "bootstrap", bootstrapLive })).toBe(false);
});

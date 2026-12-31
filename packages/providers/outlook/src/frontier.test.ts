// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { SyncError } from "@omnesis/types";
import { DeltaExpiredError } from "./graph-client.js";
import { OneDriveSource } from "./onedrive.js";
import { OutlookCalendarSource } from "./outlook-calendar.js";
import {
  createMockGraph,
  createOutlookEmailSource,
  makeMailFolder,
  makeOutlookMessage,
} from "./testing/mock-outlook.js";
import microsoftProvider from "./index.js";
import type { SyncCursor, SyncResult } from "@omnesis/source-sdk";
import type { OneDriveCursor } from "./onedrive-types.js";
import type { OutlookEmailCursor } from "./outlook-types.js";

const EARLIER = "2026-02-28T22:00:00.000Z";
const DELTA = "https://graph.microsoft.com/v1.0/delta";

test("every Outlook source declares that it can vouch", () => {
  expect(microsoftProvider.sources.map((source) => [source.id, source.frontier])).toEqual([
    ["outlook-email", { vouches: true }],
    ["onedrive", { vouches: true }],
    ["outlook-calendar", { vouches: true }],
  ]);
});

describe("Outlook Email", () => {
  const cursor: OutlookEmailCursor = {
    phase: "incremental",
    folderDeltas: {
      "folder-1": { deltaLink: `${DELTA}-1` },
      "folder-2": { deltaLink: `${DELTA}-2` },
    },
  };
  const mailbox = (answer: (url: string) => unknown) => {
    const graph = createMockGraph();
    graph.get = vi.fn((url: string) => {
      if (url.includes("/me/mailFolders?")) {
        return Promise.resolve({ value: [makeMailFolder("folder-1"), makeMailFolder("folder-2")] });
      }
      try {
        return Promise.resolve(answer(url) ?? { value: [], "@odata.deltaLink": `${url}-next` });
      } catch (error) {
        return Promise.reject(error);
      }
    });
    return createOutlookEmailSource(graph);
  };

  test("vouches through the start of the cycle before, never through its own", async () => {
    const source = mailbox(() => undefined);
    const first = await source.sync(cursor);
    expect(first.hasMore).toBe(true);
    expect(first.frontier).toBeUndefined();
    const last = await source.sync(first.cursor);
    expect(last.hasMore).toBe(false);
    expect(last.frontier).toEqual({ cycleStartedAt: expect.any(String) });

    const second = await source.sync((await source.sync(last.cursor)).cursor);
    expect(second.frontier?.vouchedThrough).toBe(last.frontier?.cycleStartedAt);
  });

  test("a message moved behind the reader is stored before the claim reaches it", async () => {
    // It arrives in folder-1, and is moved to folder-2 once that was read.
    let moved = false;
    const source = mailbox((url) => {
      if (url === `${DELTA}-1`) return { value: [], "@odata.deltaLink": `${DELTA}-1b` };
      if (url === `${DELTA}-2-next` && moved) {
        return { value: [makeOutlookMessage("msg-1")], "@odata.deltaLink": `${DELTA}-2b` };
      }
      return undefined;
    });
    const deltas = cursor.folderDeltas;
    const first = await source.sync({
      ...cursor,
      folderDeltas: { "folder-2": deltas["folder-2"]!, "folder-1": deltas["folder-1"]! },
    });
    moved = true;
    const missed = await source.sync(first.cursor);
    expect([...first.documents, ...missed.documents]).toEqual([]);
    expect(missed.frontier?.vouchedThrough).toBeUndefined();

    const found = await source.sync(missed.cursor);
    expect(found.documents).toHaveLength(1);
    const last = await source.sync(found.cursor);
    expect(last.frontier?.vouchedThrough).toBe(missed.frontier?.cycleStartedAt);
  });

  test("a cycle finished by another device keeps its start and its gaps", async () => {
    const source = mailbox(() => undefined);
    const midway = { ...cursor, pendingIncrementalFolderIds: ["folder-2"] };
    const cycle = { startedAt: EARLIER, gaps: ["The text of some messages"] };
    expect((await source.sync({ ...midway, cycle })).frontier).toEqual({
      cycleStartedAt: EARLIER,
      gaps: cycle.gaps,
    });
    const undated = await source.sync({ ...midway, lastCycleStartedAt: EARLIER });
    expect(undated.frontier).toEqual({ upstreamRead: false });
    expect(undated.cursor.lastCycleStartedAt).toBeUndefined();
  });

  test("the first read is dated from when its listing began", async () => {
    const source = mailbox(() => undefined);
    const backfill = {
      ...cursor,
      phase: "body-backfill" as const,
      backfillIds: [],
      backfillIndex: 0,
    };
    const dated = await source.sync({ ...backfill, cycle: { startedAt: EARLIER } });
    expect(dated.frontier).toEqual({ cycleStartedAt: EARLIER });
    expect(dated.cursor.lastCycleStartedAt).toBe(EARLIER);
    expect((await source.sync(backfill)).frontier).toEqual({ upstreamRead: false });
  });

  test("a sync that ends on finding a new folder has read nothing", async () => {
    const page = await mailbox(() => undefined).sync({
      ...cursor,
      folderDeltas: { "folder-1": { deltaLink: `${DELTA}-1` } },
    });
    expect(page).toMatchObject({ hasMore: false, frontier: { upstreamRead: false } });
  });

  test("a folder whose change stream expired leaves the cycle unvouched", async () => {
    const source = mailbox((url) => {
      if (url === `${DELTA}-1`) throw new DeltaExpiredError("expired");
      return undefined;
    });
    const page = await source.sync(cursor);
    expect(page.cursor.phase).toBe("bootstrap");
    expect(page.frontier).toEqual({ upstreamRead: false });
  });

  test("a message whose text could not be fetched is named as unread", async () => {
    const message = makeOutlookMessage("msg-1") as Record<string, unknown>;
    delete message.body;
    const source = mailbox((url) => {
      if (url === `${DELTA}-1`) return { value: [message], "@odata.deltaLink": `${DELTA}-1b` };
      if (url.includes("/me/messages/")) throw new SyncError("transient", "Graph 503");
      return undefined;
    });
    const page = await source.sync(cursor);
    expect(page.documents).toHaveLength(1);
    expect(page.frontier?.gaps).toEqual(["The text of some messages"]);
    expect(page.cursor.cycle?.gaps).toEqual(["The text of some messages"]);
  });
});

describe("OneDrive", () => {
  const drive = (...pages: unknown[]) => {
    const get = vi.fn(() => Promise.resolve(pages.shift()));
    return new OneDriveSource(
      async () => "token",
      "onedrive:user@example.com",
      "microsoft:user@example.com",
      undefined,
      { graph: { get, getBytes: vi.fn() } as never },
    );
  };

  test("the first walk vouches for nothing and the change stream does at its end", async () => {
    const source = drive(
      { value: [], "@odata.deltaLink": `${DELTA}-1` },
      { value: [], "@odata.nextLink": `${DELTA}-2` },
      { value: [], "@odata.deltaLink": `${DELTA}-3` },
    );
    const walk: SyncResult<OneDriveCursor> = await source.sync(null);
    expect(walk.hasMore).toBe(false);
    expect(walk.frontier).toEqual({ cycleStartedAt: expect.any(String) });
    const first = await source.sync(walk.cursor);
    expect(first.hasMore).toBe(true);
    expect(first.frontier).toBeUndefined();
    const last = await source.sync(first.cursor);
    expect(last.frontier).toEqual({
      cycleStartedAt: first.cursor.cycle?.startedAt,
      vouchedThrough: "read-start",
    });
  });

  const known = {
    phase: "incremental" as const,
    link: `${DELTA}-1`,
    seen: {},
    memberIds: [],
    contentCutoff: null,
    inventoryComplete: true,
  };

  test("a stream resumed with no recorded start is undated once, then vouches", async () => {
    const source = drive(
      { value: [], "@odata.nextLink": `${DELTA}-2` },
      { value: [], "@odata.deltaLink": `${DELTA}-3` },
      { value: [], "@odata.deltaLink": `${DELTA}-4` },
    );
    const last = await source.sync((await source.sync(known)).cursor);
    expect(last.hasMore).toBe(false);
    expect(last.frontier).toEqual({ upstreamRead: false });
    expect((await source.sync(last.cursor)).frontier?.vouchedThrough).toBe("read-start");
  });

  test("a changed file that cannot be read is a gap in the cycle that met it", async () => {
    const file = { id: "f-1", name: "notes.txt", size: 9, file: { mimeType: "text/plain" } };
    const pages = [
      { value: [file], "@odata.nextLink": `${DELTA}-2` },
      { value: [], "@odata.deltaLink": `${DELTA}-3` },
      { value: [], "@odata.deltaLink": `${DELTA}-4` },
    ];
    const source = new OneDriveSource(
      async () => "token",
      "onedrive:user@example.com",
      "microsoft:user@example.com",
      undefined,
      {
        graph: {
          get: vi.fn(() => Promise.resolve(pages.shift())),
          getBytes: vi.fn(() => Promise.reject(new Error("Graph API error 404: itemNotFound"))),
        } as never,
      },
    );
    const last = await source.sync((await source.sync({ ...known, atRest: true })).cursor);
    expect(last.frontier?.gaps).toEqual(["Files that could not be read"]);
    expect((await source.sync(last.cursor)).frontier?.gaps).toBeUndefined();
  });
});

describe("Outlook Calendar", () => {
  function calendars(refuse: () => boolean) {
    const get = vi.fn((path: string) => {
      if (path.startsWith("/me/calendars?")) {
        return Promise.resolve({
          value: [
            { id: "cal-1", name: "Calendar" },
            { id: "cal-2", name: "Team rota" },
          ],
        });
      }
      if (path.includes("cal-2") && refuse()) {
        return Promise.reject(new Error("Graph API error 403: Access is denied"));
      }
      return Promise.resolve({
        value: [],
        "@odata.deltaLink": `${DELTA}?${path.includes("cal-2") ? "cal-2" : "cal-1"}`,
      });
    });
    return new OutlookCalendarSource(
      async () => "token",
      "outlook-calendar:user@example.com",
      "microsoft:user@example.com",
      undefined,
      { graph: { get } as never },
    );
  }
  async function cycle(source: OutlookCalendarSource, cursor: SyncCursor | null) {
    const pages = [];
    let next = cursor;
    do {
      const page = await source.syncStructured(next);
      pages.push(page);
      next = page.cursor;
    } while (pages.at(-1)!.hasMore);
    return pages;
  }

  test("vouches through the cycle before, once every calendar was read", async () => {
    const source = calendars(() => false);
    const pages = await cycle(source, null);
    expect(pages.slice(0, -1).every((page) => page.frontier === undefined)).toBe(true);
    const began = pages.at(-1)!.frontier?.cycleStartedAt;
    expect(pages.at(-1)!.frontier).toEqual({ cycleStartedAt: expect.any(String) });
    const second = await cycle(source, pages.at(-1)!.cursor);
    expect(second.at(-1)!.frontier?.vouchedThrough).toBe(began);
  });

  test("a cycle finished by another device keeps its start and its gaps", async () => {
    const source = calendars(() => false);
    const midway = {
      calendarLinks: { "cal-1": `${DELTA}?cal-1`, "cal-2": `${DELTA}?cal-2` },
      pendingCalendars: ["cal-2"],
    };
    const gaps = ["Calendar"];
    const dated = await cycle(source, { ...midway, cycle: { startedAt: EARLIER, gaps } });
    expect(dated.at(-1)!.frontier).toEqual({ cycleStartedAt: EARLIER, gaps });
    const undated = await cycle(source, { ...midway, lastCycleStartedAt: EARLIER });
    expect(undated.at(-1)!.frontier).toEqual({ upstreamRead: false });
  });

  const gapsOf = (pages: Awaited<ReturnType<typeof cycle>>) => [
    ...new Set(pages.flatMap((page) => page.frontier?.gaps ?? [])),
  ];

  test("a calendar this account was never allowed to read is reported, not waited for", async () => {
    const source = calendars(() => true);
    const first = await cycle(source, null);
    const second = await cycle(source, first.at(-1)!.cursor);
    expect(gapsOf([...first, ...second])).toEqual([]);
    expect(second.at(-1)!.frontier?.vouchedThrough).toBeDefined();
  });

  test("a lost calendar stays a gap when its link was dropped to read it in full", async () => {
    let refused = false;
    const source = calendars(() => refused);
    const healthy = await cycle(source, null);
    refused = true;
    // The window rolled, so the next cycle starts with no links at all.
    const rolled = { ...healthy.at(-1)!.cursor, windowRefreshAfter: "2020-01-01T00:00:00.000Z" };
    expect(gapsOf(await cycle(source, rolled))).toEqual(["Team rota"]);
  });

  test("losing a calendar is a gap in every cycle until it can be read again", async () => {
    let refused = false;
    const source = calendars(() => refused);
    const healthy = await cycle(source, null);
    refused = true;

    const lost = await cycle(source, healthy.at(-1)!.cursor);
    expect(gapsOf(lost)).toEqual(["Team rota"]);

    const steady = await cycle(source, lost.at(-1)!.cursor);
    expect(steady.at(-1)!.frontier?.gaps).toEqual(["Team rota"]);
    expect(steady.flatMap((page) => page.issues ?? [])).toEqual([
      expect.objectContaining({ subject: "Team rota", severity: "info" }),
    ]);

    refused = false;
    const recovered = await cycle(source, steady.at(-1)!.cursor);
    expect(recovered.at(-1)!.issues).toEqual([]);
    expect(gapsOf(recovered)).toEqual([]);
  });
});

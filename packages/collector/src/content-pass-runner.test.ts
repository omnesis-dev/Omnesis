// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { SyncError, type DocumentInput, type PendingContentPass } from "@omnesis/types";
import {
  ContentPassRunner,
  MAX_FAILED_RUNS,
  MAX_PAGE_TRIES,
  type ContentPassRun,
} from "./content-pass-runner.js";
import type {
  ContentPassPage,
  ContentPassProgress,
  GatewayClient,
  SyncCursor,
} from "@omnesis/source-sdk";
import type { PreviewPageGate, SettledPreviews } from "./previews/preview-outbox.js";
import type { RegisteredSource } from "./sync-engine-types.js";

const PASS: PendingContentPass = {
  content: "pictures",
  requestedAt: "2026-03-02T08:00:00.000Z",
  cursor: null,
};

function doc(externalId: string, part?: { of: string; part: number }): DocumentInput {
  return {
    externalId,
    title: externalId,
    content: externalId,
    ...(part ? { continuation: { ...part, parts: 2 } } : {}),
  } as unknown as DocumentInput;
}

/** Three pages of one picture each, at positions 1, 2 and 3. */
const threePages = async (cursor: SyncCursor | null): Promise<ContentPassPage> => {
  const at = Number(cursor?.at ?? 0) + 1;
  return { documents: [doc(`picture-${at}`)], cursor: { at }, hasMore: at < 3, seen: 2 };
};

function setup(
  syncContent: (
    cursor: SyncCursor | null,
    options: { signal: AbortSignal },
  ) => Promise<ContentPassPage>,
  settle: (call: number) => SettledPreviews = () => ({ stored: [], deferred: [] }),
  runMs?: number,
) {
  const commits: ContentPassProgress[] = [];
  let live = true;
  let refusal: { reason?: string } | undefined;
  const writes: string[][] = [];
  // Like the gateway, which writes nothing for a document it already holds.
  let held: Set<string> | undefined;
  const gateway = {
    writeContentPassDocuments: vi.fn(async ({ documents }: { documents: DocumentInput[] }) => {
      if (refusal) return { written: [], refused: { rejected: true, ...refusal } };
      writes.push(documents.map((document) => document.externalId));
      const written = documents.map((d) => d.externalId).filter((id) => !held?.has(id));
      for (const id of written) held?.add(id);
      return { written };
    }),
    commitContentPass: vi.fn(
      async (_source: string, _content: string, page: ContentPassProgress) => {
        commits.push(page);
        return live;
      },
    ),
  } as unknown as GatewayClient;
  let settled = 0;
  const previews = {
    begin: vi.fn(),
    release: vi.fn(),
    drop: vi.fn(),
    settlePage: vi.fn(async () => settle(++settled)),
  } satisfies PreviewPageGate;
  const source = {
    id: "mail-synth:inbox",
    providerId: "mail-synth",
    narrowContents: ["pictures"],
    instance: { syncContent },
  } as unknown as RegisteredSource;
  const runner = new ContentPassRunner(gateway, previews, runMs);
  const controller = new AbortController();
  const run = (pass: PendingContentPass = PASS) =>
    runner.run({
      source,
      passes: [pass],
      signal: controller.signal,
      wipeEpoch: 4,
      deadline: Date.now() + 60 * 60_000,
      prepare: (documents) => documents,
    } satisfies ContentPassRun);
  return {
    runner,
    source,
    previews,
    commits,
    writes,
    controller,
    run,
    stop: () => (live = false),
    storeOnce: () => (held = new Set()),
    refuse: (reason?: string) => (refusal = { reason }),
  };
}

describe("ContentPassRunner", () => {
  test("reads page after page and commits each one, to the end", async () => {
    const f = setup(threePages, () => ({ stored: ["picture-1", "copy-only"], deferred: [] }));
    expect(await f.run()).toBe(false);
    expect(f.writes).toEqual([["picture-1"], ["picture-2"], ["picture-3"]]);
    expect(f.commits.map((c) => [c.outcome, c.cursor, c.seen])).toEqual([
      ["running", { at: 1 }, 2],
      ["running", { at: 2 }, 2],
      ["done", { at: 3 }, 2],
    ]);
    // One picture both written and copied counts once; a copy alone counts too.
    expect(f.commits[0]).toMatchObject({ added: 2, failed: 0, wipeEpoch: 4 });
    // Copies sent before are wanted again: the gateway may not hold them.
    expect(f.previews.begin).toHaveBeenCalledWith("mail-synth:inbox", { fromStart: true });
  });

  test("tells the source a page is committed only once the pass has moved past it", async () => {
    const committed: number[] = [];
    const pages = async (cursor: SyncCursor | null): Promise<ContentPassPage> => {
      const page = await threePages(cursor);
      return { ...page, committed: () => void committed.push(Number(page.cursor.at)) };
    };
    const whole = setup(pages);
    await whole.run();
    expect(committed).toEqual([1, 2, 3]);

    committed.length = 0;
    const refused = setup(pages);
    refused.refuse("content-pass");
    await refused.run();
    const stopped = setup(pages);
    stopped.stop();
    await stopped.run();
    expect(stopped.writes).toEqual([["picture-1"]]);
    const waiting = setup(pages, () => ({ stored: [], deferred: ["picture-1"] }));
    await waiting.run();
    expect(committed).toEqual([]);
  });

  test("goes on when the source cannot record a page", async () => {
    const f = setup(async (cursor) => ({
      ...(await threePages(cursor)),
      committed: () => {
        throw new Error("disk full");
      },
    }));
    await f.run();
    expect(f.commits.at(-1)!.outcome).toBe("done");
  });

  test("goes on from the position it is given", async () => {
    const f = setup(threePages);
    await f.run({ ...PASS, cursor: { at: 2 } });
    expect(f.writes).toEqual([["picture-3"]]);
    expect(f.previews.begin).not.toHaveBeenCalled();
  });

  test("a document of several parts counts as one file", async () => {
    const f = setup(async () => ({
      documents: [doc("plan.pdf"), doc("plan.pdf#2", { of: "plan.pdf", part: 1 })],
      cursor: {},
      hasMore: false,
      seen: 1,
      failed: 3,
      gone: 2,
    }));
    await f.run();
    expect(f.commits).toMatchObject([{ added: 1, failed: 3, gone: 2 }]);
  });

  test("does not pass a page whose copies the gateway could not take, until it has been read enough times", async () => {
    const f = setup(threePages, (call) => ({
      stored: [],
      deferred: call <= MAX_PAGE_TRIES ? ["picture-1"] : [],
    }));
    for (let sync = 1; sync < MAX_PAGE_TRIES; sync++) {
      expect(await f.run()).toBe(false);
      expect(f.commits).toEqual([]);
    }
    await f.run();
    expect(f.commits[0]).toMatchObject({ cursor: { at: 1 }, failed: 1 });
    expect(f.commits.at(-1)).toMatchObject({ outcome: "done", failed: 0 });
  });

  test("counts what an earlier read of the page added when the page is read again", async () => {
    const f = setup(threePages, (call) =>
      call === 1
        ? { stored: ["copy-1"], deferred: ["picture-1"] }
        : { stored: call === 2 ? ["picture-1"] : [], deferred: [] },
    );
    f.storeOnce();
    await f.run();
    expect(f.commits).toEqual([]);
    await f.run();
    expect(f.commits.map((c) => c.added)).toEqual([2, 1, 1]);
  });

  test("stops when its time is up and asks for another sync", async () => {
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const f = setup(
      async (cursor) => {
        now += 60;
        return threePages(cursor);
      },
      undefined,
      30,
    );
    try {
      expect(await f.run()).toBe(true);
    } finally {
      clock.mockRestore();
    }
    expect(f.commits).toMatchObject([{ outcome: "running", cursor: { at: 1 } }]);
  });

  test("keeps what a page brought and stops for this sync when the service asks to wait", async () => {
    const f = setup(async (cursor) => ({
      documents: cursor ? [] : [doc("picture-1")],
      cursor: { at: 1 },
      hasMore: true,
      seen: 1,
      wait: true,
    }));
    expect(await f.run()).toBe(false);
    // Waiting again at the same place, however often, is not a failure.
    for (let sync = 0; sync <= MAX_FAILED_RUNS; sync++) await f.run({ ...PASS, cursor: { at: 1 } });
    expect(f.commits.every((c) => c.outcome === "running")).toBe(true);
    expect(f.writes[0]).toEqual(["picture-1"]);
  });

  test("a stopped pass ends without error, at the write or at the commit", async () => {
    const atWrite = setup(threePages);
    atWrite.refuse("content-pass");
    expect(await atWrite.run()).toBe(false);
    expect(atWrite.commits).toEqual([]);
    expect(atWrite.previews.drop).toHaveBeenCalled();

    const atCommit = setup(threePages);
    atCommit.stop();
    expect(await atCommit.run()).toBe(false);
    expect(atCommit.writes).toHaveLength(1);
  });

  test("a page that cannot be read leaves the pass in place, and enough syncs in a row fail it", async () => {
    const f = setup(async () => {
      throw new Error("the folder listing is garbled");
    });
    for (let sync = 1; sync < MAX_FAILED_RUNS; sync++) await f.run();
    expect(f.commits).toEqual([]);
    await f.run();
    expect(f.commits).toEqual([
      expect.objectContaining({
        outcome: "failed",
        seen: 0,
        added: 0,
        failed: 0,
        reason: "the folder listing is garbled",
      }),
    ]);
    expect(f.commits[0]!.cursor).toBeUndefined();
  });

  test("a source that does not move counts as one that cannot be read", async () => {
    const f = setup(async () => ({ documents: [], cursor: { at: 1 }, hasMore: true, seen: 0 }));
    await f.run({ ...PASS, cursor: { at: 1 } });
    expect(f.writes).toEqual([]);
    expect(f.commits).toEqual([]);
  });

  test("a lost sign-in is the source's, so it is thrown", async () => {
    const f = setup(async () => {
      throw new SyncError("auth", "the sign-in expired");
    });
    await expect(f.run()).rejects.toThrow("the sign-in expired");
    expect(f.commits).toEqual([]);
  });

  test("an aborted run writes nothing more", async () => {
    const f = setup(async (cursor) => {
      f.controller.abort();
      return threePages(cursor);
    });
    expect(await f.run()).toBe(false);
    expect(f.writes).toEqual([]);
  });

  test("runs only the contents the source reads alone, on a gateway that takes passes", () => {
    const f = setup(threePages);
    const pdfs = { ...PASS, content: "pdfs" as const };
    expect(f.runner.runnable(f.source, [PASS, pdfs])).toEqual([PASS]);
    const older = new ContentPassRunner({} as GatewayClient, undefined);
    expect(older.runnable(f.source, [PASS])).toEqual([]);
  });
});

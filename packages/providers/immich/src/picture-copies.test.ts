// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { fakePreviewSink } from "@omnesis/source-sdk/testing";
import { ImmichClient } from "./client.js";
import { ImmichPictureCopies } from "./picture-copies.js";
import { ImmichAssetSource } from "./source.js";
import { SimulatedImmich } from "./testing/simulated-immich.js";
import { isImmichCursor, type ImmichAsset, type ImmichCursor } from "./types.js";

const SELF = { id: "u-self", email: "maya.reeves@example.com", name: "Maya Reeves" };
const READ = ["asset.read", "album.read", "user.read"];
const THUMBNAIL = "GET /assets/:id/thumbnail";
const MINUTE = 60_000;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function asset(n: number, over: Partial<ImmichAsset> = {}): ImmichAsset {
  return {
    id: uuid(n),
    ownerId: SELF.id,
    type: "IMAGE",
    originalFileName: `IMG_${n}.HEIC`,
    fileCreatedAt: new Date(Date.UTC(2026, 4, n, 9)).toISOString(),
    updatedAt: "2026-06-01T00:00:00.000Z",
    visibility: "timeline",
    checksum: `checksum-${n}`,
    thumbhash: `thumbhash-${n}`,
    ...over,
  };
}

/**
 * Files this process still holds open under `dir`, read from the descriptor
 * table where the platform exposes one. Windows refuses to delete an open
 * file, so anything listed here would make the folder's removal fail there.
 */
function openFilesUnder(dir: string): string[] {
  const table = "/proc/self/fd";
  if (!existsSync(table)) return [];
  const prefix = realpathSync(dir) + "/";
  return readdirSync(table).flatMap((fd) => {
    try {
      const target = readlinkSync(join(table, fd));
      return target.startsWith(prefix) ? [target] : [];
    } catch {
      return [];
    }
  });
}

let dir: string;
let ledgerPath: string;
/** Every copier a test opened; each holds the ledger open until it is closed. */
let opened: ImmichPictureCopies[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-immich-copies-"));
  ledgerPath = join(dir, "picture-copies.db");
  opened = [];
});
afterEach(() => {
  for (const copies of opened) copies.close();
  expect(openFilesUnder(dir)).toEqual([]);
  rmSync(dir, { recursive: true, force: true });
});

function setup(assets: ImmichAsset[], opts: { permissions?: string[]; batch?: number } = {}) {
  const server = new SimulatedImmich({
    users: [SELF],
    keys: [{ key: "k", userId: SELF.id, permissions: opts.permissions ?? [...READ, "asset.view"] }],
    assets,
  });
  for (const { id } of assets) server.pictures.set(id, Buffer.from(`preview of ${id}`));
  const sink = fakePreviewSink();
  const clock = { ms: Date.parse("2026-06-02T00:00:00.000Z") };
  const client = new ImmichClient("http://immich.example.com:2283", "k", {
    fetchImpl: server.fetch,
  });
  const renderPicture = vi.fn(async (data: Uint8Array) => ({
    bytes: data,
    contentType: "image/jpeg" as const,
    width: 4,
    height: 3,
    capturedAt: "2026-06-01T00:00:00.000Z",
  }));
  const open = (withCopies = true) => {
    const copies = withCopies
      ? ImmichPictureCopies.open({
          client,
          previews: sink,
          renderPicture,
          ledgerPath,
          nowMs: () => clock.ms,
          offersPerSync: opts.batch,
        })
      : undefined;
    if (copies) opened.push(copies);
    const source = new ImmichAssetSource(
      client,
      ProviderId(`immich:${SELF.email}`),
      SourceId(`immich:${SELF.email}`),
      SELF.email,
      { pageSize: 2, now: () => new Date(clock.ms).toISOString(), ...(copies ? { copies } : {}) },
    );
    return { source, copies };
  };
  const offered = () => sink.offers.map((offer) => offer.externalId);
  return { server, sink, clock, open, offered, renderPicture };
}

async function cycle(source: ImmichAssetSource, from: ImmichCursor | null) {
  let cursor = from;
  let documents = 0;
  for (let i = 0; i < 50; i++) {
    const page = await source.sync(cursor);
    documents += page.documents.length;
    cursor = page.cursor;
    if (!page.hasMore) return { cursor: page.cursor, issues: page.issues, documents };
  }
  throw new Error("sync never finished");
}

const thumbnails = (server: SimulatedImmich) =>
  server.calls.filter((call) => call.path.includes("/thumbnail"));

describe("small image copies", () => {
  it("reads no picture and asks for no permission while they are off", async () => {
    const f = setup([asset(1), asset(2)], { permissions: READ });
    const { cursor, issues } = await cycle(f.open(false).source, null);
    expect(issues).toEqual([]);
    expect(cursor).not.toHaveProperty("copiesRefused");
    expect(f.server.calls.some(({ path }) => /thumbnail|api-keys/.test(path))).toBe(false);
    const pass = await f.open(false).source.syncPictures(null, new AbortController().signal);
    expect(pass).toMatchObject({ documents: [], hasMore: false, seen: 0 });
  });

  it("copies the preview Immich keeps, once per picture, after all the text is read", async () => {
    const f = setup([asset(1), asset(2), asset(3, { type: "VIDEO" })]);
    const { source } = f.open();
    const first = await source.sync(null);
    expect(first.hasMore).toBe(true);
    expect(f.offered()).toEqual([]);

    const { cursor } = await cycle(source, first.cursor);
    await f.sink.settled();
    expect(f.offered()).toEqual([uuid(3), uuid(2), uuid(1)]);
    expect(f.sink.offers[0]).toMatchObject({ outcome: "stored", rendered: { width: 4 } });
    expect(thumbnails(f.server)[0]!.path).toBe(
      `/assets/${uuid(3)}/thumbnail?size=preview&edited=true`,
    );
    expect(f.renderPicture.mock.calls[0]![1 as never]).toBe("image/jpeg");

    // The same photos are read again within the window's overlap, and by the daily rewalk.
    f.clock.ms += 25 * 60 * MINUTE;
    await cycle(source, cursor);
    await f.sink.settled();
    expect(f.offered()).toHaveLength(3);
    // Windows has no POSIX permission bits to check.
    if (process.platform !== "win32") expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
  });

  it("copies a picture again when Immich renders it anew, not when its text changes", async () => {
    const f = setup([asset(1)]);
    const { source } = f.open();
    let { cursor } = await cycle(source, null);
    await f.sink.settled();
    const edit = async (change: Partial<ImmichAsset>) => {
      f.clock.ms += MINUTE;
      Object.assign(f.server.assets.get(uuid(1))!, change, {
        updatedAt: new Date(f.clock.ms).toISOString(),
      });
      f.clock.ms += MINUTE;
      ({ cursor } = await cycle(source, cursor));
      await f.sink.settled();
    };
    await edit({ isFavorite: true });
    expect(f.offered()).toHaveLength(1);
    await edit({ thumbhash: "after-a-crop" });
    expect(f.offered()).toEqual([uuid(1), uuid(1)]);
    await edit({ isTrashed: true });
    await edit({ isTrashed: false });
    expect(f.offered()).toHaveLength(3);
  });

  it("works through a library a batch at a time, asking for a sync when one is done", async () => {
    const f = setup([asset(1), asset(2), asset(3), asset(4), asset(5)], { batch: 2 });
    const { source, copies } = f.open();
    const wake = vi.fn();
    const stop = copies!.onMoreWaiting(wake);
    const render = f.renderPicture.getMockImplementation()!;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    f.renderPicture.mockImplementation(async (data) => {
      await held;
      return render(data);
    });
    let { cursor } = await cycle(source, null);
    // A sync that comes while the batch is under way offers nothing more.
    ({ cursor } = await cycle(source, cursor));
    expect(f.offered()).toEqual([uuid(5), uuid(4)]);
    expect(wake).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
    ({ cursor } = await cycle(source, cursor));
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2));
    await cycle(source, cursor);
    await vi.waitFor(() => expect(f.sink.offers[4]?.outcome).toBe("stored"));
    expect(f.offered()).toEqual([5, 4, 3, 2, 1].map(uuid));
    expect(wake).toHaveBeenCalledTimes(2);
    stop();
  });

  it("asks for no further sync while nothing is being taken", async () => {
    const f = setup([asset(1), asset(2), asset(3)], { batch: 1 });
    f.sink.answerWith("deferred");
    const { source, copies } = f.open();
    const wake = vi.fn();
    copies!.onMoreWaiting(wake);
    await cycle(source, null);
    await f.sink.settled();
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.offered()).toEqual([uuid(3)]);
    expect(wake).not.toHaveBeenCalled();
  });

  it("goes on after a restart with the pictures it had not reached", async () => {
    const f = setup([asset(1), asset(2), asset(3)], { batch: 2 });
    const before = f.open();
    const { cursor } = await cycle(before.source, null);
    await f.sink.settled();
    before.copies!.close();
    const after = f.open();
    f.clock.ms += 10 * MINUTE;
    await cycle(after.source, cursor);
    await f.sink.settled();
    expect(f.offered()).toEqual([uuid(3), uuid(2), uuid(1)]);
  });

  it("offers a picture at the next sync when its page was not written", async () => {
    const f = setup([asset(1)]);
    const { source } = f.open();
    // The host drops the offer without asking for the picture.
    const offer = vi.spyOn(f.sink, "offer").mockResolvedValueOnce("deferred");
    const { cursor } = await cycle(source, null);
    await vi.waitFor(async () => expect(await offer.mock.results[0]!.value).toBe("deferred"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.offered()).toEqual([]);
    await cycle(source, cursor);
    await f.sink.settled();
    expect(f.sink.offers).toMatchObject([{ externalId: uuid(1), outcome: "stored" }]);
  });

  it("goes on at once with a picture that was being read when the source was replaced", async () => {
    const f = setup([asset(1)]);
    const before = f.open();
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    f.renderPicture.mockImplementationOnce(async () => {
      await held;
      throw new Error("the source was replaced");
    });
    const { cursor } = await cycle(before.source, null);
    await vi.waitFor(() => expect(f.renderPicture).toHaveBeenCalledTimes(1));
    const after = f.open();
    before.copies!.close();
    await cycle(after.source, cursor);
    finish();
    await f.sink.settled();
    expect(f.sink.offers).toMatchObject([
      { externalId: uuid(1), outcome: "deferred" },
      { externalId: uuid(1), outcome: "stored" },
    ]);
  });

  it("tries again later for a picture Immich has yet to make, and gives up on one that is gone", async () => {
    const f = setup([asset(1), asset(2)]);
    f.server.pictures.delete(uuid(1));
    const { source } = f.open();
    f.server.failNext(400, THUMBNAIL, "Not found or no asset.view access");
    let { cursor } = await cycle(source, null);
    await f.sink.settled();
    expect(f.sink.offers.map(({ outcome }) => outcome)).toEqual(["refused", "deferred"]);

    f.server.pictures.set(uuid(1), Buffer.from("made at last"));
    ({ cursor } = await cycle(source, cursor));
    expect(f.offered()).toHaveLength(2);
    f.clock.ms += 2 * MINUTE;
    await cycle(source, cursor);
    await f.sink.settled();
    expect(f.sink.offers[2]).toMatchObject({ externalId: uuid(1), outcome: "stored" });
    expect(f.offered()).toHaveLength(3);
  });

  it("says what to do when the key may not read pictures, keeps the text, and clears it once granted", async () => {
    const f = setup([asset(1), asset(2), asset(3)], { permissions: READ });
    const { source } = f.open();
    const first = await cycle(source, null);
    expect(first.documents).toBe(3);
    expect(first.issues).toMatchObject([
      {
        kind: "permission",
        subject: "Small image copies",
        remediation: { summary: "The Immich API key is missing the asset.view permission" },
      },
    ]);
    expect(isImmichCursor(first.cursor)).toBe(true);
    expect(thumbnails(f.server)).toEqual([]);
    // The report stands; it is not made again on every tick.
    const second = await cycle(source, first.cursor);
    expect(second.issues).toBeUndefined();
    // A pass over older pictures waits for the permission instead of failing.
    expect(await source.syncPictures(null, new AbortController().signal)).toMatchObject({
      hasMore: true,
      wait: true,
      seen: 0,
    });

    f.server.keys[0]!.permissions.push("asset.view");
    const third = await cycle(source, second.cursor);
    expect(third.issues).toEqual([]);
    await f.sink.settled();
    expect(f.offered()).toHaveLength(3);
  });

  it("notices a permission taken away while pictures are read", async () => {
    const f = setup([asset(1)]);
    const { source } = f.open();
    f.server.failNext(403, THUMBNAIL, "Missing required permission: asset.view");
    const { cursor } = await cycle(source, null);
    await f.sink.settled();
    expect(f.sink.offers[0]!.outcome).toBe("deferred");
    f.server.keys[0]!.permissions = READ;
    expect((await cycle(source, cursor)).issues).toMatchObject([{ kind: "permission" }]);
  });

  it("keeps what the last full read reported beside its own report", async () => {
    const f = setup([asset(1)], { permissions: ["asset.read", "user.read", "asset.view"] });
    const { source } = f.open();
    const first = await cycle(source, null);
    expect(first.issues).toMatchObject([{ subject: "Album names" }]);
    f.server.keys[0]!.permissions = ["asset.read", "user.read"];
    // A new instance has yet to learn what the key may do.
    const again = await cycle(f.open().source, first.cursor);
    expect(again.issues).toMatchObject([
      { subject: "Album names" },
      { subject: "Small image copies" },
    ]);
  });

  it("leaves photos from before they were turned on until the owner asks, then reads them newest first", async () => {
    const f = setup(Array.from({ length: 60 }, (_, i) => asset(i + 1)));
    f.server.assets.get(uuid(7))!.isTrashed = true;
    const { cursor } = await cycle(f.open(false).source, null);
    const { source } = f.open();
    f.clock.ms += 25 * 60 * MINUTE;
    await cycle(source, cursor);
    await f.sink.settled();
    expect(f.offered()).toEqual([]);

    const { signal } = new AbortController();
    const first = await source.syncPictures(null, signal);
    expect(first).toMatchObject({ hasMore: true, seen: 50 });
    expect(first.documents.map((doc) => doc.externalId)).toEqual(f.offered());
    expect(f.offered()[0]).toBe(uuid(60));
    // A photo added meanwhile does not shift the pages.
    f.server.upsertAsset(asset(61));
    const second = await source.syncPictures(first.cursor, signal);
    expect(second).toMatchObject({ hasMore: false, seen: 9 });
    await f.sink.settled();
    expect(new Set(f.offered()).size).toBe(59);
    expect(f.offered()).not.toContain(uuid(7));

    // Asked again, every copy is sent again: the owner may have deleted them.
    await source.syncPictures(null, signal);
    expect(f.offered()).toHaveLength(109);
  });

  it("starts over with the source", async () => {
    const f = setup([asset(1)]);
    const { source } = f.open();
    await cycle(source, null);
    await f.sink.settled();
    await cycle(source, null);
    await f.sink.settled();
    expect(f.offered()).toEqual([uuid(1), uuid(1)]);
  });

  it("does without copies when its record cannot be opened", async () => {
    writeFileSync(ledgerPath, "not a database, and long enough to be read as a header of one");
    const f = setup([asset(1)]);
    const { source, copies } = f.open();
    expect(copies).toBeUndefined();
    expect((await cycle(source, null)).documents).toBe(1);
  });
});

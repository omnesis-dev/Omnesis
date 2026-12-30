// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A resync limited to one kind of content, over HTTP: what the listing
 * offers, what a request starts on each kind of source and host, how the
 * collector finds the pass and moves it, and what stops it.
 */

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  AccountId,
  SCOPE_ADMIN,
  SCOPE_READ,
  SCOPE_WRITE_ALL,
  SourceId,
  SourceType,
  type DeviceCapability,
  type DeviceId,
  type MultiDeviceMode,
  type PendingContentPass,
} from "@omnesis/types";
import { ConfigStore } from "../../../config-store.js";
import { setLabFlag } from "../../../lab/store.js";
import { createServer } from "../../../server.js";
import { createDevice } from "../../../data/repositories/DeviceRepository.js";
import {
  addSourceMember,
  createSource,
  updateSource,
} from "../../../data/repositories/SourceRepository.js";
import {
  cancelContentPass,
  commitContentPass,
  listContentPasses,
  offerContentPass,
  requestContentPass,
} from "../../../data/repositories/SourceContentPassRepository.js";
import { createToken } from "../../../data/repositories/TokenRepository.js";
import { createFreshTestDatabase } from "../../../testing/fresh-database.js";
import { DocumentPreviewStore } from "../../../previews/store.js";
import type { ImageSearchService } from "../../../image-search/service.js";
import type { DeviceWsServer } from "../../../ws.js";
import type { StatusCache } from "../../services/StatusCache.js";
import type { CollectorDescriptorCache } from "../../services/CollectorDescriptorCache.js";

/** Waits until the clock reads a later millisecond than now, so the next timestamp is a later one. */
async function laterMillisecond(): Promise<void> {
  const now = Date.now();
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(now), { interval: 1 });
}

const MAIL = SourceType("mail-synth");
const NOTES = SourceType("notes-synth");
const VISITS = SourceType("visits-synth");
const MODES: Record<string, MultiDeviceMode> = { [NOTES]: "replicated", [VISITS]: "partitioned" };
const PICTURES = { content: "pictures", narrow: true, note: "may-miss-expired" };

let db: ReturnType<typeof createFreshTestDatabase>;
let dbPath: string;
let previews: DocumentPreviewStore;

beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  setLabFlag(db, "imageUnderstanding", true);
  previews = DocumentPreviewStore.open(`${dbPath}-previews`, null);
});

afterEach(() => {
  vi.unstubAllEnvs();
  previews.close();
  db.close();
  for (const path of [dbPath, `${dbPath}-previews`])
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

type Json = Record<string, unknown>;

/**
 * Two collectors. `announces: false` is one that predates content passes: it
 * says nothing at connect, and only its descriptor tells it keeps pictures.
 */
function fixture(
  options: {
    alpha?: boolean;
    /** The hosts announce that they keep copies only once the owner asks. */
    optIn?: boolean;
    beta?: boolean;
    configStore?: ConfigStore;
  } = {},
) {
  const host = (name: string, announces: boolean) => {
    const capabilities: DeviceCapability = {
      hostableSourceTypes: [MAIL, NOTES, VISITS],
      multiDeviceModes: MODES,
      memberScopedParams: { [MAIL]: [], [NOTES]: [], [VISITS]: [] },
      syncLease: true,
      ...(announces
        ? {
            resyncContents: Object.fromEntries(
              [MAIL, NOTES, VISITS].map((type) => [
                type,
                [
                  options.optIn ? { ...PICTURES, optIn: true } : PICTURES,
                  { content: "holograms", narrow: true },
                ],
              ]),
            ),
          }
        : {}),
    };
    return createDevice(db, { name: `${name}-${randomUUID()}`, kind: "collector", capabilities });
  };
  const alpha = host("alpha", options.alpha ?? true);
  const beta = host("beta", options.beta ?? true);
  const online = new Set<string>([alpha.id, beta.id]);
  const sendCommand = vi.fn(async () => ({ ok: true, triggered: 1 }));
  const old = [MAIL, NOTES, VISITS].map((id) => ({
    id,
    documentPreviews: true,
    readsAttachments: true,
  }));
  let statusCache: StatusCache | undefined;
  const server = createServer(db, undefined, {
    configStore: options.configStore,
    previewStore: previews,
    onStatusCache: (cache) => (statusCache = cache),
    wsServer: {
      isConnected: (id: string) => online.has(id),
      sendCommand,
    } as unknown as DeviceWsServer,
    collectorDescriptors: {
      lastReported: () => old,
      allLastReported: () =>
        new Map(
          options.optIn
            ? [[alpha.id, [MAIL, NOTES].map((id) => ({ id, pictureCopies: "opt-in" }))]]
            : [],
        ),
      descriptorsFor: async () => old,
    } as unknown as CollectorDescriptorCache,
    imageSearch: {
      status: () => ({ state: "off" }),
      usageBySource: () => [],
    } as unknown as ImageSearchService,
  });
  const as =
    (token: string) =>
    async (path: string, body?: Json): Promise<{ status: number; body: Json }> => {
      const res = await server.request(path, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as Json };
    };
  const tokenOf = (id: DeviceId) => createToken(db, id, [SCOPE_WRITE_ALL, SCOPE_READ]).token;
  const operator = createDevice(db, { name: "operator", kind: "cli" });
  const adminToken = createToken(db, operator.id, [SCOPE_ADMIN]).token;
  const admin = as(adminToken);
  const remove = (path: string, token = adminToken) =>
    server.request(path, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
  const asAlpha = as(tokenOf(alpha.id));
  const asBeta = as(tokenOf(beta.id));

  const seed = (type: SourceType, config?: Json) => {
    const source = createSource(db, {
      type,
      accountId: AccountId("local"),
      deviceId: alpha.id,
      multiDeviceMode: MODES[type] ?? "exclusive",
      ...(config ? { config } : {}),
    });
    if (MODES[type]) addSourceMember(db, source.id, beta.id);
    statusCache!.bump();
    return String(source.id);
  };
  const document = (sourceId: string, externalId: string, extra: Json = {}): Json => ({
    providerId: "synth",
    sourceId,
    externalId,
    title: externalId,
    content: `The text of ${externalId}.`,
    contentHash: externalId,
    metadata: { documentType: "email" },
    sourceCreatedAt: "2026-03-02T08:00:00.000Z",
    sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
    ...extra,
  });
  const state = (id: string) => `/sync-state/${encodeURIComponent(id)}`;
  const passesOf = async (push: typeof admin, id: string) =>
    ((await push(state(id))).body.contentPasses ?? []) as PendingContentPass[];
  /** One finished sync of the source: a document, and the cursor after it. */
  const sync = async (push: typeof admin, id: string, hasMore = false) => {
    const epoch = (await push(`${state(id)}/begin`, {})).body.wipeEpoch as number;
    const page = await push("/documents/with-cursor", {
      providerId: "synth",
      sourceId: id,
      documents: [document(id, "message-1")],
      cursor: { page: 1 },
      hasMore,
      wipeEpoch: epoch,
    });
    expect(page.status).toBe(200);
    expect(page.body.rejected).toBeUndefined();
    return epoch;
  };
  const picture = (id: string, parent = "message-1") =>
    document(id, `${parent}#photo.jpg`, {
      content: "A photo.",
      metadata: { documentType: "attachment", extra: { parentExternalId: parent } },
    });
  const passPage = (
    push: typeof admin,
    id: string,
    pass: PendingContentPass,
    documents: Json[],
    wipeEpoch: number,
  ) =>
    push("/documents/with-cursor", {
      providerId: "synth",
      sourceId: id,
      documents,
      hasMore: true,
      wipeEpoch,
      contentPass: { content: pass.content, requestedAt: pass.requestedAt },
    });
  const commit = async (push: typeof admin, id: string, pass: PendingContentPass, page: Json) =>
    (
      await push(`${state(id)}/content-passes/${pass.content}`, {
        requestedAt: pass.requestedAt,
        outcome: "running",
        seen: 1,
        added: 1,
        failed: 0,
        ...page,
      })
    ).body.live;
  /** A small copy of every document of the source, and the owner deleting them. */
  const keepCopies = (id: string) => {
    for (const documentId of db
      .prepare<[string], string>("SELECT id FROM documents WHERE source_id = ?")
      .pluck()
      .all(id))
      previews.put({
        documentId,
        sourceId: id,
        contentType: "image/jpeg",
        width: 8,
        height: 8,
        capturedAt: "2026-03-02T08:00:00.000Z",
        bytes: Buffer.from("copy"),
      });
  };
  const deleteCopies = async (id: string) =>
    (await remove(`/documents/previews?sourceId=${encodeURIComponent(id)}`)).json();
  const resync = (id: string, body: Json) =>
    admin(`/admin/sources/${encodeURIComponent(id)}/resync`, body);
  const listed = async (id: string) =>
    ((await admin("/admin/sources")).body.items as Json[]).find((source) => source.id === id)!;
  const stored = (id: string) =>
    db
      .prepare<[string], { external_id: string }>(
        "SELECT external_id FROM documents WHERE source_id = ? ORDER BY external_id",
      )
      .all(id)
      .map((row) => row.external_id);
  return {
    alpha,
    beta,
    online,
    sendCommand,
    admin,
    remove,
    asAlpha,
    asBeta,
    seed,
    sync,
    document,
    picture,
    passPage,
    commit,
    keepCopies,
    deleteCopies,
    passesOf,
    state,
    resync,
    listed,
    stored,
  };
}

describe("a source its host reads by content", () => {
  test("with Image Understanding off nothing offers or carries a pass, and one goes on once it is on again", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    await f.commit(f.asAlpha, id, pass!, { cursor: { at: 7 }, wipeEpoch: epoch });

    setLabFlag(db, "imageUnderstanding", false);
    expect(await f.passesOf(f.asAlpha, id)).toEqual([]);
    expect(await f.listed(id)).not.toHaveProperty("contentPasses");
    expect(await f.listed(id)).not.toHaveProperty("resyncContents");
    expect((await f.resync(id, { mode: "in-place", content: "pictures" })).status).toBe(400);
    expect(await f.commit(f.asAlpha, id, pass!, { cursor: { at: 8 }, wipeEpoch: epoch })).toBe(
      false,
    );

    setLabFlag(db, "imageUnderstanding", true);
    expect(await f.passesOf(f.asAlpha, id)).toMatchObject([
      { content: "pictures", cursor: { at: 7 } },
    ]);
  });

  test("a pictures pass resets no cursor, travels with the sync state, and advances to done", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    expect((await f.listed(id)).resyncContents).toEqual([PICTURES]);

    const answer = await f.resync(id, { mode: "in-place", content: "pictures" });
    expect(answer).toEqual({
      status: 200,
      body: {
        ok: true,
        mode: "in-place",
        scope: "source",
        content: "pictures",
        narrow: true,
        deviceIds: [f.alpha.id],
        restarting: [],
        skipped: [],
        disabled: [],
      },
    });
    // Without `restart`: the source's own position and store stay as they are.
    expect(f.sendCommand).toHaveBeenCalledWith(f.alpha.id, "source.sync", { sourceId: id });
    const state = (await f.asAlpha(f.state(id))).body;
    expect(state.cursor).toEqual({ page: 1 });
    expect(state.wipeEpoch).toBe(epoch);

    const [pass] = await f.passesOf(f.asAlpha, id);
    expect(pass).toMatchObject({ content: "pictures", cursor: null });
    const page = await f.passPage(
      f.asAlpha,
      id,
      pass!,
      [
        f.picture(id),
        f.picture(id, "message-gone"),
        f.document(id, "message-1", { content: "Other words.", contentHash: "other" }),
      ],
      epoch,
    );
    // Only the picture of a stored message is new; the message keeps its text.
    expect(page.body.written).toEqual(["message-1#photo.jpg"]);
    expect(f.stored(id)).toEqual(["message-1", "message-1#photo.jpg"]);
    expect(
      db.prepare("SELECT content FROM documents WHERE external_id = 'message-1'").get(),
    ).toEqual({ content: "The text of message-1." });

    expect(await f.commit(f.asAlpha, id, pass!, { cursor: { at: 7 }, wipeEpoch: epoch })).toBe(
      true,
    );
    expect((await f.passesOf(f.asAlpha, id))[0]!.cursor).toEqual({ at: 7 });
    expect((await f.listed(id)).contentPasses).toMatchObject([
      { content: "pictures", state: "running", seen: 1, added: 1, failed: 0 },
    ]);
    await f.commit(f.asAlpha, id, pass!, {
      cursor: { at: 9 },
      wipeEpoch: epoch,
      outcome: "done",
      seen: 2,
      added: 0,
      failed: 1,
    });
    expect(await f.passesOf(f.asAlpha, id)).toEqual([]);
    expect((await f.admin("/admin/image-search")).body.olderPictures).toEqual([
      {
        sourceId: id,
        narrow: true,
        state: "done",
        seen: 3,
        added: 1,
        failed: 1,
        note: "may-miss-expired",
      },
    ]);
  });

  test("a pass asked for while the source has never finished a sync waits beside its empty state", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    f.online.clear();
    const answer = await f.resync(id, { mode: "in-place", content: "pictures" });
    expect(answer.body).toMatchObject({ narrow: true, deviceIds: [] });
    const state = (await f.asAlpha(f.state(id))).body;
    expect(state.cursor).toBeNull();
    expect(state.contentPasses).toMatchObject([{ content: "pictures", cursor: null }]);
  });

  test("a picture the owner deleted stays deleted", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    await f.passPage(f.asAlpha, id, pass!, [f.picture(id)], epoch);
    const picture = db
      .prepare<[], { id: string }>("SELECT id FROM documents WHERE external_id LIKE '%photo.jpg'")
      .get()!;
    expect((await f.remove(`/documents/${picture.id}`)).status).toBe(200);
    const again = await f.passPage(f.asAlpha, id, pass!, [f.picture(id)], epoch);
    expect(again.body.written).toEqual([]);
    expect(f.stored(id)).toEqual(["message-1"]);
  });

  test("a stopped pass keeps what it brought and takes no more pages", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    await f.passPage(f.asAlpha, id, pass!, [f.picture(id)], epoch);
    const cancel = `/admin/sources/${encodeURIComponent(id)}/content-passes/pictures/cancel`;
    expect((await f.admin(cancel, {})).body).toEqual({
      ok: true,
      content: "pictures",
      cancelled: true,
    });
    const late = await f.passPage(
      f.asAlpha,
      id,
      pass!,
      [f.document(id, "message-1#late.jpg")],
      epoch,
    );
    expect(late.body).toMatchObject({ rejected: true, reason: "content-pass" });
    expect(await f.commit(f.asAlpha, id, pass!, { cursor: { at: 1 }, wipeEpoch: epoch })).toBe(
      false,
    );
    expect(f.stored(id)).toEqual(["message-1", "message-1#photo.jpg"]);
    // What it did not reach can be asked for again, also after a second stop.
    const offered = [{ content: "pictures", state: "offered", seen: 0, added: 0, failed: 0 }];
    expect((await f.listed(id)).contentPasses).toEqual(offered);
    expect((await f.admin(cancel, {})).body.cancelled).toBe(false);
    expect((await f.listed(id)).contentPasses).toEqual(offered);
    expect(await f.passesOf(f.asAlpha, id)).toEqual([]);
    expect((await f.admin(cancel.replace("pictures", "holograms"), {})).status).toBe(404);
  });

  test("a page of a pass can carry nothing but documents", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    for (const [extra, says] of [
      [{ deletedExternalIds: ["message-1"] }, "deletedExternalIds belongs with"],
      [{ presentExternalIds: [] }, "presentExternalIds belongs with"],
      [{ cursor: { page: 9 } }, "keeps its own position"],
    ] as const) {
      const page = await f.asAlpha("/documents/with-cursor", {
        providerId: "synth",
        sourceId: id,
        documents: [f.picture(id)],
        hasMore: true,
        wipeEpoch: epoch,
        contentPass: { content: pass!.content, requestedAt: pass!.requestedAt },
        ...extra,
      });
      expect(page.status).toBe(400);
      expect(JSON.stringify(page.body)).toContain(says);
    }
    expect(f.stored(id)).toEqual(["message-1"]);
    expect((await f.asAlpha(f.state(id))).body.cursor).toEqual({ page: 1 });
  });

  test("asking again keeps a running pass's place, and a finished one starts over apart from its old pages", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    const ask = () => f.resync(id, { mode: "in-place", content: "pictures" });
    await ask();
    const [first] = await f.passesOf(f.asAlpha, id);
    await f.commit(f.asAlpha, id, first!, { cursor: { at: 7 }, wipeEpoch: epoch });
    await ask();
    expect(await f.passesOf(f.asAlpha, id)).toEqual([{ ...first, cursor: { at: 7 } }]);

    const end = { cursor: { at: 9 }, wipeEpoch: epoch, outcome: "done" };
    expect(await f.commit(f.asAlpha, id, first!, end)).toBe(true);
    expect(await f.commit(f.asAlpha, id, first!, end)).toBe(false);
    await laterMillisecond();
    await ask();
    const [second] = await f.passesOf(f.asAlpha, id);
    expect(second!.cursor).toBeNull();
    expect(await f.commit(f.asAlpha, id, first!, { cursor: { at: 8 }, wipeEpoch: epoch })).toBe(
      false,
    );
    const late = await f.passPage(f.asAlpha, id, first!, [f.picture(id)], epoch);
    expect(late.body).toMatchObject({ rejected: true, reason: "content-pass" });
    expect((await f.passesOf(f.asAlpha, id))[0]).toEqual(second);
  });

  test("a stopped PDFs pass is forgotten, since PDFs are never offered", () => {
    const f = fixture();
    const id = f.seed(MAIL);
    requestContentPass(db, id, [f.alpha.id], "pdfs");
    expect(cancelContentPass(db, id, "pdfs")).toBe("cancelled");
    expect(listContentPasses(db, id)).toEqual([]);
  });

  test("a paused source says its pass waits for it", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    updateSource(db, SourceId(id), { enabled: false });
    await f.resync(id, { mode: "in-place", content: "pictures" });
    expect((await f.admin("/admin/image-search")).body.olderPictures).toMatchObject([
      { state: "waiting", paused: true },
    ]);
  });

  test("a pass carried by a re-read of the whole source says so, and is refused a stop until it ends", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    await f.sync(f.asAlpha, id);
    const cancel = `/admin/sources/${encodeURIComponent(id)}/content-passes/pictures/cancel`;
    const older = async () => (await f.admin("/admin/image-search")).body.olderPictures;
    // A full resync takes over a pass its source could have made alone.
    await f.resync(id, { mode: "in-place", content: "pictures" });
    expect((await f.listed(id)).contentPasses).not.toMatchObject([{ whole: true }]);
    await f.resync(id, { mode: "in-place" });
    expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "waiting", whole: true }]);
    expect(await f.admin(cancel, {})).toMatchObject({
      status: 409,
      body: { code: "CONTENT_PASS_NOT_STOPPABLE" },
    });
    await f.sync(f.asAlpha, id, true);
    expect(await older()).toMatchObject([{ state: "running", narrow: false }]);
    expect((await f.admin(cancel, {})).status).toBe(409);
    expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "running", whole: true }]);
    await f.sync(f.asAlpha, id);
    expect(await older()).toMatchObject([{ state: "done", narrow: true }]);
    expect((await f.admin(cancel, {})).body).toMatchObject({ cancelled: false });
  });

  test("a pass that stopped early says why until it is asked for again", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    const ask = () => f.resync(id, { mode: "in-place", content: "pictures" });
    const older = async () => (await f.admin("/admin/image-search")).body.olderPictures as Json[];
    await ask();
    const [pass] = await f.passesOf(f.asAlpha, id);
    await f.commit(f.asAlpha, id, pass!, { cursor: { at: 7 }, wipeEpoch: epoch });
    expect((await older())[0]).not.toHaveProperty("reason");
    await f.commit(f.asAlpha, id, pass!, {
      wipeEpoch: epoch,
      outcome: "failed",
      seen: 0,
      added: 0,
      reason: ` The mail folder cannot be read. ${"x".repeat(400)}`,
    });
    const reason = (await older())[0]!.reason as string;
    expect(reason).toMatch(/^The mail folder cannot be read\./);
    expect(reason).toHaveLength(300);
    expect((await f.listed(id)).contentPasses).toEqual([
      expect.objectContaining({ state: "failed", seen: 1, added: 1, reason }),
    ]);
    await laterMillisecond();
    await ask();
    expect((await older())[0]).toMatchObject({ state: "waiting", seen: 0 });
    expect((await older())[0]).not.toHaveProperty("reason");
    // An older collector ends the pass without a word.
    const [again] = await f.passesOf(f.asAlpha, id);
    await f.commit(f.asAlpha, id, again!, { wipeEpoch: epoch, outcome: "failed" });
    expect((await older())[0]).toMatchObject({ state: "failed" });
    expect((await older())[0]).not.toHaveProperty("reason");
  });

  test("deleting the small copies offers the pictures again, and changes nothing else", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    await f.passPage(f.asAlpha, id, pass!, [f.picture(id)], epoch);
    await f.commit(f.asAlpha, id, pass!, { wipeEpoch: epoch, outcome: "done", cursor: { at: 9 } });
    expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "done" }]);
    f.keepCopies(id);
    f.sendCommand.mockClear();
    const documents = db.prepare("SELECT * FROM documents ORDER BY id").all();
    const syncState = (await f.asAlpha(f.state(id))).body;

    expect(await f.deleteCopies(id)).toEqual({ deleted: 2 });
    expect((await f.listed(id)).contentPasses).toEqual([
      { content: "pictures", state: "offered", seen: 0, added: 0, failed: 0 },
    ]);
    // It waits for the owner: no collector hears of it, and none finds a pass to run.
    expect(f.sendCommand).not.toHaveBeenCalled();
    expect(await f.passesOf(f.asAlpha, id)).toEqual([]);
    expect(db.prepare("SELECT * FROM documents ORDER BY id").all()).toEqual(documents);
    expect((await f.asAlpha(f.state(id))).body).toEqual(syncState);
  });

  test("copies deleted while a pass runs end it as an offer, since it passed over some of them", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    await f.commit(f.asAlpha, id, pass!, { cursor: { at: 7 }, wipeEpoch: epoch });
    // Nothing kept yet, nothing deleted: the pass goes on.
    expect(await f.deleteCopies(id)).toEqual({ deleted: 0 });
    expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "running" }]);
    f.keepCopies(id);
    await f.deleteCopies(id);
    expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "offered", seen: 0 }]);
    expect(await f.commit(f.asAlpha, id, pass!, { cursor: { at: 8 }, wipeEpoch: epoch })).toBe(
      false,
    );
    // A re-read of the whole source cannot be stopped, so it goes on.
    await f.resync(id, { mode: "in-place" });
    f.keepCopies(id);
    await f.deleteCopies(id);
    expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "waiting", whole: true }]);
  });

  test("a run that a newer sync replaced cannot move the pass", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    await f.sync(f.asAlpha, id);
    expect(await f.commit(f.asAlpha, id, pass!, { cursor: { at: 1 }, wipeEpoch: epoch })).toBe(
      false,
    );
  });

  test("a page whose answer was lost is counted once when it is committed again", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const epoch = await f.sync(f.asAlpha, id);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    const page = { cursor: { at: 7 }, wipeEpoch: epoch, seen: 5, added: 2, failed: 1 };
    expect(await f.commit(f.asAlpha, id, pass!, page)).toBe(true);
    expect(await f.commit(f.asAlpha, id, pass!, page)).toBe(true);
    expect((await f.listed(id)).contentPasses).toMatchObject([
      { state: "running", seen: 5, added: 2, failed: 1 },
    ]);
    // A collector that knows which are gone says so; none was named until now.
    expect((await f.listed(id)).contentPasses).not.toMatchObject([{ gone: expect.anything() }]);
    // The last page counts even where the source has no further position to name.
    await f.commit(f.asAlpha, id, pass!, { ...page, outcome: "done", gone: 1 });
    const counts = { state: "done", seen: 10, added: 4, failed: 2, gone: 1 };
    expect((await f.listed(id)).contentPasses).toMatchObject([counts]);
    expect((await f.admin("/admin/image-search")).body.olderPictures).toMatchObject([counts]);
    // Asked for again, it starts to count anew.
    await f.resync(id, { mode: "in-place", content: "pictures" });
    expect((await f.listed(id)).contentPasses).not.toMatchObject([{ gone: expect.anything() }]);
  });

  test("a full in-place resync completes a pass, and a wipe forgets it", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    await f.sync(f.asAlpha, id);
    offerContentPass(db, [{ sourceId: id, streamId: "" }], "pictures");
    await f.resync(id, { mode: "in-place" });
    expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "waiting" }]);
    // The whole read brings the pictures, so the collector is asked for no pass.
    expect(await f.passesOf(f.asAlpha, id)).toEqual([]);
    await f.sync(f.asAlpha, id, true);
    expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "running" }]);
    await f.sync(f.asAlpha, id);
    expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "done" }]);
    await f.resync(id, { mode: "from-scratch" });
    expect((await f.listed(id)).contentPasses).toBeUndefined();
  });

  test("it is refused without the in-place mode, for a content the source does not offer, and with copies off", async () => {
    const f = fixture();
    const id = f.seed(MAIL);
    const off = f.seed(NOTES, { documentPreviews: false });
    offerContentPass(db, [{ sourceId: off, streamId: "" }], "pictures");
    expect((await f.resync(id, { content: "pictures" })).status).toBe(400);
    expect((await f.resync(id, { mode: "from-scratch", content: "pictures" })).status).toBe(400);
    expect((await f.resync(id, { mode: "in-place", content: "holograms" })).status).toBe(400);
    expect(await f.resync(id, { mode: "in-place", content: "pdfs" })).toMatchObject({
      status: 400,
      body: { code: "RESYNC_CONTENT_NOT_OFFERED" },
    });
    expect((await f.resync(off, { mode: "in-place", content: "pictures" })).status).toBe(400);
    expect((await f.listed(off)).resyncContents).toBeUndefined();
    expect((await f.admin("/admin/image-search")).body.olderPictures).toEqual([]);
    expect(f.sendCommand).not.toHaveBeenCalled();
  });
});

describe("sources with several hosts", () => {
  test("replicated: the lease holder alone advances the pass, and a new holder starts it over", async () => {
    const f = fixture();
    const id = f.seed(NOTES);
    const epoch = await f.sync(f.asAlpha, id);
    const lease = `/sync-state/${encodeURIComponent(id)}/lease`;
    expect((await f.asAlpha(lease, {})).status).toBe(200);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    expect(await f.commit(f.asAlpha, id, pass!, { cursor: { at: 7 }, wipeEpoch: epoch })).toBe(
      true,
    );
    expect((await f.passesOf(f.asAlpha, id))[0]!.cursor).toEqual({ at: 7 });
    // The position is one in alpha's replica.
    expect((await f.passesOf(f.asBeta, id))[0]!.cursor).toBeNull();
    const betaEpoch = (await f.asBeta(`${f.state(id)}/begin`, {})).body.wipeEpoch as number;
    expect(await f.commit(f.asBeta, id, pass!, { cursor: { at: 2 }, wipeEpoch: betaEpoch })).toBe(
      false,
    );
    const page = await f.passPage(f.asBeta, id, pass!, [f.picture(id)], betaEpoch);
    expect(page.body).toMatchObject({ rejected: true, reason: "content-pass" });
    expect(f.stored(id)).toEqual(["message-1"]);
    expect(
      await f.resync(id, { mode: "in-place", content: "pictures", deviceId: f.alpha.id }),
    ).toMatchObject({ status: 400, body: { code: "RESYNC_NOT_PER_DEVICE" } });
  });

  test.each([
    ["pictures", { seen: 3, added: 2, failed: 0 }],
    // Those the first one wrote are found stored by the second, which adds no more of them.
    ["pdfs", { seen: 3, added: 6, failed: 0 }],
  ] as const)(
    "replicated: a member that takes over a %s pass counts what it reads itself",
    (content, counts) => {
      const f = fixture();
      const id = f.seed(NOTES);
      requestContentPass(db, id, [""], content);
      const { requested_at: requestedAt } = db
        .prepare("SELECT requested_at FROM source_content_passes")
        .get() as { requested_at: string };
      const commit = (deviceId: string, at: number, page: Json) =>
        commitContentPass(db, {
          sourceId: id,
          streamId: "",
          content,
          requestedAt,
          deviceId,
          cursorRow: deviceId,
          outcome: "running",
          cursor: { at },
          seen: 0,
          added: 0,
          failed: 0,
          ...page,
        });
      expect(commit(f.alpha.id, 5, { seen: 5, added: 4, failed: 1, gone: 1 })).toBe(true);
      expect(commit(f.beta.id, 1, { seen: 1, added: 1 })).toBe(true);
      expect(commit(f.beta.id, 3, { seen: 2, added: 1 })).toBe(true);
      expect(listContentPasses(db, id)).toMatchObject([{ state: "running", ...counts }]);
      expect(listContentPasses(db, id)[0]).not.toHaveProperty("gone");
    },
  );

  test("partitioned: each member has its own pass, one member's can be asked for alone", async () => {
    const f = fixture();
    const id = f.seed(VISITS);
    await f.sync(f.asAlpha, id);
    await f.sync(f.asBeta, id);
    expect(
      (await f.resync(id, { mode: "in-place", content: "pictures", deviceId: f.beta.id })).body,
    ).toMatchObject({ scope: "stream", narrow: true, deviceIds: [f.beta.id] });
    expect(await f.passesOf(f.asAlpha, id)).toEqual([]);
    expect(await f.passesOf(f.asBeta, id)).toHaveLength(1);
    await f.resync(id, { mode: "in-place", content: "pictures" });
    expect(await f.passesOf(f.asAlpha, id)).toHaveLength(1);
  });

  test("partitioned: deleting every member's copies offers each member's pictures", async () => {
    const f = fixture();
    const id = f.seed(VISITS);
    await f.sync(f.asAlpha, id);
    await f.sync(f.asBeta, id);
    f.keepCopies(id);
    expect(await f.deleteCopies(id)).toEqual({ deleted: 2 });
    expect(listContentPasses(db, id).map(({ streamId, state }) => [streamId, state])).toEqual(
      [f.alpha.id, f.beta.id].sort().map((member) => [member, "offered"]),
    );
  });

  test("the owner's phone deletes the copies of a source it does not host", async () => {
    const f = fixture();
    const id = f.seed(VISITS);
    await f.sync(f.asAlpha, id);
    await f.sync(f.asBeta, id);
    f.keepCopies(id);
    const phone = createDevice(db, { name: `phone-${randomUUID()}`, kind: "ios" });
    const own = createToken(db, phone.id, [SCOPE_ADMIN, SCOPE_WRITE_ALL]).token;
    const query = `?sourceId=${encodeURIComponent(id)}`;
    expect((await f.remove(`/documents/previews${query}`, own)).status).toBe(403);
    const push = createToken(db, phone.id, [SCOPE_WRITE_ALL]).token;
    expect((await f.remove(`/admin/image-search/copies${query}`, push)).status).toBe(403);
    expect((await f.admin("/admin/image-search")).body.deletesCopies).toBe(true);

    const deleted = await f.remove(`/admin/image-search/copies${query}`, own);
    expect(deleted.status, await deleted.clone().text()).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: 2 });
    expect(previews.count()).toBe(0);
    expect(f.stored(id)).toHaveLength(2);
    expect(listContentPasses(db, id).map(({ state }) => state)).toEqual(["offered", "offered"]);

    expect((await f.remove("/admin/image-search/copies", own)).status).toBe(400);
    setLabFlag(db, "imageUnderstanding", false);
    expect((await f.remove(`/admin/image-search/copies${query}`, own)).status).toBe(404);
  });

  test("one host that cannot read it alone makes the whole request a whole read", async () => {
    const f = fixture({ beta: false });
    const id = f.seed(NOTES);
    await f.sync(f.asAlpha, id);
    expect((await f.listed(id)).resyncContents).toEqual([
      { content: "pictures", narrow: false, note: "whole-source" },
      { content: "pdfs", narrow: false, note: "whole-source" },
    ]);
  });
});

test("a host that predates content passes re-reads the source in place, and the answer says so", async () => {
  const f = fixture({ alpha: false });
  const id = f.seed(MAIL);
  await f.sync(f.asAlpha, id);
  const answer = await f.resync(id, { mode: "in-place", content: "pictures" });
  expect(answer.body).toMatchObject({ mode: "in-place", content: "pictures", narrow: false });
  expect(f.sendCommand).toHaveBeenCalledWith(f.alpha.id, "source.sync", {
    sourceId: id,
    restart: true,
  });
  expect((await f.asAlpha(f.state(id))).body.cursor).toBeNull();
  expect(f.stored(id)).toEqual(["message-1"]);
  expect((await f.admin("/admin/image-search")).body.olderPictures).toMatchObject([
    { narrow: false, state: "waiting", note: "whole-source" },
  ]);
  await f.sync(f.asAlpha, id);
  expect((await f.listed(id)).contentPasses).toMatchObject([{ state: "done" }]);
});

test("a source that keeps small copies again is offered its pictures again", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "omnesis-content-pass-config-"));
  const store = new ConfigStore({ filePath: join(configDir, "omnesis.json") });
  try {
    const f = fixture({ configStore: store });
    const id = f.seed(MAIL);
    const other = f.seed(NOTES);
    for (const source of [id, other]) await f.sync(f.asAlpha, source);
    await store.patch({ sources: { [id]: { documentPreviews: false } } });
    expect((await f.listed(id)).contentPasses).toBeUndefined();
    await store.patch({ sources: { [id]: { documentPreviews: null } } });
    await store.settled();
    expect((await f.listed(id)).contentPasses).toMatchObject([
      { content: "pictures", state: "offered" },
    ]);
    expect((await f.listed(other)).contentPasses).toBeUndefined();

    // What a pass read while no copies were kept brought none, so it is offered again.
    await f.resync(id, { mode: "in-place", content: "pictures" });
    const [pass] = await f.passesOf(f.asAlpha, id);
    await store.patch({ sources: { [id]: { documentPreviews: false } } });
    expect(await f.commit(f.asAlpha, id, pass!, { cursor: { at: 7 }, wipeEpoch: 1 })).toBe(true);
    await store.patch({ sources: { [id]: { documentPreviews: null } } });
    await store.settled();
    expect((await f.listed(id)).contentPasses).toMatchObject([
      { content: "pictures", state: "offered", seen: 0 },
    ]);
  } finally {
    store.stop();
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("a source that leaves its copies to the owner offers its pictures only once they are on", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "omnesis-content-pass-config-"));
  const store = new ConfigStore({ filePath: join(configDir, "omnesis.json") });
  try {
    const f = fixture({ configStore: store, optIn: true });
    const unset = f.seed(MAIL);
    offerContentPass(db, [{ sourceId: unset, streamId: "" }], "pictures");
    expect((await f.listed(unset)).resyncContents).toBeUndefined();
    expect((await f.resync(unset, { mode: "in-place", content: "pictures" })).status).toBe(400);

    const asked = f.seed(NOTES, { documentPreviews: true });
    expect((await f.listed(asked)).resyncContents).toEqual([PICTURES]);
    await f.sync(f.asAlpha, asked);
    expect((await f.listed(asked)).contentPasses).toBeUndefined();
    await store.patch({ sources: { [asked]: { documentPreviews: true } } });
    await store.settled();
    expect((await f.listed(asked)).contentPasses).toMatchObject([
      { content: "pictures", state: "offered" },
    ]);
  } finally {
    store.stop();
    rmSync(configDir, { recursive: true, force: true });
  }
});

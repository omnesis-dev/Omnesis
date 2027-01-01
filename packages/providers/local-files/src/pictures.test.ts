// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakePictures, fakePreviewSink, fakeSourceHost } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId } from "@omnesis/types";
import definition from "./index.js";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { SyncCursor, SyncResult } from "@omnesis/source-sdk";
import type { LocalFilesSyncCursor } from "./types.js";

vi.mock("./policy.js", async (original) => ({
  ...(await original<typeof import("./policy.js")>()),
  MAX_INDEXED_PICTURES: 3,
  MAX_INDEXED_FILES: 4,
}));

/** Bytes of a made-up picture, above the size of an icon, holding `text` when it has any. */
function picture(name: string, text = ""): Buffer {
  return Buffer.concat([Buffer.from(`PICTURE ${name}|${text}|`), Buffer.alloc(6_000, 1)]);
}

describe("local-files pictures", () => {
  let tmpDir: string;
  let root: string;
  let clock: number;
  let pictures: ReturnType<typeof fakePictures>;
  let extract: ReturnType<typeof vi.fn<AttachmentExtractFn>>;

  beforeEach(() => {
    const base = process.platform === "win32" ? homedir() : tmpdir();
    tmpDir = realpathSync(mkdtempSync(join(base, "local-files-pictures-")));
    root = join(tmpDir, "Docs");
    mkdirSync(root);
    clock = 1_700_000_000;
    pictures = fakePictures((candidate) => !Buffer.from(candidate.data).includes("divider"));
    extract = vi.fn<AttachmentExtractFn>((data) => {
      const text = Buffer.from(data).toString("latin1").split("|")[1] ?? "";
      return Promise.resolve({
        text,
        truncated: false,
        ...(text === "" ? { noText: true } : {}),
      });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function write(rel: string, content: string | Uint8Array): void {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    clock += 10;
    utimesSync(path, clock, clock);
  }

  /** `on`: the owner has this source keep small image copies. */
  function create(
    on = true,
    { attachmentTypes, dataCutoff }: { attachmentTypes?: string[]; dataCutoff?: string } = {},
  ) {
    return definition.create!({
      accountId: "host",
      sourceId: SourceId("local-files:host"),
      providerId: ProviderId("local-files:host"),
      config: { roots: [root], exclude: [] },
      ...(dataCutoff ? { dataCutoff } : {}),
      ...(attachmentTypes ? { sourceConfig: { enabled: true, attachmentTypes } } : {}),
      host: fakeSourceHost({
        stateDir: join(tmpDir, "state"),
        extractAttachment: extract,
        pictures,
        ...(on ? { previews: fakePreviewSink() } : {}),
      }),
    });
  }
  const sync = async (cursor: SyncCursor | null, on = true): Promise<SyncResult> =>
    (await create(on)).sync(cursor as LocalFilesSyncCursor | null);
  const titles = (result: Pick<SyncResult, "documents">) =>
    result.documents.map((doc) => doc.title).sort();
  const stateOf = (result: SyncResult, rel: string) =>
    (result.cursor as LocalFilesSyncCursor).fileMap[join(root, rel)];

  test("is off until the owner turns it on, and then reads what is there", async () => {
    write("note.txt", "An invented note about a garden.");
    write("heron.png", picture("heron"));
    const off = await sync(null, false);
    expect(titles(off)).toEqual(["note.txt"]);
    expect(stateOf(off, "heron.png")).toBeUndefined();
    expect(extract).not.toHaveBeenCalled();
    expect(pictures.considered).toEqual([]);
    const watched = (await create(false)).watchFileExtensions;
    expect(watched).not.toContain(".png");
    expect((await create()).watchFileExtensions).toContain(".png");

    expect(titles(await sync(off.cursor))).toEqual(["heron.png"]);
  });

  test("a picture with text is a document of it, one without is its heading alone", async () => {
    write("receipt.jpg", picture("receipt", "Receipt for one pair of headphones"));
    write("heron.png", picture("heron"));
    const first = await sync(null);
    const [heron, receipt] = [...first.documents].sort((a, b) => a.title.localeCompare(b.title));
    expect(receipt!.content).toContain("one pair of headphones");
    expect(receipt!.metadata.extra).toMatchObject({ mimeType: "image/jpeg" });
    expect(receipt!.extractedContentHash).toBeDefined();
    expect(heron!.content).toContain("# heron.png");
    expect(heron!.metadata).toMatchObject({ lowSignal: true, contentState: "description" });
    expect(heron!.extractedContentHash).toBeUndefined();
    expect(pictures.considered.map(({ externalId, read }) => [externalId, read])).toEqual([
      [receipt!.externalId, "text"],
      [heron!.externalId, "no-text"],
    ]);

    const second = await sync(first.cursor);
    expect(second.documents).toEqual([]);
    expect(second.presentExternalIds).toEqual(
      expect.arrayContaining([heron!.externalId, receipt!.externalId]),
    );
    expect(extract).toHaveBeenCalledTimes(2);
  });

  test("leaves out icons unopened, photo libraries, and decoration for good", async () => {
    write("icon.png", Buffer.alloc(900, 1));
    write("Holiday.photoslibrary/originals/a.jpg", picture("a"));
    write("divider.png", picture("divider"));
    const first = await sync(null);
    expect(first.documents).toEqual([]);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(stateOf(first, "icon.png")).toBeUndefined();
    expect(stateOf(first, "divider.png")?.skipped).toBe("decoration");

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * 86_400_000 });
    await sync(first.cursor);
    expect(extract).toHaveBeenCalledTimes(1);
  });

  test("a picture that could not be read is tried again a day later", async () => {
    write("heron.png", picture("heron"));
    extract.mockRejectedValueOnce(new Error("Invented reader failure"));
    const first = await sync(null);
    expect(first.documents).toEqual([]);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 86_400_000 });
    expect(titles(await sync(first.cursor))).toEqual(["heron.png"]);
  });

  test("keeps its document when it moves, and gives it up when it is deleted", async () => {
    write("heron.png", picture("heron"));
    write("egret.png", picture("egret"));
    const first = await sync(null);
    const id = first.documents.find((doc) => doc.title === "heron.png")!.externalId;
    renameSync(join(root, "heron.png"), join(root, "renamed.png"));
    unlinkSync(join(root, "egret.png"));
    const moved = await sync(first.cursor);
    expect(moved.documents.map((doc) => [doc.title, doc.externalId])).toEqual([
      ["renamed.png", id],
    ]);
    expect(moved.presentExternalIds).toEqual([id]);
  });

  test("turned off again, it keeps every document it made and reads nothing", async () => {
    for (const name of ["heron", "egret", "stork"]) write(`${name}.png`, picture(name));
    const first = await sync(null);
    const ids = first.documents.map((doc) => doc.externalId).sort();
    write("egret.png", picture("egret", "Now with an invented caption"));
    write("new.png", picture("new"));
    extract.mockClear();
    const off = await sync(first.cursor, false);
    expect(off.documents).toEqual([]);
    expect(extract).not.toHaveBeenCalled();
    expect([...off.presentExternalIds!].sort()).toEqual(ids);

    renameSync(join(root, "stork.png"), join(root, "moved.png"));
    const moved = await sync(off.cursor, false);
    expect([...moved.presentExternalIds!].sort()).toEqual(ids);

    unlinkSync(join(root, "heron.png"));
    const on = await sync(moved.cursor);
    expect(on.documents.find((doc) => doc.title === "egret.png")!.content).toContain(
      "invented caption",
    );
  });

  test("past their own ceiling the rest are reported, and documents lose no room", async () => {
    for (const name of ["a", "b", "c", "d", "e"]) write(`${name}.png`, picture(name));
    for (const name of ["x", "y", "z"]) write(`${name}.txt`, `Invented note ${name} of three.`);
    const first = await sync(null);
    expect(first.documents).toHaveLength(6);
    expect(first.presentExternalIds).toHaveLength(6);
    expect(first.issues).toEqual([
      expect.objectContaining({ code: "local-files-picture-limit", count: 2 }),
    ]);
    // One that sorts first takes no place from those already read.
    write("0.png", picture("0"));
    const second = await sync(first.cursor);
    expect(second.documents).toEqual([]);
    expect([...second.presentExternalIds!].sort()).toEqual([...first.presentExternalIds!].sort());
  });

  test("pictures too old to read take no room from newer ones", async () => {
    for (const name of ["a", "b", "c", "d"]) write(`${name}.png`, picture(name));
    clock += 100_000;
    const dataCutoff = new Date(clock * 1000).toISOString();
    write("new.png", picture("new"));
    const result = await (await create(true, { dataCutoff })).sync(null);
    expect(titles(result)).toEqual(["new.png"]);
    expect(result.issues ?? []).toEqual([]);
  });

  test("an explicit list of attachment types still decides", async () => {
    write("heron.png", picture("heron"));
    const result = await (await create(true, { attachmentTypes: ["application/pdf"] })).sync(null);
    expect(result.documents).toEqual([]);
    expect(extract).not.toHaveBeenCalled();
  });

  test("a resync limited to pictures reads no text, and nothing while they are off", async () => {
    write("heron.png", picture("heron"));
    write("lease.pdf", "PDF|Invented lease|");
    await sync(null);
    extract.mockClear();
    const options = { content: "pictures", signal: new AbortController().signal } as const;
    const page = await (await create()).syncContent!(null, options);
    expect(page).toMatchObject({ seen: 1, failed: 0, hasMore: false });
    expect(titles(page)).toEqual(["heron.png"]);
    expect(pictures.considered.map(({ read }) => read)).toEqual(["no-text", "text", "failed"]);
    expect(extract).not.toHaveBeenCalled();
    expect(await (await create(false)).syncContent!(null, options)).toMatchObject({ seen: 0 });
  });
});

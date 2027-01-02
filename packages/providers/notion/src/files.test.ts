// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAttachmentConfig } from "@omnesis/core";
import { ProviderId, SourceId } from "@omnesis/types";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { APIErrorCode, APIResponseError } from "@notionhq/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NotionClient } from "./client.js";
import { NotionDatabasesSource } from "./databases.js";
import { NotionFileReader } from "./file-reader.js";
import { NotionFileStore } from "./file-store.js";
import { isNotionFileUrl } from "./file-download.js";
import { NotionPagesSource } from "./pages.js";
import definition from "./index.js";
import type { AttachmentExtractFn } from "@omnesis/core";
import type { SyncOptions } from "@omnesis/source-sdk";
import type { NotionDatabasesCursor, NotionPagesCursor } from "./types.js";

const S3 = "https://prod-files-secure.s3.us-west-2.amazonaws.com";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.parse("2026-06-01T08:00:00.000Z");
const EDITED = "2026-05-01T00:00:00.000Z";

/** An address the way Notion signs it: the same path, another signature on every read. */
let signature = 0;
const signed = (path: string) => `${S3}/${path}?X-Amz-Signature=${++signature}`;
const hosted = (path: string) => ({
  type: "file",
  file: { url: signed(path), expiry_time: "2026-06-01T09:00:00.000Z" },
});
const text = (value: string) => [
  { plain_text: value, href: null, annotations: {} } as unknown as Record<string, unknown>,
];

type Block = () => Record<string, unknown>;
/** Built anew on every read, as Notion signs each address anew. */
function fileBlock(id: string, type: string, path: string, caption = "", name?: string): Block {
  return () => ({
    object: "block",
    id,
    type,
    has_children: false,
    created_time: "2026-04-02T10:00:00.000Z",
    [type]: { ...hosted(path), caption: caption ? text(caption) : [], ...(name ? { name } : {}) },
  });
}

function page(id: string, over: Record<string, unknown> = {}) {
  return {
    object: "page",
    id,
    created_time: "2026-04-01T00:00:00.000Z",
    last_edited_time: EDITED,
    archived: false,
    in_trash: false,
    url: `https://www.notion.so/${id}`,
    parent: { type: "workspace", workspace: true },
    properties: { Name: { id: "title", type: "title", title: text(`Page ${id}`) } },
    created_by: { object: "user", id: "u1" },
    last_edited_by: { object: "user", id: "u1" },
    ...over,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Notion's API and its file storage, behind `fetch`. */
class FakeNotion {
  pages = new Map<string, ReturnType<typeof page>>();
  blocks = new Map<string, Block[]>();
  /** Block ids whose children Notion will not return. */
  unreadable = new Set<string>();
  files = new Map<string, () => Response>();
  downloads: { url: string; init?: RequestInit }[] = [];
  blockReads: string[] = [];

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.hostname !== "api.notion.com") {
      this.downloads.push({ url: url.href, init });
      const serve = this.files.get(url.pathname.slice(1));
      return serve ? serve() : new Response("", { status: 404 });
    }
    const [, , kind, id] = url.pathname.split("/");
    if (kind === "search") {
      return json({
        object: "list",
        results: [...this.pages.values()].sort((a, b) =>
          b.last_edited_time.localeCompare(a.last_edited_time),
        ),
        has_more: false,
        next_cursor: null,
      });
    }
    if (kind === "pages") {
      const found = this.pages.get(id!);
      return found ? json(found) : notFound();
    }
    if (kind === "blocks") {
      this.blockReads.push(id!);
      if (this.unreadable.has(id!)) return notFound();
      const results = (this.blocks.get(id!) ?? []).map((make) => make());
      return json({ object: "list", results, has_more: false, next_cursor: null });
    }
    throw new Error(`unexpected request ${url.pathname}`);
  };

  serve(path: string, body: string, type: string) {
    this.files.set(path, () => new Response(body, { headers: { "content-type": type } }));
  }
}

const notFound = () =>
  json({ object: "error", status: 404, code: "object_not_found", message: "gone" }, 404);

const sourceId = SourceId("notion-pages:ws1");
const providerId = ProviderId("notion:ws1");
const echo: AttachmentExtractFn = (data) =>
  Promise.resolve({ text: new TextDecoder().decode(data), truncated: false });

let notion: FakeNotion;
let now: number;
let dir: string;

beforeEach(async () => {
  notion = new FakeNotion();
  now = START;
  dir = await mkdtemp(join(tmpdir(), "omnesis-notion-files-"));
  vi.stubGlobal("fetch", vi.fn(notion.fetch));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

interface ReaderOptions {
  extract?: AttachmentExtractFn | null;
  audio?: boolean;
  config?: Parameters<typeof resolveAttachmentConfig>[0];
  pictures?: ConstructorParameters<typeof NotionFileReader>[0]["pictures"];
  /** False to keep the records in memory, for a test that reads hundreds of files. */
  disk?: boolean;
}

function reader({
  extract = echo,
  audio = true,
  config,
  pictures,
  disk = true,
}: ReaderOptions = {}) {
  return new NotionFileReader({
    store: new NotionFileStore("page-files", disk ? { stateDir: dir, configDir: dir } : undefined),
    attachmentConfig: resolveAttachmentConfig(config, {
      defaultEnabled: true,
      includeAudioTypes: audio,
    }),
    ...(extract ? { extractAttachment: extract } : {}),
    ...(pictures ? { pictures } : {}),
    now: () => now,
  });
}

const client = () => new NotionClient("integration-token", { sleepFn: () => Promise.resolve() });
const pagesSource = (options?: ReaderOptions) =>
  new NotionPagesSource(
    client(),
    sourceId,
    providerId,
    undefined,
    undefined,
    undefined,
    reader(options),
  );

/** A bookmark after a complete rewalk, so the next sync is an ordinary one. */
const settled = (): NotionPagesCursor => ({
  lastEditedTime: EDITED,
  lastSnapshotAt: new Date().toISOString(),
});
const byId = (documents: { externalId: string }[] | undefined, id: string) =>
  documents?.find((doc) => doc.externalId === id) as
    import("@omnesis/types").DocumentInput | undefined;

describe("files on Notion pages", () => {
  test("every kind of hosted file becomes an attachment of its page", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [
      fileBlock("b-1", "image", "ws/1/whiteboard.png", "Sketch of the plan"),
      fileBlock("b-2", "pdf", "ws/2/Trip%20plan.pdf"),
      fileBlock("b-3", "file", "ws/3/x", "", "budget.csv"),
      fileBlock("b-4", "audio", "ws/4/standup.mp3"),
      fileBlock("b-5", "video", "ws/5/demo.mp4", "Demo"),
    ]);
    notion.serve("ws/1/whiteboard.png", "picture text", "image/png");
    notion.serve("ws/2/Trip%20plan.pdf", "pdf text", "application/pdf");
    notion.serve("ws/3/x", "a,b", "binary/octet-stream");
    notion.serve("ws/4/standup.mp3", "spoken words", "audio/mp3");
    const types: string[] = [];
    const result = await pagesSource({
      extract: (data, mimeType) => {
        types.push(mimeType);
        return echo(data, mimeType);
      },
    }).sync(null);

    expect(types).toEqual(["image/png", "application/pdf", "text/csv", "audio/mpeg"]);
    const parent = byId(result.documents, "page-p1")!;
    expect(parent.content).toBe(
      [
        "[image: whiteboard.png] Sketch of the plan",
        "[pdf: Trip plan.pdf]",
        "[file: budget.csv]",
        "[audio: standup.mp3]",
        "[video: demo.mp4] Demo",
      ].join("\n"),
    );
    expect(parent.metadata.extra?.attachments).toEqual([
      expect.objectContaining({ filename: "whiteboard.png", extracted: true, attachmentId: "b1" }),
      expect.objectContaining({ filename: "Trip plan.pdf", extracted: true }),
      expect.objectContaining({ filename: "budget.csv", extracted: true, size: 3 }),
      expect.objectContaining({ filename: "standup.mp3", extracted: true }),
      expect.objectContaining({ filename: "demo.mp4", extracted: false, reason: "type-excluded" }),
    ]);
    const recording = byId(result.documents, "page-p1/att/b4")!;
    expect(recording).toMatchObject({
      title: "standup.mp3",
      content: "spoken words",
      sourceCreatedAt: "2026-04-02T10:00:00.000Z",
      metadata: { documentType: "attachment", extra: { parentExternalId: "page-p1" } },
    });
    expect(result.presentExternalIds).toEqual(
      expect.arrayContaining(["page-p1", "page-p1/att/b1", "page-p1/att/b4"]),
    );
  });

  test("the integration token is never sent with a download", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    await pagesSource().sync(null);
    expect(notion.downloads).toHaveLength(1);
    expect(notion.downloads[0]!.init?.headers).toBeUndefined();
    expect(notion.downloads[0]!.init?.redirect).toBe("error");
    expect(notion.downloads[0]!.init?.signal).toBeInstanceOf(AbortSignal);
  });

  test("a new signature changes neither the page nor what is downloaded, across restarts", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    notion.serve("ws/1/a.pdf", "pdf text", "application/pdf");
    const first = await pagesSource().sync(null);
    const second = await pagesSource().sync(null);
    expect(notion.downloads).toHaveLength(1);
    expect(second.documents).toEqual(first.documents);
    expect(second.documents).toHaveLength(2);
  });

  test("a file put in another's place is read under the same id", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    notion.serve("ws/1/a.pdf", "first", "application/pdf");
    await pagesSource().sync(null);
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/2/b.pdf")]);
    notion.serve("ws/2/b.pdf", "second", "application/pdf");
    const result = await pagesSource().sync(null);
    expect(byId(result.documents, "page-p1/att/b1")).toMatchObject({
      title: "b.pdf",
      content: "second",
    });
    expect(result.deletedExternalIds).toEqual([]);
  });

  test("a file replaced by one of a kind nothing reads loses its document", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [
      fileBlock("b1", "pdf", "ws/1/a.pdf"),
      fileBlock("b2", "file", "ws/2/x", "", "report"),
    ]);
    notion.serve("ws/1/a.pdf", "first", "application/pdf");
    notion.serve("ws/2/x", "second", "text/plain");
    const source = pagesSource();
    expect((await source.sync(null)).documents).toHaveLength(3);
    // One is known by its name, the other only by the type it is served with.
    notion.blocks.set("p1", [
      fileBlock("b1", "video", "ws/3/a.mp4"),
      fileBlock("b2", "file", "ws/4/x", "", "report"),
    ]);
    notion.serve("ws/4/x", "PK", "application/zip");
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.deletedExternalIds).toEqual(["page-p1/att/b1", "page-p1/att/b2"]);
  });

  test("a recording already transcribed stays when recordings are no longer read", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "audio", "ws/1/a.mp3")]);
    notion.serve("ws/1/a.mp3", "spoken words", "audio/mpeg");
    await pagesSource().sync(null);
    const result = await pagesSource({ audio: false }).sync(null);
    expect(byId(result.documents, "page-p1/att/b1")?.content).toBe("spoken words");
    expect(result.deletedExternalIds).toEqual([]);
    expect(notion.downloads).toHaveLength(1);
  });

  test("storage asking to slow down ends the run's downloads and keeps its pause", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [
      fileBlock("b1", "pdf", "ws/1/a.pdf"),
      fileBlock("b2", "pdf", "ws/2/b.pdf"),
    ]);
    notion.files.set(
      "ws/1/a.pdf",
      () => new Response("", { status: 503, headers: { "retry-after": "1200" } }),
    );
    const source = pagesSource();
    await source.sync(null);
    expect(notion.downloads).toHaveLength(1);
    now += 10 * MINUTE;
    notion.serve("ws/2/b.pdf", "pdf text", "application/pdf");
    await source.sync(null);
    expect(notion.downloads.map(({ url }) => new URL(url).pathname)).toEqual([
      "/ws/1/a.pdf",
      "/ws/2/b.pdf",
    ]);
  });

  test("a failed download leaves the page whole and is tried again after a pause", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    notion.files.set("ws/1/a.pdf", () => new Response("", { status: 403 }));
    const source = pagesSource();
    const first = await source.sync(null);
    expect(first.documents.map((doc) => doc.externalId)).toEqual(["page-p1"]);
    // Named though it has no document, so one stored earlier is not taken for gone.
    expect(first.presentExternalIds).toEqual(["page-p1", "page-p1/att/b1"]);

    notion.serve("ws/1/a.pdf", "pdf text", "application/pdf");
    notion.pages.set("newer", page("newer", { last_edited_time: "2026-05-02T00:00:00.000Z" }));
    const ordinary = { ...settled(), lastEditedTime: "2026-05-02T00:00:00.000Z" };
    const early = await source.sync(ordinary);
    expect(byId(early.documents, "page-p1/att/b1")).toBeUndefined();
    now += 6 * MINUTE;
    const later = await source.sync(ordinary);
    expect(byId(later.documents, "page-p1/att/b1")?.content).toBe("pdf text");
  });

  test("a file that never downloads is given up on, reported, and read after a resync", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    const source = pagesSource();
    let result = await source.sync(null);
    for (let i = 0; i < 20; i++) {
      now += DAY;
      result = await source.sync(null);
    }
    expect(notion.downloads).toHaveLength(12);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "notion-file-not-downloaded", count: 1 }),
    ]);
    notion.serve("ws/1/a.pdf", "pdf text", "application/pdf");
    source.startOver();
    result = await source.sync(null);
    expect(byId(result.documents, "page-p1/att/b1")?.content).toBe("pdf text");
    expect(result.issues).toEqual([]);
  });

  test("an address that is not Notion's is never fetched and is reported", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [
      () => ({
        object: "block",
        id: "b1",
        type: "pdf",
        has_children: false,
        created_time: EDITED,
        pdf: { type: "file", file: { url: "https://files.example.com/a.pdf" }, caption: [] },
      }),
    ]);
    const result = await pagesSource().sync(null);
    expect(notion.downloads).toEqual([]);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "notion-file-address-unknown", count: 1 }),
    ]);
  });

  test("a file linked from elsewhere keeps its name, link and caption and is not fetched", async () => {
    notion.pages.set("p1", page("p1"));
    const external = (id: string, type: string, name?: string) => () => ({
      object: "block",
      id,
      type,
      has_children: false,
      [type]: {
        type: "external",
        external: { url: "https://example.com/f" },
        caption: text("See this"),
        ...(name ? { name } : {}),
      },
    });
    notion.blocks.set("p1", [external("b1", "image"), external("b2", "file", "notes.pdf")]);
    const result = await pagesSource().sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]!.content).toBe(
      "![image](https://example.com/f) See this\n[notes.pdf](https://example.com/f) See this",
    );
    expect(result.documents[0]!.metadata.extra).not.toHaveProperty("attachments");
    expect(notion.downloads).toEqual([]);
  });

  test("removing a file removes its document; a partial read removes nothing", async () => {
    const column = () => ({ object: "block", id: "col", type: "column", has_children: true });
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [column]);
    notion.blocks.set("col", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    notion.serve("ws/1/a.pdf", "pdf text", "application/pdf");
    const source = pagesSource();
    await source.sync(null);

    notion.unreadable.add("col");
    const partial = await source.sync(null);
    expect(partial.deletedExternalIds).toEqual([]);
    expect(partial.presentExternalIds).toContain("page-p1/att/b1");

    notion.unreadable.clear();
    notion.blocks.set("col", []);
    const removed = await source.sync(null);
    expect(removed.deletedExternalIds).toEqual(["page-p1/att/b1"]);
    expect(removed.presentExternalIds).toEqual(["page-p1"]);
    expect(await readdir(join(dir, "page-files"))).toEqual([]);
  });

  test("an unreadable page keeps its files in the snapshot; a page that is gone is forgotten", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    notion.serve("ws/1/a.pdf", "pdf text", "application/pdf");
    const source = pagesSource();
    await source.sync(null);
    notion.unreadable.add("p1");
    expect((await source.sync(null)).presentExternalIds).toEqual(["page-p1", "page-p1/att/b1"]);
    notion.pages.clear();
    expect((await source.sync(null)).presentExternalIds).toEqual([]);
    expect(await readdir(join(dir, "page-files"))).toEqual([]);
  });

  test("files of pages indexed earlier are read over several runs, each page again only for its files", async () => {
    for (let i = 0; i < 30; i++) {
      const id = `p${i}`;
      notion.pages.set(id, page(id));
      notion.blocks.set(
        id,
        Array.from({ length: 10 }, (_, n) => fileBlock(`b${i}x${n}`, "pdf", "ws/1/a.pdf")),
      );
    }
    notion.serve("ws/1/a.pdf", "pdf text", "application/pdf");
    // Each file read writes its page's record at once; on disk that is a
    // protected file write per file (native helper processes on Windows), and
    // this test reads 300. What it checks is the run's budget, not the disk.
    const source = pagesSource({ disk: false });
    const run = (id: string): SyncOptions => ({
      run: {
        id,
        reason: "scheduled",
        start: "incremental",
        page: 0,
      } as unknown as SyncOptions["run"],
    });
    // The rewalk that follows an upgrade: a bookmark without any trace of files.
    await source.sync(
      { lastEditedTime: EDITED, lastSnapshotAt: "2026-01-01T00:00:00.000Z" },
      run("1"),
    );
    expect(notion.downloads).toHaveLength(200);
    // A second page of the same run has nothing left to spend.
    await source.sync(null, run("1"));
    expect(notion.downloads).toHaveLength(200);

    notion.pages.set("newer", page("newer", { last_edited_time: "2026-05-02T00:00:00.000Z" }));
    notion.blockReads = [];
    const ordinary = { ...settled(), lastEditedTime: "2026-05-02T00:00:00.000Z" };
    const next = await source.sync(ordinary, run("2"));
    expect(notion.downloads).toHaveLength(300);
    expect(next.documents.filter((doc) => doc.externalId.includes("/att/"))).toHaveLength(100);
    expect(notion.blockReads).toHaveLength(11);
    expect(next.cursor.lastEditedTime).toBe("2026-05-02T00:00:00.000Z");
  });

  test("a file over the limit is cut off while it downloads, whatever size it claims", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    notion.serve("ws/1/a.pdf", "x".repeat(100), "application/pdf");
    const extract = vi.fn(echo);
    const result = await pagesSource({ extract, config: { attachmentMaxSizeBytes: 50 } }).sync(
      null,
    );
    expect(extract).not.toHaveBeenCalled();
    expect(result.documents[0]!.metadata.extra?.attachments).toEqual([
      expect.objectContaining({ reason: "too-large" }),
    ]);
  });

  test("an extractor that fails or has no model yet is asked again later", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "image", "ws/1/a.png")]);
    notion.serve("ws/1/a.png", "words", "image/png");
    const extract = vi
      .fn(echo)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("backend down"));
    const source = pagesSource({ extract });
    expect((await source.sync(null)).documents).toHaveLength(1);
    now += DAY;
    expect((await source.sync(null)).documents).toHaveLength(1);
    now += DAY;
    expect((await source.sync(null)).documents).toHaveLength(2);
  });

  test("a picture without text that the host keeps is described, with its caption", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "image", "ws/1/a.png", "The harbour at dusk")]);
    notion.serve("ws/1/a.png", "bytes", "image/png");
    const considered: string[] = [];
    const source = pagesSource({
      extract: () => Promise.resolve({ text: "", truncated: false, noText: true }),
      pictures: {
        consider: ({ externalId }) => {
          considered.push(externalId);
          return Promise.resolve(true);
        },
        isDescribed: () => false,
      },
    });
    for (let i = 0; i < 2; i++) {
      const document = byId((await source.sync(null)).documents, "page-p1/att/b1");
      expect(document?.content).toBe(
        'Picture attached to "Page p1" on 2026-04-02: The harbour at dusk',
      );
    }
    expect(considered).toEqual(["page-p1/att/b1"]);
  });

  test("a long text continues in parts that share the file's id", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    notion.serve("ws/1/a.pdf", "x", "application/pdf");
    const result = await pagesSource({
      extract: () => Promise.resolve({ text: "word ".repeat(150_000), truncated: false }),
    }).sync(null);
    const parts = result.documents.slice(1);
    expect(parts).toHaveLength(2);
    expect(parts.map((part) => part.continuation?.of)).toEqual([
      "page-p1/att/b1",
      "page-p1/att/b1",
    ]);
    expect(result.presentExternalIds).toEqual(
      expect.arrayContaining(parts.map((part) => part.externalId)),
    );
  });

  test("an aborted sync stops the download and rejects", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    const controller = new AbortController();
    notion.files.set("ws/1/a.pdf", () => {
      controller.abort(new Error("source removed"));
      throw controller.signal.reason;
    });
    await expect(pagesSource().sync(null, { signal: controller.signal })).rejects.toThrow(
      "source removed",
    );
  });

  test("without an extractor nothing is downloaded and only the page is written", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    const result = await pagesSource({ extract: null }).sync(null);
    expect(notion.downloads).toEqual([]);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]!.metadata.extra).not.toHaveProperty("attachments");
    expect(result.issues).toEqual([]);
  });

  test("files of a nested page belong to that page alone", async () => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [
      () => ({
        object: "block",
        id: "sub",
        type: "child_page",
        has_children: true,
        child_page: { title: "Nested" },
      }),
    ]);
    notion.blocks.set("sub", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
    const result = await pagesSource().sync(null);
    expect(result.documents).toHaveLength(1);
    expect(notion.blockReads).toEqual(["p1"]);
  });
});

describe("files in Notion databases", () => {
  const row = (files: { name: string; path: string }[]) => () =>
    page("r1", {
      parent: { type: "data_source_id", data_source_id: "ds1", database_id: "db1" },
      properties: {
        Name: { id: "title", type: "title", title: text("Row") },
        Papers: {
          id: "prop",
          type: "files",
          files: [
            ...files.map(({ name, path }) => ({ name, ...hosted(path) })),
            {
              name: "Brochure",
              type: "external",
              external: { url: "https://example.com/brochure" },
            },
          ],
        },
      },
    });

  function setup(makeRow: () => unknown) {
    const state = { makeRow };
    const fake = {
      searchDatabases: () =>
        Promise.resolve({
          results: [database],
          has_more: false,
          next_cursor: null,
        }),
      getDatabase: () => Promise.resolve(database),
      queryDatabase: (_id: string, _cursor?: string, after?: string) =>
        Promise.resolve({
          results: after ? [] : [state.makeRow()],
          has_more: false,
          next_cursor: null,
        }),
      getPage: () => Promise.resolve(state.makeRow()),
    } as unknown as NotionClient;
    const source = new NotionDatabasesSource(
      fake,
      SourceId("notion-databases:ws1"),
      providerId,
      undefined,
      undefined,
      { files: reader(), nowFn: () => now },
    );
    return { source, state };
  }
  const database = {
    object: "data_source",
    id: "ds1",
    title: text("Library"),
    properties: { Papers: { id: "prop", name: "Papers", type: "files", files: {} } },
    created_time: EDITED,
    last_edited_time: EDITED,
    archived: false,
    in_trash: false,
    parent: { type: "database_id", database_id: "db1" },
    url: "https://www.notion.so/db1",
    created_by: { object: "user", id: "u1" },
    last_edited_by: { object: "user", id: "u1" },
  };
  /** Run whole cycles' worth of pages. */
  async function cycle(source: NotionDatabasesSource, cursor: NotionDatabasesCursor | null) {
    const pages = [];
    let next = cursor;
    for (let i = 0; i < 10; i++) {
      const result = await source.syncStructured(next);
      pages.push(result);
      next = result.cursor;
      if (!result.hasMore)
        return { last: result, documents: pages.flatMap((p) => p.documents ?? []) };
    }
    throw new Error("the cycle did not end");
  }

  test("a files property becomes attachments of its row, and its signed address is written nowhere", async () => {
    notion.serve("ws/1/a.pdf", "paper text", "application/pdf");
    const { source, state } = setup(row([{ name: "a.pdf", path: "ws/1/a.pdf" }]));
    const { last, documents } = await cycle(source, null);
    const parent = byId(documents, "row-r1")!;
    expect(parent.content).toContain(
      "| Papers | a.pdf, [Brochure](https://example.com/brochure) |",
    );
    const child = documents.find((doc) => doc.externalId.startsWith("row-r1/att/"))!;
    expect(child).toMatchObject({ content: "paper text", partitionKey: "db1" });
    expect(last.presentExternalIds).toContain(child.externalId);
    expect(JSON.stringify(last)).not.toContain("X-Amz-Signature");
    expect(JSON.stringify(last.analytics)).toContain("a.pdf");

    // Another file put before it leaves it alone; taking it out removes it.
    state.makeRow = row([
      { name: "b.pdf", path: "ws/2/b.pdf" },
      { name: "a.pdf", path: "ws/1/a.pdf" },
    ]);
    now += 2 * DAY;
    await cycle(source, last.cursor);
    expect(notion.downloads.map(({ url }) => new URL(url).pathname)).toEqual([
      "/ws/1/a.pdf",
      "/ws/2/b.pdf",
    ]);
    state.makeRow = row([]);
    now += 2 * DAY;
    const emptied = await cycle(source, last.cursor);
    expect(emptied.last.deletedExternalIds).toEqual([child.externalId]);
    expect(emptied.last.presentExternalIds).not.toContain(child.externalId);
  });

  test("a row's waiting file is read in a later ordinary cycle", async () => {
    const { source } = setup(row([{ name: "a.pdf", path: "ws/1/a.pdf" }]));
    const { last } = await cycle(source, null);
    notion.serve("ws/1/a.pdf", "paper text", "application/pdf");
    now += 6 * MINUTE;
    const later = await cycle(source, last.cursor);
    expect(later.last.presentExternalIds).toBeUndefined();
    expect(later.documents.map((doc) => doc.content)).toContain("paper text");
  });
});

test.each([
  [true, {}, ["page-p1", "page-p1/att/b1"]],
  [false, {}, ["page-p1"]],
  [true, { extractAttachments: false }, ["page-p1"]],
])(
  "the pages source reads recordings as the host (%s) and its settings (%o) allow, and again after a resync",
  async (includeAudioTypes, sourceConfig, expected) => {
    notion.pages.set("p1", page("p1"));
    notion.blocks.set("p1", [fileBlock("b1", "audio", "ws/1/a.mp3")]);
    notion.serve("ws/1/a.mp3", "spoken words", "audio/mpeg");
    const descriptor = definition.sources.find((source) => source.id === "notion-pages")!;
    expect(descriptor.readsAttachments).toBe(true);
    const source = await descriptor.create(
      {
        sourceId,
        providerId,
        sourceConfig,
        host: fakeSourceHost({
          stateDir: dir,
          configDir: dir,
          extractAttachment: echo,
          includeAudioTypes,
        }),
      } as unknown as Parameters<typeof descriptor.create>[0],
      { client: client() } as unknown as Parameters<typeof descriptor.create>[1],
    );
    const first = await source.sync(null);
    expect(first.documents.map((doc) => doc.externalId)).toEqual(expected);
    source.onResync!();
    await source.sync(null);
    expect(notion.downloads).toHaveLength((expected.length - 1) * 2);
  },
);

test("a waiting page that cannot be read fails nothing", async () => {
  notion.pages.set("p1", page("p1"));
  notion.blocks.set("p1", [fileBlock("b1", "pdf", "ws/1/a.pdf")]);
  const source = pagesSource();
  await source.sync(null);
  now += DAY;
  vi.spyOn(NotionClient.prototype, "getPage").mockRejectedValue(
    new APIResponseError({
      code: APIErrorCode.Unauthorized,
      status: 401,
      message: "API token is invalid.",
      headers: new Headers(),
      rawBodyText: "{}",
      additional_data: undefined,
      request_id: undefined,
    }),
  );
  notion.pages.set("newer", page("newer", { last_edited_time: "2026-05-02T00:00:00.000Z" }));
  const result = await source.sync(settled());
  expect(byId(result.documents, "page-newer")).toBeDefined();
  expect(result.cursor.lastEditedTime).toBe("2026-05-02T00:00:00.000Z");
  vi.restoreAllMocks();
});

test.each([
  ["https://s3.us-west-2.amazonaws.com/secure.notion-static.com/1/a.png?X-Amz-Signature=1", true],
  ["https://prod-files-secure.s3.us-west-2.amazonaws.com/1/2/a.png", true],
  ["https://prod-files-secure.s3.eu-central-1.amazonaws.com/1/2/a.png", true],
  ["https://img.notionusercontent.com/a.png", true],
  ["http://prod-files-secure.s3.us-west-2.amazonaws.com/a.png", false],
  ["https://prod-files-secure.s3.us-west-2.amazonaws.com:8443/a.png", false],
  ["https://s3.us-west-2.amazonaws.com/another-bucket/a.png", false],
  ["https://another.prod-files-secure.s3.us-west-2.amazonaws.com/a.png", false],
  ["https://prod-files-secure.s3.us-west-2.amazonaws.com.example.com/a.png", false],
  ["https://notionusercontent.com.example.com/a.png", false],
  ["https://user@notionusercontent.com/a.png", false],
  ["file:///etc/hosts", false],
  ["", false],
])("isNotionFileUrl(%s) is %s", (url, expected) => {
  expect(isNotionFileUrl(url)).toBe(expected);
});

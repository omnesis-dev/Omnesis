// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type AttachmentExtractFn, type AttachmentInfo } from "@omnesis/core";
import { fakeSourceHost, fakePictures, type FakeHostOptions } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { obsidianStateSpec } from "./state.js";
import definition from "./index.js";
import type { ObsidianSyncCursor } from "./types.js";

const canDenyReads = (process.getuid?.() ?? 0) !== 0;
const MINUTE = 60_000;

let root: string;
let vault: string;
let now: number;
/** What the extractor says of a file's text; "text of <content>" unless a test changes it. */
let extract: ReturnType<typeof vi.fn<AttachmentExtractFn>>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "obsidian-embedded-"));
  vault = join(root, "TestVault");
  mkdirSync(join(vault, ".obsidian"), { recursive: true });
  now = Date.parse("2026-03-01T10:00:00.000Z");
  extract = vi.fn<AttachmentExtractFn>(async (data) => ({
    text: `text of ${new TextDecoder().decode(data)}`,
    truncated: false,
  }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(path: string, content: string, mtime?: string): void {
  const full = join(vault, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  if (mtime) utimesSync(full, new Date(mtime), new Date(mtime));
}

async function open(
  host: FakeHostOptions = {},
  sourceConfig?: Record<string, unknown>,
  exclude: string[] = [],
) {
  return definition.create!({
    accountId: "TestVault",
    sourceId: SourceId("obsidian-notes:TestVault"),
    providerId: ProviderId("obsidian:TestVault"),
    config: { vaultPath: vault, exclude },
    sourceConfig: sourceConfig as never,
    host: fakeSourceHost({ extractAttachment: extract, now: () => new Date(now), ...host }),
  });
}

type Source = Awaited<ReturnType<typeof open>>;

/** What the gateway holds after the pages it was given. */
class Gateway {
  readonly stored = new Map<string, DocumentInput>();
  cursor: ObsidianSyncCursor | null = null;
  constructor(private source: Source) {}

  use(source: Source): void {
    this.source = source;
  }

  async sync() {
    const pages = [];
    let more = true;
    while (more) {
      const page = await this.source.sync(this.cursor);
      this.cursor = obsidianStateSpec.decode(JSON.parse(JSON.stringify(page.cursor)));
      expect(this.cursor).not.toBeNull();
      for (const doc of page.documents) this.stored.set(doc.externalId, doc);
      for (const id of page.deletedExternalIds) this.stored.delete(id);
      pages.push(page);
      expect(pages.length).toBeLessThan(50);
      more = page.hasMore;
    }
    return pages;
  }

  get files(): DocumentInput[] {
    return [...this.stored.values()].filter((d) => d.metadata.documentType === "attachment");
  }
  get texts(): string[] {
    return this.files.map((d) => d.content).sort();
  }
  note(title: string): DocumentInput {
    return [...this.stored.values()].find(
      (d) => d.metadata.documentType === "note" && d.title === title,
    )!;
  }
  infos(title: string): AttachmentInfo[] {
    return (this.note(title).metadata.extra?.attachments ?? []) as AttachmentInfo[];
  }
}

const gatewayOf = async (...args: Parameters<typeof open>) => new Gateway(await open(...args));

describe("files embedded in notes", () => {
  test("each becomes an attachment document of its note, which keeps its own text", async () => {
    write("trips/plan.md", "![[map.png]]\n![[guide.pdf#page=3]]\n![alt](../my%20list.txt)");
    write("files/map.png", "map");
    write("files/guide.pdf", "guide");
    write("my list.txt", "list");
    write("files/unused.pdf", "unused");
    const gateway = await gatewayOf();
    const pages = await gateway.sync();

    expect(pages).toHaveLength(1);
    expect(pages[0]!.issues).toEqual([]);
    expect(gateway.texts).toEqual(["text of guide", "text of list", "text of map"]);
    const note = gateway.note("plan");
    expect(note.content).toBe("![[map.png]]\n![[guide.pdf#page=3]]\n![alt](../my%20list.txt)");
    expect(gateway.infos("plan").map((i) => [i.filename, i.mimeType, i.extracted])).toEqual([
      ["map.png", "image/png", true],
      ["guide.pdf", "application/pdf", true],
      ["my list.txt", "text/plain", true],
    ]);
    const map = gateway.files.find((d) => d.title === "map.png")!;
    expect(map.externalId).toBe(
      `${note.externalId}/att/${gateway.infos("plan")[0]!.attachmentId!}`,
    );
    expect(map.metadata.extra?.parentExternalId).toBe(note.externalId);
    expect(map.metadata.sourceUrl).toBe("obsidian://open?vault=TestVault&file=files%2Fmap.png");
  });

  test("a file in two notes is a document of each, and a note that embeds it twice has one", async () => {
    write("a.md", "![[map.png]] ![[files/map.png|small]]");
    write("b.md", "![[map.png]]");
    write("files/map.png", "map");
    const gateway = await gatewayOf();
    await gateway.sync();
    expect(gateway.files).toHaveLength(2);
    expect(new Set(gateway.files.map((d) => d.metadata.extra?.parentExternalId)).size).toBe(2);
  });

  test("two files alike in name, type and size stay apart, also once one leaves", async () => {
    write("n.md", "![[a/scan.png]] ![[b/scan.png]]");
    write("a/scan.png", "aaa");
    write("b/scan.png", "bbb");
    const gateway = await gatewayOf();
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of aaa", "text of bbb"]);
    rmSync(join(vault, "a/scan.png"));
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of bbb"]);
  });

  test("nothing changes without an extractor, and for a note without files", async () => {
    write("plain.md", "No files, only ![[another note]]");
    write("n.md", "![[map.png]]");
    write("map.png", "map");
    const without = await open({ extractAttachment: undefined });
    const off = await open({}, { extractAttachments: false });
    const on = await open();
    const [a, b, c] = [await without.sync(null), await off.sync(null), await on.sync(null)];
    expect(a.documents).toHaveLength(2);
    expect(b.documents).toEqual(a.documents);
    const title = (docs: DocumentInput[], name: string) => docs.find((d) => d.title === name);
    expect(title(c.documents, "plain")).toEqual(title(a.documents, "plain"));
    expect(title(c.documents, "n")!.contentHash).toBe(title(a.documents, "n")!.contentHash);
    expect(without.watchFileExtensions).toEqual([".md"]);
    expect(extract).toHaveBeenCalledTimes(1);
  });

  test("a changed file is watched for, except types Obsidian's own settings have", async () => {
    const { watchFileExtensions } = await open({ includeAudioTypes: true });
    expect(watchFileExtensions).toEqual(
      expect.arrayContaining([".md", ".png", ".JPG", ".pdf", ".m4a"]),
    );
    expect(watchFileExtensions).not.toContain(".json");
    expect(watchFileExtensions).not.toContain(".mp4");
    expect((await open()).watchFileExtensions).not.toContain(".m4a");
  });
});

describe("what changes in the vault", () => {
  test("an unchanged file is not read again, whether or not its note is edited", async () => {
    write("n.md", "![[map.png]]", "2026-01-01T00:00:00Z");
    write("map.png", "map");
    const gateway = await gatewayOf();
    await gateway.sync();
    expect((await gateway.sync())[0]!.documents).toEqual([]);
    write("n.md", "Edited ![[map.png]]", "2026-01-02T00:00:00Z");
    const [page] = await gateway.sync();
    expect(page!.documents.map((d) => d.title)).toEqual(["n"]);
    expect(gateway.infos("n")[0]!.extracted).toBe(true);
    expect(gateway.files).toHaveLength(1);
    expect(extract).toHaveBeenCalledTimes(1);
  });

  test("a changed file is read again though its note did not change", async () => {
    write("n.md", "![[a.txt]] ![[b.txt]]");
    write("a.txt", "one", "2026-01-01T00:00:00Z");
    write("b.txt", "other");
    const gateway = await gatewayOf();
    await gateway.sync();
    write("a.txt", "two", "2026-01-02T00:00:00Z");
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of other", "text of two"]);
    write("a.txt", "three, longer", "2026-01-03T00:00:00Z");
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of other", "text of three, longer"]);
    expect(extract).toHaveBeenCalledTimes(4);
  });

  test("the text of the earlier version stands until the new one was read", async () => {
    write("n.md", "![[a.txt]]");
    write("a.txt", "one", "2026-01-01T00:00:00Z");
    const gateway = await gatewayOf();
    await gateway.sync();
    write("a.txt", "two, longer", "2026-01-02T00:00:00Z");
    extract.mockResolvedValueOnce(null);
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of one"]);
    now += 6 * MINUTE;
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of two, longer"]);
  });

  test("a file that arrives later, is deleted, or is no longer embedded", async () => {
    write("n.md", "![[a.txt]] ![[b.txt]]", "2026-01-01T00:00:00Z");
    write("b.txt", "b");
    const gateway = await gatewayOf();
    await gateway.sync();
    expect(gateway.infos("n").map((i) => i.filename)).toEqual(["b.txt"]);
    write("files/a.txt", "a");
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of a", "text of b"]);
    rmSync(join(vault, "files/a.txt"));
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of b"]);
    write("n.md", "Nothing", "2026-01-02T00:00:00Z");
    await gateway.sync();
    expect(gateway.files).toEqual([]);
    expect(gateway.note("n").metadata.extra).not.toHaveProperty("attachments");
  });

  test("a renamed note keeps its files unread, a deleted one takes them along", async () => {
    write("n.md", "![[a.txt]]");
    write("a.txt", "a");
    const gateway = await gatewayOf();
    await gateway.sync();
    renameSync(join(vault, "n.md"), join(vault, "renamed.md"));
    const [page] = await gateway.sync();
    expect(page!.deletedExternalIds).toEqual([]);
    expect(gateway.texts).toEqual(["text of a"]);
    expect(extract).toHaveBeenCalledTimes(1);
    rmSync(join(vault, "renamed.md"));
    const [last] = await gateway.sync();
    expect(last!.deletedExternalIds).toHaveLength(2);
    expect(gateway.stored.size).toBe(0);
  });

  test("a note whose identity changes takes its files to the new one", async () => {
    write("n.md", "![[a.txt]]", "2026-01-01T00:00:00Z");
    write("a.txt", "a");
    const gateway = await gatewayOf();
    await gateway.sync();
    write("n.md", "---\nid: plan-1\n---\n![[a.txt]]", "2026-01-02T00:00:00Z");
    await gateway.sync();
    expect([...gateway.stored.keys()].every((id) => id.startsWith("plan-1"))).toBe(true);
    expect(gateway.stored.size).toBe(2);
  });
});

describe("files that are not read", () => {
  test("links out of the vault, hidden and left-out folders are no files of a note", async () => {
    writeFileSync(join(root, "secret.txt"), "secret");
    mkdirSync(join(root, "outside"));
    writeFileSync(join(root, "outside", "deep.txt"), "secret");
    symlinkSync(join(root, "secret.txt"), join(vault, "link.txt"));
    symlinkSync(join(root, "outside"), join(vault, "linked"));
    linkSync(join(root, "secret.txt"), join(vault, "hard.txt"));
    write(".trash/gone.txt", "gone");
    write(".obsidian/own.txt", "own");
    write("private/p.txt", "private");
    write(
      "n.md",
      "![[link.txt]] ![[deep.txt]] ![[hard.txt]] ![[gone.txt]] ![[own.txt]] ![[p.txt]] ![a](../secret.txt)",
    );
    const gateway = await gatewayOf({}, undefined, ["private"]);
    await gateway.sync();
    expect(extract).not.toHaveBeenCalled();
    expect(gateway.stored.size).toBe(1);
  });

  test("the owner's type and size settings leave files out until they allow them", async () => {
    write("n.md", "![[a.txt]] ![[clip.mp4]] ![[big.pdf]]");
    write("a.txt", "a");
    write("clip.mp4", "clip");
    write("big.pdf", "x".repeat(50));
    const gateway = await gatewayOf({}, { attachmentMaxSizeBytes: 20 });
    await gateway.sync();
    expect(gateway.infos("n").map((i) => i.reason)).toEqual([
      undefined,
      "type-excluded",
      "too-large",
    ]);
    gateway.use(await open());
    await gateway.sync();
    expect(gateway.texts).toHaveLength(2);
    expect(extract).toHaveBeenCalledTimes(2);
    gateway.use(await open({}, { extractAttachments: false }));
    write("n.md", "Edited ![[a.txt]] ![[big.pdf]]", "2026-06-01T00:00:00Z");
    await gateway.sync();
    expect(gateway.texts).toHaveLength(2);
  });

  test("a recording is read like any file when the host transcribes", async () => {
    write("n.md", "![[sub/rec.m4a|interview]]");
    write("sub/rec.m4a", "spoken words");
    const without = await gatewayOf();
    await without.sync();
    expect(without.infos("n")[0]!.reason).toBe("type-excluded");
    without.use(await open({ includeAudioTypes: true }));
    await without.sync();
    expect(without.texts).toEqual(["text of spoken words"]);
    expect(extract.mock.calls[0]![1]).toBe("audio/x-m4a");
  });
});

describe("files that cannot be read now", () => {
  test("one that fails keeps its note, and is tried again after a growing pause", async () => {
    write("n.md", "![[a.txt]] ![[b.txt]]");
    write("a.txt", "a");
    write("b.txt", "b");
    extract.mockRejectedValueOnce(new Error("extractor away")).mockResolvedValueOnce(null);
    const gateway = await gatewayOf();
    expect(await gateway.sync()).toHaveLength(1);
    expect(gateway.infos("n").map((i) => i.reason)).toEqual([
      "extraction-failed",
      "extraction-failed",
    ]);
    await gateway.sync();
    expect(extract).toHaveBeenCalledTimes(2);
    now += 5 * MINUTE;
    extract.mockResolvedValueOnce(null);
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of b"]);
    now += 5 * MINUTE;
    await gateway.sync();
    expect(extract).toHaveBeenCalledTimes(4);
    now += 10 * MINUTE;
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of a", "text of b"]);
  });

  test("a PDF with pages waiting for OCR shows what it has and is read again", async () => {
    write("n.md", "![[scan.pdf]]");
    write("scan.pdf", "scan");
    extract.mockResolvedValueOnce({
      text: "first page",
      truncated: false,
      extra: { ocrIncomplete: true },
    });
    const gateway = await gatewayOf();
    await gateway.sync();
    expect(gateway.texts).toEqual(["first page"]);
    expect(gateway.infos("n")[0]!.extracted).toBe(false);
    now += 6 * MINUTE;
    extract.mockResolvedValueOnce({ text: "", truncated: false, noText: true });
    await gateway.sync();
    expect(gateway.texts).toEqual(["first page"]);
    now += 24 * 60 * MINUTE;
    await gateway.sync();
    expect(extract).toHaveBeenCalledTimes(2);
  });

  test("a file moved to iCloud keeps its text, and one never here is reported and read later", async () => {
    write("n.md", "![[a.png]] ![[b.png]]");
    write("a.png", "a");
    write(".b.png.icloud", "placeholder");
    const gateway = await gatewayOf();
    const [first] = await gateway.sync();
    expect(first!.issues).toMatchObject([
      { code: "obsidian-file-not-downloaded", severity: "info", count: 1 },
    ]);
    expect(gateway.infos("n")[1]).toMatchObject({ size: null, reason: "download-failed" });
    renameSync(join(vault, "a.png"), join(vault, ".a.png.icloud"));
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of a"]);
    rmSync(join(vault, ".b.png.icloud"));
    write("b.png", "b");
    const [last] = await gateway.sync();
    expect(gateway.texts).toEqual(["text of a", "text of b"]);
    expect(last!.issues).toEqual([]);
  });

  test.skipIf(!canDenyReads)(
    "a refused file is reported and a closed folder deletes nothing",
    async () => {
      write("n.md", "![[a.txt]] ![[b.txt]]");
      write("files/a.txt", "a");
      write("b.txt", "b");
      chmodSync(join(vault, "b.txt"), 0o000);
      const gateway = await gatewayOf();
      const [page] = await gateway.sync();
      expect(page!.issues).toMatchObject([
        { code: "obsidian-unopened-file", kind: "permission", count: 1 },
      ]);
      chmodSync(join(vault, "files"), 0o000);
      chmodSync(join(vault, "b.txt"), 0o644);
      now += 61 * MINUTE;
      try {
        await gateway.sync();
        expect(gateway.texts).toEqual(["text of a", "text of b"]);
      } finally {
        chmodSync(join(vault, "files"), 0o755);
      }
      await gateway.sync();
      expect(gateway.texts).toEqual(["text of a", "text of b"]);
      expect(extract).toHaveBeenCalledTimes(2);
    },
  );

  test.skipIf(!canDenyReads)("a note that will not open does not keep the sync going", async () => {
    write("n.md", "![[a.txt]]");
    write("a.txt", "a");
    extract.mockResolvedValueOnce(null);
    const gateway = await gatewayOf();
    await gateway.sync();
    now += 6 * MINUTE;
    chmodSync(join(vault, "n.md"), 0o000);
    expect(await gateway.sync()).toHaveLength(1);
    chmodSync(join(vault, "n.md"), 0o644);
    now += 24 * 60 * MINUTE;
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of a"]);
  });

  test("a stopped sync reads no further file and fails the page", async () => {
    write("n.md", "![[a.txt]] ![[b.txt]]");
    write("a.txt", "a");
    write("b.txt", "b");
    const stop = new AbortController();
    extract.mockImplementationOnce(async () => {
      stop.abort(new Error("stopped"));
      return { text: "a", truncated: false };
    });
    const source = await open();
    await expect(source.sync(null, { signal: stop.signal })).rejects.toThrow("stopped");
    expect(extract).toHaveBeenCalledTimes(1);
  });
});

describe("pictures without text", () => {
  const noText = { text: "", truncated: false, noText: true } as const;

  test("one worth keeping gets a document saying what it is", async () => {
    write("trip.md", "---\ndate: 2026-02-03\n---\n![[a.png]]", "2026-02-04T00:00:00Z");
    write("a.png", "a");
    extract.mockResolvedValue(noText);
    const pictures = fakePictures();
    const gateway = await gatewayOf({ pictures });
    await gateway.sync();
    expect(gateway.texts).toEqual(['Picture attached to "trip" on 2026-02-03']);
    expect(gateway.infos("trip")[0]).toMatchObject({ extracted: false, reason: "no-text" });
    expect(pictures.considered[0]).toMatchObject({ read: "no-text" });
    // The line names the note, so it follows a rename without the picture being read.
    renameSync(join(vault, "trip.md"), join(vault, "journey.md"));
    await gateway.sync();
    expect(gateway.texts).toEqual(['Picture attached to "journey" on 2026-02-03']);
    expect(extract).toHaveBeenCalledTimes(1);
  });

  test("none for one turned down, or without a host for pictures", async () => {
    write("n.md", "![[a.png]]");
    write("a.png", "a");
    extract.mockResolvedValue(noText);
    for (const pictures of [fakePictures(() => false), undefined]) {
      const gateway = await gatewayOf({ pictures });
      await gateway.sync();
      expect(gateway.files).toEqual([]);
      expect(gateway.infos("n")[0]!.reason).toBe("no-text");
    }
  });

  test("a failed read describes it until its text is read", async () => {
    write("n.md", "![[a.png]]");
    write("a.png", "a");
    extract.mockResolvedValueOnce(null);
    const gateway = await gatewayOf({ pictures: fakePictures() });
    await gateway.sync();
    expect(gateway.texts[0]).toMatch(/^Picture attached/);
    now += 6 * MINUTE;
    await gateway.sync();
    expect(gateway.texts).toEqual(["text of a"]);
  });

  test("a video is handed over only while previews are kept", async () => {
    write("n.md", "![[clip.mp4]]");
    write("clip.mp4", "clip");
    const pictures = fakePictures();
    const gateway = await gatewayOf({ pictures });
    await gateway.sync();
    expect(pictures.considered).toEqual([]);
    gateway.use(await open({ pictures, includeVideoTypes: true }));
    await gateway.sync();
    expect(gateway.texts[0]).toMatch(/^Video attached/);
    expect(extract).not.toHaveBeenCalled();
  });
});

describe("a vault indexed before its files were read", () => {
  test("gets them without a resync, notes first and a bounded number each page", async () => {
    for (let i = 0; i < 210; i++) write(`notes/plain-${i}.md`, `Note ${i}`);
    for (let i = 0; i < 30; i++) {
      write(`files/${i}.txt`, `${i}`);
      write(`album-${i}.md`, `![[${i}.txt]]`);
    }
    const gateway = new Gateway(await open({ extractAttachment: undefined }));
    await gateway.sync();
    expect(gateway.stored.size).toBe(240);

    gateway.use(await open());
    const pages = await gateway.sync();
    const made = pages.map(
      (p) => p.documents.filter((d) => d.metadata.documentType === "attachment").length,
    );
    expect(made).toEqual([0, 25, 5]);
    expect(gateway.files).toHaveLength(30);
    // A note without files is looked at and not written again.
    expect(pages.flatMap((p) => p.documents).some((d) => d.title.startsWith("plain"))).toBe(false);
    for (const page of pages) expect(page.progress!.processed).toBeLessThanOrEqual(240);
    expect(pages.at(-1)!.progress!.processed).toBe(pages.at(-1)!.progress!.total);
    expect((await gateway.sync())[0]!.documents).toEqual([]);
  });

  test("deletions do not wait for the files", async () => {
    write("gone.md", "Gone");
    const gateway = await gatewayOf();
    await gateway.sync();
    rmSync(join(vault, "gone.md"));
    for (let i = 0; i < 30; i++) write(`${i}.txt`, `${i}`);
    write("n.md", Array.from({ length: 30 }, (_, i) => `![[${i}.txt]]`).join("\n"));
    const pages = await gateway.sync();
    expect(pages.map((p) => p.hasMore)).toEqual([true, false]);
    expect(pages[0]!.deletedExternalIds).toHaveLength(1);
    expect(gateway.files).toHaveLength(30);
  });
});

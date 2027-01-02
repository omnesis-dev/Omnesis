// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resolveAttachmentConfig, type AttachmentExtractFn } from "@omnesis/core";
import { canDenyFixtureReads, fakePictures, setFixtureMode } from "@omnesis/source-sdk/testing";
import { SyncError, type DocumentInput } from "@omnesis/types";
import { MAX_ATTACHMENTS_PER_SYNC, type AttachmentReading } from "./attachment-files.js";
import { AppleNotesSource } from "./notes.js";
import { AppleProvider } from "./provider.js";
import { appleNotesStateSpec } from "./state.js";
import { NoteStoreFixture, transcriptBlob } from "./testing/note-store-fixture.js";
import type { SyncResult } from "@omnesis/source-sdk";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const PDF = { pk: 200, id: "media-1", filename: "plan.pdf", generation: "1_gen" };
const UUID_PDF = "AAAAAAAA-0000-4000-8000-000000000009";
const PDF_PATH = "Media/media-1/1_gen/plan.pdf";

describe("files in Apple Notes", () => {
  let store: NoteStoreFixture;
  let provider: AppleProvider;
  let now: number;
  /** Reads a file's bytes as its text; "blank" holds none and "broken" cannot be read. */
  let extract: ReturnType<typeof vi.fn<AttachmentExtractFn>>;

  beforeEach(() => use(new NoteStoreFixture()));
  afterEach(async () => {
    await provider.disconnect();
    store.db.close();
    rmSync(store.dir, { recursive: true, force: true });
  });

  function use(fixture: NoteStoreFixture): void {
    store = fixture;
    provider = new AppleProvider({ notesDbPath: store.dbPath });
    now = Date.UTC(2026, 0, 5);
    extract = vi.fn<AttachmentExtractFn>(async (data) => {
      const text = Buffer.from(data).toString();
      if (text === "broken") return null;
      return text === "blank"
        ? { text: "", truncated: false, noText: true }
        : { text, truncated: false };
    });
  }

  function source(reading: Partial<AttachmentReading> | null = {}, dataCutoff?: string) {
    return new AppleNotesSource(provider, {
      sourceId: "apple-notes:tester@example.com",
      providerId: "apple:tester@example.com",
      dataCutoff,
      ...(reading
        ? {
            attachments: {
              config: resolveAttachmentConfig({}, { defaultEnabled: true }),
              extractAttachment: extract,
              now: () => now,
              ...reading,
            },
          }
        : {}),
    });
  }

  const ids = (result: SyncResult) => result.documents.map((d) => d.externalId);
  const child = (result: SyncResult, id: string): DocumentInput | undefined =>
    result.documents.find((d) => d.externalId.endsWith(`/att/${id}`));

  /** One note holding one PDF, whose file is present unless `content` is null. */
  function notePdf(content: string | null = "The floor plan."): void {
    store.note(1, "note-1", 1000, ["att-1"]);
    store.attach({ pk: 100, id: "att-1", uti: "com.adobe.pdf", note: 1, media: PDF });
    if (content !== null) store.file(PDF_PATH, content);
  }

  test.each([
    ["(untitled)", "PDF"],
    ["Lease", "Lease"],
  ])("a PDF Notes titles %s is named %s", async (title, name) => {
    store.note(1, "note-1", 1000, [UUID_PDF]);
    store.attach({
      pk: 100,
      id: UUID_PDF,
      uti: "com.apple.paper.doc.pdf",
      note: 1,
      pdfGeneration: "1_gen",
      title,
    });
    store.file(`FallbackPDFs/${UUID_PDF}/1_gen/FallbackPDF.pdf`, "The lease.");
    const result = await source().sync(null);
    expect(child(result, UUID_PDF)).toMatchObject({ title: name, content: "The lease." });
  });

  test("a file becomes a document of its note, and the note names it", async () => {
    notePdf();
    const result = await source().sync(null);

    expect(ids(result)).toEqual(["note-1", "note-1/att/att-1"]);
    expect(result.documents[0].content).toContain("[attachment: plan.pdf]");
    expect(child(result, "att-1")).toMatchObject({
      title: "plan.pdf",
      content: "The floor plan.",
      metadata: {
        documentType: "attachment",
        people: [{ role: "author", emails: ["tester@example.com"] }],
        extra: { parentExternalId: "note-1", mimeType: "application/pdf", sizeBytes: 15 },
      },
    });
    expect(result.presentExternalIds).toEqual(["note-1", "note-1/att/att-1"]);
    expect(result.issues).toEqual([]);
  });

  test("an unchanged file is not read again, nor its note sent again", async () => {
    notePdf();
    const first = await source().sync(null);
    const second = await source().sync(first.cursor);

    expect(extract).toHaveBeenCalledTimes(1);
    expect(second.documents).toEqual([]);
    expect(second.deletedExternalIds).toEqual([]);
    expect(second.presentExternalIds).toBeUndefined();
  });

  test("a file iCloud has not downloaded is read once it appears, with its note untouched", async () => {
    notePdf(null);
    const first = await source().sync(null);
    expect(ids(first)).toEqual(["note-1"]);
    // The note lists it, so a sibling Mac's document of it stays.
    expect(first.presentExternalIds).toContain("note-1/att/att-1");

    store.file(PDF_PATH, "The floor plan.");
    const second = await source().sync(first.cursor);
    expect(ids(second)).toEqual(["note-1", "note-1/att/att-1"]);
  });

  test("a file that leaves this Mac deletes nothing", async () => {
    notePdf();
    const first = await source().sync(null);
    rmSync(join(store.dir, "Accounts"), { recursive: true });
    const second = await source().sync({ ...first.cursor, lastSnapshotSignature: undefined });

    expect(second.documents).toEqual([]);
    expect(second.deletedExternalIds).toEqual([]);
    expect(second.presentExternalIds).toContain("note-1/att/att-1");
    expect(second.cursor.attachments).toEqual(first.cursor.attachments);
  });

  test("a replaced file is read again under the same document", async () => {
    notePdf();
    const first = await source().sync(null);
    store.run("UPDATE ZICCLOUDSYNCINGOBJECT SET ZGENERATION1 = '2_gen' WHERE Z_PK = 200");
    store.file("Media/media-1/2_gen/plan.pdf", "A new plan.");
    const second = await source().sync(first.cursor);

    expect(child(second, "att-1")?.content).toBe("A new plan.");
  });

  test("a new version without text does not leave the old text behind", async () => {
    notePdf();
    const first = await source().sync(null);
    store.file(PDF_PATH, "blank");
    const second = await source().sync(first.cursor);

    expect(child(second, "att-1")?.content).toBe('PDF attached to "Title of note-1" on 2001-01-01');
  });

  test("removing an attachment deletes its document; removing its note leaves that to the note", async () => {
    notePdf();
    store.note(2, "note-2", 2000);
    store.attach({
      pk: 101,
      id: "att-2",
      uti: "public.jpeg",
      note: 2,
      media: { pk: 201, id: "media-2", filename: "pic.jpg" },
    });
    store.file("Media/media-2/pic.jpg", "A sign.");
    const first = await source().sync(null);
    expect(child(first, "att-2")).toBeDefined();

    store.run("UPDATE ZICCLOUDSYNCINGOBJECT SET ZMARKEDFORDELETION = 1 WHERE Z_PK IN (100, 2)");
    const second = await source().sync(first.cursor);

    expect(second.deletedExternalIds).toEqual(["note-1/att/att-1"]);
    expect(second.presentExternalIds).toEqual(["note-1"]);
    expect(second.cursor.attachments).toBeUndefined();
  });

  test("a locked note's files are never read, and go when the note is locked", async () => {
    notePdf();
    const first = await source().sync(null);
    store.run("UPDATE ZICCLOUDSYNCINGOBJECT SET ZISPASSWORDPROTECTED = 1 WHERE Z_PK = 1");
    extract.mockClear();
    const locked = await source().sync(first.cursor);
    expect(locked.presentExternalIds).toEqual([]);

    store.file(PDF_PATH, "changed");
    expect((await source().sync(null)).documents).toEqual([]);
    expect(extract).not.toHaveBeenCalled();
  });

  test("notes indexed earlier get their files after an upgrade, a bounded number per sync", async () => {
    const total = MAX_ATTACHMENTS_PER_SYNC + 5;
    for (let i = 1; i <= total; i++) {
      store.note(i, `note-${i}`, i, [`att-${i}`]);
      const media = { pk: 2000 + i, id: `media-${i}`, filename: `file-${i}.txt` };
      store.attach({ pk: 1000 + i, id: `att-${i}`, uti: "public.plain-text", note: i, media });
      store.file(`Media/media-${i}/file-${i}.txt`, `Text ${i}`);
    }
    const before = await source(null).sync(null);
    expect(before.cursor).not.toHaveProperty("attachments");
    expect(before.documents[0].content).toContain("[attachment: att-1]");

    const first = await source().sync(before.cursor);
    expect(first.documents).toHaveLength(2 * MAX_ATTACHMENTS_PER_SYNC);
    // The latest edited notes come first.
    expect(ids(first).slice(0, 2)).toEqual([`note-${total}`, `note-${total}/att/att-${total}`]);
    expect(first.documents[0].content).toContain(`[attachment: file-${total}.txt]`);
    expect(appleNotesStateSpec.decode(first.cursor)).toEqual(first.cursor);

    const second = await source().sync(first.cursor);
    expect(second.documents).toHaveLength(10);
    expect((await source().sync(second.cursor)).documents).toEqual([]);
  });

  test("a file that cannot be read is tried again after a pause that grows", async () => {
    notePdf("broken");
    let result = await source().sync(null);
    expect(ids(result)).toEqual(["note-1"]);

    now += HOUR - 1;
    result = await source().sync(result.cursor);
    expect(extract).toHaveBeenCalledTimes(1);
    now += 1;
    result = await source().sync(result.cursor);
    expect(extract).toHaveBeenCalledTimes(2);
    now += HOUR;
    result = await source().sync(result.cursor);
    expect(extract).toHaveBeenCalledTimes(2);

    extract.mockResolvedValue({ text: "Readable now.", truncated: false });
    now += 7 * DAY;
    result = await source().sync(result.cursor);
    expect(child(result, "att-1")?.content).toBe("Readable now.");
  });

  test("an extractor that is out of reach costs the notes nothing and is reported", async () => {
    notePdf();
    extract.mockRejectedValueOnce(new SyncError("transient", "the reader is restarting"));
    const first = await source().sync(null);
    expect(ids(first)).toEqual(["note-1"]);
    expect(first.issues).toMatchObject([
      { code: "attachment-extraction-unavailable", kind: "transient", count: 1 },
    ]);
    const second = await source().sync(first.cursor);
    expect(child(second, "att-1")).toBeDefined();
    expect(second.issues).toEqual([]);
  });

  test("one failing file does not stop the others", async () => {
    notePdf();
    extract.mockRejectedValueOnce(new Error("damaged"));
    store.note(2, "note-2", 500);
    const media = { pk: 201, id: "media-2", filename: "list.txt" };
    store.attach({ pk: 101, id: "att-2", uti: "public.plain-text", note: 2, media });
    store.file("Media/media-2/list.txt", "Nails");
    const result = await source().sync(null);
    expect(child(result, "att-1")).toBeUndefined();
    expect(child(result, "att-2")?.content).toBe("Nails");
  });

  test.skipIf(!canDenyFixtureReads)(
    "a file macOS refuses is reported with what to do, and read once allowed",
    async () => {
      notePdf();
      const path = store.file(PDF_PATH, "The floor plan.");
      setFixtureMode(path, 0o000);
      const first = await source().sync(null);
      expect(ids(first)).toEqual(["note-1"]);
      expect(first.issues).toMatchObject([
        { code: "attachments-unreadable", kind: "permission", count: 1 },
      ]);
      expect(first.issues?.[0].remediation?.summary).toMatch(/full disk access/i);

      setFixtureMode(path, 0o600);
      const second = await source().sync(first.cursor);
      expect(child(second, "att-1")).toBeDefined();
      expect(second.issues).toEqual([]);
    },
  );

  test("a file over the size limit is left until the limit allows it", async () => {
    notePdf();
    const small = resolveAttachmentConfig({ attachmentMaxSizeBytes: 4 }, { defaultEnabled: true });
    const first = await source({ config: small }).sync(null);
    expect(ids(first)).toEqual(["note-1"]);
    const second = await source().sync(first.cursor);
    expect(child(second, "att-1")).toBeDefined();
  });

  test("nothing outside the Notes container is read", async () => {
    store.note(1, "note-1", 1000);
    const outside = `${store.dir}-outside`;
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "secret");
    try {
      const media = (n: number, filename: string) => ({ pk: 200 + n, id: `media-${n}`, filename });
      const climbing = `../../../../../${outside.split("/").pop()}/secret.txt`;
      store.attach({
        pk: 100,
        id: "a",
        uti: "public.plain-text",
        note: 1,
        media: media(1, climbing),
      });
      store.attach({
        pk: 101,
        id: "b",
        uti: "public.plain-text",
        note: 1,
        media: media(2, "x.txt"),
      });
      store.attach({
        pk: 102,
        id: "../b",
        uti: "public.plain-text",
        note: 1,
        media: media(3, "y.txt"),
      });
      store.file("Media/media-1/keep", "x");
      const link = store.file("Media/media-2/x.txt", "x");
      rmSync(link);
      symlinkSync(join(outside, "secret.txt"), link);
      store.file("Media/media-3/y.txt", "y");

      expect(ids(await source().sync(null))).toEqual(["note-1"]);
      expect(extract).not.toHaveBeenCalled();
    } finally {
      rmSync(outside, { recursive: true });
    }
  });

  test("an aborted sync rejects", async () => {
    notePdf();
    const abort = new AbortController();
    extract.mockImplementation(async () => {
      abort.abort(new Error("stopped"));
      throw new Error("interrupted");
    });
    await expect(source().sync(null, { signal: abort.signal })).rejects.toThrow("stopped");
  });

  test("files of notes older than the cutoff are named but not read", async () => {
    notePdf();
    const result = await source({}, "2020-01-01T00:00:00.000Z").sync(null);
    expect(result.documents).toEqual([]);
    expect(result.presentExternalIds).toEqual(["note-1", "note-1/att/att-1"]);
    expect(extract).not.toHaveBeenCalled();
  });

  test("without an extractor nothing differs, and documents made earlier stay listed", async () => {
    notePdf();
    const plain = await source(null).sync(null);
    expect(ids(plain)).toEqual(["note-1"]);
    expect(plain.documents[0].content).toContain("[attachment: att-1]");
    expect(plain.presentExternalIds).toEqual(["note-1"]);
    expect(plain.issues).toEqual([]);

    const read = await source().sync(null);
    const after = await source(null).sync({ ...read.cursor, lastSnapshotSignature: undefined });
    expect(after.presentExternalIds).toEqual(["note-1", "note-1/att/att-1"]);
    expect(after.cursor.attachments).toEqual(read.cursor.attachments);
  });

  test("a store without files gives the same result with and without an extractor", async () => {
    store.note(1, "note-1", 1000);
    const withReader = await source().sync(null);
    const without = await source(null).sync(null);
    expect(withReader.documents).toEqual(without.documents);
    expect(withReader.cursor.lastSnapshotSignature).toBe(without.cursor.lastSnapshotSignature);
  });

  test("a picture without text gets a description where the host asks for one", async () => {
    store.note(1, "note-1", 1000);
    const media = { pk: 200, id: "media-1", filename: "beach.jpg" };
    store.attach({ pk: 100, id: "att-1", uti: "public.jpeg", note: 1, media });
    store.file("Media/media-1/beach.jpg", "blank");
    const pictures = fakePictures();
    const result = await source({ pictures }).sync(null);
    expect(pictures.considered.map((p) => p.externalId)).toEqual(["note-1/att/att-1"]);
    expect(child(result, "att-1")?.content).toMatch(/^Picture attached to "Title of note-1"/);
    expect((await source().sync(null)).documents).toHaveLength(1);
  });

  describe("scans and drawings", () => {
    const UUID = "BBBBBBBB-0000-4000-8000-000000000001";

    test.each([
      ["a generation folder", `FallbackPDFs/${UUID}/3_gen/FallbackPDF.pdf`, "3_gen"],
      ["a flat file", `FallbackPDFs/${UUID}.pdf`, undefined],
      ["the container's root", `/FallbackPDFs/${UUID}.pdf`, undefined],
    ])("a scan is read from its PDF in %s", async (_where, path, pdfGeneration) => {
      store.note(1, "note-1", 1000, [UUID]);
      store.attach({ pk: 100, id: UUID, uti: "com.apple.paper.doc.scan", note: 1, pdfGeneration });
      store.file(path, "Receipt");
      const result = await source().sync(null);
      expect(child(result, UUID)).toMatchObject({ title: "Scan", content: "Receipt" });
      expect(result.documents[0].content).toContain("[attachment: Scan]");
    });

    test.each([
      ["FallbackImage.png", "image/png"],
      ["FallbackImage.jpeg", "image/jpeg"],
    ])("a drawing is read from %s", async (name, mimeType) => {
      store.note(1, "note-1", 1000);
      const row = { pk: 100, id: UUID, uti: "com.apple.paper", note: 1 };
      store.attach({ ...row, imageGeneration: "1_gen" });
      store.file(`FallbackImages/${UUID}/1_gen/${name}`, "Sketch");
      await source().sync(null);
      expect(extract.mock.calls.map((call) => call[1])).toEqual([mimeType]);
    });

    test("with no rendering named, the largest thumbnail stands in", async () => {
      store.note(1, "note-1", 1000);
      store.attach({ pk: 100, id: UUID, uti: "com.apple.drawing.2", note: 1 });
      store.file(`Previews/${UUID}-1-192x144-0.png`, "small");
      store.file(`Previews/${UUID}-1-768x768-0/1_x/Preview.png`, "old large");
      store.file(`Previews/${UUID}-1-768x768-0/2_x/Preview.png`, "large");
      expect(child(await source().sync(null), UUID)?.content).toBe("large");
    });

    test("a thumbnail is not read in place of a rendering another Mac may hold", async () => {
      store.note(1, "note-1", 1000);
      const row = { pk: 100, id: UUID, uti: "com.apple.paper.doc.scan", note: 1 };
      store.attach({ ...row, pdfGeneration: "1_gen" });
      store.file(`Previews/${UUID}-1-768x768-0.png`, "page one");
      expect(ids(await source().sync(null))).toEqual(["note-1"]);
    });

    test("each page of an older scan is a document, and the gallery is none", async () => {
      store.note(1, "note-1", 1000, ["gallery"]);
      store.attach({ pk: 100, id: "gallery", uti: "com.apple.notes.gallery", note: 1 });
      for (const n of [1, 2]) {
        const media = { pk: 200 + n, id: `media-${n}`, filename: `page ${n}.jpg` };
        store.attach({ pk: 100 + n, id: `page-${n}`, uti: "public.jpeg", parent: 100, media });
        store.file(`Media/media-${n}/page ${n}.jpg`, `Page ${n}`);
      }
      const result = await source().sync(null);
      expect(ids(result)).toEqual(["note-1", "note-1/att/page-1", "note-1/att/page-2"]);
    });
  });

  test("tables and link cards are not files", async () => {
    store.note(1, "note-1", 1000);
    store.attach({ pk: 100, id: "table", uti: "com.apple.notes.table", note: 1 });
    store.attach({ pk: 101, id: "card", uti: "public.url", note: 1 });
    expect((await source().sync(null)).presentExternalIds).toEqual(["note-1"]);
  });

  describe("recordings", () => {
    const words = [
      [
        { text: " tiles", at: 1.2 },
        { text: "Order", at: 0.1 },
        { text: ".", at: 1.9 },
      ],
      [{ text: "Call back", at: 0 }],
    ];

    function recording(transcript?: Buffer): void {
      store.note(1, "note-1", 1000, ["rec"]);
      const row = { pk: 100, id: "rec", uti: "com.apple.m4a-audio", note: 1, title: "Site visit" };
      store.attach({ ...row, transcript });
      const media = { pk: 200, id: "media-1", filename: "take.m4a" };
      store.attach({ pk: 101, id: "take", uti: "public.mpeg-4-audio", parent: 100, media });
    }

    test("the transcript Notes stored is used, though the audio is not here or not transcribed", async () => {
      recording(transcriptBlob(words));
      const result = await source().sync(null);
      expect(ids(result)).toEqual(["note-1", "note-1/att/rec"]);
      expect(child(result, "rec")).toMatchObject({
        title: "Site visit",
        content: "Order tiles.\n\nCall back",
      });
      expect(extract).not.toHaveBeenCalled();
    });

    test("a transcript that arrives later is noticed", async () => {
      recording();
      const first = await source().sync(null);
      expect(ids(first)).toEqual(["note-1"]);
      store.db
        .prepare("UPDATE ZICCLOUDSYNCINGOBJECT SET ZMERGEABLEDATA1 = ? WHERE Z_PK = 100")
        .run(transcriptBlob(words));
      expect(child(await source().sync(first.cursor), "rec")).toBeDefined();
    });

    test("audio without a readable transcript is transcribed when the host offers it", async () => {
      recording(Buffer.from("not a transcript"));
      store.file("Media/media-1/take.m4a", "Spoken words");
      const off = await source().sync(null);
      expect(ids(off)).toEqual(["note-1"]);
      const config = resolveAttachmentConfig({}, { defaultEnabled: true, includeAudioTypes: true });
      const on = await source({ config }).sync(off.cursor);
      expect(child(on, "rec")?.content).toBe("Spoken words");
    });

    test("the takes of one recording are one document", async () => {
      recording();
      const media = { pk: 201, id: "media-2", filename: "take 2.m4a" };
      store.attach({ pk: 102, id: "take-2", uti: "public.mpeg-4-audio", parent: 100, media });
      store.file("Media/media-1/take.m4a", "First");
      const config = resolveAttachmentConfig({}, { defaultEnabled: true, includeAudioTypes: true });
      const half = await source({ config }).sync(null);
      expect(ids(half)).toEqual(["note-1"]);
      store.file("Media/media-2/take 2.m4a", "Second");
      const both = await source({ config }).sync(half.cursor);
      expect(ids(both)).toEqual(["note-1", "note-1/att/rec"]);
      expect(child(both, "rec")?.content).toBe("First\n\nSecond");
    });
  });

  test("an older store, without the columns newer ones added, is still read", async () => {
    await provider.disconnect();
    store.db.close();
    rmSync(store.dir, { recursive: true, force: true });
    use(new NoteStoreFixture({ legacy: true }));
    store.note(1, "note-1", 1000);
    const media = { pk: 200, id: "media-1", filename: "plan.pdf" };
    store.attach({ pk: 100, id: "att-1", uti: "com.adobe.pdf", note: 1, media });
    store.file("/Media/media-1/plan.pdf", "The floor plan.");
    expect(child(await source().sync(null), "att-1")?.content).toBe("The floor plan.");
  });

  test("a store whose attachments cannot be understood keeps its notes and deletes nothing", async () => {
    notePdf();
    const first = await source().sync(null);
    store.run("UPDATE Z_PRIMARYKEY SET Z_NAME = 'ICSomething' WHERE Z_NAME = 'ICAttachment'");
    const second = await source().sync({ ...first.cursor, lastSnapshotSignature: undefined });
    expect(second.deletedExternalIds).toEqual([]);
    expect(second.presentExternalIds).toEqual(["note-1", "note-1/att/att-1"]);
  });

  test("a file touched without a new size is noticed", async () => {
    notePdf("Plan A");
    const first = await source().sync(null);
    const path = store.file(PDF_PATH, "Plan B");
    utimesSync(path, new Date(now), new Date(now));
    expect(child(await source().sync(first.cursor), "att-1")?.content).toBe("Plan B");
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  MAX_DOCUMENTS_PER_FILE,
  PictureDesk,
  type KeptCopies,
  type PictureDeskOptions,
} from "./picture-desk.js";
import { PictureLedger } from "./picture-ledger.js";
import { PreviewOutbox } from "./preview-outbox.js";
import type { PictureRendering, PictureShape } from "@omnesis/attachments";
import type {
  AttachedPicture,
  DocumentPreviewOffer,
  DocumentPreviewOutcome,
  DocumentPreviewUpload,
} from "@omnesis/source-sdk";

const PHOTO: PictureShape = { width: 1600, height: 1200, animated: false };
const COPY_BYTES = 1000;
const NOTHING: KeptCopies = { pictures: false, stills: false };
const EVERYTHING: KeptCopies = { pictures: true, stills: true };

/** Decodes everything to the shape it is told, and counts. */
function fakeRenderer(answer: PictureShape | "undecodable" | "unavailable" | Error = PHOTO) {
  const state = { answer, renders: 0 };
  return {
    state,
    render: (
      _data: Uint8Array,
      wanted: (shape: PictureShape) => boolean = () => true,
    ): Promise<PictureRendering> => {
      state.renders++;
      const now = state.answer;
      if (now instanceof Error) return Promise.reject(now);
      if (typeof now === "string") return Promise.resolve({ kind: now });
      return Promise.resolve({
        kind: "decoded",
        shape: now,
        copy: wanted(now)
          ? {
              contentType: "image/jpeg",
              width: 768,
              height: 576,
              capturedAt: "2026-03-04T08:12:00.000Z",
              bytes: new Uint8Array(COPY_BYTES),
            }
          : null,
      });
    },
  };
}

/** A sink whose offers settle when the test says so. */
function manualSink() {
  const offers: (DocumentPreviewOffer & { settle(outcome: DocumentPreviewOutcome): void })[] = [];
  return {
    offers,
    offer: (offer: DocumentPreviewOffer) =>
      new Promise<DocumentPreviewOutcome>((settle) => {
        offers.push({ ...offer, settle });
      }),
  };
}

function picture(
  externalId: string,
  over: Partial<AttachedPicture> & { fill?: number; bytes?: number } = {},
): AttachedPicture {
  const { fill = externalId.length, bytes = 20_000, ...rest } = over;
  return {
    externalId,
    data: new Uint8Array(bytes).fill(fill),
    mimeType: "image/jpeg",
    read: "no-text",
    ...rest,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("PictureDesk", () => {
  let dir: string;
  let ledgerPath: string;
  const open: PictureDesk[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-pictures-"));
    ledgerPath = join(dir, "pictures-acme-chat.db");
  });
  /** Outboxes a test made, closed with their sources' desks. */
  const outboxes: PreviewOutbox[] = [];

  afterEach(() => {
    for (const desk of open.splice(0)) desk.close();
    for (const outbox of outboxes.splice(0)) outbox.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function desk(options: Partial<PictureDeskOptions> = {}) {
    const sink = manualSink();
    const renderer = fakeRenderer();
    const made = new PictureDesk({ sink, renderer, ledgerPath, ...options });
    open.push(made);
    return { desk: made, sink, renderer };
  }

  test("a photo without text gets a document and its copy is offered", async () => {
    const { desk: pictures, sink } = desk();
    expect(await pictures.consider(picture("chat/1/att/a"))).toBe(true);
    expect(pictures.isDescribed("chat/1/att/a")).toBe(true);
    expect(sink.offers.map((offer) => offer.externalId)).toEqual(["chat/1/att/a"]);
    expect((await sink.offers[0]!.render())?.bytes.byteLength).toBe(COPY_BYTES);
    // Windows keeps no POSIX mode bits; there the record has its directory's access rules.
    if (process.platform !== "win32") expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
  });

  test("a photo with text needs no document but still offers its copy", async () => {
    const { desk: pictures, sink } = desk();
    expect(await pictures.consider(picture("a", { read: "text" }))).toBe(false);
    expect(pictures.isDescribed("a")).toBe(false);
    expect(sink.offers).toHaveLength(1);
  });

  test("anything but a picture is left alone", async () => {
    const { desk: pictures, renderer } = desk();
    expect(await pictures.consider(picture("a", { mimeType: "application/pdf" }))).toBe(false);
    expect(await pictures.consider(picture("b", { mimeType: "image/svg+xml" }))).toBe(false);
    expect(renderer.state.renders).toBe(0);
  });

  test("decoration gets neither, and a tiny file is not even decoded", async () => {
    const { desk: pictures, sink, renderer } = desk();
    expect(await pictures.consider(picture("pixel", { bytes: 400 }))).toBe(false);
    expect(await pictures.consider(picture("logo", { inline: true, bytes: 30_000 }))).toBe(false);
    expect(renderer.state.renders).toBe(0);
    for (const shape of [
      { width: 180, height: 180, animated: false },
      { width: 900, height: 60, animated: false },
      { width: 480, height: 480, animated: true },
    ]) {
      renderer.state.answer = shape;
      expect(await pictures.consider(picture(`p${shape.width}`, { fill: shape.width }))).toBe(
        false,
      );
    }
    expect(sink.offers).toHaveLength(0);
  });

  test("the same file keeps its first documents only, and any text it holds stays", async () => {
    const { desk: pictures, sink } = desk({ storedDocuments: (ids) => Promise.resolve(ids) });
    const kept = [];
    for (let i = 0; i < 6; i++) {
      kept.push(await pictures.consider(picture(`forward-${i}`, { fill: 7 })));
    }
    expect(kept).toEqual([true, true, true, false, false, false]);
    expect(sink.offers).toHaveLength(MAX_DOCUMENTS_PER_FILE);
    // Rendering the items again changes no decision, whatever the order.
    expect(await pictures.consider(picture("forward-5", { fill: 7 }))).toBe(false);
    expect(await pictures.consider(picture("forward-0", { fill: 7 }))).toBe(true);
    expect(await pictures.consider(picture("other", { fill: 8 }))).toBe(true);
  });

  test("a real photo is never a repeat, however often it is sent", async () => {
    const { desk: pictures } = desk({ storedDocuments: (ids) => Promise.resolve(ids) });
    const photo = { fill: 7, bytes: 400_000 };
    for (let i = 0; i < 5; i++) {
      expect(await pictures.consider(picture(`forward-${i}`, photo))).toBe(true);
    }
    // Shown in a message's body, the same bytes may be a signature.
    expect(await pictures.consider(picture("signature", { ...photo, inline: true }))).toBe(false);
  });

  test("messages that moved keep their picture, whichever folder is read first", async () => {
    const stored = new Set<string>();
    const { desk: pictures } = desk({
      storedDocuments: (ids) => Promise.resolve(ids.filter((id) => stored.has(id))),
    });
    const inbox = ["inbox-1", "inbox-2", "inbox-3"];
    for (const id of inbox) expect(await pictures.consider(picture(id, { fill: 7 }))).toBe(true);
    // All on one page, not yet written: they count, and nobody asks for them.
    expect(await pictures.consider(picture("inbox-4", { fill: 7 }))).toBe(false);
    for (const id of inbox) stored.add(id);
    pictures.endPage();
    expect(await pictures.consider(picture("inbox-5", { fill: 7 }))).toBe(false);

    // The old folder's copies are gone, so the archive's take their place.
    stored.clear();
    for (const id of ["archive-1", "archive-2", "archive-3"]) {
      expect(await pictures.consider(picture(id, { fill: 7 }))).toBe(true);
    }
    expect(pictures.isDescribed("inbox-1")).toBe(false);
  });

  test("a gateway that cannot say what it holds refuses no picture", async () => {
    const { desk: pictures } = desk({
      storedDocuments: () => Promise.reject(new Error("offline")),
    });
    for (let i = 0; i < 5; i++) {
      expect(await pictures.consider(picture(`p${i}`, { fill: 7 }))).toBe(true);
      pictures.endPage();
    }
    expect(pictures.isDescribed("p0")).toBe(true);
  });

  test("a picture whose decode took the process down twice is kept, not decoded again", async () => {
    const crashing = () => {
      const sink = manualSink();
      let renders = 0;
      const made = new PictureDesk({
        sink,
        ledgerPath,
        renderer: {
          render: () => {
            renders++;
            return new Promise<PictureRendering>(() => {});
          },
        },
      });
      return { made, renders: () => renders };
    };
    // The process dies mid-decode: nothing is closed, and a new one starts.
    // What a dead process held is let go of only once the test is over.
    for (let i = 0; i < 2; i++) {
      const run = crashing();
      void run.made.consider(picture("mail-1", { fill: 7 }));
      await settle();
      expect(run.renders()).toBe(1);
      open.push(run.made);
    }
    const { desk: pictures, sink, renderer } = desk();
    expect(await pictures.consider(picture("mail-1", { fill: 7 }))).toBe(true);
    // The same file elsewhere is the same danger.
    expect(await pictures.consider(picture("mail-2", { fill: 7 }))).toBe(true);
    expect(renderer.state.renders).toBe(0);
    expect(sink.offers).toHaveLength(0);
    expect(await pictures.consider(picture("mail-3", { fill: 8 }))).toBe(true);
    expect(renderer.state.renders).toBe(1);

    pictures.beginSync(true);
    await pictures.consider(picture("mail-1", { fill: 7 }));
    expect(renderer.state.renders).toBe(2);
  });

  test("a stop in the middle of a decode does not count against the picture", async () => {
    for (let i = 0; i < 3; i++) {
      const { desk: pictures } = desk({
        renderer: { render: () => new Promise<PictureRendering>(() => {}) },
      });
      void pictures.consider(picture("a"));
      await settle();
      pictures.close();
    }
    const { desk: pictures, renderer } = desk();
    await pictures.consider(picture("a"));
    expect(renderer.state.renders).toBe(1);
  });

  test("a picture nothing can decode keeps its document and has no copy", async () => {
    const { desk: pictures, sink, renderer } = desk();
    renderer.state.answer = "undecodable";
    expect(await pictures.consider(picture("a"))).toBe(true);
    expect(await pictures.consider(picture("a"))).toBe(true);
    expect(renderer.state.renders).toBe(1);
    expect(sink.offers).toHaveLength(0);
  });

  test("a missing or slow decoder leaves the copy wanted", async () => {
    const { desk: pictures, sink, renderer } = desk();
    renderer.state.answer = "unavailable";
    expect(await pictures.consider(picture("a"))).toBe(true);
    renderer.state.answer = new Error("too slow");
    expect(await pictures.consider(picture("a"))).toBe(true);
    expect(sink.offers).toHaveLength(0);
    renderer.state.answer = PHOTO;
    expect(await pictures.consider(picture("a"))).toBe(true);
    expect(sink.offers).toHaveLength(1);
  });

  test("a stored copy is not made again, across a restart; a new file is", async () => {
    const first = desk();
    await first.desk.consider(picture("a"));
    first.sink.offers[0]!.settle("stored");
    await settle();
    first.desk.close();

    const second = desk();
    expect(second.desk.isDescribed("a")).toBe(true);
    expect(await second.desk.consider(picture("a"))).toBe(true);
    expect(second.renderer.state.renders).toBe(0);
    expect(await second.desk.consider(picture("a", { fill: 99 }))).toBe(true);
    expect(second.sink.offers).toHaveLength(1);
  });

  test("a deferred copy is offered again at the next sync without being made again", async () => {
    const { desk: pictures, sink, renderer } = desk();
    await pictures.consider(picture("a"));
    sink.offers[0]!.settle("deferred");
    await settle();
    // Seen again in the meantime: the copy in hand serves.
    await pictures.consider(picture("a"));
    expect(renderer.state.renders).toBe(1);
    pictures.beginSync(false);
    expect(sink.offers.map((offer) => offer.externalId)).toEqual(["a", "a"]);
    pictures.beginSync(false);
    expect(sink.offers).toHaveLength(2);
  });

  test("a resync makes every copy again and keeps what was decided", async () => {
    const { desk: pictures, sink, renderer } = desk();
    await pictures.consider(picture("a"));
    sink.offers[0]!.settle("stored");
    await settle();
    pictures.beginSync(true);
    expect(pictures.isDescribed("a")).toBe(true);
    await pictures.consider(picture("a"));
    expect(renderer.state.renders).toBe(2);
    expect(sink.offers).toHaveLength(2);
  });

  test("a failed read describes a picture only where that replaces no stored text", async () => {
    const stored = ["had-text"];
    const { desk: pictures } = desk({
      storedDocuments: (ids) => Promise.resolve(stored.filter((id) => ids.includes(id))),
    });
    expect(await pictures.consider(picture("had-text", { read: "failed" }))).toBe(false);
    expect(await pictures.consider(picture("new", { read: "failed" }))).toBe(true);
    stored.push("new");
    expect(await pictures.consider(picture("new", { read: "failed" }))).toBe(true);

    const unreachable = desk({
      ledgerPath: join(dir, "other.db"),
      storedDocuments: () => Promise.reject(new Error("offline")),
    });
    expect(await unreachable.desk.consider(picture("x", { read: "failed" }))).toBe(false);
  });

  test("copies that wait are bounded, the oldest waiting ones giving way", async () => {
    const { desk: pictures, sink } = desk({ maxHeldBytes: 2 * COPY_BYTES });
    await pictures.consider(picture("a", { fill: 1 }));
    await pictures.consider(picture("b", { fill: 2 }));
    // Both are on their way: a third has no room, but keeps its document.
    expect(await pictures.consider(picture("c", { fill: 3 }))).toBe(true);
    expect(sink.offers).toHaveLength(2);
    sink.offers[0]!.settle("deferred");
    await settle();
    await pictures.consider(picture("d", { fill: 4 }));
    expect(sink.offers.map((offer) => offer.externalId)).toEqual(["a", "b", "d"]);
  });

  test("switched off, nothing new is kept and what has a document keeps it", async () => {
    const { desk: pictures, sink, renderer } = desk();
    await pictures.consider(picture("a"));
    pictures.setSaving(NOTHING);
    expect(await pictures.consider(picture("a"))).toBe(true);
    expect(pictures.isDescribed("a")).toBe(true);
    expect(await pictures.consider(picture("b"))).toBe(false);
    expect(renderer.state.renders).toBe(1);
    pictures.beginSync(false);
    expect(sink.offers).toHaveLength(1);
  });

  test("switched off from the start, it leaves nothing on disk", async () => {
    const { desk: pictures } = desk({ saving: NOTHING });
    pictures.beginSync(true);
    expect(await pictures.consider(picture("a"))).toBe(false);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  describe("videos and PDFs", () => {
    const pdf = (id: string, over: Parameters<typeof picture>[1] = {}) =>
      picture(id, { mimeType: "application/pdf", ...over });

    test("are kept only when the owner asked for them, whatever holds for pictures", async () => {
      const { desk: pictures, sink } = desk({ saving: EVERYTHING });
      expect(await pictures.consider(pdf("a", { read: "text" }))).toBe(false);
      expect(await pictures.consider(pdf("b", { mimeType: "video/mp4" }))).toBe(true);
      expect(sink.offers.map((offer) => offer.externalId)).toEqual(["a", "b"]);

      pictures.setSaving({ pictures: true, stills: false });
      expect(await pictures.consider(pdf("c"))).toBe(false);
      expect(await pictures.consider(picture("d"))).toBe(true);
      // The video already has a document, and keeps it.
      expect(await pictures.consider(pdf("b", { mimeType: "video/mp4" }))).toBe(true);
      expect(sink.offers.map((offer) => offer.externalId)).toEqual(["a", "b", "d"]);
    });

    test("are never taken for decoration, however small or often sent", async () => {
      const { desk: pictures, sink, renderer } = desk({ saving: EVERYTHING });
      renderer.state.answer = { width: 60, height: 40, animated: false };
      const ids = Array.from({ length: MAX_DOCUMENTS_PER_FILE + 2 }, (_, n) => `copy-${n}`);
      for (const id of ids) {
        expect(await pictures.consider(pdf(id, { fill: 7, bytes: 900, inline: true }))).toBe(true);
      }
      expect(sink.offers).toHaveLength(ids.length);
    });

    test.each(["undecodable", "unavailable"] as const)(
      "that are %s here get no document, since a preview is all it would be for",
      async (answer) => {
        const { desk: pictures, sink, renderer } = desk({ saving: EVERYTHING });
        renderer.state.answer = answer;
        expect(await pictures.consider(pdf("a"))).toBe(false);
        expect(await pictures.consider(pdf("a"))).toBe(false);
        expect(sink.offers).toHaveLength(0);
        // A picture is worth one all the same.
        expect(await pictures.consider(picture("photo"))).toBe(true);
      },
    );

    test("stop waiting once the owner turns them off, and pictures go on", async () => {
      const { desk: pictures, sink } = desk({ saving: EVERYTHING });
      await pictures.consider(pdf("a"));
      await pictures.consider(picture("photo"));
      for (const offer of sink.offers) offer.settle("deferred");
      await settle();
      expect(pictures.unsent()).toEqual(["a", "photo"]);
      pictures.setSaving({ pictures: true, stills: false });
      expect(pictures.unsent()).toEqual(["photo"]);
    });
  });

  test("a record that cannot be opened costs memory of it, not pictures", async () => {
    writeFileSync(ledgerPath, "this is not a database, and is longer than a header".repeat(4));
    const { desk: pictures, sink } = desk();
    expect(await pictures.consider(picture("a"))).toBe(true);
    expect(sink.offers).toHaveLength(1);
  });

  describe("a record damaged after it was opened once", () => {
    beforeEach(() => {
      const ledger = new PictureLedger(ledgerPath);
      for (let i = 0; i < 2000; i++) {
        ledger.put({
          externalId: `chat/${i}/att/photo`,
          contentHash: `${i}`.padStart(64, "0"),
          verdict: "kept",
          described: true,
          copy: "stored",
        });
      }
      ledger.close();
      // Every page but the first is garbage, so the file opens and then fails.
      const bytes = readFileSync(ledgerPath);
      writeFileSync(ledgerPath, bytes.fill(0xaa, 4096));
    });

    test("is not a picture's problem while the source renders an item", () => {
      const { desk: pictures } = desk();
      expect(pictures.isDescribed("chat/1500/att/photo")).toBe(false);
    });

    test("does not stop a sync from starting, and is replaced", async () => {
      const { desk: pictures } = desk();
      expect(() => pictures.beginSync(true)).not.toThrow();
      expect(await pictures.consider(picture("a"))).toBe(true);
      pictures.close();
      expect(desk().desk.isDescribed("a")).toBe(true);
    });

    test("does not matter once small copies are switched off", async () => {
      const { desk: pictures } = desk({ saving: NOTHING });
      expect(await pictures.consider(picture("chat/1500/att/photo"))).toBe(false);
    });

    test("does not cost a new picture its document", async () => {
      const { desk: pictures } = desk();
      expect(await pictures.consider(picture("a"))).toBe(true);
    });
  });

  test("the outbox keeps one desk per source, sends after the page, and forgets it whole", async () => {
    const uploads: DocumentPreviewUpload[] = [];
    const outbox = new PreviewOutbox({
      uploader: {
        putDocumentPreview: (upload) => {
          uploads.push(upload);
          return Promise.resolve({ outcome: "stored" });
        },
      },
      renderer: fakeRenderer(),
    });
    outboxes.push(outbox);
    const source = {
      sourceId: "acme-chat:maya@example.com",
      providerId: "acme:maya@example.com",
      ledgerPath,
      saving: { pictures: true, stills: false },
    };
    const pictures = outbox.picturesFor(source);
    expect(outbox.picturesFor(source)).toBe(pictures);

    outbox.begin(source.sourceId, { fromStart: true });
    await pictures.consider(picture("a"));
    await settle();
    expect(uploads).toHaveLength(0);
    // The page was refused: the copy waits, and goes with the next one.
    outbox.drop(source.sourceId);
    await settle();
    outbox.begin(source.sourceId, { fromStart: false });
    outbox.release(source.sourceId);
    await settle();
    await settle();
    expect(uploads).toEqual([
      expect.objectContaining({
        sourceId: source.sourceId,
        providerId: source.providerId,
        externalId: "a",
        contentType: "image/jpeg",
      }),
    ]);

    outbox.forget(source.sourceId);
    expect(existsSync(ledgerPath)).toBe(false);
    expect(await pictures.consider(picture("b"))).toBe(false);
  });

  test("a collector that stops mid-decode closes its pictures, and the decode does not count", async () => {
    const source = {
      sourceId: "acme-chat:maya@example.com",
      providerId: "acme:maya@example.com",
      ledgerPath,
      saving: { pictures: true, stills: false },
    };
    for (let i = 0; i < 3; i++) {
      const outbox = new PreviewOutbox({
        uploader: { putDocumentPreview: () => Promise.resolve({ outcome: "stored" }) },
        renderer: { render: () => new Promise<PictureRendering>(() => {}) },
      });
      void outbox.picturesFor(source).consider(picture("a"));
      await settle();
      outbox.close();
    }
    const { desk: pictures, renderer } = desk();
    await pictures.consider(picture("a"));
    expect(renderer.state.renders).toBe(1);
  });

  test("settling a page neither waits for nor counts a copy of an earlier page", async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    const outbox = new PreviewOutbox({
      uploader: {
        putDocumentPreview: async ({ externalId }) =>
          externalId === "stuck" ? { outcome: "transient", reason: "busy" } : { outcome: "stored" },
      },
      renderer: fakeRenderer(),
      retries: 0,
    });
    outboxes.push(outbox);
    const source = {
      sourceId: "acme-chat:maya@example.com",
      providerId: "acme:maya@example.com",
      ledgerPath,
      saving: { pictures: true, stills: false },
    };
    const pictures = outbox.picturesFor(source);
    const signal = new AbortController().signal;

    await pictures.consider(picture("stuck"));
    expect(await outbox.settlePage(source.sourceId, signal)).toEqual({
      stored: [],
      deferred: ["stuck"],
    });
    void outbox.sinkFor(source).offer({ externalId: "slow", render: () => slow.then(() => null) });
    outbox.release(source.sourceId);
    // The next sync offers the stuck copy again, on the page it starts with.
    outbox.begin(source.sourceId, { fromStart: false });
    await pictures.consider(picture("fresh"));
    expect(await outbox.settlePage(source.sourceId, signal)).toEqual({
      stored: ["fresh"],
      deferred: [],
    });
    expect(await outbox.settlePage(source.sourceId, signal)).toEqual({ stored: [], deferred: [] });
    release();
  });
});

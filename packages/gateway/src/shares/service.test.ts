// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { directWriteGate } from "../write-gate.js";
import { getNoteEntry, deleteNoteEntry } from "../sources/omnesis-notes/storage.js";
import { shareMetadata } from "../http/schemas/notes.js";
import { resolveFfmpegPath } from "../transcribe/audio-decode.js";
import { processLauncher } from "../process-launcher/index.js";
import { ShareService, type ShareDeps } from "./service.js";
import { readItems } from "./storage.js";
import { ShareStaging } from "./staging.js";
import type { DocumentInput } from "@omnesis/types";

let cacheDir: string;
let db: ReturnType<typeof createFreshTestDatabase>;
let service: ShareService;
let docs: Map<string, DocumentInput>;
let id: string;
function start(options: Partial<ShareDeps> = {}) {
  service = new ShareService({
    cacheDir,
    db,
    writer: directWriteGate(db),
    project: vi.fn(),
    ingest: async (rows) => {
      for (const doc of rows) docs.set(doc.externalId, doc);
    },
    remove: async (ids) => {
      for (const key of ids) docs.delete(key);
    },
    ...options,
  });
}
function note(items: unknown[], extra: Record<string, unknown> = {}) {
  return shareMetadata.parse({
    id,
    capturedAt: "2026-02-03T15:00:00Z",
    surface: "ios-share",
    items,
    ...extra,
  });
}
const photo = { kind: "file", name: "board.png", mimeType: "image/png" };
const link = { kind: "url", url: "https://example.org/manual", enrich: "full" };
const text = { kind: "text", text: "A selected passage" };
const data = () =>
  new Map([
    [
      0,
      new File(
        [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), "temporary pixels"],
        "board.png",
      ),
    ],
  ]);
beforeEach(async () => {
  id = randomUUID();
  cacheDir = await mkdtemp(join(tmpdir(), "omnesis-test-"));
  db = createFreshTestDatabase(join(cacheDir, "test.db"));
  docs = new Map();
});
afterEach(async () => {
  await service?.dispose();
  db.close();
  await rm(cacheDir, { force: true, recursive: true });
});

test("the encrypted spool resumes after interrupted OCR and no pixels or keys remain after extraction", async () => {
  const hold = Promise.withResolvers<void>();
  const ocr = vi.fn(async () => {
    await hold.promise;
    return { text: "first" };
  });
  start({ ocr });
  await service.accept(note([photo]), data(), null);
  await vi.waitFor(() => expect(ocr).toHaveBeenCalledOnce());
  const dir = join(cacheDir, "incoming");
  const row = readItems(db, id)[0]!;
  expect(row.hasOriginal).toBe(false);
  expect(await readFile(join(dir, row.key), "utf8")).not.toContain("temporary pixels");
  const stopping = service.dispose();
  hold.resolve();
  await stopping;
  expect(docs.size).toBe(0);
  await writeFile(join(dir, randomUUID()), "orphan");
  start({
    ocr: async (bytes) => ({
      text: new TextDecoder().decode(bytes).endsWith("temporary pixels")
        ? "Studio layout"
        : "wrong",
    }),
  });
  await service.idle();
  expect(service.receipt(id).items[0]?.text).toBe("Studio layout");
  expect(readItems(db, id)[0]?.secret).toBeNull();
  expect(await readdir(dir)).toEqual([]);
  expect(docs.size).toBe(1);
});
test.each(["no-text", "unavailable", "failed"] as const)(
  "discards pixels for %s and preserves siblings",
  async (status) => {
    start({ ocr: async () => (status === "no-text" ? { text: "" } : null) });
    const files = data();
    if (status === "failed") {
      const hold = Promise.withResolvers<void>();
      await service.dispose();
      start({
        enrich: async () => {
          await hold.promise;
          return { text: "", status: "unavailable" };
        },
      });
      await service.accept(note([link, photo, text]), new Map([[1, files.get(0)!]]), null);
      await writeFile(join(cacheDir, "incoming", readItems(db, id)[1]!.key), "corrupt");
      hold.resolve();
    } else await service.accept(note([photo, text]), files, null);
    await service.idle();
    const receipt = service.receipt(id);
    expect(receipt.status).toBe("partial");
    expect(receipt.items.at(-2)?.status).toBe(status);
    expect(receipt.items.at(-1)?.text).toBe(text.text);
    expect(await readdir(join(cacheDir, "incoming"))).toEqual([]);
  },
);
test("opt-out does no network work, preserves time marker, explicit refresh retains prior good snapshot on failure", async () => {
  const enrich = vi
    .fn<NonNullable<ShareDeps["enrich"]>>()
    .mockResolvedValueOnce({ status: "ok", title: "Field guide", text: "Ink types" })
    .mockResolvedValue({ status: "unavailable", text: "" });
  start({ enrich });
  await service.accept(note([{ ...link, enrich: "off", offsetSeconds: 96 }]), new Map(), null);
  await service.idle();
  expect(enrich).not.toHaveBeenCalled();
  expect(service.receipt(id).items[0]?.text).toContain("1:36");
  await service.refresh(id, 0, "full");
  await service.idle();
  expect(service.receipt(id).items[0]?.text).toContain("Ink types");
  await service.refresh(id, 0, "metadata");
  await service.idle();
  expect(service.receipt(id).items[0]).toMatchObject({
    status: "partial",
    text: expect.stringContaining("Ink types"),
  });
  expect(docs.size).toBe(1);
});
test("deletion aborts enrichment and delayed results or mobile retries never resurrect it", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const hold = Promise.withResolvers<void>();
  start({
    enrich: async (_, options) => {
      started.resolve(options.signal!);
      await hold.promise;
      return { status: "ok", text: "late" };
    },
  });
  const meta = note([link]);
  await service.accept(meta, new Map(), null);
  const signal = await started.promise;
  deleteNoteEntry(db, id);
  service.deleted(id);
  hold.resolve();
  await service.idle();
  expect(signal.aborted).toBe(true);
  expect(docs.size).toBe(0);
  expect(readItems(db, id)).toEqual([]);
  await expect(service.accept(meta, new Map(), null)).rejects.toMatchObject({ status: 409 });
  expect(getNoteEntry(db, id)).toBeNull();
});
test("append is atomic, ordered and idempotent across capture days, with an overall item limit", async () => {
  start();
  await service.accept(note([text], { text: "Before" }), new Map(), null);
  const append = note([text, text], {
    text: "After",
    appendTo: id,
    id: randomUUID(),
    capturedAt: "2026-05-01T13:00:00Z",
  });
  await Promise.all(
    [1, 2].map(async () => expect((await service.accept(append, new Map(), null)).id).toBe(id)),
  );
  await service.idle();
  expect(getNoteEntry(db, id)?.text).toBe("Before\n\nAfter");
  expect(readItems(db, id).map((r) => r.position)).toEqual([0, 1, 2]);
  expect(new Set(readItems(db, id).map((r) => r.day)).size).toBe(1);
  expect(docs.size).toBe(3);
  await expect(
    service.accept(note(Array(14).fill(text), { id: randomUUID(), appendTo: id }), new Map(), null),
  ).rejects.toMatchObject({ status: 409 });
  expect(readItems(db, id)).toHaveLength(3);
});
test("direct link files go through OCR and contact photos and notes are excluded", async () => {
  const ocr = vi.fn(async () => ({ text: "Room 15" }));
  start({
    ocr,
    enrich: async () => ({
      status: "ok",
      text: "",
      file: { name: "sign.png", mimeType: "image/png", bytes: Buffer.from("sign") },
    }),
  });
  const contact = new File(
    ["BEGIN:VCARD\nFN:Example\nPHOTO:private\nNOTE:hidden\nEND:VCARD"],
    "name.vcf",
  );
  await service.accept(
    note([link, { kind: "file", mimeType: "text/vcard", name: "name.vcf" }]),
    new Map([[1, contact]]),
    null,
  );
  await service.idle();
  expect(service.receipt(id).items.map((i) => i.text)).toEqual([
    expect.stringContaining("Room 15"),
    "FN:Example",
  ]);
  expect(ocr).toHaveBeenCalledOnce();
});
test("a rejected projection cannot starve siblings, and the pending projection survives a restart", async () => {
  const ingest = vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValue(undefined);
  start({ ingest });
  await service.accept(note([text, { ...link, enrich: "off" }]), new Map(), null);
  await service.idle();
  expect(ingest).toHaveBeenCalledTimes(2);
  expect(ingest.mock.calls[1]?.[0][0].metadata.extra.retainedLinkUrls).toEqual([link.url]);
  await service.dispose();
  start();
  await service.idle();
  expect([...docs.values()].map((doc) => doc.content)).toEqual([text.text]);
});
test("adding the first annotation replaces the placeholder and preserves the original receipt", async () => {
  start();
  await service.accept(note([text]), new Map(), null);
  await service.accept(
    note([text], { id: randomUUID(), appendTo: id, text: "Keep this" }),
    new Map(),
    null,
  );
  await service.idle();
  expect(getNoteEntry(db, id)?.text).toBe("Keep this");
  expect(service.receipt(id).items).toHaveLength(2);
});

test("shared calendars and passes retain schedule context without meeting access, attendees or barcode text", async () => {
  start();
  const calendar = new File(
    [
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:hidden",
        "SUMMARY:Studio tour",
        "DTSTART:20270101T100000Z",
        "DTEND:20270101T110000Z",
        "RRULE:FREQ=WEEKLY;COUNT=3",
        "LOCATION:Workshop",
        "ATTENDEE:mailto:guest@example.org",
        "DESCRIPTION:Entry code 1234",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    ],
    "tour.ics",
  );
  const pass = new File(
    [
      new Uint8Array(
        await readFile(
          new URL("../../../attachments/src/formats/fixtures/event-ticket.pkpass", import.meta.url),
        ),
      ),
    ],
    "event.pkpass",
  );
  await service.accept(
    note([
      { kind: "file", name: calendar.name, mimeType: "text/calendar" },
      { kind: "file", name: pass.name, mimeType: "application/vnd.apple.pkpass" },
    ]),
    new Map([
      [0, calendar],
      [1, pass],
    ]),
    null,
  );
  await service.idle();
  const [event, ticket] = service.receipt(id).items;
  expect(event?.text).toContain("WEEKLY");
  expect(event?.text).toContain("Workshop");
  expect(event?.text).not.toMatch(/guest|1234|hidden/);
  expect(ticket?.text).toContain("Seat");
  expect(ticket?.text).not.toMatch(/Barcode|A \/ 7 \/ 112/);
}, 20000);

test.each([photo, { kind: "file", name: "not-an-image.pdf", mimeType: "application/pdf" }])(
  "even an explicit stale keepOriginal flag cannot retain pixels: $name",
  async (input) => {
    const hold = Promise.withResolvers<void>();
    const ocr = vi.fn(async () => {
      await hold.promise;
      return { text: "Visible words" };
    });
    start({ ocr });
    await service.accept(note([{ ...input, keepOriginal: true }]), data(), null);
    try {
      expect(readItems(db, id)[0]).toMatchObject({
        mimeType: "image/png",
        hasOriginal: false,
        item: { keepOriginal: false },
      });
      expect(() => service.original(id, 0)).toThrow();
    } finally {
      hold.resolve();
    }
    await service.idle();
    expect(service.receipt(id).items[0]).toMatchObject({
      text: "Visible words",
      hasOriginal: false,
    });
    expect(await readdir(join(cacheDir, "incoming"))).toEqual([]);
    expect(() => service.original(id, 0)).toThrow();
  },
);
test.each([
  ["movie.mov", "video/quicktime"],
  ["capture.dng", "image/x-adobe-dng"],
  ["archive.zip", "application/zip"],
])(
  "rejection of %s after a valid sibling leaves no staged data or note",
  async (name, mimeType) => {
    start();
    const files = data();
    files.set(1, new File(["unsupported"], name));
    await expect(
      service.accept(note([photo, { kind: "file", name, mimeType }]), files, null),
    ).rejects.toMatchObject({ status: 400 });
    expect(getNoteEntry(db, id)).toBeNull();
    expect(await readdir(join(cacheDir, "incoming"))).toEqual([]);
  },
);

test("deletion during decryption prevents the OCR request", async () => {
  const started = Promise.withResolvers<void>();
  const hold = Promise.withResolvers<void>();
  const get = vi.spyOn(ShareStaging.prototype, "get").mockImplementationOnce(async () => {
    started.resolve();
    await hold.promise;
    return new Uint8Array([1, 2, 3]);
  });
  const ocr = vi.fn(async () => ({ text: "late" }));
  try {
    start({ ocr });
    await service.accept(note([photo]), data(), null);
    await started.promise;
    deleteNoteEntry(db, id);
    service.deleted(id);
  } finally {
    hold.resolve();
    get.mockRestore();
  }
  await service.idle();
  expect(ocr).not.toHaveBeenCalled();
  expect(await readdir(join(cacheDir, "incoming"))).toEqual([]);
});

test("a failed deletion and more than 32 rejected documents do not strand temporary images", async () => {
  db.prepare("INSERT INTO note_share_removed VALUES(?,?)").run(randomUUID(), "2026-01-01");
  const ingest = vi.fn(async () => {
    throw new Error("Index unavailable");
  });
  const ocr = vi.fn(async () => ({ text: "Headline" }));
  start({
    ocr,
    ingest,
    remove: async () => {
      throw new Error("Delete unavailable");
    },
  });
  for (let i = 0; i < 3; i++) {
    await service.accept(
      note(
        Array.from({ length: 12 }, () => text),
        { id: randomUUID() },
      ),
      new Map(),
      null,
    );
  }
  await service.accept(note([photo]), data(), null);
  await service.idle();
  expect(ocr).toHaveBeenCalledOnce();
  expect(ingest.mock.calls.length).toBeGreaterThanOrEqual(37);
  expect(await readdir(join(cacheDir, "incoming"))).toEqual([]);
  await service.dispose();
  start();
  await service.idle();
  expect(docs.size).toBe(37);
  expect(db.prepare("SELECT count(*) FROM note_share_removed").pluck().get()).toBe(0);
});

test("QR values join the OCR text without being fetched, duplicated or retaining pixels", async () => {
  const enrich = vi.fn();
  start({ enrich, ocr: async () => ({ text: "Windmill" }) });
  const url = "https://example.org/inert";
  await service.accept(note([{ ...photo, qrText: [url, url] }]), data(), null);
  await service.idle();
  expect(service.receipt(id).items[0]).toMatchObject({
    status: "ready",
    hasOriginal: false,
    text: "QR: " + url + "\nWindmill",
  });
  expect(enrich).not.toHaveBeenCalled();
  expect(() => note([{ ...photo, qrText: ["x".repeat(2049)] }])).toThrow();
});

test("manual enrichment reports changes, unchanged results and preserves evidence on failure", async () => {
  let title = "Windmill";
  start({
    enrich: async () =>
      title ? { status: "ok", title, text: title } : { status: "unavailable", text: "" },
  });
  await service.accept(note([link]), new Map(), null);
  await service.idle();
  for (const [next, refreshState] of [
    ["Windmill", "unchanged"],
    ["Glider", "updated"],
    ["", "failed"],
  ] as const) {
    title = next;
    await service.refresh(id, 0, "full");
    await service.idle();
    expect(service.receipt(id).items[0]).toMatchObject({
      enrich: "full",
      refreshState,
      title: next || "Glider",
    });
  }
});

test("an unannotated share captured with the note agent off stays skipped", async () => {
  start({ noteAgentEnabled: () => false });
  await service.accept(note([text]), new Map(), null);
  await service.idle();
  expect(
    db.prepare("SELECT input_text,state FROM note_agent_runs WHERE entry_id=?").get(id),
  ).toEqual({
    input_text: "Shared item",
    state: "skipped",
  });
  expect(service.receipt(id, true).items[0]).toMatchObject({ title: text.text, text: undefined });
});

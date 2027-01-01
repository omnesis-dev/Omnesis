// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { resolveAttachmentConfig } from "@omnesis/core";
import { ChatFileStore } from "@omnesis/source-sdk";
import { fakePictures, fakeSourceHost } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId } from "@omnesis/types";
import { QuoClient } from "./client.js";
import { DOWNLOAD_TIMEOUT_MS, quoFileReader } from "./media.js";
import { QuoMessagesSource } from "./source.js";
import { quoMessagesStateSpec } from "./state.js";
import { DAVID, FAKE_API_KEY, FAKE_ORG_ID, FakeQuo, MAIN_LINE, MAYA } from "./testing/fake-quo.js";
import type { AttachmentExtractFn, AudioTranscribeFn, ExtractionResult } from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput, SyncIssue } from "@omnesis/types";
import type { QuoMessagesSourceOptions } from "./source.js";
import type { QuoCursor } from "./state.js";

const HOUR = 60 * 60_000;
const sourceId = SourceId(`quo-messages:${FAKE_ORG_ID}`);

const textOf = (data: Uint8Array) => new TextDecoder().decode(data);
/** Reads a file's bytes back as its text; an empty file holds none. */
const readText: AttachmentExtractFn = (data) => {
  const text = textOf(data);
  return Promise.resolve({
    text,
    truncated: false,
    ...(text ? {} : { noText: true }),
  } as ExtractionResult);
};
const hear: AudioTranscribeFn = (data) => Promise.resolve({ text: textOf(data) });

interface Setup extends Partial<QuoMessagesSourceOptions> {
  /** False for a host that offers neither speech-to-text nor extraction. */
  reads?: boolean;
  transcribeAudio?: AudioTranscribeFn;
  pictures?: SourcePictures;
  maxSizeBytes?: number;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(opts: Setup = {}) {
  const fake = new FakeQuo();
  const clock = { now: Date.parse("2026-10-15T12:00:00.000Z") };
  const stateDir = mkdtempSync(join(tmpdir(), "omnesis-quo-"));
  dirs.push(stateDir);
  const client = new QuoClient(FAKE_API_KEY, {
    fetchImpl: fake.fetch,
    mediaFetch: fake.mediaFetch,
    minSpacingMs: 0,
    sleep: () => Promise.resolve(),
  });
  /** A source as a restarted process makes it: only the disk is kept. */
  const make = (over: Setup = {}) => {
    const {
      reads = true,
      transcribeAudio = hear,
      pictures,
      maxSizeBytes,
      ...rest
    } = { ...opts, ...over };
    const store = new ChatFileStore("quo-messages", { stateDir, configDir: stateDir });
    return new QuoMessagesSource({
      client,
      providerId: ProviderId(`quo:${FAKE_ORG_ID}`),
      sourceId,
      organizationId: FAKE_ORG_ID,
      host: { ...fakeSourceHost(), now: () => new Date(clock.now) },
      historyDays: 180,
      media: {
        store,
        reader: quoFileReader({
          store,
          sourceId,
          attachmentConfig: resolveAttachmentConfig(
            { attachmentMaxSizeBytes: maxSizeBytes },
            { defaultEnabled: true },
          ),
          ...(reads ? { transcribeAudio, extractAttachment: readText } : {}),
          ...(pictures ? { pictures } : {}),
          now: () => clock.now,
          downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
        }),
      },
      ...rest,
    });
  };
  return { fake, clock, make, source: make() };
}

interface Cycle {
  /** The last version of each document. */
  docs: Map<string, DocumentInput>;
  /** Every document in the order it was handed over. */
  order: string[];
  deleted: string[];
  issues: SyncIssue[];
  cursor: QuoCursor;
  pages: number;
}

/** As the collector keeps a cursor. */
function kept(cursor: QuoCursor): QuoCursor {
  const decoded = quoMessagesStateSpec.decode(JSON.parse(JSON.stringify(cursor)));
  expect(decoded).not.toBeNull();
  return decoded!;
}

async function cycle(source: QuoMessagesSource, start: QuoCursor | null): Promise<Cycle> {
  const docs = new Map<string, DocumentInput>();
  const order: string[] = [];
  const deleted: string[] = [];
  let cursor = start;
  for (let pages = 1; pages <= 100; pages++) {
    const page = await source.sync(cursor);
    for (const doc of page.documents) {
      docs.set(doc.externalId, doc);
      order.push(doc.externalId);
    }
    deleted.push(...(page.deletedExternalIds ?? []));
    cursor = kept(page.cursor);
    if (!page.hasMore) return { docs, order, deleted, issues: page.issues ?? [], cursor, pages };
  }
  throw new Error("the cycle never finished");
}

const filesOf = (docs: Map<string, DocumentInput>) =>
  [...docs.values()].filter((doc) => doc.metadata.documentType === "attachment");
const textsOf = (docs: Map<string, DocumentInput>) =>
  filesOf(docs)
    .map((doc) => doc.content)
    .join("\n");

describe("files sent with a text", () => {
  test("a picture and a document each become an attachment of their text, read once", async () => {
    const { fake, source } = setup();
    fake.add({
      direction: "incoming",
      media: [
        fake.attach("a", "ship on Friday", "image/jpeg"),
        fake.attach("b", "phase one", "application/pdf"),
      ],
    });
    const first = await cycle(source, null);
    const files = filesOf(first.docs);
    expect(files).toHaveLength(2);
    expect(textsOf(first.docs)).toContain("ship on Friday");
    expect(textsOf(first.docs)).toContain("phase one");
    for (const file of files) expect(file.metadata.extra?.parentExternalId).toBe("ACmsg0001");
    expect(first.docs.get("ACmsg0001")!.metadata.extra?.attachments).toMatchObject([
      { filename: "attachment-1.jpg", extracted: true },
      { filename: "attachment-2.pdf", extracted: true },
    ]);
    expect(first.issues).toEqual([]);
    expect(JSON.stringify([...first.docs.values()])).not.toContain("sig=secret");

    const second = await cycle(source, first.cursor);
    expect(second.order).toEqual([]);
    expect(second.pages).toBe(1);
    expect(fake.downloads).toHaveLength(2);
  });

  test("a recording becomes words of its text", async () => {
    const { fake, source } = setup();
    fake.add({
      direction: "incoming",
      text: "Listen to this",
      media: [fake.attach("a", "the venue is booked", "audio/amr")],
    });
    fake.add({
      direction: "incoming",
      text: "",
      media: [fake.attach("b", "call me back", "audio/mpeg")],
    });
    const { docs } = await cycle(source, null);
    expect(docs.get("ACmsg0001")!.content).toMatch(
      /^Listen to this\n\n\[Audio\]: the venue is booked\n/,
    );
    expect(docs.get("ACmsg0002")!.content).toMatch(/^\[Audio\]: call me back\n/);
    expect(filesOf(docs)).toEqual([]);
  });

  test("a recording waits for a transcriber and says so", async () => {
    const { fake, clock, make } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "call me back", "audio/amr")] });
    const first = await cycle(make({ transcribeAudio: () => Promise.resolve(null) }), null);
    expect(first.docs.get("ACmsg0001")!.content).toContain("[Audio — no transcriber available]");
    expect(first.issues).toMatchObject([{ code: "transcription-awaiting", count: 1 }]);

    clock.now += HOUR;
    const later = await cycle(make(), first.cursor);
    expect(later.docs.get("ACmsg0001")!.content).toContain("[Audio]: call me back");
    expect(later.issues).toEqual([]);
  });

  test("a picture without text is handed over and described by who sent it", async () => {
    const pictures = fakePictures();
    const { fake, source } = setup({ pictures });
    fake.addContact({ firstName: "Maya", lastName: "Reeves", phones: [MAYA] });
    const at = { createdAt: "2026-10-02T09:30:00.000Z" };
    fake.add({ direction: "incoming", ...at, media: [fake.attach("a", "")] });
    fake.add({ direction: "outgoing", ...at, media: [fake.attach("b", "")] });
    fake.add({
      direction: "incoming",
      ...at,
      to: [MAIN_LINE.phoneNumber, DAVID],
      media: [fake.attach("c", "")],
    });
    const { docs } = await cycle(source, null);
    const maya = `${MAYA} (Maya Reeves)`;
    const described = textsOf(docs);
    expect(described).toContain(`Photo sent by ${maya} on 2026-10-02 at 09:30`);
    expect(described).toContain(`Photo sent by you to ${maya} on 2026-10-02 at 09:30`);
    expect(described).toContain(`Photo sent by ${maya} in a group text with ${maya}, ${DAVID} on`);
    expect(pictures.considered).toHaveLength(3);
  });

  test("the type comes from the address when Quo gives none", async () => {
    const { fake, source } = setup();
    fake.add({
      direction: "incoming",
      media: [fake.attach("plan.pdf", "phase one", null), fake.attach("unknown", "x", null)],
    });
    const { docs } = await cycle(source, null);
    expect(docs.get("ACmsg0001")!.metadata.extra?.attachments).toMatchObject([
      { filename: "attachment-1.pdf", mimeType: "application/pdf", extracted: true },
      { filename: "attachment-2", extracted: false, reason: "type-excluded" },
    ]);
    expect(fake.downloads).toHaveLength(1);
  });
});

describe("a file that cannot be had", () => {
  test("a failed download leaves its text indexed and is tried again after a pause", async () => {
    const { fake, clock, source } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "the door code")] });
    fake.add({ direction: "incoming", media: [fake.attach("b", "the alarm code")] });
    fake.mediaReplies.push(new Response(null, { status: 503 }));
    const first = await cycle(source, null);
    expect(first.docs.has("ACmsg0001")).toBe(true);
    expect(first.docs.has("ACmsg0002")).toBe(true);
    expect(filesOf(first.docs)).toHaveLength(1);

    const tooSoon = await cycle(source, first.cursor);
    expect(tooSoon.order).toEqual([]);
    expect(fake.downloads).toHaveLength(2);

    clock.now += HOUR;
    const later = await cycle(source, tooSoon.cursor);
    expect(filesOf(later.docs)).toHaveLength(1);
    expect(later.order).toHaveLength(2);
    expect(fake.downloads).toHaveLength(3);
  });

  test("a refusal is reported with what to do, and the file is asked for again", async () => {
    const { fake, clock, source } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "text")] });
    fake.mediaReplies.push(new Response(null, { status: 403 }));
    const first = await cycle(source, null);
    expect(first.issues).toMatchObject([
      { code: "quo-files-refused", kind: "permission", count: 1 },
    ]);
    expect(first.issues[0]!.remediation?.steps.length).toBeGreaterThan(0);

    clock.now += HOUR;
    const later = await cycle(source, first.cursor);
    expect(filesOf(later.docs)).toHaveLength(1);
    expect(later.issues).toEqual([]);
  });

  test("a file that is gone, or larger than the limit, is not asked for again", async () => {
    const { fake, clock, source } = setup({ maxSizeBytes: 10 });
    fake.add({
      direction: "incoming",
      media: [
        fake.attach("big", "far more than ten bytes"),
        { url: "https://media.example.com/gone", type: "image/png" },
      ],
    });
    const first = await cycle(source, null);
    expect(first.docs.get("ACmsg0001")!.metadata.extra?.attachments).toMatchObject([
      { reason: "too-large" },
      { reason: "unavailable" },
    ]);
    clock.now += 48 * HOUR;
    await cycle(source, first.cursor);
    expect(fake.downloads).toHaveLength(2);
  });

  test("a rate limit at the file host ends the cycle's downloads", async () => {
    const { fake, clock, source } = setup();
    for (const name of ["a", "b", "c"]) {
      fake.add({ direction: "incoming", media: [fake.attach(name, `words of ${name}`)] });
    }
    fake.mediaReplies.push(new Response(null, { status: 429, headers: { "retry-after": "60" } }));
    const first = await cycle(source, null);
    expect(fake.downloads).toHaveLength(1);
    clock.now += HOUR;
    expect(filesOf((await cycle(source, first.cursor)).docs)).toHaveLength(3);
  });

  test("a cancelled sync stops at the file it was on", async () => {
    const { fake, source } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "one"), fake.attach("b", "two")] });
    const opening = await source.sync(null);
    const controller = new AbortController();
    const fetchFile = fake.mediaFetch;
    const client = new QuoClient(FAKE_API_KEY, {
      mediaFetch: (url, init) => {
        controller.abort();
        return fetchFile(url, init);
      },
    });
    await expect(
      client.downloadMedia(
        "https://media.example.com/a",
        { maxBytes: 10, timeoutMs: 1_000 },
        controller.signal,
      ),
    ).rejects.toThrow();
    await expect(
      source.sync(kept(opening.cursor), { signal: controller.signal }),
    ).rejects.toThrow();
    expect(fake.downloads).toEqual([]);
  });

  test("a download that takes too long is given up on for now", async () => {
    const client = new QuoClient(FAKE_API_KEY, {
      mediaFetch: (_url, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    });
    expect(
      await client.downloadMedia("https://media.example.com/a", { maxBytes: 10, timeoutMs: 5 }),
    ).toEqual({ kind: "timed-out" });
  });
});

describe("where files are fetched from", () => {
  const limits = { maxBytes: 100, timeoutMs: 1_000 };
  function client() {
    const fake = new FakeQuo();
    return {
      fake,
      client: new QuoClient(FAKE_API_KEY, { fetchImpl: fake.fetch, mediaFetch: fake.mediaFetch }),
    };
  }
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

  test("the API key is never sent along, nor is a file asked for through the API", async () => {
    const { fake, source } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "text")] });
    await cycle(source, null);
    expect(fake.downloads).toHaveLength(1);
    expect(JSON.stringify(fake.downloads)).not.toContain(FAKE_API_KEY);
    expect(Object.keys(fake.downloads[0]!.headers)).toEqual(["Accept"]);
  });

  test.each([
    "http://media.example.com/a",
    "https://user:word@media.example.com/a",
    "https://media.example.com:8443/a",
    "file:///etc/hosts",
    "not an address",
  ])("%s is not fetched", async (address) => {
    const { fake, client: quo } = client();
    expect(await quo.downloadMedia(address, limits)).toMatchObject({ kind: "failed" });
    expect(fake.downloads).toEqual([]);
  });

  test("a redirect is followed under the same rule, a few times at most", async () => {
    const { fake, client: quo } = client();
    fake.attach("moved", "here");
    fake.mediaReplies.push(redirect("/moved"));
    await quo.downloadMedia("https://files.example.com/a", limits);
    expect(fake.downloads.map((d) => d.url)).toEqual([
      "https://files.example.com/a",
      "https://files.example.com/moved",
    ]);

    fake.mediaReplies.push(redirect("https://media.example.com/moved"));
    const moved = await quo.downloadMedia("https://files.example.com/a", limits);
    expect(moved.kind === "data" && textOf(moved.data)).toBe("here");

    fake.downloads.length = 0;
    fake.mediaReplies.push(redirect("http://media.example.com/moved"));
    expect((await quo.downloadMedia("https://files.example.com/a", limits)).kind).toBe("failed");
    expect(fake.downloads).toHaveLength(1);

    fake.downloads.length = 0;
    for (let i = 0; i < 10; i++) fake.mediaReplies.push(redirect("https://media.example.com/on"));
    expect((await quo.downloadMedia("https://files.example.com/a", limits)).kind).toBe("failed");
    expect(fake.downloads).toHaveLength(4);
  });
});

describe("the order files are read in", () => {
  test("every text comes before any download, then files newest first", async () => {
    const { fake, source } = setup({ filesPerCall: 1, targetDocumentsPerCall: 2, pageLimit: 2 });
    for (const day of ["01", "02", "03", "04", "05"]) {
      fake.add({
        direction: "incoming",
        createdAt: `2026-10-${day}T09:00:00.000Z`,
        media: [fake.attach(day, `page ${day}`)],
      });
    }
    let cursor: QuoCursor | null = null;
    const texts: string[] = [];
    while (texts.length < 5) {
      const page = await source.sync(cursor);
      texts.push(...page.documents.map((d) => d.externalId));
      cursor = kept(page.cursor);
      expect(fake.downloads).toEqual([]);
    }
    await cycle(source, cursor);
    expect(fake.downloads.map((d) => new URL(d.url).pathname)).toEqual(
      ["05", "04", "03", "02", "01"].map((day) => `/${day}`),
    );
  });

  test("several texts are read in one call, and a cycle reads its share", async () => {
    const { fake, source } = setup({ filesPerCall: 2, filesPerCycle: 4 });
    for (let i = 0; i < 6; i++) {
      fake.add({ direction: "incoming", media: [fake.attach(`${i}`, `page ${i}`)] });
    }
    const first = await cycle(source, null);
    expect(first.pages).toBe(3);
    expect(filesOf(first.docs)).toHaveLength(4);
    expect(filesOf((await cycle(source, first.cursor)).docs)).toHaveLength(2);
    expect(fake.downloads).toHaveLength(6);
  });

  test("a file on a new text is read on the call that finds it", async () => {
    const { fake, source } = setup();
    fake.add({ direction: "incoming" });
    const first = await cycle(source, null);
    fake.add({ direction: "incoming", media: [fake.attach("a", "receipt")] });
    const second = await cycle(source, first.cursor);
    expect(second.order).toHaveLength(2);
    expect(second.pages).toBe(1);
  });

  test("a page that never reached the gateway is made again without downloading", async () => {
    const { fake, make } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "receipt")] });
    const walked = await make().sync(null);
    const before = kept(walked.cursor);
    const lost = await make().sync(before);
    expect(lost.documents).toHaveLength(2);

    const again = await make().sync(before);
    expect(again.documents).toEqual(lost.documents);
    expect(fake.downloads).toHaveLength(1);
  });

  test("an outage of Quo while files are read keeps their place", async () => {
    const { fake, source } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "receipt")] });
    const before = kept((await source.sync(null)).cursor);
    fake.failNext.push({ match: "/messages/", status: 401 });
    await expect(source.sync(before)).rejects.toMatchObject({ kind: "auth" });
    expect(filesOf((await cycle(source, before)).docs)).toHaveLength(1);
  });

  test("a text that cannot be read again waits without holding up new ones", async () => {
    const { fake, clock, source } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "receipt")] });
    const before = kept((await source.sync(null)).cursor);
    for (let i = 0; i < 3; i++) fake.failNext.push({ match: "/messages/", status: 500 });
    const failed = await cycle(source, before);
    expect(failed.order).toEqual([]);

    fake.add({ direction: "incoming" });
    expect((await cycle(source, failed.cursor)).order).toEqual(["ACmsg0002"]);
    clock.now += HOUR;
    expect(filesOf((await cycle(source, failed.cursor)).docs)).toHaveLength(1);
  });
});

describe("texts indexed before their files were read", () => {
  test("are listed once for their files, and only those with files are emitted again", async () => {
    const { fake, make } = setup({ pageLimit: 2 });
    for (let i = 0; i < 90; i++) {
      const at = new Date(Date.parse("2026-10-01T09:00:00.000Z") + i * HOUR);
      fake.add({ direction: "incoming", createdAt: at.toISOString() });
    }
    fake.add({
      direction: "incoming",
      createdAt: "2026-09-01T09:00:00.000Z",
      media: [fake.attach("a", "early text")],
    });
    const before = await cycle(make({ reads: false }), null);
    expect(before.cursor).not.toHaveProperty("filesFrom");

    const source = make();
    const upgraded = await cycle(source, before.cursor);
    expect(new Set(upgraded.order.map((id) => id.split("/")[0]))).toEqual(new Set(["ACmsg0091"]));
    expect(textsOf(upgraded.docs)).toContain("early text");
    expect(upgraded.cursor.filesFrom).toBeDefined();

    fake.requests.length = 0;
    await cycle(source, upgraded.cursor);
    expect(fake.requests.filter((r) => r.startsWith("/messages"))).toHaveLength(1);
  });

  test("the pass moves on through more texts of one instant than a call can list", async () => {
    const { fake, make } = setup({ pageLimit: 1 });
    fake.add({
      direction: "incoming",
      createdAt: "2026-09-01T09:00:00.000Z",
      media: [fake.attach("a", "early text")],
    });
    const before = await cycle(make({ reads: false }), null);
    for (let i = 0; i < 45; i++) {
      fake.add({ direction: "incoming", createdAt: "2026-10-02T09:00:00.000Z" });
    }
    const pass = { from: "2026-08-01T00:00:00.000Z" };
    const upgraded = await cycle(make(), { ...before.cursor, filesPass: pass });
    expect(textsOf(upgraded.docs)).toContain("early text");
  });
});

describe("files while Quo refuses contact names", () => {
  test("wait, so a text keeps its name, while new texts go on", async () => {
    const { fake, clock, make } = setup();
    fake.addContact({ firstName: "Maya", lastName: "Reeves", phones: [MAYA] });
    const text = fake.add({
      direction: "incoming",
      media: [fake.attach("plan.txt", "the floor plan", "text/plain")],
    });
    const first = await make().sync(null);
    expect(first.documents[0]!.title).toContain("Maya Reeves");
    expect(first.cursor.files?.next).toHaveLength(1);

    fake.refuseContacts = true;
    const later = fake.add({ direction: "incoming", from: DAVID, conversationId: "CNdavid0001" });
    const source = make();
    const waiting = await cycle(source, kept(first.cursor));
    expect([...waiting.docs.keys()]).toEqual([later.id]);
    expect(waiting.cursor.files).toEqual(first.cursor.files);
    expect(fake.downloads).toEqual([]);

    fake.refuseContacts = false;
    clock.now += 2 * HOUR;
    const done = await cycle(source, waiting.cursor);
    expect(done.docs.get(text.id)!.title).toContain("Maya Reeves");
    expect(textsOf(done.docs)).toBe("the floor plan");
    expect(done.cursor.files).toBeUndefined();
    expect(done.cursor.unnamedSince).toBeUndefined();
  });

  test("are read after a day, for a key that has no access to contacts", async () => {
    const { fake, clock, source } = setup();
    fake.refuseContacts = true;
    fake.add({ direction: "incoming", media: [fake.attach("one.txt", "one", "text/plain")] });
    const first = await cycle(source, null);
    expect(filesOf(first.docs)).toEqual([]);

    clock.now += 25 * HOUR;
    const second = await cycle(source, first.cursor);
    expect(textsOf(second.docs)).toBe("one");

    fake.add({ direction: "incoming", media: [fake.attach("two.txt", "two", "text/plain")] });
    const third = await cycle(source, second.cursor);
    expect(textsOf(third.docs)).toBe("two");
  });
});

describe("files and deletions", () => {
  test("a file no longer on its text takes its document with it", async () => {
    const { fake, clock, source } = setup();
    const text = fake.add({
      direction: "incoming",
      media: [fake.attach("a", "kept plan"), fake.attach("b", "secret plan")],
    });
    fake.mediaReplies.push(new Response(null, { status: 503 }));
    const first = await cycle(source, null);
    const secret = filesOf(first.docs).find((f) => f.content.includes("secret plan"))!;
    text.media = text.media!.slice(0, 1);
    clock.now += HOUR;
    const second = await cycle(source, first.cursor);
    expect(second.deleted).toEqual([secret.externalId]);
    expect(textsOf(second.docs)).toContain("kept plan");
  });

  test("a text listed without its media deletes nothing and keeps its files waiting", async () => {
    const { fake, clock, source } = setup();
    const text = fake.add({
      direction: "incoming",
      media: [fake.attach("a", "first"), fake.attach("b", "second")],
    });
    fake.mediaReplies.push(new Response(null, { status: 503 }));
    const first = await cycle(source, null);
    const { media } = text;
    text.media = null;
    clock.now += HOUR;
    const second = await cycle(source, first.cursor);
    expect(second.deleted).toEqual([]);
    text.media = media;
    clock.now += 48 * HOUR;
    expect(filesOf((await cycle(source, second.cursor)).docs)).toHaveLength(2);
  });

  test("a text deleted in Quo stays indexed and its files are no longer asked for", async () => {
    const { fake, clock, source } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "text")] });
    fake.mediaReplies.push(new Response(null, { status: 503 }));
    const first = await cycle(source, null);
    fake.messages.length = 0;
    clock.now += HOUR;
    const second = await cycle(source, first.cursor);
    expect(second.order).toEqual([]);
    expect(second.deleted).toEqual([]);
    clock.now += 48 * HOUR;
    expect((await cycle(source, second.cursor)).pages).toBe(1);
  });

  test("a resync reads every file again, and keeps the text of one that is gone", async () => {
    const { fake, source } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "kept words")] });
    await cycle(source, null);
    fake.files.clear();
    const again = await cycle(source, null);
    expect(fake.downloads).toHaveLength(2);
    expect(textsOf(again.docs)).toContain("kept words");
  });

  test("a resync brings back no text older than the history it reads", async () => {
    const { fake, clock, source } = setup();
    fake.add({ direction: "incoming", media: [fake.attach("a", "old words")] });
    await cycle(source, null);
    clock.now += 300 * 24 * HOUR;
    const again = await cycle(source, null);
    expect(again.order).toEqual([]);
    expect((await cycle(source, again.cursor)).pages).toBe(1);
  });
});

test("a host that reads no files leaves texts and the cursor as they are", async () => {
  const { fake, make } = setup();
  fake.add({ direction: "incoming", media: [fake.attach("a", "x"), fake.attach("b", "y")] });
  fake.add({ direction: "outgoing" });
  const silent = await cycle(make({ reads: false }), null);
  const without = await cycle(make({ media: undefined }), null);
  expect([...silent.docs.values()]).toEqual([...without.docs.values()]);
  expect(silent.cursor).toEqual(without.cursor);
  expect(Object.keys(silent.cursor).sort()).toEqual(["recent", "v", "watermark"]);
  expect(fake.downloads).toEqual([]);

  // A text without files reads the same where files are read.
  const reading = await cycle(make(), null);
  expect(reading.docs.get("ACmsg0002")).toEqual(without.docs.get("ACmsg0002"));
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { resolveAttachmentConfig } from "@omnesis/core";
import { ChatFileStore } from "@omnesis/source-sdk";
import { fakePictures } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId, documentItemsProblem } from "@omnesis/types";
import { DiscordClient } from "./client.js";
import { DAVID, FakeDiscord, JAMIE, MAYA, msg } from "./fake-discord.js";
import { DOWNLOAD_TIMEOUT_MS, discordFileReader } from "./media.js";
import { DiscordSource } from "./source.js";
import { isDiscordCursor } from "./types.js";
import type { AttachmentExtractFn, AudioTranscribeFn, ExtractionResult } from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput, SyncIssue } from "@omnesis/types";
import type { DiscordSourceOptions } from "./source.js";
import type { DiscordCursor, DiscordMessage } from "./types.js";

const DAY = "10:2026-03-08";
const AT = "2026-03-08T09:00:00.000Z";
const sourceId = SourceId("discord:900000000000000001");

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

interface Setup extends Partial<DiscordSourceOptions> {
  /** False for a host that offers neither speech-to-text nor extraction. */
  reads?: boolean;
  transcribeAudio?: AudioTranscribeFn;
  pictures?: SourcePictures;
  disk?: { stateDir: string; configDir: string };
}

function setup(fake: FakeDiscord, opts: Setup = {}) {
  const clock = { now: Date.parse("2026-03-10T12:00:00.000Z") };
  const make = (over: Setup = {}): DiscordSource => {
    const { reads = true, transcribeAudio = hear, pictures, disk, ...rest } = { ...opts, ...over };
    const store = new ChatFileStore("discord", disk);
    return new DiscordSource({
      client: new DiscordClient("valid-token", {
        fetchImpl: fake.fetch,
        sleep: () => Promise.resolve(),
      }),
      providerId: ProviderId("discord:900000000000000001"),
      sourceId,
      now: () => clock.now,
      media: {
        store,
        reader: discordFileReader({
          store,
          sourceId,
          attachmentConfig: resolveAttachmentConfig({}, { defaultEnabled: true }),
          ...(reads ? { transcribeAudio, extractAttachment: readText } : {}),
          ...(pictures ? { pictures } : {}),
          now: () => clock.now,
          downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
        }),
      },
      ...rest,
    });
  };
  return { clock, make, src: make() };
}

function server(): FakeDiscord {
  const fake = new FakeDiscord();
  fake.addGuild("1", "Northstar Labs");
  fake.addChannel("1", { id: "10", type: 0, name: "general" });
  return fake;
}

const voice = (fake: FakeDiscord, content: string) =>
  fake.attach("voice-message.ogg", content, { content_type: "audio/ogg", waveform: "AAAA" });

function post(
  fake: FakeDiscord,
  attachments: DiscordMessage["attachments"],
  { at = AT, text = "", by = MAYA, channel = "10" } = {},
): DiscordMessage {
  return fake.post(msg(channel, by, at, text, { attachments }));
}

interface Cycle {
  /** The last version of each document. */
  docs: Map<string, DocumentInput>;
  /** Every document in the order it was handed over. */
  order: string[];
  deleted: string[];
  issues: SyncIssue[];
  cursor: DiscordCursor;
  pages: number;
}

async function cycle(src: DiscordSource, start: DiscordCursor | null): Promise<Cycle> {
  const docs = new Map<string, DocumentInput>();
  const order: string[] = [];
  const deleted: string[] = [];
  let cursor = start;
  for (let pages = 1; pages <= 300; pages++) {
    const page = await src.sync(cursor);
    for (const doc of page.documents) {
      docs.set(doc.externalId, doc);
      order.push(doc.externalId);
      if (doc.items) expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    }
    deleted.push(...(page.deletedExternalIds ?? []));
    // As the collector keeps it.
    cursor = JSON.parse(JSON.stringify(page.cursor)) as DiscordCursor;
    expect(isDiscordCursor(cursor)).toBe(true);
    if (!page.hasMore) return { docs, order, deleted, issues: page.issues ?? [], cursor, pages };
  }
  throw new Error("the cycle never finished");
}

const filesOf = (docs: Map<string, DocumentInput>) =>
  [...docs.values()].filter((doc) => doc.metadata.documentType === "attachment");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function disk() {
  const stateDir = mkdtempSync(join(tmpdir(), "omnesis-discord-"));
  dirs.push(stateDir);
  return { stateDir, configDir: stateDir };
}

describe("files sent in a channel", () => {
  test("a voice message becomes the words of its message, downloaded once", async () => {
    const fake = server();
    post(fake, [voice(fake, "the venue is booked")]);
    const { src } = setup(fake);
    const first = await cycle(src, null);
    const day = first.docs.get(DAY)!;
    expect(day.content).toContain(
      "**09:00** Maya Reeves: [Attachment: voice-message.ogg] the venue is booked",
    );
    const [item] = day.items!.items;
    expect(day.content.slice(item.textStart, item.textEnd)).toBe("the venue is booked");
    expect(filesOf(first.docs)).toEqual([]);

    const second = await cycle(src, first.cursor);
    expect(second.order).toEqual([]);
    expect(fake.downloads).toHaveLength(1);
  });

  test("a recording sent with a text keeps the text as the sender's words", async () => {
    const fake = server();
    const song = fake.attach("demo.mp3", "la la la", { content_type: "audio/mpeg" });
    post(fake, [song], { text: "new mix" });
    const { docs } = await cycle(setup(fake).src, null);
    const day = docs.get(DAY)!;
    expect(day.content).toContain("new mix [Attachment: demo.mp3] la la la");
    const [item] = day.items!.items;
    expect(day.content.slice(item.textStart, item.textEnd)).toBe("new mix");
  });

  test("a voice message waits for a transcriber and says so", async () => {
    const fake = server();
    post(fake, [voice(fake, "call me back")]);
    const { clock, make } = setup(fake);
    const src = make({ transcribeAudio: () => Promise.resolve(null) });
    const first = await cycle(src, null);
    expect(first.docs.get(DAY)!.content).toMatch(/\[Attachment: voice-message\.ogg — .+\]/);
    expect(first.issues).toHaveLength(1);
    clock.now += 60 * 60_000;
    const later = make();
    await cycle(later, null);
    expect((await cycle(later, null)).docs.get(DAY)!.content).toContain("call me back");
  });

  test("a picture with text and a document each become an attachment of their day", async () => {
    const fake = server();
    post(fake, [
      fake.attach("whiteboard.png", "ship on Friday"),
      fake.attach("plan.pdf", "phase one", { content_type: "application/pdf" }),
    ]);
    const { docs, issues } = await cycle(setup(fake).src, null);
    const files = filesOf(docs);
    expect(files.map((f) => f.content).join("\n")).toContain("ship on Friday");
    expect(files.map((f) => f.content).join("\n")).toContain("phase one");
    expect(files).toHaveLength(2);
    for (const file of files) expect(file.metadata.extra?.parentExternalId).toBe(DAY);
    expect(docs.get(DAY)!.metadata.extra?.attachments).toMatchObject([
      { filename: "whiteboard.png", extracted: true },
      { filename: "plan.pdf", extracted: true },
    ]);
    expect(issues).toEqual([]);
  });

  test("a picture without text is handed over and described", async () => {
    const fake = server();
    post(fake, [fake.attach("cat.png", "")]);
    const pictures = fakePictures();
    const { src } = setup(fake, { pictures });
    const first = await cycle(src, null);
    const [picture] = filesOf(first.docs);
    expect(picture.content).toContain(
      "Photo sent by Maya Reeves in Northstar Labs #general on 2026-03-08 at 09:00",
    );
    expect(pictures.considered.map((p) => p.externalId)).toEqual([picture.externalId]);
    expect((await cycle(src, first.cursor)).order).toEqual([]);
  });

  test("the bot's token is never sent to the file host, and no other host is asked", async () => {
    const fake = server();
    post(fake, [
      fake.attach("a.png", "one"),
      fake.attach("b.png", "two", { url: "https://files.example.com/b.png?hm=x" }),
      fake.attach("c.png", "three", { url: "http://cdn.discordapp.com/c.png?hm=x" }),
      fake.attach("d.png", "four", { url: "https://cdn.discordapp.com.example.com/d.png?hm=x" }),
    ]);
    const { docs } = await cycle(setup(fake).src, null);
    expect(filesOf(docs).map((f) => f.title)).toHaveLength(1);
    expect(fake.downloads).toHaveLength(1);
    expect(fake.downloads[0].headers).not.toHaveProperty("authorization");
    expect(fake.requests.some((r) => r.path.includes(".png"))).toBe(false);
  });

  test("a failed download is retried later at a freshly signed address", async () => {
    const fake = server();
    post(fake, [fake.attach("a.png", "the door code")]);
    // A newer day, so the file's own day is no longer the one re-read each cycle.
    fake.post(msg("10", JAMIE, "2026-03-09T09:00:00.000Z", "thanks"));
    fake.downloadStatuses.push(503);
    const { src, clock } = setup(fake);
    const first = await cycle(src, null);
    expect(filesOf(first.docs)).toEqual([]);

    const tooSoon = await cycle(src, first.cursor);
    expect(fake.downloads).toHaveLength(1);

    clock.now += 48 * 60 * 60_000;
    fake.signature = "b2";
    const later = await cycle(src, tooSoon.cursor);
    expect(
      filesOf(later.docs)
        .map((f) => f.content)
        .join(),
    ).toContain("the door code");
    expect(later.docs.get(DAY)!.metadata.extra?.attachments).toMatchObject([{ extracted: true }]);
  });

  test("a file Discord no longer has is not asked for again", async () => {
    const fake = server();
    post(fake, [fake.attach("a.png", "text")]);
    fake.downloadStatuses.push(404);
    const { src, clock } = setup(fake);
    const first = await cycle(src, null);
    clock.now += 48 * 60 * 60_000;
    await cycle(src, first.cursor);
    expect(fake.downloads).toHaveLength(1);
  });

  test("a rate limit ends the cycle's downloads", async () => {
    const fake = server();
    post(fake, [fake.attach("a.png", "one"), fake.attach("b.png", "two")]);
    fake.downloadStatuses.push(429);
    const { src, clock } = setup(fake);
    const first = await cycle(src, null);
    expect(fake.downloads).toHaveLength(1);
    clock.now += 60 * 60_000;
    expect(filesOf((await cycle(src, first.cursor)).docs)).toHaveLength(2);
  });
});

describe("the order files are read in", () => {
  test("every message comes before any download, then files newest first", async () => {
    const fake = server();
    fake.addChannel("1", { id: "11", type: 0, name: "random" });
    post(fake, [fake.attach("old.png", "old")], { at: "2026-03-01T09:00:00.000Z" });
    post(fake, [fake.attach("new.png", "new")], { at: "2026-03-07T09:00:00.000Z" });
    post(fake, [fake.attach("mid.png", "mid")], { at: "2026-03-05T09:00:00.000Z", channel: "11" });
    const { src } = setup(fake, { filesPerCall: 1 });
    const { order } = await cycle(src, null);
    expect(order.slice(0, 3).sort()).toEqual(["10:2026-03-01", "10:2026-03-07", "11:2026-03-05"]);
    expect(fake.downloads.map((d) => d.path.split("/").at(-1))).toEqual([
      "new.png",
      "mid.png",
      "old.png",
    ]);
  });

  test("a cycle reads its share and later cycles the rest", async () => {
    const fake = server();
    for (let day = 1; day <= 5; day++) {
      post(fake, [fake.attach(`${day}.png`, `page ${day}`)], {
        at: `2026-03-0${day}T09:00:00.000Z`,
      });
    }
    const { src } = setup(fake, { filesPerCall: 1, filesPerCycle: 2 });
    const first = await cycle(src, null);
    expect(filesOf(first.docs)).toHaveLength(2);
    const second = await cycle(src, first.cursor);
    expect(filesOf(second.docs)).toHaveLength(2);
    expect(filesOf((await cycle(src, second.cursor)).docs)).toHaveLength(1);
    expect(fake.downloads).toHaveLength(5);
  });

  test("a file on a new message is read on the visit that finds it", async () => {
    const fake = server();
    fake.post(msg("10", MAYA, AT, "hello"));
    const { src } = setup(fake);
    const first = await cycle(src, null);
    post(fake, [fake.attach("a.png", "receipt")], { at: "2026-03-08T10:00:00.000Z" });
    const second = await cycle(src, first.cursor);
    expect(second.order).toHaveLength(2);
    expect(second.pages).toBe(1);
  });

  test("channels indexed before their files were are gone over once, and only once", async () => {
    const fake = server();
    for (let i = 0; i < 250; i++) {
      const at = new Date(Date.parse("2026-02-01T00:00:00.000Z") + i * 3 * 60 * 60_000);
      fake.post(msg("10", DAVID, at.toISOString(), `note ${i}`));
    }
    post(fake, [fake.attach("early.png", "early text")], { at: "2026-02-02T09:00:00.000Z" });
    const { make } = setup(fake, { pagesPerCall: 1 });
    const before = await cycle(make({ reads: false }), null);
    expect(before.cursor.channels["10"].files).toBeUndefined();

    const src = make();
    const upgraded = await cycle(src, before.cursor);
    expect(
      filesOf(upgraded.docs)
        .map((f) => f.content)
        .join(),
    ).toContain("early text");
    // The one day that holds a file is written again, not the whole history.
    expect(new Set(upgraded.order.map((id) => id.slice(0, 13)))).toEqual(
      new Set(["10:2026-02-02"]),
    );
    expect(upgraded.cursor.channels["10"].files).toBe(true);

    fake.requests.length = 0;
    await cycle(src, upgraded.cursor);
    expect(fake.requests.filter((r) => r.path.includes("/messages"))).toHaveLength(1);
  });

  test.each([
    ["the same run", false],
    ["a restarted one", true],
  ])("a page of files that never arrived is sent again by %s", async (_, restart) => {
    const fake = server();
    for (const day of ["03", "04"]) {
      post(fake, [fake.attach(`${day}.png`, `page ${day}`)], {
        at: `2026-03-${day}T09:00:00.000Z`,
      });
    }
    const { make } = setup(fake, { filesPerCall: 1, disk: disk() });
    let src = make();
    let cursor: DiscordCursor | null = null;
    for (;;) {
      const page = await src.sync(cursor);
      // Read, and lost on its way to the gateway.
      if (page.documents.some((doc) => doc.metadata.documentType === "attachment")) break;
      cursor = page.cursor;
    }
    if (restart) src = make();
    const { docs } = await cycle(src, cursor);
    expect(filesOf(docs)).toHaveLength(2);
    expect(fake.downloads).toHaveLength(2);
  });

  test("a restart part-way through the files goes on with them", async () => {
    const fake = server();
    for (let day = 1; day <= 3; day++) {
      post(fake, [fake.attach(`${day}.png`, `page ${day}`)], {
        at: `2026-03-0${day}T09:00:00.000Z`,
      });
    }
    const { make } = setup(fake, { filesPerCall: 1, disk: disk() });
    const opening = await make().sync(null);
    expect(opening.hasMore).toBe(true);
    const restarted = make();
    const rest = await cycle(restarted, opening.cursor);
    await cycle(restarted, rest.cursor);
    expect(fake.downloads).toHaveLength(3);
  });
});

describe("files and deletions", () => {
  test("a deleted message takes its file's document with it", async () => {
    const fake = server();
    const gone = post(fake, [fake.attach("a.png", "secret plan")]);
    post(fake, [fake.attach("b.png", "public plan")], { by: JAMIE });
    const { src } = setup(fake);
    const first = await cycle(src, null);
    const doc = filesOf(first.docs).find((f) => f.content.includes("secret plan"))!;
    fake.messages.set(
      "10",
      fake.messages.get("10")!.filter((m) => m.id !== gone.id),
    );
    const second = await cycle(src, first.cursor);
    expect(second.deleted).toEqual([doc.externalId]);
    expect(second.docs.get(DAY)!.content).not.toContain("a.png");
  });

  test("a day deleted whole leaves nothing waiting to be read", async () => {
    const fake = server();
    post(fake, [fake.attach("a.png", "text")]);
    fake.downloadStatuses.push(503);
    const { src, clock } = setup(fake);
    const first = await cycle(src, null);
    fake.messages.set("10", []);
    const second = await cycle(src, first.cursor);
    expect(second.deleted).toEqual([DAY]);
    clock.now += 48 * 60 * 60_000;
    expect((await cycle(src, second.cursor)).pages).toBe(1);
  });

  test("an older day read again for a file drops what was deleted from it", async () => {
    const fake = server();
    post(fake, [fake.attach("a.png", "kept file")]);
    const extra = fake.post(msg("10", JAMIE, "2026-03-08T10:00:00.000Z", "delete me"));
    fake.post(msg("10", JAMIE, "2026-03-09T10:00:00.000Z", "next day"));
    fake.downloadStatuses.push(503);
    const { src, clock } = setup(fake);
    const first = await cycle(src, null);
    fake.messages.set(
      "10",
      fake.messages.get("10")!.filter((m) => m.id !== extra.id),
    );
    clock.now += 60 * 60_000;
    const second = await cycle(src, first.cursor);
    expect(second.docs.get(DAY)!.content).not.toContain("delete me");
    expect(filesOf(second.docs)).toHaveLength(1);
  });

  test("messages Discord blanks do not cost an older day its text or its files", async () => {
    const fake = server();
    const sent = post(fake, [fake.attach("a.png", "first"), fake.attach("b.png", "second")]);
    fake.post(msg("10", JAMIE, "2026-03-09T10:00:00.000Z", "next day"));
    const { src, clock } = setup(fake, { filesPerCycle: 1, filesPerCall: 1 });
    const first = await cycle(src, null);
    const attachments = sent.attachments;
    sent.attachments = [];
    clock.now += 48 * 60 * 60_000;
    const blanked = await cycle(src, first.cursor);
    expect(blanked.order).toEqual([]);
    expect(blanked.deleted).toEqual([]);
    sent.attachments = attachments;
    clock.now += 48 * 60 * 60_000;
    expect(filesOf((await cycle(src, blanked.cursor)).docs)).toHaveLength(2);
  });

  test("a channel deleted with files still waiting keeps its documents and stops asking", async () => {
    const fake = server();
    fake.addChannel("1", { id: "11", type: 0, name: "random" });
    fake.post(msg("11", JAMIE, AT, "still here"));
    post(fake, [fake.attach("a.png", "text")]);
    fake.downloadStatuses.push(503);
    const { src, clock } = setup(fake);
    const first = await cycle(src, null);
    fake.messages.delete("10");
    fake.guilds.get("1")!.channels.shift();
    clock.now += 48 * 60 * 60_000;
    const second = await cycle(src, first.cursor);
    expect(second.deleted).toEqual([]);
    clock.now += 48 * 60 * 60_000;
    expect((await cycle(src, second.cursor)).pages).toBe(1);
  });

  test("a channel the bot may no longer read keeps its files waiting", async () => {
    const fake = server();
    fake.addChannel("1", { id: "11", type: 0, name: "random" });
    fake.post(msg("11", JAMIE, AT, "still here"));
    post(fake, [fake.attach("a.png", "text")]);
    fake.downloadStatuses.push(503);
    const { src, clock } = setup(fake);
    const first = await cycle(src, null);
    fake.forbidden.add("10");
    clock.now += 48 * 60 * 60_000;
    const refused = await cycle(src, first.cursor);
    expect(refused.order).toEqual([]);
    fake.forbidden.clear();
    clock.now += 48 * 60 * 60_000;
    expect(filesOf((await cycle(src, refused.cursor)).docs)).toHaveLength(1);
  });

  test("a resync reads every file again, and keeps the text of one that is gone", async () => {
    const fake = server();
    post(fake, [fake.attach("a.png", "kept words")]);
    const { src } = setup(fake);
    await cycle(src, null);
    fake.files.clear();
    const again = await cycle(src, null);
    expect(fake.downloads).toHaveLength(2);
    expect(
      filesOf(again.docs)
        .map((f) => f.content)
        .join(),
    ).toContain("kept words");
  });
});

test("a host that reads no files leaves names alone and nothing in the cursor", async () => {
  const fake = server();
  post(fake, [fake.attach("a.png", "text"), voice(fake, "words")]);
  const { docs, cursor, pages } = await cycle(setup(fake, { reads: false }).src, null);
  expect(docs.get(DAY)!.content).toContain("[Attachment: a.png] [Attachment: voice-message.ogg]");
  expect(cursor.files).toBeUndefined();
  expect(pages).toBe(1);
  expect(fake.downloads).toEqual([]);
});

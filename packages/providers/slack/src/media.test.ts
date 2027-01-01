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
import { SlackClient } from "./client.js";
import { CHANNEL, CREDENTIAL, FakeSlack, MemoryAnalytics } from "./fake-slack.js";
import { DOWNLOAD_TIMEOUT_MS, slackFileReader } from "./media.js";
import { SlackSource } from "./source.js";
import { slackStateSpec } from "./state.js";
import { DAY, slackTs } from "./types.js";
import type { AttachmentExtractFn, AudioTranscribeFn, ExtractionResult } from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput, SyncIssue } from "@omnesis/types";
import type { SlackSourceOptions } from "./source.js";
import type { SlackCursor } from "./state.js";
import type { Message, SlackFile } from "./types.js";

const NOW = Date.parse("2026-05-20T12:00:00Z");
const HOUR = 3_600_000;
const YESTERDAY = Date.parse("2026-05-19T09:00:00Z");
const sourceId = SourceId("slack:TEXAMPLE-USELF00");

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

interface Setup extends Partial<SlackSourceOptions> {
  /** False for a build or host that reads no files. */
  reads?: boolean;
  transcribeAudio?: AudioTranscribeFn;
  pictures?: SourcePictures;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function harness(base: Setup = {}) {
  const server = new FakeSlack();
  const db = new MemoryAnalytics();
  const clock = { now: NOW };
  const stateDir = mkdtempSync(join(tmpdir(), "omnesis-slack-"));
  dirs.push(stateDir);
  const make = (over: Setup = {}): SlackSource => {
    const { reads = true, transcribeAudio = hear, pictures, ...rest } = { ...base, ...over };
    const store = new ChatFileStore("slack", { stateDir, configDir: stateDir });
    return new SlackSource({
      accountId: "TEXAMPLE-USELF00",
      sourceId,
      providerId: ProviderId("slack:TEXAMPLE-USELF00"),
      session: false,
      historyDays: 180,
      host: { now: () => new Date(clock.now), analytics: db },
      acquire: () => Promise.resolve(CREDENTIAL),
      clientOptions: { fetchImpl: server.fetch, paceMs: 0 },
      ...(reads
        ? {
            media: {
              store,
              reader: slackFileReader(false, {
                store,
                sourceId,
                attachmentConfig: resolveAttachmentConfig({}, { defaultEnabled: true }),
                transcribeAudio,
                extractAttachment: readText,
                ...(pictures ? { pictures } : {}),
                now: () => clock.now,
                downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
              }),
            },
          }
        : {}),
      ...rest,
    });
  };
  /** What a gateway holds after every page so far. */
  const held = new Map<string, DocumentInput>();
  const h = { server, db, clock, make, src: make(), held };
  return h;
}
type Harness = ReturnType<typeof harness>;

interface Cycle {
  order: string[];
  deleted: string[];
  issues: SyncIssue[];
  cursor: SlackCursor;
  pages: number;
}

async function cycle(h: Harness, start: SlackCursor | null, src = h.src): Promise<Cycle> {
  const order: string[] = [];
  const deleted: string[] = [];
  const issues: SyncIssue[] = [];
  let cursor = start;
  for (let pages = 1; pages <= 600; pages++) {
    const page = await src.syncStructured(cursor);
    h.db.commit(page.analytics);
    for (const id of page.deletedExternalIds ?? []) {
      h.held.delete(id);
      deleted.push(id);
    }
    for (const doc of page.documents ?? []) {
      h.held.set(doc.externalId, doc);
      order.push(doc.externalId);
      if (doc.items) expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    }
    issues.push(...(page.issues ?? []));
    // As the collector keeps it.
    cursor = slackStateSpec.decode(JSON.parse(JSON.stringify(page.cursor)));
    expect(cursor).not.toBeNull();
    if (!page.hasMore) return { order, deleted, issues, cursor: cursor!, pages };
  }
  throw new Error("the cycle never finished");
}

let seconds = 0;
function post(h: Harness, files: SlackFile[], over: Partial<Message> & { at?: number } = {}) {
  const { at = YESTERDAY, ...rest } = over;
  const message: Message = {
    ts: slackTs(at + ++seconds * 1000),
    user: "UOTHER0",
    text: "",
    ...(files.length ? { files } : {}),
    ...rest,
  };
  h.server.messages.push(message);
  return message;
}
const clip = (h: Harness, words: string) =>
  h.server.share("audio_message.m4a", words, { mimetype: "audio/mp4", subtype: "slack_audio" });

const filesOf = (h: Harness) =>
  [...h.held.values()].filter((doc) => doc.metadata.documentType === "attachment");
const textsOf = (h: Harness) =>
  filesOf(h)
    .map((doc) => doc.content)
    .join("\n");
const dayDoc = (h: Harness, day = "2026-05-19") => h.held.get(`${CHANNEL.id}:${day}`)!;
/** What a build that did not read files left of a file on a stored message. */
function forgetFileDetails(h: Harness): void {
  for (const row of h.db.tables.get("slack_messages") ?? []) {
    const raw = JSON.parse(String(row.raw)) as Message;
    if (!raw.files) continue;
    raw.files = raw.files.map(({ name, permalink }) => ({ name, permalink }));
    row.raw = JSON.stringify(raw);
    // Its signature was of the rows it wrote.
    for (const day of h.db.tables.get("slack_days") ?? [])
      if (day.day === row.day) day.hash = `bare ${String(day.hash)}`;
  }
}

describe("files shared in a conversation", () => {
  test("a recorded clip becomes the words of its message, downloaded once", async () => {
    const h = harness();
    post(h, [clip(h, "the venue is booked")]);
    const first = await cycle(h, null);
    const day = dayDoc(h);
    expect(day.content).toMatch(/\[File: audio_message\.m4a — \S+\] the venue is booked/);
    const [item] = day.items!.items;
    expect(day.content.slice(item.textStart, item.textEnd)).toBe("the venue is booked");
    expect(filesOf(h)).toEqual([]);
    expect(first.issues).toEqual([]);

    expect((await cycle(h, first.cursor)).order).toEqual([]);
    expect(h.server.downloads).toHaveLength(1);
  });

  test("a recording sent with a text keeps the text as the sender's words", async () => {
    const h = harness();
    post(h, [h.server.share("demo.mp3", "la la la", { mimetype: "audio/mpeg" })], {
      text: "new mix",
    });
    await cycle(h, null);
    const day = dayDoc(h);
    expect(day.content).toMatch(/new mix \[File: demo\.mp3 — \S+\] la la la/);
    const [item] = day.items!.items;
    expect(day.content.slice(item.textStart, item.textEnd)).toBe("new mix");
  });

  test("a clip waits for a transcriber and says so", async () => {
    const h = harness();
    post(h, [clip(h, "call me back")]);
    const first = await cycle(h, null, h.make({ transcribeAudio: () => Promise.resolve(null) }));
    expect(dayDoc(h).content).toMatch(/\[File: audio_message\.m4a — \S+ — .+\]/);
    expect(first.issues).toHaveLength(1);
    h.clock.now += HOUR;
    await cycle(h, first.cursor);
    expect(dayDoc(h).content).toContain("call me back");
  });

  test("a picture with text and a document each become an attachment of their day", async () => {
    const h = harness();
    post(h, [
      h.server.share("whiteboard.png", "ship on Friday"),
      h.server.share("plan.pdf", "phase one", { mimetype: "application/pdf" }),
    ]);
    const { issues } = await cycle(h, null);
    expect(textsOf(h)).toContain("ship on Friday");
    expect(textsOf(h)).toContain("phase one");
    for (const file of filesOf(h))
      expect(file.metadata.extra?.parentExternalId).toBe(dayDoc(h).externalId);
    expect(dayDoc(h).metadata.extra?.attachments).toMatchObject([
      { filename: "whiteboard.png", extracted: true },
      { filename: "plan.pdf", extracted: true },
    ]);
    expect(issues).toEqual([]);
  });

  test("a picture without text is handed over and described", async () => {
    const pictures = fakePictures();
    const h = harness({ pictures });
    post(h, [h.server.share("cat.png", "")], { ts: slackTs(YESTERDAY) });
    const first = await cycle(h, null);
    const [picture] = filesOf(h);
    expect(picture.content).toContain(
      "Photo sent by River Example in workshop on 2026-05-19 at 09:00",
    );
    expect(pictures.considered.map((p) => p.externalId)).toEqual([picture.externalId]);
    expect((await cycle(h, first.cursor)).order).toEqual([]);
  });

  test("a file in a thread reply belongs to the day the reply was written", async () => {
    const h = harness();
    const root = post(h, [], { text: "any news?", at: YESTERDAY - 2 * DAY });
    const reply = post(h, [h.server.share("note.png", "all done")], { thread_ts: root.ts });
    Object.assign(root, { thread_ts: root.ts, reply_count: 1, latest_reply: reply.ts });
    await cycle(h, null);
    expect(filesOf(h).map((f) => f.metadata.extra?.parentExternalId)).toEqual([
      dayDoc(h).externalId,
    ]);
    expect(dayDoc(h, "2026-05-17").content).not.toContain("note.png");
  });

  test("a file on a new message is read on the visit that finds it", async () => {
    const h = harness();
    post(h, [], { text: "hello" });
    const first = await cycle(h, null);
    post(h, [h.server.share("a.png", "receipt")]);
    const second = await cycle(h, first.cursor);
    expect(textsOf(h)).toContain("receipt");
    // The day once, already with its file.
    expect(second.order).toHaveLength(2);
  });
});

describe("the sign-in and the file host", () => {
  test("the sign-in goes to Slack's file host and nowhere else", async () => {
    const h = harness();
    post(h, [
      h.server.share("a.png", "one"),
      h.server.share("b.png", "two", { url_private: "https://files.example.com/b.png" }),
      h.server.share("c.png", "three", { url_private: "http://files.slack.com/c.png" }),
      h.server.share("d.png", "four", { url_private: "https://files.slack.com.example.com/d" }),
    ]);
    await cycle(h, null);
    expect(textsOf(h)).toContain("one");
    expect(h.server.downloads.map((d) => new URL(d.url).host)).toEqual(["files.slack.com"]);
    expect(h.server.downloads[0].headers.authorization).toBe("Bearer fictional-token");
    expect(h.server.calls.every((c) => new URL(c.url).host === "slack.com")).toBe(true);
  });

  test("session mode sends its cookie with the download", async () => {
    const server = new FakeSlack();
    const file = server.share("a.png", "one");
    const client = new SlackClient(
      { ...CREDENTIAL, cookie: "fictional-cookie", userAgent: "Example/1.0" },
      { fetchImpl: server.fetch },
    );
    const limits = { maxBytes: 100, timeoutMs: 1000 };
    const got = await client.downloadFile(
      { url: file.url_private!, mimeType: "image/png" },
      limits,
    );
    expect(got.kind).toBe("data");
    expect(server.downloads[0].headers).toMatchObject({
      cookie: "d=fictional-cookie",
      "user-agent": "Example/1.0",
    });
  });

  test.each([
    ["a redirect to the sign-in page", () => new Response("", { status: 302 }), "refused"],
    [
      "the sign-in page itself",
      () => new Response("<html>", { headers: { "Content-Type": "text/html; charset=utf-8" } }),
      "refused",
    ],
    ["403", () => new Response("", { status: 403 }), "refused"],
    ["404", () => new Response("", { status: 404 }), "gone"],
    ["500", () => new Response("", { status: 500 }), "failed"],
    ["more than the limit", () => new Response("x".repeat(200)), "too-large"],
    [
      "a rate limit",
      () => new Response("", { status: 429, headers: { "Retry-After": "7" } }),
      "slow-down",
    ],
  ])("%s is told apart", async (_what, answer, kind) => {
    const server = new FakeSlack();
    const file = server.share("a.png", "one");
    server.downloadAnswers.push(answer());
    const client = new SlackClient(CREDENTIAL, { fetchImpl: server.fetch });
    const got = await client.downloadFile(
      { url: file.url_private!, mimeType: "image/png" },
      { maxBytes: 100, timeoutMs: 1000 },
    );
    expect(got.kind).toBe(kind);
    if (got.kind === "slow-down") expect(got.retryAfterMs).toBe(7000);
  });

  test("a token without files:read says what to add, and messages still arrive", async () => {
    const h = harness();
    h.server.filesDenied = true;
    post(h, [h.server.share("a.png", "the door code")], { text: "here it is" });
    const first = await cycle(h, null);
    expect(dayDoc(h).content).toContain("here it is");
    expect(first.issues).toMatchObject([{ code: "slack-files-refused", kind: "permission" }]);
    expect(first.issues[0].remediation?.steps.join(" ")).toContain("files:read");
    h.server.filesDenied = false;
    h.clock.now += HOUR;
    const second = await cycle(h, first.cursor);
    expect(textsOf(h)).toContain("the door code");
    expect(second.issues).toEqual([]);
  });
});

describe("the order files are read in", () => {
  test("every message comes before any download, then files newest first", async () => {
    const h = harness({ filesPerCall: 1 });
    for (const [name, back] of [
      ["old", 9],
      ["new", 2],
      ["mid", 5],
    ] as const)
      post(h, [h.server.share(`${name}.png`, name)], { at: NOW - back * DAY });
    const { order } = await cycle(h, null);
    expect(order.slice(0, 3).every((id) => /:\d{4}-\d\d-\d\d$/.test(id))).toBe(true);
    expect(h.server.downloads.map((d) => d.url.split("/").at(-1))).toEqual([
      "new.png",
      "mid.png",
      "old.png",
    ]);
  });

  test("a cycle reads its share and later cycles the rest", async () => {
    const h = harness({ filesPerCall: 1, filesPerCycle: 2 });
    for (let back = 1; back <= 5; back++)
      post(h, [h.server.share(`${back}.png`, `page ${back}`)], { at: NOW - back * DAY });
    let { cursor } = await cycle(h, null);
    expect(filesOf(h)).toHaveLength(2);
    ({ cursor } = await cycle(h, cursor));
    expect(filesOf(h)).toHaveLength(4);
    await cycle(h, cursor);
    expect(filesOf(h)).toHaveLength(5);
    expect(h.server.downloads).toHaveLength(5);
  });

  test("a failed download is tried again later without reading the day again", async () => {
    const h = harness();
    post(h, [h.server.share("a.png", "the door code")], { at: NOW - 60 * DAY });
    h.server.downloadAnswers.push(new Response("", { status: 503 }));
    const first = await cycle(h, null);
    expect(filesOf(h)).toEqual([]);
    const soon = await cycle(h, first.cursor);
    expect(h.server.downloads).toHaveLength(1);
    h.clock.now += HOUR;
    h.server.calls.length = 0;
    await cycle(h, soon.cursor);
    expect(textsOf(h)).toContain("the door code");
    const oldest = h.server.calls.flatMap((c) => c.params.get("oldest") ?? []).map(Number);
    expect(Math.min(...oldest) * 1000).toBeGreaterThan(NOW - 40 * DAY);
  });

  test.each([
    ["the same run", false],
    ["a restarted one", true],
  ])("a page of files that never arrived is sent again by %s", async (_, restart) => {
    const h = harness({ filesPerCall: 1 });
    for (const back of [1, 2])
      post(h, [h.server.share(`${back}.png`, `page ${back}`)], { at: NOW - back * DAY });
    let cursor: SlackCursor | null = null;
    for (;;) {
      const page = await h.src.syncStructured(cursor);
      // Read, and lost on its way to the gateway.
      if (page.documents?.some((doc) => doc.metadata.documentType === "attachment")) break;
      h.db.commit(page.analytics);
      for (const doc of page.documents ?? []) h.held.set(doc.externalId, doc);
      cursor = page.cursor;
    }
    await cycle(h, cursor, restart ? h.make() : h.src);
    expect(filesOf(h)).toHaveLength(2);
    expect(h.server.downloads).toHaveLength(2);
  });

  test("a restart part-way through the files goes on with them", async () => {
    const h = harness({ filesPerCall: 1 });
    for (let back = 1; back <= 3; back++)
      post(h, [h.server.share(`${back}.png`, `page ${back}`)], { at: NOW - back * DAY });
    let cursor: SlackCursor | null = null;
    while (!h.server.downloads.length) {
      const page = await h.src.syncStructured(cursor);
      h.db.commit(page.analytics);
      for (const doc of page.documents ?? []) h.held.set(doc.externalId, doc);
      cursor = page.cursor;
    }
    const restarted = h.make();
    const rest = await cycle(h, cursor, restarted);
    await cycle(h, rest.cursor, restarted);
    expect(filesOf(h)).toHaveLength(3);
    expect(h.server.downloads).toHaveLength(3);
  });
});

describe("history stored before files were read", () => {
  /** A conversation as an earlier build left it: old days whose files are names alone. */
  async function stored(h: Harness) {
    const root = post(h, [], { text: "where is it?", at: NOW - 100 * DAY });
    const reply = post(h, [h.server.share("late.png", "late answer")], {
      thread_ts: root.ts,
      at: NOW - 98 * DAY,
    });
    Object.assign(root, { thread_ts: root.ts, reply_count: 1, latest_reply: reply.ts });
    post(h, [h.server.share("early.png", "early text")], { at: NOW - 90 * DAY });
    post(h, [clip(h, "spoken long ago")], { at: NOW - 80 * DAY });
    for (let back = 40; back < 60; back++) post(h, [], { text: "chat", at: NOW - back * DAY });
    const old = h.make({ reads: false });
    let { cursor } = await cycle(h, null, old);
    ({ cursor } = await cycle(h, cursor, old));
    forgetFileDetails(h);
    return cursor;
  }

  test("its files are looked up once, and read", async () => {
    const h = harness();
    const before = await stored(h);
    expect(before.channels[CHANNEL.id].files).toBeUndefined();
    h.server.calls.length = 0;
    const upgraded = await cycle(h, before);
    expect(textsOf(h)).toContain("early text");
    expect(textsOf(h)).toContain("late answer");
    expect([...h.held.values()].some((d) => d.content.includes("spoken long ago"))).toBe(true);
    expect(h.server.calls.filter((c) => c.method === "files.info")).toHaveLength(3);
    // Only the days that hold a file are written again.
    const days = new Set(upgraded.order.map((id) => id.slice(0, CHANNEL.id.length + 11)));
    expect(days.size).toBe(4);
    expect(upgraded.cursor.channels[CHANNEL.id].files).toBe(true);

    h.server.calls.length = 0;
    expect((await cycle(h, upgraded.cursor)).order).toEqual([]);
    expect(h.server.calls.some((c) => c.method === "files.info")).toBe(false);
  });

  test("a file Slack no longer has keeps its name and is not asked for again", async () => {
    const h = harness();
    const before = await stored(h);
    h.server.files.clear();
    const upgraded = await cycle(h, before);
    expect(filesOf(h)).toEqual([]);
    expect([...h.held.values()].some((d) => d.content.includes("[File: early.png"))).toBe(true);
    expect(h.server.downloads).toEqual([]);
    expect(upgraded.issues).toEqual([]);
    expect(upgraded.cursor.channels[CHANNEL.id].files).toBe(true);
  });

  test("without files:read it waits, reports, and goes on once allowed", async () => {
    const h = harness();
    const before = await stored(h);
    h.server.filesDenied = true;
    const denied = await cycle(h, before);
    expect(denied.issues).toMatchObject([{ code: "slack-files-refused" }]);
    expect(denied.cursor.channels[CHANNEL.id].files).toBeUndefined();
    h.server.filesDenied = false;
    const allowed = await cycle(h, denied.cursor);
    expect(textsOf(h)).toContain("early text");
    expect(allowed.issues).toEqual([]);
  });

  test("a lookup that fails holds up that conversation alone, until the next cycle", async () => {
    const h = harness();
    const second = { ...CHANNEL, id: "CSECOND", name: "second" };
    const before = await stored(h);
    // The fake serves every message in every conversation.
    h.server.conversations.push(second);
    const old = h.make({ reads: false });
    let { cursor } = await cycle(h, before, old);
    ({ cursor } = await cycle(h, cursor, old));
    forgetFileDetails(h);
    h.server.failLookups = 1;
    const broken = await cycle(h, cursor);
    expect(broken.cursor.channels[CHANNEL.id].files).toBeUndefined();
    expect(broken.cursor.channels.CSECOND.files).toBe(true);
    const fixed = await cycle(h, broken.cursor);
    expect(fixed.cursor.channels[CHANNEL.id].files).toBe(true);
  });

  test("a day with more files than one call looks up is finished over several", async () => {
    const h = harness();
    post(
      h,
      Array.from({ length: 30 }, (_, i) => h.server.share(`${i}.png`, `page ${i}`)),
      { at: NOW - 90 * DAY },
    );
    const old = h.make({ reads: false });
    let { cursor } = await cycle(h, null, old);
    ({ cursor } = await cycle(h, cursor, old));
    forgetFileDetails(h);
    await cycle(h, cursor);
    expect(filesOf(h)).toHaveLength(30);
    expect(h.server.calls.filter((c) => c.method === "files.info")).toHaveLength(30);
  });

  test("a build that reads no files can take the cursor back and return it", async () => {
    const h = harness({ filesPerCall: 1, filesPerCycle: 1 });
    for (let back = 1; back <= 3; back++)
      post(h, [h.server.share(`${back}.png`, `page ${back}`)], { at: NOW - back * DAY });
    const first = await cycle(h, null);
    // What an earlier build's own schema leaves of it.
    const { files: _files, ...channel } = first.cursor.channels[CHANNEL.id];
    const older = await cycle(
      h,
      { ...first.cursor, channels: { [CHANNEL.id]: channel } },
      h.make({ reads: false }),
    );
    forgetFileDetails(h);
    const back = h.make({ filesPerCycle: 200 });
    const { cursor } = await cycle(h, older.cursor, back);
    await cycle(h, cursor, back);
    expect(filesOf(h)).toHaveLength(3);
  });
});

describe("files and deletions", () => {
  test("a deleted message takes its file's document with it", async () => {
    const h = harness();
    const gone = post(h, [h.server.share("a.png", "secret plan")]);
    post(h, [h.server.share("b.png", "public plan")]);
    const first = await cycle(h, null);
    const doc = filesOf(h).find((f) => f.content.includes("secret plan"))!;
    h.server.messages = h.server.messages.filter((m) => m.ts !== gone.ts);
    const second = await cycle(h, first.cursor);
    expect(second.deleted).toEqual([doc.externalId]);
    expect(dayDoc(h).content).not.toContain("a.png");
    expect(textsOf(h)).toContain("public plan");
  });

  test("a day deleted whole leaves nothing waiting to be read", async () => {
    const h = harness();
    post(h, [h.server.share("a.png", "text")]);
    h.server.downloadAnswers.push(new Response("", { status: 503 }));
    const first = await cycle(h, null);
    h.server.messages = [];
    const second = await cycle(h, first.cursor);
    expect(second.deleted).toContain(`${CHANNEL.id}:2026-05-19`);
    h.clock.now += 48 * HOUR;
    await cycle(h, second.cursor);
    expect(h.server.downloads).toHaveLength(1);
  });
});

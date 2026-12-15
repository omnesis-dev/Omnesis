// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { encodeSourceState, resolveSourceState } from "@omnesis/source-sdk";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId, SyncError } from "@omnesis/types";
import { QuoClient } from "./client.js";
import { CALLS_OVERLAP_MS, QuoCallsSource } from "./calls-source.js";
import { quoCallsStateSpec } from "./calls-state.js";
import {
  FAKE_API_KEY,
  FAKE_ORG_ID,
  FakeQuo,
  JAMIE,
  MAIN_LINE,
  MAYA,
  OWNER,
} from "./testing/fake-quo.js";
import type { SyncResult } from "@omnesis/source-sdk";
import type { QuoCallsCursor } from "./calls-state.js";

const START = Date.parse("2026-10-15T12:00:00.000Z");

function setup(opts: { target?: number; pageLimit?: number; lookbackHours?: number } = {}) {
  const fake = new FakeQuo();
  let now = START;
  const sleeps: number[] = [];
  const client = new QuoClient(FAKE_API_KEY, {
    fetchImpl: fake.fetch,
    minSpacingMs: 0,
    now: () => now,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
  const host = fakeSourceHost({ now: () => new Date(now) });
  const make = () =>
    new QuoCallsSource({
      client,
      providerId: ProviderId(`quo:${FAKE_ORG_ID}`),
      sourceId: SourceId(`quo-calls:${FAKE_ORG_ID}`),
      organizationId: FAKE_ORG_ID,
      host,
      historyDays: 180,
      lookbackHours: opts.lookbackHours ?? 24,
      targetCallsPerCall: opts.target ?? 50,
      pageLimit: opts.pageLimit ?? 50,
    });
  return {
    fake,
    sleeps,
    source: make(),
    make,
    advance: (ms: number) => {
      now += ms;
    },
    at: (offsetMs: number) => new Date(START + offsetMs).toISOString(),
  };
}

async function drain(source: QuoCallsSource, cursor: QuoCallsCursor | null) {
  const pages: SyncResult<QuoCallsCursor>[] = [];
  let current = cursor;
  for (let i = 0; i < 100; i++) {
    const page = await source.sync(current);
    pages.push(page);
    current = roundTrip(page.cursor);
    if (!page.hasMore) {
      const documents = pages.flatMap((p) => p.documents);
      return {
        documents,
        ids: documents.map((d) => d.externalId),
        deleted: pages.flatMap((p) => p.deletedExternalIds),
        cursor: current,
        pages,
      };
    }
  }
  throw new Error("sync never finished");
}

function roundTrip(cursor: QuoCallsCursor): QuoCallsCursor {
  const stored = JSON.parse(JSON.stringify(encodeSourceState(quoCallsStateSpec, cursor)));
  const outcome = resolveSourceState(quoCallsStateSpec, stored, { sourceId: "quo-calls" });
  expect(outcome.kind).toBe("resume");
  return (outcome as { state: QuoCallsCursor }).state;
}

const HOUR = 3_600_000;

describe("bootstrap", () => {
  test("backfills every call in the history window, with summary, transcript and voicemail", async () => {
    const { fake, source, at } = setup();
    const answered = fake.addCall({ createdAt: at(-3 * HOUR) });
    fake.setTranscript(answered.id, [
      { speaker: MAYA, text: "Is the studio free on Saturday?" },
      { speaker: MAIN_LINE.phoneNumber, actorId: OWNER.id, text: "Yes, from ten." },
    ]);
    const placed = fake.addCall({
      createdAt: at(-2 * HOUR),
      direction: "outgoing",
      participants: [
        { phoneNumber: MAIN_LINE.phoneNumber, actorId: OWNER.id },
        { phoneNumber: JAMIE, actorId: null },
      ],
    });
    fake.setTranscript(placed.id, [{ speaker: JAMIE, text: "Thanks for calling back." }]);
    fake.addCall({
      createdAt: at(-HOUR),
      status: "missed",
      answeredAt: null,
      answeredBy: null,
      duration: 0,
      summary: {
        status: "absent",
        type: null,
        summary: null,
        nextSteps: null,
        jobs: null,
        title: null,
      },
      voicemail: {
        id: "VMexample01",
        status: "completed",
        duration: 20,
        recordingUrl: "https://example.com/vm.mp3",
        transcript: "Calling about the Saturday session.",
      },
    });

    const { ids, documents, cursor } = await drain(source, null);

    expect(ids.sort()).toEqual(["ACcall0001", "ACcall0002", "ACcall0003"]);
    const first = documents.find((d) => d.externalId === "ACcall0001")!;
    expect(first.content).toContain("## Summary\n- Call 1 covered the studio booking.");
    expect(first.content).toContain("## Next steps\n- Send the booking form.");
    expect(first.content).toContain(`**${MAYA}** [0:00]: Is the studio free on Saturday?`);
    expect(first.content).toContain("**Robin** [0:10]: Yes, from ten.");
    const voicemail = documents.find((d) => d.externalId === "ACcall0003")!;
    expect(voicemail.title).toBe(`Voicemail from ${MAYA}`);
    expect(voicemail.content).toContain("## Voicemail\nCalling about the Saturday session.");
    // Nothing is waiting on Quo, so nothing is pending.
    expect(cursor.pending).toBeUndefined();
    expect(cursor.watermark?.at).toBe(at(-HOUR));
  });

  test("walks a long history over several calls without losing or repeating a call", async () => {
    const { fake, source, at } = setup({ target: 3, pageLimit: 2 });
    for (let i = 0; i < 11; i++) {
      fake.addCall({ createdAt: at(-(48 + i) * HOUR), answeredAt: null, duration: 0 });
    }
    const { ids, pages } = await drain(source, null);
    expect(pages.length).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(11);
    expect(ids).toHaveLength(11);
  });

  test("asks for summaries and voicemails inline and transcripts only for calls someone spoke on", async () => {
    const { fake, source, at } = setup();
    fake.addCall({ createdAt: at(-HOUR) });
    fake.addCall({ createdAt: at(-HOUR / 2), status: "missed", answeredAt: null, duration: 0 });
    await drain(source, null);
    const calls = fake.requests.filter((r) => r.startsWith("/calls"));
    expect(calls[0]).toContain("include=summary,voicemail");
    expect(calls.filter((r) => r.endsWith("/transcripts?limit=50"))).toEqual([
      "/calls/ACcall0001/transcripts?limit=50",
    ]);
  });
});

describe("incremental", () => {
  test("a second sync yields nothing; a new call yields only itself", async () => {
    const { fake, source, at } = setup();
    fake.addCall({ createdAt: at(-2 * HOUR), answeredAt: null, duration: 0 });
    const first = await drain(source, null);
    expect(first.ids).toEqual(["ACcall0001"]);

    const again = await drain(source, first.cursor);
    expect(again.ids).toEqual([]);

    fake.addCall({ createdAt: at(-HOUR), answeredAt: null, duration: 0 });
    const next = await drain(source, again.cursor);
    expect(next.ids).toEqual(["ACcall0002"]);
  });

  test("reads from the overlap below the watermark, inclusive of its bound", async () => {
    const { fake, source, at } = setup();
    fake.addCall({ createdAt: at(-HOUR), answeredAt: null, duration: 0 });
    const first = await drain(source, null);
    fake.requests.length = 0;
    await drain(source, first.cursor);
    const lower = new Date(Date.parse(at(-HOUR)) - CALLS_OVERLAP_MS).toISOString();
    expect(fake.requests[0]).toContain(`createdAt[gte]=${lower}`);
  });

  test("a call Quo lists late, below the watermark, is read once by the overlap", async () => {
    const { fake, source, at } = setup();
    fake.addCall({ createdAt: at(-HOUR), answeredAt: null, duration: 0 });
    const first = await drain(source, null);
    fake.addCall({ createdAt: at(-HOUR - 60_000), answeredAt: null, duration: 0 });
    const late = await drain(source, first.cursor);
    expect(late.ids).toEqual(["ACcall0002"]);
    expect((await drain(source, late.cursor)).ids).toEqual([]);
  });

  test("calls sharing one instant across a page edge are neither lost nor duplicated", async () => {
    const { fake, source, at } = setup({ target: 1, pageLimit: 1 });
    for (let i = 0; i < 4; i++) {
      fake.addCall({ createdAt: at(-HOUR), answeredAt: null, duration: 0 });
    }
    const { ids } = await drain(source, null);
    expect(ids.sort()).toEqual(["ACcall0001", "ACcall0002", "ACcall0003", "ACcall0004"]);
  });
});

describe("summaries and transcripts written after the call", () => {
  test("a call indexed before its summary and transcript is re-emitted once they arrive", async () => {
    const { fake, source, at, advance } = setup();
    const call = fake.addCall({
      createdAt: at(-10 * 60_000),
      summary: {
        status: "in-progress",
        type: null,
        summary: null,
        nextSteps: null,
        jobs: null,
        title: null,
      },
    });
    const first = await drain(source, null);
    expect(first.documents[0]!.content).not.toContain("## Summary");
    expect(first.cursor.pending?.map((p) => p.id)).toEqual([call.id]);

    // Nothing new yet: a re-read that finds the same call emits nothing.
    advance(5 * 60_000);
    const unchanged = await drain(source, first.cursor);
    expect(unchanged.ids).toEqual([]);
    expect(unchanged.cursor.pending?.map((p) => p.id)).toEqual([call.id]);

    // Quo finishes the summary and the transcript.
    call.summary = {
      status: "completed",
      type: "human",
      summary: ["Agreed on a Saturday slot."],
      nextSteps: ["Confirm by text."],
      jobs: null,
      title: null,
    };
    fake.setTranscript(call.id, [{ speaker: MAYA, text: "Saturday works for me." }]);
    advance(5 * 60_000);
    const done = await drain(source, unchanged.cursor);
    expect(done.ids).toEqual([call.id]);
    const doc = done.documents[0]!;
    expect(doc.content).toContain("Agreed on a Saturday slot.");
    expect(doc.content).toContain("Saturday works for me.");
    expect(doc.metadata.extra).toMatchObject({ hasSummary: true, hasTranscript: true });
    // Dated when it was seen, since Quo stamps no time on a summary.
    expect(Date.parse(doc.sourceUpdatedAt!)).toBe(START + 10 * 60_000);
    expect(done.cursor.pending).toBeUndefined();
  });

  test("an answered call whose transcript Quo has not listed yet stays pending until it appears", async () => {
    const { fake, source, at, advance } = setup();
    const call = fake.addCall({ createdAt: at(-5 * 60_000) });
    const first = await drain(source, null);
    expect(first.documents[0]!.metadata.extra).toMatchObject({ hasTranscript: false });
    expect(first.cursor.pending?.map((p) => p.id)).toEqual([call.id]);

    fake.setTranscript(call.id, [{ speaker: MAYA, text: "Hello there." }]);
    advance(60_000);
    const next = await drain(source, first.cursor);
    expect(next.ids).toEqual([call.id]);
    expect(next.cursor.pending).toBeUndefined();
  });

  test("a voicemail still being transcribed is picked up later", async () => {
    const { fake, source, at, advance } = setup();
    const call = fake.addCall({
      createdAt: at(-5 * 60_000),
      status: "missed",
      answeredAt: null,
      answeredBy: null,
      duration: 0,
      voicemail: {
        id: "VMexample02",
        status: "in-progress",
        duration: 15,
        recordingUrl: null,
        transcript: null,
      },
    });
    const first = await drain(source, null);
    expect(first.cursor.pending?.map((p) => p.id)).toEqual([call.id]);
    call.voicemail = { ...call.voicemail!, status: "completed", transcript: "Please call back." };
    advance(60_000);
    const next = await drain(source, first.cursor);
    expect(next.documents[0]!.content).toContain("## Voicemail\nPlease call back.");
  });

  test("a call that never gets a summary stops being read once the look-back window passes", async () => {
    const { fake, source, at, advance } = setup({ lookbackHours: 2 });
    fake.addCall({
      createdAt: at(-30 * 60_000),
      summary: {
        status: "in-progress",
        type: null,
        summary: null,
        nextSteps: null,
        jobs: null,
        title: null,
      },
    });
    const first = await drain(source, null);
    expect(first.cursor.pending).toHaveLength(1);
    advance(2 * HOUR);
    fake.requests.length = 0;
    const later = await drain(source, first.cursor);
    expect(later.cursor.pending).toBeUndefined();
    expect(fake.requests.some((r) => r.startsWith("/calls/ACcall0001"))).toBe(false);
  });

  test("a call older than the look-back window at first sight is never made pending", async () => {
    const { fake, source, at } = setup({ lookbackHours: 24 });
    fake.addCall({
      createdAt: at(-48 * HOUR),
      summary: {
        status: "in-progress",
        type: null,
        summary: null,
        nextSteps: null,
        jobs: null,
        title: null,
      },
    });
    const { cursor } = await drain(source, null);
    expect(cursor.pending).toBeUndefined();
  });

  test("a pending call Quo no longer has is reported deleted, once", async () => {
    const { fake, source, at, advance } = setup();
    const call = fake.addCall({
      createdAt: at(-5 * 60_000),
      summary: {
        status: "in-progress",
        type: null,
        summary: null,
        nextSteps: null,
        jobs: null,
        title: null,
      },
    });
    const first = await drain(source, null);
    fake.calls.splice(fake.calls.indexOf(call), 1);
    advance(60_000);
    const next = await drain(source, first.cursor);
    expect(next.deleted).toEqual([call.id]);
    expect(next.cursor.pending).toBeUndefined();
    expect((await drain(source, next.cursor)).deleted).toEqual([]);
  });

  test("a pending call that takes several documents is tracked whole and deleted whole", async () => {
    const { fake, source, at, advance } = setup();
    const pendingSummary = {
      status: "in-progress",
      type: null,
      summary: null,
      nextSteps: null,
      jobs: null,
      title: null,
    } as const;
    const call = fake.addCall({ createdAt: at(-5 * 60_000), summary: pendingSummary });
    const long = (words: number) => [{ speaker: MAYA, text: "word ".repeat(words).trim() }];
    // Three spoken lines of 100,000 characters: each fills most of a document.
    fake.setTranscript(call.id, [...long(20_000), ...long(20_000), ...long(20_000)]);
    const first = await drain(source, null);
    expect(first.ids).toEqual([call.id, `${call.id}#part-2`, `${call.id}#part-3`]);
    expect(first.documents.map((d) => d.continuation)).toEqual([
      { of: call.id, part: 1, parts: 3 },
      { of: call.id, part: 2, parts: 3 },
      { of: call.id, part: 3, parts: 3 },
    ]);
    expect(first.cursor.pending).toEqual([expect.objectContaining({ id: call.id, parts: 3 })]);
    // One hash stands for every part: none of the parts' own.
    expect(first.documents.map((d) => d.contentHash)).not.toContain(first.cursor.pending![0]!.hash);

    // A re-read that finds the same call emits none of its parts.
    advance(60_000);
    const unchanged = await drain(source, first.cursor);
    expect(unchanged.ids).toEqual([]);
    expect(unchanged.cursor.pending).toEqual(first.cursor.pending);

    // Only the end of the transcript changes, and the first part's text with
    // it not at all: every part is sent again, so each declares the count
    // the call has.
    fake.setTranscript(call.id, [...long(20_000), ...long(20_000)]);
    advance(60_000);
    const shrunk = await drain(source, unchanged.cursor);
    expect(shrunk.ids).toEqual([call.id, `${call.id}#part-2`]);
    expect(shrunk.documents.map((d) => d.continuation?.parts)).toEqual([2, 2]);
    expect(shrunk.cursor.pending).toEqual([expect.objectContaining({ id: call.id, parts: 2 })]);

    // Quo no longer has the call: every document it took is deleted, once.
    fake.calls.splice(fake.calls.indexOf(call), 1);
    advance(60_000);
    const gone = await drain(source, shrunk.cursor);
    expect(gone.deleted).toEqual([call.id, `${call.id}#part-2`]);
    expect(gone.cursor.pending).toBeUndefined();
    expect((await drain(source, gone.cursor)).deleted).toEqual([]);
  });

  test("a pending call that shrinks to one document forgets its part count", async () => {
    const { fake, source, at, advance } = setup();
    const call = fake.addCall({
      createdAt: at(-5 * 60_000),
      summary: {
        status: "in-progress",
        type: null,
        summary: null,
        nextSteps: null,
        jobs: null,
        title: null,
      },
    });
    const words = (count: number) => [{ speaker: MAYA, text: "word ".repeat(count).trim() }];
    fake.setTranscript(call.id, [...words(20_000), ...words(20_000)]);
    const first = await drain(source, null);
    expect(first.cursor.pending).toEqual([expect.objectContaining({ id: call.id, parts: 2 })]);

    fake.setTranscript(call.id, words(10));
    advance(60_000);
    const next = await drain(source, first.cursor);
    expect(next.ids).toEqual([call.id]);
    expect(next.documents[0]!.continuation).toEqual({ of: call.id, part: 1, parts: 1 });
    expect(next.cursor.pending).toEqual([
      { id: call.id, at: first.cursor.pending![0]!.at, hash: next.documents[0]!.contentHash },
    ]);

    fake.calls.splice(fake.calls.indexOf(call), 1);
    advance(60_000);
    expect((await drain(source, next.cursor)).deleted).toEqual([call.id]);
  });

  test("a cursor whose pending part count is not a count of several is refused", () => {
    const pending = (parts: unknown) => ({
      v: 1,
      pending: [{ id: "AC1", at: "2026-10-15T11:00:00.000Z", hash: "h", parts }],
    });
    for (const parts of [0, 1, 2.5, 1001, "2"]) {
      expect(quoCallsStateSpec.decode(pending(parts))).toBeNull();
    }
    expect(quoCallsStateSpec.decode(pending(2))).not.toBeNull();
    expect(quoCallsStateSpec.decode(pending(1000))).not.toBeNull();
  });

  test("only a few pending calls are read per sync, and each gets its turn", async () => {
    const { fake, source, at, advance } = setup();
    for (let i = 0; i < 14; i++) {
      fake.addCall({
        createdAt: at(-(30 - i) * 60_000),
        answeredAt: null,
        duration: 0,
        summary: {
          status: "in-progress",
          type: null,
          summary: null,
          nextSteps: null,
          jobs: null,
          title: null,
        },
      });
    }
    const first = await drain(source, null);
    expect(first.cursor.pending).toHaveLength(14);
    fake.requests.length = 0;
    advance(60_000);
    const second = await drain(source, first.cursor);
    const reread = fake.requests.filter((r) => /^\/calls\/AC/.test(r));
    expect(reread).toHaveLength(10);
    fake.requests.length = 0;
    advance(60_000);
    await drain(source, second.cursor);
    const rereadNext = fake.requests
      .filter((r) => /^\/calls\/AC/.test(r))
      .map((r) => r.split("?")[0]);
    // The four not read last time come first this time.
    const firstTen = new Set(reread.map((r) => r.split("?")[0]));
    expect(rereadNext.slice(0, 4).every((r) => !firstTen.has(r))).toBe(true);
  });
});

describe("a re-read Quo refuses part of", () => {
  const inProgress = {
    status: "in-progress" as const,
    type: null,
    summary: null,
    nextSteps: null,
    jobs: null,
    title: null,
  };

  test("never replaces the indexed transcript, and fills in the rest once access is back", async () => {
    const { fake, source, at, advance } = setup();
    const call = fake.addCall({ createdAt: at(-10 * 60_000), summary: inProgress });
    fake.setTranscript(call.id, [{ speaker: MAYA, text: "The transcript we keep." }]);
    const first = await drain(source, null);
    expect(first.documents[0]!.content).toContain("The transcript we keep.");
    expect(first.cursor.pending?.map((p) => p.id)).toEqual([call.id]);

    // The summary is written, but transcripts are now refused.
    call.summary = {
      status: "completed",
      type: "human",
      summary: ["A summary written later."],
      nextSteps: null,
      jobs: null,
      title: null,
    };
    fake.refuseTranscripts = true;
    advance(5 * 60_000);
    const refused = await drain(source, first.cursor);
    expect(refused.ids).toEqual([]);
    expect(refused.cursor.pending).toEqual(first.cursor.pending);

    // Within the refusal's hour no re-read is spent.
    fake.requests.length = 0;
    advance(10 * 60_000);
    const waiting = await drain(source, refused.cursor);
    expect(waiting.ids).toEqual([]);
    expect(fake.requests.some((r) => r.startsWith(`/calls/${call.id}`))).toBe(false);

    // Access is back and the hour is over: one complete document.
    fake.refuseTranscripts = false;
    advance(HOUR);
    const recovered = await drain(source, waiting.cursor);
    expect(recovered.ids).toEqual([call.id]);
    const doc = recovered.documents[0]!;
    expect(doc.content).toContain("The transcript we keep.");
    expect(doc.content).toContain("A summary written later.");
    expect(doc.metadata.extra).toMatchObject({ hasSummary: true, hasTranscript: true });
    expect(recovered.cursor.pending).toBeUndefined();
  });

  test.each(["summary", "voicemail"] as const)(
    "never replaces an indexed %s with a read made without it",
    async (section) => {
      const { fake, source, at, advance } = setup();
      const call = fake.addCall({
        createdAt: at(-10 * 60_000),
        voicemail: {
          id: "VMexample03",
          status: "completed",
          duration: 10,
          recordingUrl: null,
          transcript: "A voicemail we keep.",
        },
      });
      // Answered, transcript not listed yet: pending.
      const first = await drain(source, null);
      const indexed = first.documents[0]!;
      expect(indexed.content).toContain("Call 1 covered the studio booking.");
      expect(indexed.content).toContain("A voicemail we keep.");
      expect(first.cursor.pending).toHaveLength(1);

      fake.refusedSections.add(section);
      fake.setTranscript(call.id, [{ speaker: MAYA, text: "Transcript arrives." }]);
      advance(5 * 60_000);
      const refused = await drain(source, first.cursor);
      expect(refused.ids).toEqual([]);
      expect(refused.cursor.pending).toEqual(first.cursor.pending);

      fake.refusedSections.delete(section);
      advance(HOUR + 60_000);
      const recovered = await drain(source, refused.cursor);
      expect(recovered.ids).toEqual([call.id]);
      const doc = recovered.documents[0]!;
      expect(doc.content).toContain("Call 1 covered the studio booking.");
      expect(doc.content).toContain("A voicemail we keep.");
      expect(doc.content).toContain("Transcript arrives.");
      expect(recovered.cursor.pending).toBeUndefined();
    },
  );

  test("a call first indexed while transcripts are refused is filled in when they come back", async () => {
    const { fake, source, at, advance } = setup();
    const call = fake.addCall({ createdAt: at(-10 * 60_000) });
    fake.setTranscript(call.id, [{ speaker: MAYA, text: "Recorded all along." }]);
    fake.refuseTranscripts = true;
    const first = await drain(source, null);
    expect(first.documents[0]!.metadata.extra).toMatchObject({ hasTranscript: false });
    expect(first.cursor.pending?.map((p) => p.id)).toEqual([call.id]);

    fake.refuseTranscripts = false;
    advance(HOUR + 60_000);
    const recovered = await drain(source, first.cursor);
    expect(recovered.documents[0]!.content).toContain("Recorded all along.");
    expect(recovered.cursor.pending).toBeUndefined();
  });

  test("a call that stays refused is given up once the look-back window passes", async () => {
    const { fake, source, at, advance } = setup({ lookbackHours: 2 });
    fake.addCall({ createdAt: at(-10 * 60_000) });
    fake.refuseTranscripts = true;
    const first = await drain(source, null);
    expect(first.cursor.pending).toHaveLength(1);
    advance(2 * HOUR);
    const later = await drain(source, first.cursor);
    expect(later.ids).toEqual([]);
    expect(later.cursor.pending).toBeUndefined();
  });
});

describe("errors", () => {
  test("a plan without summaries (403 on include=summary) indexes calls without them and does not fail", async () => {
    const { fake, source, at } = setup();
    fake.refusedSections.add("summary");
    fake.addCall({ createdAt: at(-HOUR), answeredAt: null, duration: 0 });
    const { ids, documents } = await drain(source, null);
    expect(ids).toEqual(["ACcall0001"]);
    expect(documents[0]!.content).not.toContain("## Summary");
    const lists = fake.requests.filter((r) => r.startsWith("/calls?"));
    expect(lists[0]).toContain("include=summary,voicemail");
    expect(lists[1]).toContain("include=voicemail");
    expect(lists[1]).not.toContain("summary");
  });

  test("a plan without transcripts (403) indexes the call and stops asking for an hour", async () => {
    const { fake, source, at } = setup();
    fake.refuseTranscripts = true;
    fake.addCall({ createdAt: at(-2 * HOUR) });
    fake.addCall({ createdAt: at(-HOUR) });
    const { ids, documents, cursor } = await drain(source, null);
    expect(ids.sort()).toEqual(["ACcall0001", "ACcall0002"]);
    expect(documents.every((d) => d.metadata.extra?.hasTranscript === false)).toBe(true);
    expect(fake.requests.filter((r) => r.includes("/transcripts"))).toHaveLength(1);
    // Refused is not absent: both calls are kept to be read again once access is back.
    expect(cursor.pending?.map((p) => p.id).sort()).toEqual(["ACcall0001", "ACcall0002"]);
  });

  test("a transcript Quo has nothing to list for (404) is no transcript, not a failure", async () => {
    const { fake, source, at } = setup();
    const call = fake.addCall({ createdAt: at(-30 * HOUR) });
    fake.failNext.push({ match: `/calls/${call.id}/transcripts`, status: 404 });
    const { ids, documents } = await drain(source, null);
    expect(ids).toEqual([call.id]);
    expect(documents[0]!.metadata.extra).toMatchObject({ hasTranscript: false });
  });

  test("a refused call list is a permission failure and leaves the cursor where it was", async () => {
    const { fake, source, at } = setup();
    fake.addCall({ createdAt: at(-HOUR), answeredAt: null, duration: 0 });
    const first = await drain(source, null);
    for (let i = 0; i < 3; i++) fake.failNext.push({ match: "/calls", status: 403 });
    await expect(source.sync(first.cursor)).rejects.toMatchObject({ kind: "permission" });
  });

  test("a rejected key is an auth failure for the whole connection", async () => {
    const { fake, source } = setup();
    fake.failNext.push({ match: "/calls", status: 401 });
    const err = await source.sync(null).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncError);
    expect(err).toMatchObject({ kind: "auth", scope: "connection" });
  });

  test("a rate limit honours a short Retry-After inline and hands a long one to the scheduler", async () => {
    const { fake, source, sleeps, at } = setup();
    fake.addCall({ createdAt: at(-HOUR), answeredAt: null, duration: 0 });
    fake.failNext.push({ match: "/calls", status: 429, headers: { "retry-after": "2" } });
    const { ids } = await drain(source, null);
    expect(ids).toEqual(["ACcall0001"]);
    expect(sleeps).toContain(2000);

    const { fake: fake2, source: source2 } = setup();
    fake2.failNext.push({ match: "/calls", status: 429, headers: { "retry-after": "120" } });
    await expect(source2.sync(null)).rejects.toMatchObject({
      kind: "rate-limit",
      retryAfterMs: 120_000,
      quota: { kind: "account" },
    });
  });

  test("a rate limit on a transcript fails the page rather than indexing the call without it", async () => {
    const { fake, source, at } = setup();
    const call = fake.addCall({ createdAt: at(-HOUR) });
    fake.failNext.push({
      match: `/calls/${call.id}/transcripts`,
      status: 429,
      headers: { "retry-after": "300" },
    });
    await expect(source.sync(null)).rejects.toMatchObject({ kind: "rate-limit" });
    // The retry starts from the same cursor and lands the call with its transcript.
    fake.setTranscript(call.id, [{ speaker: MAYA, text: "Hi." }]);
    const { documents } = await drain(source, null);
    expect(documents[0]!.metadata.extra).toMatchObject({ hasTranscript: true });
  });

  test("a malformed call is skipped while its neighbours land", async () => {
    const { fake, source, at } = setup();
    fake.addCall({ createdAt: at(-2 * HOUR), answeredAt: null, duration: 0 });
    fake.addRawCall({ id: "not-a-call", createdAt: at(-HOUR) });
    const { ids } = await drain(source, null);
    expect(ids).toEqual(["ACcall0001"]);
  });

  test("a workspace whose key may not list members still indexes its calls", async () => {
    const { fake, source, at } = setup();
    fake.failNext.push({ match: "/users", status: 403 });
    fake.addCall({ createdAt: at(-HOUR), answeredAt: null, duration: 0 });
    const { ids } = await drain(source, null);
    expect(ids).toEqual(["ACcall0001"]);
  });
});

describe("multiple workspaces", () => {
  test("two sources keep their own pending calls and caches", async () => {
    const a = setup();
    const b = setup();
    a.fake.addCall({
      createdAt: a.at(-5 * 60_000),
      summary: {
        status: "in-progress",
        type: null,
        summary: null,
        nextSteps: null,
        jobs: null,
        title: null,
      },
    });
    const ra = await drain(a.source, null);
    const rb = await drain(b.source, null);
    expect(ra.cursor.pending).toHaveLength(1);
    expect(rb.ids).toEqual([]);
    expect(rb.cursor.pending).toBeUndefined();
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  loadSourceFixtureJson,
  loadUniverse,
  resolvePerson,
} from "@omnesis/providers-synth-common";
import {
  documentItemsProblem,
  itemFingerprint,
  ProviderId,
  SourceId,
  type DocumentInput,
} from "@omnesis/types";
import { loadCallLog, mapCallLog, type DailyCallLogEntry } from "./fixtures.js";

const ctx = {
  sourceId: SourceId("android-call-log:android-synth-johnsmith"),
  providerId: ProviderId("android"),
};

describe("android-call-log fixtures", () => {
  it("produces at least one day entry", () => {
    expect(loadCallLog().length).toBeGreaterThan(0);
  });

  it("maps each day entry to a call-log document with a self participant", () => {
    for (const entry of loadCallLog()) {
      const doc = mapCallLog(entry, ctx);
      expect(doc.externalId).toBe(entry.externalId);
      expect(doc.metadata.documentType).toBe("call-log");
      expect(doc.metadata.rollingAggregate).toBe(true);
      expect(doc.metadata.people?.some((p) => p.role === "participant")).toBe(true);
      expect(doc.content).toContain(`# Calls — ${entry.date}`);
    }
  });

  it("contentHash is deterministic across repeated mapping (idempotent re-sync)", () => {
    for (const entry of loadCallLog()) {
      const first = mapCallLog(entry, ctx).contentHash;
      const second = mapCallLog(entry, ctx).contentHash;
      expect(second).toBe(first);
    }
  });

  it("extra.calls carries one entry per raw call, matching callCount", () => {
    for (const entry of loadCallLog()) {
      const doc = mapCallLog(entry, ctx);
      const extra = doc.metadata.extra as { callCount: number; calls: unknown[] };
      expect(extra.calls.length).toBe(entry.calls.length);
      expect(extra.callCount).toBe(entry.calls.length);
    }
  });
});

/** Every universe that carries call-log fixtures; their casts share persona ids. */
const UNIVERSES = ["default", "e2e-minimal", "partitioned"] as const;

const fixtureOf = (universe: string): DailyCallLogEntry[] =>
  loadSourceFixtureJson<DailyCallLogEntry[]>(
    loadUniverse(universe),
    "android-call-log",
    "calls.json",
  );

type Call = DailyCallLogEntry["calls"][number];
const call = (over: Partial<Call> & Pick<Call, "id" | "time">): Call => ({
  direction: "incoming",
  callType: "incoming",
  medium: "voice",
  durationSeconds: 0,
  connected: true,
  counterparty: null,
  ...over,
});
const dayOf = (calls: Call[]): DocumentInput =>
  mapCallLog({ externalId: "call-log:2025-11-03", date: "2025-11-03", calls }, ctx);
const shown = (doc: DocumentInput): string[] =>
  doc.items!.items.map((item) => doc.content.slice(item.start, item.end));

describe("android-call-log items", () => {
  it.each(UNIVERSES)("declares one sound item per call in the %s universe", (universe) => {
    const ids: string[] = [];
    for (const entry of fixtureOf(universe)) {
      const doc = mapCallLog(entry, ctx);
      expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
      expect(doc.items!.items.map((item) => item.id)).toEqual(entry.calls.map((c) => c.id));
      expect(doc.items!.items.map((item) => item.at)).toEqual(entry.calls.map((c) => c.time));
      expect(shown(doc)).toEqual(doc.content.split("\n").slice(4));
      for (const item of doc.items!.items) {
        expect(item.textStart).toBeUndefined();
        expect(item.textEnd).toBeUndefined();
        expect(item.parent).toBeUndefined();
      }
      ids.push(...entry.calls.map((c) => c.id));
    }
    // A call's id is its own across the whole source, not only its day.
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^\d+$/.test(id))).toBe(true);
  });

  it("keeps the calls every universe shares identical, ids included", () => {
    const shared = fixtureOf("default");
    expect(fixtureOf("e2e-minimal")).toEqual(shared);
    expect(fixtureOf("partitioned").slice(0, shared.length)).toEqual(shared);
  });

  it("covers a busy day: the same number repeatedly, placed, missed and unidentified calls", () => {
    const busy = fixtureOf("partitioned").find((entry) => entry.date === "2025-10-14")!;
    const doc = mapCallLog(busy, ctx);

    expect(doc.content).toBe(
      [
        "# Calls — 2025-10-14",
        "",
        "**Total:** 7 calls, 38m 44s",
        "",
        "- 07:52 Incoming Phone ← Daniel Harper, missed",
        "- 07:55 Incoming Phone ← Daniel Harper, missed",
        "- 08:10 Outgoing Phone → Daniel Harper, 7m 6s",
        "- 12:31 Incoming Phone ← Emma Park, 1m 35s",
        "- 12:40 Outgoing Phone → Emma Park, 0s",
        "- 17:05 Incoming Phone ← Unknown, voicemail",
        "- 21:18 Incoming Video ← Emma Park, 30m 3s",
      ].join("\n"),
    );
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    const items = doc.items!.items;
    expect(items.map((item) => item.flags)).toEqual([
      undefined,
      undefined,
      ["fromSelf"],
      undefined,
      ["fromSelf"],
      undefined,
      undefined,
    ]);
    // Two missed calls from one number are two items that differ in id and time only.
    expect(items[0]!.fingerprint).toBe(items[1]!.fingerprint);
    expect(items[0]!.author).toEqual(items[1]!.author);
    expect(items[5]!.author).toBeUndefined();
    expect(items[2]!.author?.isSelf).toBe(true);
    expect(items[3]!.author?.isSelf).toBeUndefined();
  });

  it("names each author by the identifiers their participant entry carries", () => {
    const doc = dayOf([
      call({ id: "1", time: "2025-11-03T08:00:00Z", counterparty: "p_claire" }),
      call({
        id: "2",
        time: "2025-11-03T08:05:00Z",
        direction: "outgoing",
        callType: "outgoing",
        counterparty: "p_claire",
      }),
    ]);
    const identifiersOf = (ref: string) => {
      const person = resolvePerson(ref);
      return [
        ...person.emails.map((value) => ({ kind: "email", value })),
        ...person.phones.map((value) => ({ kind: "phone", value })),
        ...person.lids.map((value) => ({ kind: "lid", value })),
      ];
    };
    const [incoming, outgoing] = doc.items!.items;

    expect(incoming!.author).toEqual({
      name: resolvePerson("p_claire").name,
      identifiers: identifiersOf("p_claire"),
    });
    expect(outgoing!.author).toEqual({
      name: resolvePerson("self").name,
      identifiers: identifiersOf("self"),
      isSelf: true,
    });
    const people = doc.metadata.people ?? [];
    expect(people.find((p) => p.isSelf)?.emails).toEqual(resolvePerson("self").emails);
    expect(people.find((p) => !p.isSelf)?.phones).toEqual(resolvePerson("p_claire").phones);
  });

  it("takes a call's fingerprint over its direction, length and outcome", () => {
    const print = (over: Partial<Call>) =>
      dayOf([call({ id: "1", time: "2025-11-03T08:00:00Z", ...over })]).items!.items[0]!
        .fingerprint;

    expect(print({ durationSeconds: 120 })).toBe(itemFingerprint("incoming|120|incoming"));
    expect(print({ counterparty: "p_claire" })).toBe(print({}));
    expect(print({ medium: "video" })).toBe(print({}));
    expect(print({ time: "2025-11-03T23:00:00Z" })).toBe(print({}));
    expect(print({ durationSeconds: 1 })).not.toBe(print({}));
    expect(print({ callType: "missed", connected: false })).not.toBe(print({}));
    expect(print({ direction: "outgoing", callType: "outgoing" })).not.toBe(print({}));
  });

  it("keeps every range on its own line when the total above grows", () => {
    for (const count of [1, 2, 11, 250]) {
      const doc = dayOf(
        Array.from({ length: count }, (_, index) =>
          call({
            id: String(index + 1),
            time: `2025-11-03T08:${String(index % 60).padStart(2, "0")}:00Z`,
            durationSeconds: 600,
          }),
        ),
      );
      expect(doc.content.split("\n")[2]).toBe(
        `**Total:** ${count} call${count === 1 ? "" : "s"}, ${count * 10}m`,
      );
      expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
      expect(shown(doc)).toEqual(doc.content.split("\n").slice(4));
    }
  });

  it("declares an empty list for a day with no calls", () => {
    const doc = dayOf([]);

    expect(doc.content).toBe("# Calls — 2025-11-03\n\n**Total:** 0 calls, 0s\n");
    expect(doc.items).toEqual({ version: 1, items: [] });
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
  });

  it("refuses a fixture that gives two calls of a day one id", () => {
    expect(() =>
      dayOf([
        call({ id: "9", time: "2025-11-03T08:00:00Z" }),
        call({ id: "9", time: "2025-11-03T09:00:00Z" }),
      ]),
    ).toThrow(/written twice/);
  });
});

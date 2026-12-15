// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Randomized call days, from a fixed seed: whatever a day's calls are, the
 * body is the one a day without items has, every call that can be an item is
 * one exactly once on exactly its own line, and its author carries the
 * identifiers the document's people carry.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { DOCUMENT_ITEM_LIMITS, documentItemsProblem } from "@omnesis/types";
import { AppleCallLogSource } from "./call-log.js";
import { appleCallLogDocumentProfile } from "./document-profiles.js";
import { isoToCoreData } from "./epoch.js";
import { AppleProvider } from "./provider.js";
import type { DocumentInput } from "@omnesis/types";

const DAY = "2026-07-04";
const SELF = "owner@example.com";

interface Call {
  uniqueId: string;
  address: string | null;
  name: string | null;
  /** Seconds after midnight UTC. */
  second: number;
  duration: number;
  originated: 0 | 1;
  answered: 0 | 1;
  cause: number | null;
  provider: string | null;
}

/** mulberry32: a small generator with a fixed seed, so a failure reproduces. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ADDRESSES = [
  "+15550100142",
  "+1 (555) 010-0199",
  "5550100177",
  "+447700900123",
  "Maya.Reeves@Example.com",
  "jamie@example.org",
  `${"a".repeat(DOCUMENT_ITEM_LIMITS.identifierChars)}@example.com`,
  "anonymous",
  "",
  null,
];
const NAMES = [
  null,
  "Maya Reeves",
  "Jamie 🎸 Lopez",
  "名前 太郎",
  "أحمد",
  "- 09:12 Incoming Phone ← trap, missed",
  "two\nlines",
  "é combining",
  "x".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 1),
];

function randomCalls(random: () => number, label: string): Call[] {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
  const count = Math.floor(random() * 12);
  const calls: Call[] = [];
  let second = 0;
  for (let index = 0; index < count; index += 1) {
    second += 1 + Math.floor(random() * 5000);
    const roll = random();
    calls.push({
      uniqueId:
        roll < 0.08
          ? `${label}-dup`
          : roll < 0.14
            ? `${label}-${index}-${"u".repeat(DOCUMENT_ITEM_LIMITS.idChars)}`
            : roll < 0.2
              ? `${label}-${index}-🎸-名前`
              : `${label}-${index}`,
      address: pick(ADDRESSES),
      name: pick(NAMES),
      second,
      duration: pick([0, 0, 0.4, 3.6, 59.5, 60, 95, 3725.2]),
      originated: random() < 0.5 ? 1 : 0,
      answered: random() < 0.6 ? 1 : 0,
      cause: pick([null, null, 1, 6]),
      provider: pick(["com.apple.Telephony", "com.apple.FaceTime", null]),
    });
  }
  return calls;
}

function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  return total % 60 > 0 ? `${minutes}m ${total % 60}s` : `${minutes}m`;
}

/** A day's body as it is written without items: a title, a total, one line per call. */
function plainBody(calls: readonly Call[]): { content: string; lines: string[] } {
  const lines: string[] = [];
  let total = 0;
  for (const call of calls) {
    const hours = String(Math.floor(call.second / 3600)).padStart(2, "0");
    const minutes = String(Math.floor((call.second % 3600) / 60)).padStart(2, "0");
    const outgoing = call.originated === 1;
    const connected = outgoing ? call.duration > 0 : call.answered === 1;
    const elsewhere = !outgoing && call.answered === 1 && call.cause === 1;
    let qualifier: string;
    if (elsewhere) {
      qualifier =
        Math.max(0, Math.round(call.duration)) > 0
          ? ` (answered on another device, ${duration(call.duration)})`
          : " (answered on another device)";
      total += call.duration;
    } else if (connected) {
      qualifier = `, ${duration(call.duration)}`;
      total += call.duration;
    } else {
      qualifier = outgoing ? " (no answer)" : ", missed";
    }
    lines.push(
      `- ${hours}:${minutes} ${outgoing ? "Outgoing" : "Incoming"} ${
        call.provider === "com.apple.FaceTime" ? "FaceTime" : "Phone"
      } ${outgoing ? "→" : "←"} ${call.name ?? call.address ?? "Unknown"}${qualifier}`,
    );
  }
  const content = [
    `# Calls — ${DAY}`,
    "",
    `**Total:** ${calls.length} call${calls.length === 1 ? "" : "s"}, ${duration(total)}`,
    "",
    ...lines,
  ].join("\n");
  return { content, lines };
}

describe("random call days", () => {
  let dir: string;
  let provider: AppleProvider | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "apple-call-log-random-"));
  });

  afterEach(async () => {
    await provider?.disconnect();
    provider = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  async function dayDocument(calls: readonly Call[], name: string): Promise<DocumentInput> {
    const path = join(dir, `${name}.storedata`);
    const db = new Database(path);
    db.exec(`
      CREATE TABLE ZCALLRECORD (
        Z_PK INTEGER PRIMARY KEY, ZUNIQUE_ID VARCHAR, ZADDRESS VARCHAR, ZNAME VARCHAR,
        ZDATE TIMESTAMP, ZDURATION FLOAT DEFAULT 0, ZORIGINATED INTEGER DEFAULT 0,
        ZANSWERED INTEGER DEFAULT 0, ZDISCONNECTED_CAUSE INTEGER, ZSERVICE_PROVIDER VARCHAR,
        ZCALLTYPE INTEGER, ZCALL_CATEGORY INTEGER
      );
    `);
    const insert = db.prepare(
      `INSERT INTO ZCALLRECORD (ZUNIQUE_ID, ZADDRESS, ZNAME, ZDATE, ZDURATION, ZORIGINATED,
         ZANSWERED, ZDISCONNECTED_CAUSE, ZSERVICE_PROVIDER) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const midnight = isoToCoreData(`${DAY}T00:00:00.000Z`);
    // Stored newest first, as nothing promises the store's order.
    for (const call of [...calls].reverse()) {
      insert.run(
        call.uniqueId,
        call.address,
        call.name,
        midnight + call.second,
        call.duration,
        call.originated,
        call.answered,
        call.cause,
        call.provider,
      );
    }
    db.close();
    await provider?.disconnect();
    provider = new AppleProvider({
      notesDbPath: join(dir, "no-notes"),
      remindersDirPath: join(dir, "no-reminders"),
      imessageDbPath: join(dir, "no-imessage"),
      contactsDirPath: join(dir, "no-contacts"),
      calendarDbPath: join(dir, "no-calendar"),
      callLogDbPath: path,
      voicemailDbPath: join(dir, "no-voicemail"),
      accountId: SELF,
    });
    await provider.initialize();
    await provider.authenticate();
    const source = new AppleCallLogSource(provider, {
      sourceId: `apple-call-log:${SELF}`,
      providerId: `apple:${SELF}`,
    });
    const { documents } = await source.sync(null);
    expect(documents).toHaveLength(1);
    return documents[0]!;
  }

  test("150 days keep every invariant of the item declaration", async () => {
    const random = generator(20_261_214);
    const emitted = new Set<string>();
    let declared = 0;
    for (let iteration = 0; iteration < 150; iteration += 1) {
      const calls = randomCalls(random, `c${iteration}`);
      if (calls.length === 0) continue;
      const where = `seed day ${iteration}`;
      const doc = await dayDocument(calls, `day-${iteration}`);
      const { content, lines } = plainBody(calls);
      expect(doc.content, where).toBe(content);
      expect(documentItemsProblem(doc.content, doc.items), where).toBeNull();
      const items = doc.items!.items;

      // Every call whose identifier can be an item's id is one, once, in order.
      const seen = new Set<string>();
      const expected = calls.flatMap((call, index) => {
        if (call.uniqueId.length > DOCUMENT_ITEM_LIMITS.idChars || seen.has(call.uniqueId)) {
          return [];
        }
        seen.add(call.uniqueId);
        return [{ call, line: lines[index]! }];
      });
      expect(
        items.map((item) => item.id),
        where,
      ).toEqual(expected.map(({ call }) => call.uniqueId));
      declared += items.length;

      const people = doc.metadata.people ?? [];
      items.forEach((item, index) => {
        const { call, line } = expected[index]!;
        expect(doc.content.slice(item.start, item.end), where).toBe(line);
        expect(item.textStart, where).toBeUndefined();
        expect(item.textEnd, where).toBeUndefined();
        expect(item.parent, where).toBeUndefined();
        expect(item.at, where).toBe(
          new Date(Date.parse(`${DAY}T00:00:00.000Z`) + call.second * 1000).toISOString(),
        );
        for (const flag of item.flags ?? []) emitted.add(flag);
        expect(item.flags ?? [], where).toEqual(call.originated === 1 ? ["fromSelf"] : []);
        if (call.originated === 1) {
          expect(item.author, where).toEqual({
            isSelf: true,
            identifiers: [{ kind: "email", value: SELF }],
          });
          return;
        }
        expect(item.author?.isSelf, where).toBeUndefined();
        // Whoever called is named by an identifier one of the document's people carries.
        for (const identifier of item.author?.identifiers ?? []) {
          const carried = people.some((person) =>
            (identifier.kind === "email" ? person.emails : person.phones)?.includes(
              identifier.value,
            ),
          );
          expect(carried, `${where}: ${identifier.value}`).toBe(true);
          expect(identifier.value.length, where).toBeLessThanOrEqual(
            DOCUMENT_ITEM_LIMITS.identifierChars,
          );
        }
        if (item.author?.name !== undefined) expect(item.author.name, where).toBe(call.name);
      });
    }
    expect(declared).toBeGreaterThan(400);
    expect([...emitted].sort()).toEqual([...(appleCallLogDocumentProfile.items?.flags ?? [])]);
  }, 120_000);
});

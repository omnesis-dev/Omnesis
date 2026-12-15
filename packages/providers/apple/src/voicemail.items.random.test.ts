// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Randomized voicemail days, from a fixed seed: whatever a day's voicemails
 * are, the body is the one a day without items has, every voicemail with a
 * readable record identifier is an item exactly once, its ranges hold its
 * heading and transcript and its transcript alone, and its author carries
 * the identifiers the document's people carry.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { DOCUMENT_ITEM_LIMITS, documentItemsProblem } from "@omnesis/types";
import { appleVoicemailDocumentProfile } from "./document-profiles.js";
import { isoToCoreData } from "./epoch.js";
import { AppleProvider } from "./provider.js";
import { AppleVoicemailSource } from "./voicemail.js";
import type { DocumentInput } from "@omnesis/types";

const DAY = "2026-07-04";
const SELF = "owner@example.com";

interface Voicemail {
  /** The record identifier's bytes: 16 for a readable one. */
  uuid: Buffer;
  caller: string | null;
  /** Seconds after midnight UTC. */
  second: number;
  duration: number | null;
  /** The captions as stored; `null` for no transcript data. */
  captions: string[] | null;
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

function varint(value: number): Buffer {
  const bytes: number[] = [];
  do {
    let byte = value & 0x7f;
    value = Math.floor(value / 128);
    if (value > 0) byte |= 0x80;
    bytes.push(byte);
  } while (value > 0);
  return Buffer.from(bytes);
}

function field(number: number, payload: Buffer): Buffer {
  return Buffer.concat([varint(number * 8 + 2), varint(payload.length), payload]);
}

const CALLERS = [
  "+12025550142",
  " +1 (202) 555-0143 ",
  "07700 900123",
  "Maya.Reeves@Example.com",
  `${"a".repeat(DOCUMENT_ITEM_LIMITS.identifierChars)}@example.com`,
  SELF,
  "Private",
  "  ",
  null,
];
const CAPTIONS = [
  "Please send the revised notes.",
  "  padded on both sides \n",
  "   ",
  "two\nlines",
  "## 09:12 — +12025550142 (20s)",
  "_Transcript not available._",
  "👩‍👩‍👧‍👦 family 🇫🇷",
  "é combining ñ",
  "漢字かな 한국어",
  "שלום עולם مرحبا",
  "w".repeat(30_000),
];

function randomDay(random: () => number, label: number): Voicemail[] {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
  const count = 1 + Math.floor(random() * 8);
  const day: Voicemail[] = [];
  let second = 0;
  for (let index = 0; index < count; index += 1) {
    second += 1 + Math.floor(random() * 8000);
    const roll = random();
    const uuid = Buffer.alloc(roll < 0.08 ? 15 : roll < 0.12 ? 0 : 16);
    // One voicemail in ten repeats the identifier of the day's first.
    if (uuid.length === 16) uuid.writeUInt32BE(random() < 0.1 ? 0 : label * 100 + index, 12);
    const captions =
      random() < 0.2
        ? null
        : Array.from({ length: Math.floor(random() * 4) }, () => pick(CAPTIONS));
    day.push({
      uuid,
      caller: pick(CALLERS),
      second,
      duration: pick([null, 0, 0.4, 20, 59.6, 61, 3725]),
      captions,
    });
  }
  return day;
}

function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  return total % 60 > 0 ? `${minutes}m ${total % 60}s` : `${minutes}m`;
}

function uuidText(bytes: Buffer): string | undefined {
  if (bytes.length !== 16) return undefined;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The words of a voicemail: its captions, each trimmed, the empty ones dropped. */
function wordsOf(voicemail: Voicemail): string | undefined {
  const captions = (voicemail.captions ?? []).map((caption) => caption.trim()).filter(Boolean);
  return captions.length > 0 ? captions.join(" ") : undefined;
}

describe("random voicemail days", () => {
  let dir: string;
  let provider: AppleProvider | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "apple-voicemail-random-"));
  });

  afterEach(async () => {
    await provider?.disconnect();
    provider = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  async function dayDocument(day: readonly Voicemail[], name: string): Promise<DocumentInput> {
    const path = join(dir, `${name}.sqlitedb`);
    const db = new Database(path);
    db.exec(`
      CREATE TABLE ZSTOREDMESSAGE (
        Z_PK INTEGER PRIMARY KEY, ZISREAD INTEGER, ZMAILBOXTYPE INTEGER, ZDATECREATED FLOAT,
        ZDATEMODIFIED FLOAT, ZDATEDELETED FLOAT, ZDURATION FLOAT, ZFROM VARCHAR,
        ZPROVIDER VARCHAR, ZRECORDUUID BLOB, ZTRANSCRIPTDATA BLOB
      )
    `);
    const insert = db.prepare(
      `INSERT INTO ZSTOREDMESSAGE (ZISREAD, ZMAILBOXTYPE, ZDATECREATED, ZDATEMODIFIED,
         ZDATEDELETED, ZDURATION, ZFROM, ZPROVIDER, ZRECORDUUID, ZTRANSCRIPTDATA)
       VALUES (0, 0, ?, ?, NULL, ?, ?, 'com.apple.coretelephony', ?, ?)`,
    );
    const midnight = isoToCoreData(`${DAY}T00:00:00.000Z`);
    for (const voicemail of day) {
      insert.run(
        midnight + voicemail.second,
        midnight + voicemail.second,
        voicemail.duration,
        voicemail.caller,
        voicemail.uuid,
        voicemail.captions === null
          ? null
          : Buffer.concat(
              voicemail.captions.map((caption) => field(1, field(2, Buffer.from(caption)))),
            ),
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
      callLogDbPath: join(dir, "no-call-log"),
      voicemailDbPath: path,
      accountId: SELF,
    });
    await provider.initialize();
    await provider.authenticate();
    const source = new AppleVoicemailSource(provider, {
      sourceId: `apple-voicemail:${SELF}`,
      providerId: `apple:${SELF}`,
      phoneRegion: "GB",
    });
    const { documents } = await source.sync(null);
    expect(documents).toHaveLength(1);
    return documents[0]!;
  }

  test("120 days keep every invariant of the item declaration", async () => {
    const random = generator(20_261_214);
    let declared = 0;
    let undeclared = 0;
    for (let iteration = 0; iteration < 120; iteration += 1) {
      const day = randomDay(random, iteration + 1);
      const where = `seed day ${iteration}`;
      const doc = await dayDocument(day, `day-${iteration}`);
      expect(documentItemsProblem(doc.content, doc.items), where).toBeNull();
      const items = doc.items!.items;

      // The body as it is written without items: a title, a total, then a
      // heading and a transcript per voicemail, trailing space trimmed.
      const total = day.reduce((sum, voicemail) => sum + Math.max(0, voicemail.duration ?? 0), 0);
      const lines = [
        `# Voicemail — ${DAY}`,
        "",
        `**Total:** ${day.length} voicemail${day.length === 1 ? "" : "s"}, ${duration(total)}`,
        "",
      ];
      // The caller as the document's own record of the day names them.
      const recorded = doc.metadata.extra?.voicemails as Array<{ caller: string | null }>;
      expect(recorded, where).toHaveLength(day.length);
      const blocks = day.map((voicemail, index) => {
        const time = new Date(Date.parse(`${DAY}T00:00:00Z`) + voicemail.second * 1000)
          .toISOString()
          .slice(11, 16);
        const caller = recorded[index]!.caller ?? (voicemail.caller?.trim() || "Unknown caller");
        const length = duration(Math.max(0, voicemail.duration ?? 0));
        return `## ${time} — ${caller} (${length})\n${wordsOf(voicemail) ?? "_Transcript not available._"}`;
      });
      for (const block of blocks) lines.push(...block.split("\n"), "");
      expect(doc.content, where).toBe(lines.join("\n").trimEnd());

      const seen = new Set<string>();
      const expected = day.flatMap((voicemail, index) => {
        const id = uuidText(voicemail.uuid);
        if (id === undefined || seen.has(id)) {
          undeclared += 1;
          return [];
        }
        seen.add(id);
        return [{ voicemail, id, block: blocks[index]! }];
      });
      expect(
        items.map((item) => item.id),
        where,
      ).toEqual(expected.map(({ id }) => id));
      declared += items.length;

      const people = doc.metadata.people ?? [];
      items.forEach((item, index) => {
        const { voicemail, block } = expected[index]!;
        expect(doc.content.slice(item.start, item.end), where).toBe(block);
        const words =
          item.textStart === undefined
            ? undefined
            : doc.content.slice(item.textStart, item.textEnd);
        expect(words, where).toBe(wordsOf(voicemail));
        expect(item.at, where).toBe(
          new Date(Date.parse(`${DAY}T00:00:00.000Z`) + voicemail.second * 1000).toISOString(),
        );
        expect(item.flags ?? [], where).toEqual(appleVoicemailDocumentProfile.items?.flags);
        expect(item.parent, where).toBeUndefined();
        expect(item.author?.isSelf, where).toBeUndefined();
        expect(item.author?.name, where).toBeUndefined();
        for (const identifier of item.author?.identifiers ?? []) {
          const carried = people.some((person) =>
            (identifier.kind === "email" ? person.emails : person.phones)?.includes(
              identifier.value,
            ),
          );
          expect(carried, `${where}: ${identifier.value}`).toBe(true);
        }
      });
    }
    expect(declared).toBeGreaterThan(300);
    expect(undeclared).toBeGreaterThan(30);
  }, 120_000);
});

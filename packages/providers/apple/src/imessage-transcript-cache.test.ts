// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ensureInstallRootKey,
  ensureStorageKey,
  rotateStorageKey,
  storageKeyPath,
} from "@omnesis/core";
import { openTranscriptDatabase } from "./imessage-transcript-storage.js";
import { AUDIO_NOT_DOWNLOADED, IMessageTranscriptCache } from "./imessage-transcript-cache.js";

/** An invented day-chat key, as the iMessage source names a chat's day. */
const DAY = "+15550100100:2026-01-30";

describe("IMessageTranscriptCache", () => {
  let tmpDir: string | undefined;

  afterEach(() => {
    vi.unstubAllEnvs();
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = undefined;
    }
  });

  test("treats legacy rows without mtime as misses when current mtime is known", () => {
    tmpDir = mkdtempSync(join(tmpdir(), "imessage-transcripts-"));
    const cacheDir = join(tmpDir, "apple-imessage");
    mkdirSync(cacheDir, { recursive: true });
    const db = new Database(join(cacheDir, "transcripts.db"));
    db.exec(`
      CREATE TABLE transcripts (
        attachment_guid TEXT PRIMARY KEY,
        size INTEGER NOT NULL,
        transcript TEXT NOT NULL,
        duration_sec REAL
      )
    `);
    db.prepare(
      "INSERT INTO transcripts (attachment_guid, size, transcript, duration_sec) VALUES (?, ?, ?, ?)",
    ).run("att-guid-1", 12, "cached transcript", 3);
    db.close();

    const cache = new IMessageTranscriptCache(tmpDir);
    try {
      expect(cache.get("att-guid-1", 12, 1234)).toBeUndefined();
      expect(cache.get("att-guid-1", 12)).toEqual({
        transcript: "cached transcript",
        durationSec: 3,
      });
    } finally {
      cache.close();
    }
  });

  async function encryptedHome(): Promise<string> {
    tmpDir ??= mkdtempSync(join(tmpdir(), "imessage-transcripts-"));
    vi.stubEnv("OMNESIS_SECRET_STORE", "file");
    await ensureInstallRootKey({ backend: "file", configDir: tmpDir });
    await ensureStorageKey("imessage-transcripts", { backend: "file", configDir: tmpDir });
    return join(tmpDir, "apple-imessage", "transcripts.db");
  }

  function assertUnreadable(path: string): void {
    const plain = new Database(path, { readonly: true });
    try {
      expect(() => plain.prepare("SELECT * FROM transcripts").all()).toThrow();
    } finally {
      plain.close();
    }
    for (const entry of readdirSync(join(tmpDir!, "apple-imessage"))) {
      expect(
        readFileSync(join(tmpDir!, "apple-imessage", entry)).includes(
          Buffer.from("Invented voice note"),
        ),
      ).toBe(false);
    }
  }

  test("encrypts pages and WAL and reuses transcripts across reopen with size/mtime invalidation", async () => {
    const path = await encryptedHome();
    const cache = new IMessageTranscriptCache(tmpDir);
    cache.set("clip", 12, 1234, { transcript: "Invented voice note", durationSec: 3 });
    cache.set("silent", 8, 12, { transcript: "" });
    assertUnreadable(path);
    cache.close();
    const reopened = new IMessageTranscriptCache(tmpDir);
    try {
      expect(reopened.get("clip", 12, 1234)).toEqual({
        transcript: "Invented voice note",
        durationSec: 3,
      });
      expect(reopened.get("clip", 13, 1234)).toBeUndefined();
      expect(reopened.get("clip", 12, 1235)).toBeUndefined();
      expect(reopened.get("silent", 8, 12)?.transcript).toBe("");
    } finally {
      reopened.close();
    }
    assertUnreadable(path);
  });

  test("a read made to a lower text limit holds under a higher one only when it was not cut", () => {
    tmpDir = mkdtempSync(join(tmpdir(), "imessage-transcripts-"));
    const cache = new IMessageTranscriptCache(tmpDir);
    try {
      cache.setExtraction("whole", DAY, 10, 1, 50_000, { text: "All of it", truncated: false });
      cache.setExtraction("cut", DAY, 10, 1, 50_000, { text: "Some of it", truncated: true });
      // The whole text reads the same under any higher limit.
      expect(cache.getExtraction("whole", 10, 1, 33_554_432)?.text).toBe("All of it");
      // A cut read would give more under a higher limit, so it is read again.
      expect(cache.getExtraction("cut", 10, 1, 33_554_432)).toBeUndefined();
      expect(cache.getExtraction("cut", 10, 1, 50_000)?.text).toBe("Some of it");
      // A lower limit might cut what the stored read kept.
      expect(cache.getExtraction("whole", 10, 1, 49_999)).toBeUndefined();
    } finally {
      cache.close();
    }
  });

  test("keeps what an attachment read found, encrypted, while the file and text limit are unchanged", async () => {
    const path = await encryptedHome();
    const cache = new IMessageTranscriptCache(tmpDir);
    cache.setExtraction("scan", DAY, 2048, 1234, 50_000, {
      text: "Invented receipt total 42.00",
      truncated: false,
      pages: 1,
      extra: { ocr: true },
    });
    cache.setExtraction("blank", DAY, 512, 99, 50_000, {
      text: "",
      truncated: false,
      noText: true,
    });
    assertUnreadable(path);
    cache.close();
    const reopened = new IMessageTranscriptCache(tmpDir);
    try {
      expect(reopened.getExtraction("scan", 2048, 1234, 50_000)).toEqual({
        text: "Invented receipt total 42.00",
        truncated: false,
        pages: 1,
        extra: { ocr: true },
      });
      expect(reopened.getExtraction("blank", 512, 99, 50_000)).toEqual({
        text: "",
        truncated: false,
        noText: true,
      });
      // Another size, mtime or text limit is another read.
      expect(reopened.getExtraction("scan", 2049, 1234, 50_000)).toBeUndefined();
      expect(reopened.getExtraction("scan", 2048, 1235, 50_000)).toBeUndefined();
      expect(reopened.getExtraction("scan", 2048, 1234, 10_000)).toBeUndefined();
      expect(reopened.getExtraction("unknown", 2048, 1234, 50_000)).toBeUndefined();
      // A newer read replaces the entry.
      reopened.setExtraction("scan", DAY, 4096, 2000, 50_000, {
        text: "Retaken",
        truncated: false,
      });
      expect(reopened.getExtraction("scan", 2048, 1234, 50_000)).toBeUndefined();
      expect(reopened.getExtraction("scan", 4096, 2000, 50_000)?.text).toBe("Retaken");
      // Forgetting rejected clips, as a resync does, keeps every extraction.
      reopened.forgetRejected();
      expect(reopened.getExtraction("blank", 512, 99, 50_000)?.noText).toBe(true);
    } finally {
      reopened.close();
    }
    assertUnreadable(path);
    for (const entry of readdirSync(join(tmpDir!, "apple-imessage"))) {
      const bytes = readFileSync(join(tmpDir!, "apple-imessage", entry));
      expect(bytes.includes(Buffer.from("Invented receipt"))).toBe(false);
    }
  });

  test("drops the readings of files a day no longer holds, and of a day that is gone", () => {
    const cache = new IMessageTranscriptCache();
    const otherDay = "+15550100200:2026-01-31";
    const read = { text: "Invented flyer text", truncated: false };
    try {
      cache.setExtraction("kept", DAY, 10, 1, 50_000, read);
      cache.setExtraction("deleted", DAY, 20, 2, 50_000, read);
      cache.setExtraction("elsewhere", otherDay, 30, 3, 50_000, read);

      cache.retainExtractionsForDay(DAY, ["kept"]);
      expect(cache.getExtraction("kept", 10, 1, 50_000)?.text).toBe("Invented flyer text");
      expect(cache.getExtraction("deleted", 20, 2, 50_000)).toBeUndefined();
      expect(cache.getExtraction("elsewhere", 30, 3, 50_000)).toBeDefined();

      cache.forgetDay(otherDay);
      expect(cache.getExtraction("elsewhere", 30, 3, 50_000)).toBeUndefined();
      expect(cache.getExtraction("kept", 10, 1, 50_000)).toBeDefined();
    } finally {
      cache.close();
    }
  });

  test("schedules failed clips on a backoff, keyed to their day, and settles them on a transcript", () => {
    const cache = new IMessageTranscriptCache();
    try {
      const t0 = Date.parse("2026-02-01T12:00:00Z");
      cache.recordFailure("clip-a", "+15550100100:2026-01-30", "transcriber-unavailable", t0);
      cache.recordFailure("clip-b", "+15550100100:2026-01-30", "backend down", t0);
      cache.recordFailure("clip-c", "+15550100200:2026-01-31", "transcriber-unavailable", t0);
      expect(cache.pending("clip-a")).toEqual({
        attempts: 1,
        nextAttemptMs: t0 + 20_000,
        lastError: "transcriber-unavailable",
      });
      expect(cache.backlog()).toEqual({
        awaiting: 3,
        transcriberUnavailable: 2,
        unreadable: 0,
        tooLarge: 0,
      });
      expect(cache.dueDayKeys(t0 + 19_000)).toEqual([]);
      expect(cache.dueDayKeys(t0 + 20_000)).toEqual([
        "+15550100100:2026-01-30",
        "+15550100200:2026-01-31",
      ]);
      expect(cache.dueDayKeys(t0 + 20_000, 1)).toEqual(["+15550100100:2026-01-30"]);

      // A second failure climbs the ladder; the last step repeats.
      cache.recordFailure("clip-a", "+15550100100:2026-01-30", "transcriber-unavailable", t0);
      expect(cache.pending("clip-a")?.attempts).toBe(2);
      expect(cache.pending("clip-a")?.nextAttemptMs).toBe(t0 + 60_000);
      for (let i = 0; i < 10; i++) {
        cache.recordFailure("clip-a", "+15550100100:2026-01-30", "transcriber-unavailable", t0);
      }
      expect(cache.pending("clip-a")?.nextAttemptMs).toBe(t0 + 43_200_000);

      // A transcript settles the clip; the day stays due through its sibling.
      cache.set("clip-a", 12, undefined, { transcript: "Invented voice note" });
      expect(cache.pending("clip-a")).toBeUndefined();
      expect(cache.backlog()).toEqual({
        awaiting: 2,
        transcriberUnavailable: 1,
        unreadable: 0,
        tooLarge: 0,
      });
      expect(cache.dueDayKeys(t0 + 60_000)).toContain("+15550100100:2026-01-30");

      // Retaining only the clips a pass saw drops a clip that left the chat.
      cache.retainForDay("+15550100100:2026-01-30", [], []);
      expect(cache.pending("clip-b")).toBeUndefined();
      cache.retainForDay("+15550100200:2026-01-31", ["clip-c"], []);
      expect(cache.pending("clip-c")).toBeDefined();
      cache.forgetDay("+15550100200:2026-01-31");
      expect(cache.backlog()).toEqual({
        awaiting: 0,
        transcriberUnavailable: 0,
        unreadable: 0,
        tooLarge: 0,
      });
    } finally {
      cache.close();
    }
  });

  test("keeps an unreadable clip out of the pending clips until the file or a resync changes it", () => {
    const cache = new IMessageTranscriptCache();
    try {
      const t0 = Date.parse("2026-02-01T12:00:00Z");
      const day = "+15550100100:2026-01-30";
      cache.recordFailure("clip-a", day, "backend down", t0);
      cache.recordRejected("clip-a", day, 12, 1234, "audio-unreadable");
      expect(cache.pending("clip-a")).toBeUndefined();
      expect(cache.dueDayKeys(t0 + 60_000)).toEqual([]);
      expect(cache.backlog()).toEqual({
        awaiting: 0,
        transcriberUnavailable: 0,
        unreadable: 1,
        tooLarge: 0,
      });
      expect(cache.rejectedAs("clip-a", 12, 1234)).toBe("audio-unreadable");
      // A file that changed is another clip.
      expect(cache.rejectedAs("clip-a", 13, 1234)).toBeUndefined();
      expect(cache.rejectedAs("clip-a", 12, 1235)).toBeUndefined();

      // A later outcome for the clip replaces the verdict.
      cache.recordFailure("clip-a", day, "backend down", t0);
      expect(cache.rejectedAs("clip-a", 12, 1234)).toBeUndefined();
      cache.recordRejected("clip-a", day, 12, 1234, "audio-unreadable");
      cache.set("clip-a", 12, 1234, { transcript: "Invented voice note" });
      expect(cache.rejectedAs("clip-a", 12, 1234)).toBeUndefined();

      // A clip that left the chat stops being reported; a resync forgets them all.
      cache.recordRejected("clip-b", day, 8, 1, "audio-unreadable");
      cache.recordRejected("clip-c", day, 9, 2, "audio-unreadable");
      cache.retainForDay(day, [], ["clip-c"]);
      expect(cache.rejectedAs("clip-b", 8, 1)).toBeUndefined();
      expect(cache.backlog().unreadable).toBe(1);
      cache.forgetRejected();
      expect(cache.backlog().unreadable).toBe(0);

      cache.recordRejected("clip-d", day, 9, 2, "audio-unreadable");
      cache.forgetDay(day);
      expect(cache.backlog().unreadable).toBe(0);
    } finally {
      cache.close();
    }
  });

  test("keeps a clip too large to transcribe apart from unreadable ones, and a clip not downloaded out of the backlog", () => {
    const cache = new IMessageTranscriptCache();
    try {
      const t0 = Date.parse("2026-02-01T12:00:00Z");
      const day = "+15550100100:2026-01-30";
      cache.recordRejected("clip-big", day, 40_000_000, 1, "audio-too-large");
      cache.recordRejected("clip-bad", day, 12, 2, "audio-unreadable");
      cache.recordFailure("clip-empty", day, AUDIO_NOT_DOWNLOADED, t0);
      cache.recordFailure("clip-wait", day, "transcriber-unavailable", t0);
      expect(cache.rejectedAs("clip-big", 40_000_000, 1)).toBe("audio-too-large");
      expect(cache.rejectedAs("clip-big", 40_000_001, 1)).toBeUndefined();
      // The clip not downloaded keeps its day due but awaits no transcript.
      expect(cache.backlog()).toEqual({
        awaiting: 1,
        transcriberUnavailable: 1,
        unreadable: 1,
        tooLarge: 1,
      });
      expect(cache.dueDayKeys(t0 + 20_000)).toEqual([day]);
      cache.forgetRejected();
      expect(cache.backlog()).toMatchObject({ unreadable: 0, tooLarge: 0 });
    } finally {
      cache.close();
    }
  });

  test("gives the rejected clips of an older sidecar a reason, keeping them unreadable", () => {
    tmpDir = mkdtempSync(join(tmpdir(), "imessage-transcripts-"));
    const cacheDir = join(tmpDir, "apple-imessage");
    mkdirSync(cacheDir, { recursive: true });
    const db = new Database(join(cacheDir, "transcripts.db"));
    db.exec(`
      CREATE TABLE unreadable_clips (
        attachment_guid TEXT PRIMARY KEY,
        day_key TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime_ms REAL
      )
    `);
    db.prepare("INSERT INTO unreadable_clips VALUES (?, ?, ?, ?)").run(
      "clip-old",
      "+15550100100:2026-01-30",
      12,
      3,
    );
    db.close();

    const cache = new IMessageTranscriptCache(tmpDir);
    try {
      expect(cache.rejectedAs("clip-old", 12, 3)).toBe("audio-unreadable");
      expect(cache.backlog()).toMatchObject({ unreadable: 1, tooLarge: 0 });
    } finally {
      cache.close();
    }
  });

  test("migrates legacy plaintext and discards interrupted staging files and their journals", async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "imessage-transcripts-"));
    const old = new IMessageTranscriptCache(tmpDir);
    old.set("clip", 12, 1234, { transcript: "Invented voice note" });
    old.close();
    const path = await encryptedHome();
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      writeFileSync(
        `${path}.encrypting${suffix}`,
        "Invented voice note from interrupted migration",
      );
    }
    const migrated = new IMessageTranscriptCache(tmpDir);
    expect(migrated.get("clip", 12, 1234)?.transcript).toBe("Invented voice note");
    migrated.close();
    expect(readdirSync(join(tmpDir!, "apple-imessage"))).toEqual([
      "transcripts.db",
      "transcripts.db.lock",
    ]);
    assertUnreadable(path);
  });

  test("migration retains committed rows from an abandoned WAL", async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "imessage-transcripts-"));
    const cache = new IMessageTranscriptCache(tmpDir);
    cache.close();
    const path = join(tmpDir, "apple-imessage", "transcripts.db");
    const writer = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import Database from "better-sqlite3";
      const db = new Database(process.argv[1]);
      db.pragma("journal_mode = WAL");
      db.pragma("wal_autocheckpoint = 0");
      db.prepare("INSERT INTO transcripts VALUES (?, ?, ?, ?, ?)").run("clip", 12, 1234, "Invented voice note", 3);
      process.exit(0);
    `,
        path,
      ],
      { encoding: "utf8" },
    );
    expect(writer.status, writer.stderr).toBe(0);
    expect(existsSync(`${path}-wal`)).toBe(true);
    await encryptedHome();
    const migrated = new IMessageTranscriptCache(tmpDir);
    expect(migrated.get("clip", 12, 1234)?.transcript).toBe("Invented voice note");
    migrated.close();
    assertUnreadable(path);
  });

  test("refuses missing, wrong, unavailable and malformed keys without replacing the cache", async () => {
    const path = await encryptedHome();
    const cache = new IMessageTranscriptCache(tmpDir);
    cache.set("clip", 12, 1234, { transcript: "Invented voice note" });
    cache.close();
    const original = readFileSync(path);
    const keyPath = storageKeyPath("imessage-transcripts", tmpDir);
    const envelope = readFileSync(keyPath);
    rmSync(keyPath);
    expect(() => new IMessageTranscriptCache(tmpDir)).toThrow(/key.*unavailable/);
    writeFileSync(keyPath, "broken envelope");
    expect(() => new IMessageTranscriptCache(tmpDir)).toThrow(/key.*unavailable/);
    writeFileSync(keyPath, envelope);
    await rotateStorageKey("imessage-transcripts", Buffer.alloc(32, 9), {
      backend: "file",
      configDir: tmpDir,
    });
    expect(() => new IMessageTranscriptCache(tmpDir)).toThrow();
    writeFileSync(keyPath, envelope);
    rmSync(join(tmpDir!, "keyring", "dev.omnesis"), { recursive: true });
    expect(() => new IMessageTranscriptCache(tmpDir)).toThrow(/root key/);
    expect(readFileSync(path)).toEqual(original);
    expect(readdirSync(join(tmpDir!, "apple-imessage"))).toEqual([
      "transcripts.db",
      "transcripts.db.lock",
    ]);
  });

  test("preserves corrupt cache bytes and refuses plaintext opening of encrypted data", async () => {
    const path = await encryptedHome();
    mkdirSync(join(tmpDir!, "apple-imessage"), { recursive: true });
    writeFileSync(path, "corrupt database");
    expect(() => new IMessageTranscriptCache(tmpDir)).toThrow();
    expect(readFileSync(path, "utf8")).toBe("corrupt database");
    rmSync(path);
    const cache = new IMessageTranscriptCache(tmpDir);
    cache.set("clip", 12, 1234, { transcript: "Invented voice note" });
    cache.close();
    expect(() => openTranscriptDatabase(path, null)).toThrow();
    assertUnreadable(path);
  });

  test("holds lifetime exclusion across instances and cleans staging only after authenticating", async () => {
    const path = await encryptedHome();
    const cache = new IMessageTranscriptCache(tmpDir);
    cache.set("clip", 12, 1234, { transcript: "Invented voice note" });
    expect(() => new IMessageTranscriptCache(tmpDir)).toThrow(/locked/);
    const contender = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import Database from "better-sqlite3";
      const db = new Database(process.argv[1]);
      db.pragma("busy_timeout = 0");
      try { db.exec("BEGIN EXCLUSIVE"); process.exit(1); }
      catch { process.exit(0); }
    `,
        `${path}.lock`,
      ],
      { encoding: "utf8" },
    );
    expect(contender.status, contender.stderr).toBe(0);
    expect(cache.get("clip", 12, 1234)?.transcript).toBe("Invented voice note");
    cache.close();
    writeFileSync(`${path}.encrypting`, "orphaned plaintext");
    expect(() => openTranscriptDatabase(path, Buffer.alloc(32, 7))).toThrow();
    expect(existsSync(`${path}.encrypting`)).toBe(true);
    const reopened = new IMessageTranscriptCache(tmpDir);
    reopened.close();
    expect(existsSync(`${path}.encrypting`)).toBe(false);
  });

  test("failed migration leaves the original usable and retries successfully", () => {
    tmpDir = mkdtempSync(join(tmpdir(), "imessage-transcripts-"));
    const cache = new IMessageTranscriptCache(tmpDir);
    cache.set("clip", 12, 1234, { transcript: "Invented voice note" });
    cache.close();
    const path = join(tmpDir, "apple-imessage", "transcripts.db");
    expect(() => openTranscriptDatabase(path, Buffer.alloc(3))).toThrow(/32 bytes/);
    expect(existsSync(`${path}.encrypting`)).toBe(false);
    const original = new IMessageTranscriptCache(tmpDir);
    expect(original.get("clip", 12, 1234)?.transcript).toBe("Invented voice note");
    original.close();
    const encrypted = openTranscriptDatabase(path, Buffer.alloc(32, 1));
    expect(encrypted.db.prepare("SELECT transcript FROM transcripts").get()).toEqual({
      transcript: "Invented voice note",
    });
    encrypted.close();
    assertUnreadable(path);
  });
});

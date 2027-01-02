// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, expect, test } from "vitest";
import { SyncError } from "@omnesis/types";
import { normalizeActivity } from "./activity.js";
import { clearScratch, readArchiveFile } from "./archive.js";
import { STAGE_CHUNK_EVENTS, Staging } from "./staging.js";
import { ACCOUNT, FakeGoogle, record, removeTempDirs, tempDir, zipOf } from "./testing/fakes.js";

afterEach(removeTempDirs);

const URL = "https://storage.example.com/export";

async function read(google: FakeGoogle, stateDir: string) {
  const records: unknown[] = [];
  const result = await readArchiveFile({
    url: URL,
    stateDir,
    fetch: google.fetch,
    route: (fileName) =>
      fileName.endsWith(".json")
        ? {
            kind: "records",
            accepts: () => true,
            onRecord: (json) => records.push(JSON.parse(json)),
          }
        : null,
  });
  return { records, result };
}

test("reads the JSON activity files of a ZIP and passes over the rest", async () => {
  const google = new FakeGoogle();
  const stateDir = tempDir();
  const first = [record("2026-03-01T10:00:00Z", "Searched for trail maps")];
  const second = [
    record("2026-03-02T10:00:00Z", "Searched for ferry times"),
    record("2026-03-02T11:00:00Z", "Visited example.org"),
  ];
  google.downloads.set(
    URL,
    zipOf({
      "Portability/My Activity/Search/MyActivity.json": JSON.stringify(first),
      "Portability/My Activity/Search/MyActivity.html": "<html><body>[1,2]</body></html>",
      "Portability/My Activity/Images/MyActivity.json": JSON.stringify(second, null, 2),
      "Portability/archive_browser.json": JSON.stringify({ not: "an array" }),
    }),
  );
  const { records, result } = await read(google, stateDir);
  expect(records).toEqual([...first, ...second]);
  expect(result).toMatchObject({ oversized: 0, readFiles: 2, otherFiles: 2 });
  // The download is gone once it has been read.
  expect(existsSync(join(stateDir, "downloads"))).toBe(false);
});

test("reads an export delivered as a bare JSON file", async () => {
  const google = new FakeGoogle();
  const records = [record("2026-03-01T10:00:00Z", "Watched sourdough starter basics")];
  google.downloads.set(URL, Buffer.from(JSON.stringify(records)));
  const outcome = await read(google, tempDir());
  expect(outcome.records).toEqual(records);
  expect(outcome.result.readFiles).toBe(1);
});

test("a file that is neither is reported as unread, not as empty activity", async () => {
  const google = new FakeGoogle();
  google.downloads.set(URL, Buffer.from("<html>My Activity</html>"));
  const { records, result } = await read(google, tempDir());
  expect(records).toEqual([]);
  expect(result).toMatchObject({ readFiles: 0, otherFiles: 1 });

  google.downloads.set(URL, gzipSync(Buffer.from("[]")));
  await expect(read(google, tempDir())).rejects.toThrow(/gzip/u);
});

test("an expired link is a failure the next sync retries, and leaves nothing behind", async () => {
  const google = new FakeGoogle();
  const stateDir = tempDir();
  google.downloads.set(URL, { status: 403 });
  const failure = await read(google, stateDir).catch((err: unknown) => err);
  expect(failure).toBeInstanceOf(SyncError);
  expect((failure as SyncError).kind).toBe("transient");
  expect(existsSync(join(stateDir, "downloads"))).toBe(false);

  google.downloads.set(URL, { status: 500 });
  expect(((await read(google, stateDir).catch((err: unknown) => err)) as SyncError).kind).toBe(
    "transient",
  );
  google.downloads.delete(URL);
  expect(((await read(google, stateDir).catch((err: unknown) => err)) as SyncError).kind).toBe(
    "unknown",
  );
});

test("a truncated archive fails and its download is removed", async () => {
  const google = new FakeGoogle();
  const stateDir = tempDir();
  const whole = zipOf({ "MyActivity.json": JSON.stringify([record("2026-03-01T10:00:00Z", "x")]) });
  google.downloads.set(URL, whole.subarray(0, whole.length - 10));
  await expect(read(google, stateDir)).rejects.toThrow();
  expect(existsSync(join(stateDir, "downloads"))).toBe(false);
  await clearScratch(stateDir);
});

test("staged events come back in the files they were written to", async () => {
  const stateDir = tempDir();
  const configDir = tempDir();
  const staging = new Staging(stateDir, configDir);
  const writer = await staging.writer("stage-a");
  const total = STAGE_CHUNK_EVENTS * 2 + 5;
  for (let index = 0; index < total; index++) {
    const event = normalizeActivity(
      record(new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(), `Searched for ${index}`),
      "search",
      ACCOUNT,
    );
    if (!event) throw new Error("expected a record");
    writer.add(event);
  }
  await writer.drain();
  expect(await writer.finish()).toBe(3);
  expect(await staging.readChunk("stage-a", 0)).toHaveLength(STAGE_CHUNK_EVENTS);
  const last = await staging.readChunk("stage-a", 2);
  expect(last).toHaveLength(5);
  expect(last[4]).toMatchObject({ title: `Searched for ${total - 1}` });
  await expect(staging.readChunk("stage-a", 3)).rejects.toThrow(/missing part 3/u);

  const other = await staging.writer("stage-b");
  expect(await other.finish()).toBe(0);
  await staging.removeAllExcept(new Set(["stage-a"]));
  expect(readdirSync(join(stateDir, "staging"))).toEqual(["stage-a"]);
  await staging.remove("stage-a");
  expect(readdirSync(join(stateDir, "staging"))).toEqual([]);
});

test("a staged file holds the events and nothing else", async () => {
  const stateDir = tempDir();
  const staging = new Staging(stateDir, tempDir());
  const writer = await staging.writer("stage-a");
  const event = normalizeActivity(
    record("2026-01-01T00:00:00Z", "Searched for x"),
    "search",
    ACCOUNT,
  );
  if (!event) throw new Error("expected a record");
  writer.add(event);
  await writer.finish();
  // A test install has no key, so the secret-file store writes plain JSON.
  const file = join(stateDir, "staging", "stage-a", "chunk-000000.json");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([event]);
});

test("a download address that is not HTTPS is never fetched", async () => {
  const google = new FakeGoogle();
  const run = readArchiveFile({
    url: "http://storage.example.com/export",
    stateDir: tempDir(),
    fetch: google.fetch,
    route: () => ({ kind: "records", accepts: () => true, onRecord: () => {} }),
  });
  await expect(run).rejects.toThrow(/not HTTPS/u);
  expect(google.calls).toEqual([]);
});

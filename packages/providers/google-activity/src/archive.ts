// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { SyncError } from "@omnesis/types";
import { JsonArraySplitter } from "./json-array.js";
import type { Entry, ZipFile } from "yauzl";
import type { FetchLike } from "./tokens.js";

/**
 * One record larger than this is passed over. An activity record is a few
 * hundred bytes; the bound only keeps a malformed file from being buffered
 * whole.
 */
const MAX_RECORD_CHARS = 1_000_000;

export interface ArchiveReadResult {
  /** Records handed to the caller. */
  records: number;
  /** Records dropped for being implausibly large. */
  oversized: number;
  /** Files in the archive that held a JSON array. */
  jsonFiles: number;
  /** Files that were not read: HTML renderings, images, audio. */
  otherFiles: number;
}

function scratchDir(stateDir: string): string {
  return join(stateDir, "downloads");
}

/** Remove downloads a stopped process left behind. */
export async function clearScratch(stateDir: string): Promise<void> {
  await rm(scratchDir(stateDir), { recursive: true, force: true });
}

async function feed(
  stream: Readable,
  splitter: JsonArraySplitter,
  signal: AbortSignal | undefined,
  drain: (() => Promise<void>) | undefined,
): Promise<void> {
  stream.setEncoding("utf8");
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    splitter.write(chunk as string);
    // Reading waits for the caller to finish with what it was handed, so a
    // fast disk cannot pile records up faster than they are put away.
    await drain?.();
  }
}

function openZip(path: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
      if (err || !zipfile) reject(err ?? new Error("The archive could not be opened."));
      else resolve(zipfile);
    });
  });
}

function entryStream(zipfile: ZipFile, entry: Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, stream) => {
      if (err || !stream) reject(err ?? new Error("An archive entry could not be read."));
      else resolve(stream);
    });
  });
}

async function readZip(
  path: string,
  onRecord: (json: string) => void,
  result: ArchiveReadResult,
  signal: AbortSignal | undefined,
  drain: (() => Promise<void>) | undefined,
): Promise<void> {
  const zipfile = await openZip(path);
  try {
    await new Promise<void>((resolve, reject) => {
      zipfile.on("error", reject);
      zipfile.on("end", resolve);
      zipfile.on("entry", (entry: Entry) => {
        void (async () => {
          if (entry.fileName.endsWith("/") || !/\.json$/iu.test(entry.fileName)) {
            if (!entry.fileName.endsWith("/")) result.otherFiles++;
            return;
          }
          const splitter = new JsonArraySplitter(
            (json) => {
              result.records++;
              onRecord(json);
            },
            MAX_RECORD_CHARS,
            () => result.oversized++,
          );
          await feed(await entryStream(zipfile, entry), splitter, signal, drain);
          if (splitter.sawArray) result.jsonFiles++;
          else result.otherFiles++;
        })().then(() => zipfile.readEntry(), reject);
      });
      zipfile.readEntry();
    });
  } finally {
    zipfile.close();
  }
}

async function firstBytes(path: string, count: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(count);
    const { bytesRead } = await handle.read(buffer, 0, count, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Download one file of a finished export and hand each activity record in it
 * to `onRecord`, as JSON text.
 *
 * The file is written to a private scratch directory and removed before this
 * returns, whether or not it could be read. It is not kept: what the source
 * keeps is the records, which the caller stores in its own protected form.
 * A ZIP is read entry by entry; a bare JSON file is read as it is.
 */
export async function readArchiveFile(options: {
  url: string;
  stateDir: string;
  fetch: FetchLike;
  onRecord: (json: string) => void;
  /** Awaited between reads; resolves once the caller has caught up. */
  drain?: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<ArchiveReadResult> {
  const { url, stateDir, onRecord, signal, drain } = options;
  const dir = scratchDir(stateDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${randomUUID()}.download`);
  const result: ArchiveReadResult = { records: 0, oversized: 0, jsonFiles: 0, otherFiles: 0 };
  try {
    if (!url.startsWith("https://")) {
      throw new SyncError("unknown", "Google named a download address that is not HTTPS.");
    }
    let response: Response;
    try {
      response = await options.fetch(url, { signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new SyncError("network", "The export could not be downloaded from Google.", {
        cause: err,
      });
    }
    if (response.status === 401 || response.status === 403) {
      // A signed address is good for six hours; asking after the job again
      // returns fresh ones, which the next sync does.
      throw new SyncError("transient", "The export's download link has expired.");
    }
    if (!response.ok || !response.body) {
      throw new SyncError(
        response.status >= 500 ? "transient" : "unknown",
        `Google answered ${response.status} for the export download.`,
      );
    }
    try {
      await pipeline(
        Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>),
        createWriteStream(path, { mode: 0o600 }),
        { signal },
      );
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new SyncError("network", "The export download was interrupted.", { cause: err });
    }

    const head = await firstBytes(path, 4);
    if (head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b) {
      await readZip(path, onRecord, result, signal, drain);
    } else if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
      throw new SyncError(
        "unknown",
        "Google delivered the export as a gzip archive, which this version cannot read.",
      );
    } else {
      const splitter = new JsonArraySplitter(
        (json) => {
          result.records++;
          onRecord(json);
        },
        MAX_RECORD_CHARS,
        () => result.oversized++,
      );
      await feed(createReadStream(path), splitter, signal, drain);
      if (splitter.sawArray) result.jsonFiles++;
      else result.otherFiles++;
    }
    return result;
  } finally {
    await rm(path, { force: true });
    // Left in place when another download of this account is using it.
    const remaining = await readdir(dir).catch(() => []);
    if (remaining.length === 0) await rm(dir, { recursive: true, force: true });
  }
}

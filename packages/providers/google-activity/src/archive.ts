// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { SyncError } from "@omnesis/types";
import { JsonArraySplitter } from "./json-array.js";
import type { Entry, ZipFile } from "yauzl";
import type { FetchLike } from "./tokens.js";

/**
 * One record larger than this is passed over. A record is a few hundred
 * bytes; the bound only keeps a malformed file from being buffered whole.
 */
const MAX_RECORD_CHARS = 1_000_000;
/** A file read whole (a bookmark page, a list, a map) larger than this is passed over. */
const MAX_TEXT_BYTES = 64 * 1024 * 1024;
/** How many unread file names are kept, to say what an unreadable export held. */
const MAX_OTHER_NAMES = 8;

/**
 * How one file of an export is read: as a stream of JSON records, each handed
 * on with the member it sat under, whole, as text, or as an archive of its own,
 * whose files are routed in turn under its name.
 */
export type EntryReader =
  | { kind: "records"; onRecord: (json: string, key: string | null) => void }
  | { kind: "text"; onText: (text: string) => void }
  | { kind: "zip" };

/** Chooses the reader for a file by its name, or `null` to pass the file over. */
export type EntryRouter = (fileName: string) => EntryReader | null;

export interface ArchiveReadResult {
  /** Records and files dropped for being implausibly large. */
  oversized: number;
  /** Files a reader took and found something to read in. */
  readFiles: number;
  /** Files that were not read: renderings, images, formats no reader knows. */
  otherFiles: number;
  /** The names of the first few files that were not read. */
  otherNames: string[];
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

async function readText(stream: Readable, signal: AbortSignal | undefined): Promise<string> {
  stream.setEncoding("utf8");
  const parts: string[] = [];
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    parts.push(chunk as string);
  }
  return parts.join("").replace(/^\uFEFF/u, "");
}

async function readBytes(stream: Readable, signal: AbortSignal | undefined): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    parts.push(chunk as Buffer);
  }
  return Buffer.concat(parts);
}

/** What reading any file of an export needs. */
interface ReadContext {
  route: EntryRouter;
  result: ArchiveReadResult;
  signal: AbortSignal | undefined;
  drain: (() => Promise<void>) | undefined;
}

/** Read one file with the reader its name chose, and count how it went. */
async function readEntry(
  options: ReadContext & {
    fileName: string;
    size: number;
    open: () => Promise<Readable>;
    /** The archive inside the export this file came from, if any. */
    within?: string;
  },
): Promise<void> {
  const { fileName, result, signal } = options;
  const pass = (): void => {
    result.otherFiles++;
    if (result.otherNames.length < MAX_OTHER_NAMES) result.otherNames.push(fileName);
  };
  const reader = options.route(fileName);
  if (!reader) {
    pass();
    return;
  }
  if (reader.kind !== "records" && options.size > MAX_TEXT_BYTES) {
    result.oversized++;
    return;
  }
  if (reader.kind === "zip") {
    // One level only, so an archive cannot unfold without end.
    const inner =
      options.within === undefined
        ? await openZipBytes(await readBytes(await options.open(), signal)).catch(() => null)
        : null;
    if (inner) await readZip(inner, options, fileName);
    else pass();
    return;
  }
  if (reader.kind === "text") {
    reader.onText(await readText(await options.open(), signal));
    result.readFiles++;
    return;
  }
  const splitter = new JsonArraySplitter(reader.onRecord, MAX_RECORD_CHARS, () => {
    result.oversized++;
  });
  await feed(await options.open(), splitter, signal, options.drain);
  if (splitter.sawArray) result.readFiles++;
  else pass();
}

function openZip(path: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
      if (err || !zipfile) reject(err ?? new Error("The archive could not be opened."));
      else resolve(zipfile);
    });
  });
}

function openZipBytes(bytes: Buffer): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (err, zipfile) => {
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

async function readZip(zipfile: ZipFile, context: ReadContext, within?: string): Promise<void> {
  const { route, result, signal, drain } = context;
  try {
    await new Promise<void>((resolve, reject) => {
      zipfile.on("error", reject);
      zipfile.on("end", resolve);
      zipfile.on("entry", (entry: Entry) => {
        void (async () => {
          if (entry.fileName.endsWith("/")) return;
          await readEntry({
            fileName: within === undefined ? entry.fileName : `${within}/${entry.fileName}`,
            size: entry.uncompressedSize,
            open: () => entryStream(zipfile, entry),
            route,
            result,
            signal,
            drain,
            within,
          });
        })().then(() => zipfile.readEntry(), reject);
      });
      zipfile.readEntry();
    });
  } finally {
    zipfile.close();
  }
}

/**
 * The name a download that is one bare file is read under. Google names the
 * files inside an archive; a file delivered alone has only its content to go
 * by.
 */
function bareFileName(head: Buffer): string {
  const first = head
    .toString("utf8")
    .replace(/^\uFEFF/u, "")
    .trimStart()[0];
  if (first === "[" || first === "{") return "export.json";
  if (first === "<") return "export.html";
  return "export.csv";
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
 * Download one file of a finished export and hand what is in it to the
 * readers `route` chooses.
 *
 * The file is written to a private scratch directory and removed before this
 * returns, whether or not it could be read. It is not kept: what the source
 * keeps is the records, which the caller stores in its own protected form.
 * A ZIP is read entry by entry; a bare file is read as it is.
 */
export async function readArchiveFile(options: {
  url: string;
  stateDir: string;
  fetch: FetchLike;
  route: EntryRouter;
  /** Awaited between reads; resolves once the caller has caught up. */
  drain?: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<ArchiveReadResult> {
  const { url, stateDir, route, signal, drain } = options;
  const dir = scratchDir(stateDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${randomUUID()}.download`);
  const result: ArchiveReadResult = { oversized: 0, readFiles: 0, otherFiles: 0, otherNames: [] };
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

    const head = await firstBytes(path, 64);
    if (head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b) {
      await readZip(await openZip(path), { route, result, signal, drain });
    } else if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
      throw new SyncError(
        "unknown",
        "Google delivered the export as a gzip archive, which this version cannot read.",
      );
    } else {
      await readEntry({
        fileName: bareFileName(head),
        size: (await stat(path)).size,
        open: () => Promise.resolve(createReadStream(path)),
        route,
        result,
        signal,
        drain,
      });
    }
    return result;
  } finally {
    await rm(path, { force: true });
    // Left in place when another download of this account is using it.
    const remaining = await readdir(dir).catch(() => []);
    if (remaining.length === 0) await rm(dir, { recursive: true, force: true });
  }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The attachments of MMS messages, as the shared reader takes them. omatel
 * copies each into a folder of its own under `parts/` beside `messages.db`
 * before it stores the message, and names it there relative to the data
 * folder.
 */

import { realpath, readFile, stat } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import { resolveEffectiveMimeType, toErrorMessage } from "@omnesis/core";
import { ChatFileReader } from "@omnesis/source-sdk";
import type {
  ChatDayFiles,
  ChatFile,
  ChatFileDownload,
  ChatFileReaderDeps,
  ChatFileStore,
} from "@omnesis/source-sdk";

const PARTS_DIR = "parts";

/** Time a run must still have for one more file to be read from disk. */
export const READ_TIMEOUT_MS = 30_000;

/** What reads the attachments, and where what they said is kept. */
export interface OmatelMedia {
  reader: ChatFileReader;
  store: ChatFileStore;
  now: () => number;
}

/** An attachment as the store lists it. */
export interface PartFile {
  mime: string;
  /** Relative to the data folder. */
  file: string;
  /** In bytes; 0 when omatel did not record it. */
  size: number;
}

/** What a day's messages say of one attachment beyond the attachment itself. */
export interface SentPart {
  messageId: string;
  part: PartFile;
  sentAt: number;
  speaker?: ChatFile["speaker"];
  /** The line a picture, video or PDF without text is found by. */
  describe(mimeType: string): string;
}

export function omatelFileReader(
  deps: Omit<ChatFileReaderDeps, "source" | "refused" | "downloadTimeoutMs">,
): ChatFileReader {
  return new ChatFileReader({
    ...deps,
    source: "omatel-messages",
    downloadTimeoutMs: READ_TIMEOUT_MS,
    refused: (count) => ({
      code: "omatel-files-refused",
      scope: "item",
      kind: "permission",
      count,
      message: `The collector may not open ${count} ${count === 1 ? "attachment" : "attachments"} of the phone's messages. Check that it runs as the phone's user.`,
    }),
  });
}

/** Names an attachment among its day's. */
export const fileKey = (messageId: string, part: Pick<PartFile, "file">): string =>
  `${messageId}#${part.file}`;

/** The files of one conversation's day. `sent` are all the day has. */
export function omatelDayFiles(
  dataDir: string,
  address: string,
  day: string,
  sent: readonly SentPart[],
): ChatDayFiles {
  return {
    chatId: address,
    day,
    // The whole store is read every time, so a message not listed was deleted.
    knows: () => true,
    files: sent.map(({ messageId, part, sentAt, speaker, describe }) => {
      const filename = basename(part.file);
      const mimeType = resolveEffectiveMimeType(filename, part.mime) || "application/octet-stream";
      return {
        key: fileKey(messageId, part),
        messageId,
        lane: /^audio\//i.test(mimeType) ? "voice" : "file",
        filename,
        mimeType,
        size: part.size > 0 ? part.size : null,
        sentAt,
        ...(speaker ? { speaker } : {}),
        download: (limits, signal) => readPart(dataDir, part.file, limits.maxBytes, signal),
        describe: () => describe(mimeType),
      };
    }),
  };
}

/**
 * The bytes of an attachment. Only a file under the data folder's `parts/` is
 * read, wherever a path in the store or a link on disk points.
 */
async function readPart(
  dataDir: string,
  file: string,
  maxBytes: number,
  signal: AbortSignal | undefined,
): Promise<ChatFileDownload> {
  const root = resolve(dataDir, PARTS_DIR);
  const named = resolve(dataDir, file);
  if (!named.startsWith(root + sep)) return { kind: "gone" };
  try {
    const path = await realpath(named);
    if (!path.startsWith((await realpath(root)) + sep)) return { kind: "gone" };
    const found = await stat(path);
    if (!found.isFile()) return { kind: "gone" };
    if (found.size > maxBytes) return { kind: "too-large" };
    return { kind: "data", data: await readFile(path, { signal }) };
  } catch (err) {
    if (signal?.aborted) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") return { kind: "refused" };
    // A missing file may be one whose folder is being moved, so it is tried again.
    return { kind: "failed", error: code ?? toErrorMessage(err) };
  }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The pictures, documents and recordings sent with a text, as the shared
 * reader takes them. Each text is a chat-day of its own: its id names the
 * chat, and its one document is the parent of its files.
 *
 * Quo gives a file's address and type and nothing else, and does not say how
 * long the address lasts, so a file is only ever downloaded with its text just
 * read, and is named by its place on the text.
 */

import {
  describeChatPicture,
  resolveEffectiveMimeType,
  transcriptionPlaceholderNote,
} from "@omnesis/core";
import { ChatFileReader } from "@omnesis/source-sdk";
import { canonicalPhone, formatNumber, listLabel } from "./normalizer.js";
import type {
  ChatDayFiles,
  ChatFileReaderDeps,
  ChatFileStore,
  HeardVoice,
} from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";
import type { QuoClient } from "./client.js";
import type { QuoMessage } from "./schemas.js";

/** Longest one download may take. */
export const DOWNLOAD_TIMEOUT_MS = 120_000;

export interface QuoMedia {
  reader: ChatFileReader;
  store: ChatFileStore;
}

export function quoFileReader(deps: Omit<ChatFileReaderDeps, "source" | "refused">) {
  return new ChatFileReader({
    ...deps,
    source: "quo-messages",
    refused: (count) => ({
      code: "quo-files-refused",
      scope: "item",
      kind: "permission",
      count,
      message: `${count} ${count === 1 ? "file" : "files"} sent with Quo texts could not be read: access was refused where Quo keeps them.`,
      remediation: {
        summary: "The place Quo keeps attachments refused to hand some over",
        steps: [
          "Open one of the latest texts with an attachment in Quo and check that the attachment still opens there.",
          "If it does not, ask Quo support about it. Otherwise nothing is needed: each file is asked for again once a day.",
        ],
        restartRequired: false,
      },
    }),
  });
}

/** Extensions of the types texts carry. */
const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/amr": "amr",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/calendar": "ics",
  "text/vcard": "vcf",
  "text/x-vcard": "vcf",
};

/** The type Quo reports, or the one the address ends in when it reports none. */
function mimeTypeOf({ url, type }: NonNullable<QuoMessage["media"]>[number]): string {
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    // Left to the download, which refuses an address that is not one.
  }
  const resolved = resolveEffectiveMimeType(path, type).trim().toLowerCase();
  if (resolved === "image/jpg") return "image/jpeg";
  return resolved || "application/octet-stream";
}

/** The files of one text. A text Quo lists without saying what media it has tells nothing of them. */
export function messageFiles(
  client: QuoClient,
  message: QuoMessage,
  opts: { names?: ReadonlyMap<string, string>; phoneRegion?: string } = {},
): ChatDayFiles {
  const from = canonicalPhone(message.from, opts.phoneRegion);
  const name = from ? opts.names?.get(from) : undefined;
  return {
    chatId: message.id,
    day: utcDay(message.createdAt),
    knows: () => Boolean(message.media),
    files: (message.media ?? []).map((item, index) => {
      const mimeType = mimeTypeOf(item);
      const extension = EXTENSIONS[mimeType.split(";")[0]!.trim()];
      return {
        key: String(index),
        messageId: message.id,
        lane: mimeType.startsWith("audio/") ? "voice" : "file",
        filename: `attachment-${index + 1}${extension ? `.${extension}` : ""}`,
        mimeType,
        size: null,
        sentAt: Date.parse(message.createdAt),
        ...(message.direction === "outgoing"
          ? { speaker: { isSelf: true } }
          : from
            ? {
                speaker: {
                  ...(name ? { name } : {}),
                  identifiers: [{ kind: "phone" as const, value: from }],
                },
              }
            : {}),
        download: (limits, signal) => client.downloadMedia(item.url, limits, signal),
        describe: (parent) => describeQuoPicture(message, parent, mimeType, opts),
      };
    }),
  };
}

/** The day a text's files are kept under. */
export function utcDay(createdAt: string): string {
  return new Date(createdAt).toISOString().slice(0, 10);
}

/** What the text's recordings say, one line each, or why one has no words. */
export function recordingLines(
  files: ChatDayFiles,
  heard: ReadonlyMap<string, HeardVoice>,
): string[] {
  return files.files.flatMap((file) => {
    const voice = heard.get(file.key);
    if (!voice) return [];
    return voice.placeholder
      ? `[Audio — ${transcriptionPlaceholderNote(voice.placeholder)}]`
      : `[Audio]: ${voice.transcript}`;
  });
}

/** The line a picture, video or PDF without text is found by. */
function describeQuoPicture(
  message: QuoMessage,
  parent: DocumentInput,
  mimeType: string,
  { names, phoneRegion }: { names?: ReadonlyMap<string, string>; phoneRegion?: string },
): string {
  const label = (raw: string) => {
    const phone = canonicalPhone(raw, phoneRegion);
    return phone ? formatNumber(phone, names?.get(phone)) : raw;
  };
  const others = (parent.metadata.extra?.counterparts ?? []) as string[];
  const isGroup = others.length > 1;
  const outgoing = message.direction === "outgoing";
  const chat = listLabel(others.map(label));
  const sentAt = new Date(message.createdAt).toISOString();
  return describeChatPicture({
    mimeType,
    chat: isGroup && !outgoing ? `a group text with ${chat}` : chat,
    isGroup,
    ...(outgoing ? {} : { sender: label(message.from) }),
    date: sentAt.slice(0, 10),
    time: sentAt.slice(11, 16),
  });
}

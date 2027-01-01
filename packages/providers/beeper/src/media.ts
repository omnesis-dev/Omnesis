// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files sent in a chat, as the shared reader takes them. Each is fetched
 * through Beeper's own file endpoint. A voice note Beeper transcribed itself
 * is never downloaded.
 */

import { formatLid, resolveEffectiveMimeType } from "@omnesis/core";
import { ChatFileReader } from "@omnesis/source-sdk";
import { REAUTH_REMEDIATION } from "./client.js";
import { BEEPER_LID_PLATFORM, describeBeeperPicture, isContent } from "./normalizer.js";
import { utcDay } from "./types.js";
import type { ChatDayFiles, ChatFile, ChatFileReaderDeps, HeardVoice } from "@omnesis/source-sdk";
import type { BeeperClient } from "./client.js";
import type { BeeperAttachment, BeeperChat, BeeperMessage } from "./types.js";

/** The reader of files sent in chats, as Beeper reports what it may not read. */
export function beeperFileReader(
  deps: Omit<ChatFileReaderDeps, "source" | "refused">,
): ChatFileReader {
  return new ChatFileReader({
    ...deps,
    source: "beeper",
    refused: (count) => ({
      code: "beeper-files-refused",
      scope: "item",
      kind: "permission",
      count,
      message: `Beeper did not let Omnesis read ${count} ${count === 1 ? "file" : "files"} sent in chats.`,
      remediation: REAUTH_REMEDIATION,
    }),
  });
}

/** An attachment with an address Beeper serves it at. */
interface SentFile {
  message: BeeperMessage;
  attachment: BeeperAttachment;
  url: string;
  key: string;
}

/**
 * The files of a day whose messages are `messages`, as Beeper listed them,
 * deleted ones included. A message Beeper merely stopped listing keeps its files.
 */
export function beeperDayFiles(
  client: BeeperClient,
  chat: BeeperChat,
  day: string,
  messages: readonly BeeperMessage[],
): ChatDayFiles {
  const listed = new Set(messages.map((message) => message.id));
  return {
    chatId: chat.id,
    day,
    knows: (messageId) => listed.has(messageId),
    files: sentFiles(messages)
      // Beeper transcribed it, perhaps after it was queued here.
      .filter(
        ({ attachment }) => !isAudio(attachment) || !attachment.transcription?.transcription.trim(),
      )
      .map((file) => chatFile(client, chat, file)),
  };
}

function chatFile(client: BeeperClient, chat: BeeperChat, file: SentFile): ChatFile {
  const { message, attachment, url, key } = file;
  const voice = isAudio(attachment);
  const described = describeFile(attachment);
  const mimeType = voice ? (attachment.mimeType ?? "audio/ogg") : described.mimeType;
  return {
    key,
    messageId: message.id,
    lane: voice ? "voice" : "file",
    ...described,
    mimeType,
    sentAt: message.time,
    ...(message.isSender
      ? { speaker: { isSelf: true } }
      : message.senderID
        ? {
            speaker: {
              identifiers: [
                { kind: "lid", value: formatLid(BEEPER_LID_PLATFORM, message.senderID) },
              ],
            },
          }
        : {}),
    download: (limits, signal) => client.downloadFile(url, limits, signal),
    describe: (parent) => describeBeeperPicture(chat, parent, message, mimeType),
  };
}

/** `messages`, each voice note with its words or the reason it has none. */
export function withHeardVoices(
  messages: readonly BeeperMessage[],
  heard: ReadonlyMap<string, HeardVoice>,
): BeeperMessage[] {
  const spoken = new Map<BeeperAttachment, BeeperAttachment>();
  for (const { key, attachment } of sentFiles(messages)) {
    const voice = heard.get(key);
    if (!voice) continue;
    spoken.set(attachment, {
      ...attachment,
      ...(voice.placeholder
        ? { placeholder: voice.placeholder }
        : { transcription: { transcription: voice.transcript } }),
    });
  }
  if (spoken.size === 0) return [...messages];
  return messages.map((message) => ({
    ...message,
    attachments: message.attachments.map((a) => spoken.get(a) ?? a),
  }));
}

/** Whether an attachment is a recording to transcribe rather than a file to read. */
function isAudio(a: BeeperAttachment): boolean {
  return a.isVoiceNote === true || a.type === "audio" || /^audio\//i.test(a.mimeType ?? "");
}

/**
 * Where Beeper serves the file. Its own addresses only: a public web address
 * would have Omnesis contact a server the chat's sender may have chosen.
 */
function fileUrl(a: BeeperAttachment): string | undefined {
  return [a.id, a.srcURL].find((url): url is string =>
    /^(mxc|localmxc|file):\/\//i.test(url ?? ""),
  );
}

/** The files of the messages still there to read; stickers are decoration. */
function sentFiles(messages: readonly BeeperMessage[]): SentFile[] {
  return messages.filter(isContent).flatMap((message) =>
    message.attachments.flatMap((attachment, index) => {
      const url = fileUrl(attachment);
      if (!url || attachment.isSticker) return [];
      // `srcURL` may change between reads; an id does not.
      const key = `${message.id}#${attachment.id ?? index}`;
      return [{ message, attachment, url, key }];
    }),
  );
}

/** What a file Beeper gives no name or type for is taken to be, by the kind it names. */
const UNNAMED_FILES: Record<string, { filename: string; mimeType: string }> = {
  img: { filename: "photo.jpg", mimeType: "image/jpeg" },
  video: { filename: "video.mp4", mimeType: "video/mp4" },
};

function describeFile(a: BeeperAttachment): {
  filename: string;
  mimeType: string;
  size: number | null;
} {
  const unnamed = UNNAMED_FILES[a.type ?? ""] ?? {
    filename: "file",
    mimeType: "application/octet-stream",
  };
  const filename = a.fileName?.trim() || unnamed.filename;
  return {
    filename,
    mimeType: resolveEffectiveMimeType(filename, a.mimeType || unnamed.mimeType),
    size: a.fileSize ?? null,
  };
}

/** The day's messages, by day, from `fromDay` on. */
export function messagesByDay(
  messages: readonly BeeperMessage[],
  fromDay: string,
): Map<string, BeeperMessage[]> {
  const days = new Map<string, BeeperMessage[]>();
  for (const message of new Map(messages.map((m) => [m.id, m])).values()) {
    const day = utcDay(message.time);
    if (day < fromDay) continue;
    const bucket = days.get(day);
    if (bucket) bucket.push(message);
    else days.set(day, [message]);
  }
  for (const bucket of days.values())
    bucket.sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1));
  return days;
}

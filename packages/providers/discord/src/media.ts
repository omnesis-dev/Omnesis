// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files sent in a channel, as the shared reader takes them. Each is
 * fetched from Discord's file host at the address its message carried, which
 * stops working after about a day: a file is only ever downloaded with the
 * messages of its day just read.
 */

import { resolveEffectiveMimeType } from "@omnesis/core";
import { ChatFileReader } from "@omnesis/source-sdk";
import { PERMISSION_REMEDIATION } from "./client.js";
import { describeDiscordPicture, discordLid } from "./normalizer.js";
import { isWithheld, RENDERED_MESSAGE_TYPES } from "./types.js";
import type { ChatDayFiles, ChatFileReaderDeps, HeardVoice } from "@omnesis/source-sdk";
import type { DiscordClient } from "./client.js";
import type { ChannelRef, DiscordAttachment, DiscordMessage } from "./types.js";

/** Longest one download may take. */
export const DOWNLOAD_TIMEOUT_MS = 120_000;

export function discordFileReader(
  deps: Omit<ChatFileReaderDeps, "source" | "refused">,
): ChatFileReader {
  return new ChatFileReader({
    ...deps,
    source: "discord",
    refused: (count) => ({
      code: "discord-files-refused",
      scope: "item",
      kind: "permission",
      count,
      message: `Discord did not let the bot read ${count} ${count === 1 ? "file" : "files"} sent in channels.`,
      remediation: PERMISSION_REMEDIATION,
    }),
  });
}

/** Names an attachment among its day's. */
function fileKey(message: DiscordMessage, attachment: DiscordAttachment): string {
  return `${message.id}#${attachment.id}`;
}

/** Whether an attachment is a recording to transcribe rather than a file to read. */
function isRecording(attachment: DiscordAttachment, mimeType: string): boolean {
  return attachment.waveform !== undefined || /^audio\//i.test(mimeType);
}

/**
 * The files of one day of a channel. `messages` are all the day has, so a
 * message that is not among them was deleted. One Discord sent without its
 * body says nothing about its files.
 */
export function discordDayFiles(
  client: DiscordClient,
  channel: ChannelRef,
  day: string,
  messages: readonly DiscordMessage[],
  selfUserId: string | undefined,
): ChatDayFiles {
  const withheld = new Set(messages.filter(isWithheld).map((message) => message.id));
  return {
    chatId: channel.id,
    day,
    knows: (messageId) => !withheld.has(messageId),
    files: messages
      .filter((message) => RENDERED_MESSAGE_TYPES.has(message.type))
      .flatMap((message) =>
        (message.attachments ?? []).map((attachment) => {
          const { filename, size, url } = attachment;
          const named = resolveEffectiveMimeType(filename, attachment.content_type);
          const voice = isRecording(attachment, named);
          const mimeType = named || (voice ? "audio/ogg" : "application/octet-stream");
          return {
            key: fileKey(message, attachment),
            messageId: message.id,
            lane: voice ? ("voice" as const) : ("file" as const),
            filename,
            mimeType,
            size,
            sentAt: Date.parse(message.timestamp),
            speaker:
              message.author.id === selfUserId
                ? { isSelf: true }
                : { identifiers: [{ kind: "lid" as const, value: discordLid(message.author.id) }] },
            download: (limits, signal) => client.downloadFile(url, limits, signal),
            describe: () => describeDiscordPicture(channel, message, mimeType, selfUserId),
          };
        }),
      ),
  };
}

/** `messages`, each recording with its words or the reason it has none. */
export function withHeardVoices(
  messages: readonly DiscordMessage[],
  heard: ReadonlyMap<string, HeardVoice>,
): DiscordMessage[] {
  if (heard.size === 0) return [...messages];
  return messages.map((message) => ({
    ...message,
    attachments: message.attachments?.map((attachment) => {
      const voice = heard.get(fileKey(message, attachment));
      return voice ? { ...attachment, heard: voice } : attachment;
    }),
  }));
}

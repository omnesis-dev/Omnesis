// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files shared in a conversation, as the shared reader takes them. A
 * message row names each file and where it is, so a file is read without
 * asking Slack for its day again.
 */

import { resolveEffectiveMimeType } from "@omnesis/core";
import { ChatFileReader } from "@omnesis/source-sdk";
import { isSlackFile } from "./client.js";
import { describeSlackPicture, messageDay, slackLid } from "./normalizer.js";
import { fileIdOf, fileSchema, tsMs } from "./types.js";
import type { ChatDayFiles, ChatFileReaderDeps, HeardVoice } from "@omnesis/source-sdk";
import type { SyncIssue } from "@omnesis/types";
import type { SlackClient } from "./client.js";
import type { Conversation, Identity, Message, SlackFile, SlackUser } from "./types.js";

/** Longest one download may take. */
export const DOWNLOAD_TIMEOUT_MS = 120_000;

/** `count` is absent when Slack refused before saying how many there are. */
export function filesRefused(session: boolean, count?: number): SyncIssue {
  const which = count === undefined ? "the files" : `${count} ${count === 1 ? "file" : "files"}`;
  return {
    code: "slack-files-refused",
    scope: "item",
    kind: "permission",
    count: count ?? 1,
    message: `Slack did not let this sign-in read ${which} shared in conversations.`,
    remediation: {
      summary: "Let Omnesis read shared files",
      steps: session
        ? ["Sign in to this workspace again in Slack or Chrome, then sync."]
        : [
            "Open your app at https://api.slack.com/apps, then OAuth & Permissions.",
            "Add files:read under User Token Scopes and reinstall the app to your workspace.",
            "If Slack shows a new User OAuth Token, sign in to the source again with it.",
          ],
      restartRequired: false,
    },
  };
}

export function slackFileReader(
  session: boolean,
  deps: Omit<ChatFileReaderDeps, "source" | "refused">,
): ChatFileReader {
  return new ChatFileReader({
    ...deps,
    source: session ? "slack-session" : "slack",
    refused: (count) => filesRefused(session, count),
  });
}

/** Names a file among its day's. */
const fileKey = (message: Message, file: SlackFile): string => `${message.ts}#${file.id}`;

/** Whether a row says less of a file than reading it takes. */
const isBare = (file: SlackFile): boolean => file.id === undefined;
export const hasBareFile = (message: Message): boolean => message.files?.some(isBare) ?? false;

/**
 * The files of the messages written on `day`. One kept by another service, or
 * that Slack no longer serves, has no address on Slack's file host.
 */
export function slackDayFiles(
  client: SlackClient,
  conversation: Conversation,
  day: string,
  messages: readonly Message[],
  users: readonly SlackUser[],
  identity: Identity,
): ChatDayFiles {
  const written = messages.filter((message) => messageDay(message.ts) === day);
  const unsaid = new Set(written.filter(hasBareFile).map((message) => message.ts));
  return {
    chatId: conversation.id,
    day,
    knows: (messageId) => !unsaid.has(messageId),
    files: written.flatMap((message) =>
      (message.files ?? []).flatMap((file) => {
        const url = file.url_private;
        if (isBare(file) || !isSlackFile(url)) return [];
        const filename = file.name ?? "file";
        const named = resolveEffectiveMimeType(filename, file.mimetype);
        const clip = file.subtype === "slack_audio";
        const voice = clip || /^audio\//i.test(named);
        // A clip recorded in Slack can be typed by its container.
        const mimeType = clip ? named.replace(/^video\//i, "audio/") || "audio/mp4" : named;
        return [
          {
            key: fileKey(message, file),
            messageId: message.ts,
            lane: voice ? ("voice" as const) : ("file" as const),
            filename,
            mimeType: mimeType || "application/octet-stream",
            size: file.size ?? null,
            sentAt: tsMs(message.ts),
            ...(message.user
              ? {
                  speaker:
                    message.user === identity.user_id
                      ? { isSelf: true }
                      : {
                          identifiers: [
                            {
                              kind: "lid" as const,
                              value: slackLid(identity.team_id, message.user),
                            },
                          ],
                        },
                }
              : {}),
            download: (limits, signal) =>
              client.downloadFile({ url, mimeType: named }, limits, signal),
            describe: () => describeSlackPicture(conversation, message, mimeType, users, identity),
          },
        ];
      }),
    ),
  };
}

/** `messages`, each recording with its words or the reason it has none. */
export function withHeardVoices(
  messages: readonly Message[],
  heard: ReadonlyMap<string, HeardVoice>,
): Message[] {
  if (heard.size === 0) return [...messages];
  return messages.map((message) => {
    if (!message.files) return message;
    const files = message.files.map((file) => {
      const voice = heard.get(fileKey(message, file));
      return voice ? { ...file, heard: voice } : file;
    });
    return { ...message, files };
  });
}

/**
 * `messages` with what Slack knows of each bare file, up to `limit` of them.
 * A file that is gone keeps its name and is bare no longer. `left` says some
 * remain for another call.
 */
export async function completeFiles(
  client: SlackClient,
  messages: readonly Message[],
  limit: number,
  signal: AbortSignal | undefined,
): Promise<{ messages: Message[]; left: boolean }> {
  const out: Message[] = [];
  let asked = 0;
  let left = false;
  for (const message of messages) {
    if (!hasBareFile(message)) {
      out.push(message);
      continue;
    }
    const files: SlackFile[] = [];
    for (const file of message.files ?? []) {
      const id = isBare(file) ? fileIdOf(file) : undefined;
      if (id === undefined) files.push(file);
      else if (asked >= limit) {
        left = true;
        files.push(file);
      } else {
        asked++;
        files.push(fileSchema.parse({ ...file, ...(await client.fileInfo(id, signal)), id }));
      }
    }
    out.push({ ...message, files });
  }
  return { messages: out, left };
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { resolveAttachmentConfig } from "@omnesis/core";
import { config, defineProvider, readConnectionState } from "@omnesis/source-sdk";
import { BeeperClient } from "./client.js";
import { grantState, readGrant, StoredTokens } from "./credentials.js";
import { beeperIcon, networkIcon } from "./icons.js";
import { MediaStore } from "./media-store.js";
import { BeeperMedia } from "./media.js";
import { authenticate, cleanupCredentials, discoverAccounts } from "./provider.js";
import { BeeperSource } from "./source.js";
import { beeperStateSpec, decodeBeeperCursor } from "./state.js";
import { DEFAULT_HISTORY_DAYS, DEFAULT_TUNING } from "./types.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";

export { BeeperClient, DEFAULT_BASE_URL, READ_PATHS } from "./client.js";
export type { BeeperCredential, TokenSource } from "./client.js";
export { BeeperSource } from "./source.js";
export { normalizeChat, networkTag } from "./normalizer.js";
export { accountKey, sourcesFor } from "./provider.js";
export { beeperStateSpec } from "./state.js";
export type { BeeperCursor } from "./state.js";

/** The account context every Beeper source is created with. */
export interface BeeperContext {
  /** The Omnesis account id of this source: one account connected in Beeper. */
  accountId: string;
  configDir?: string;
  client: BeeperClient;
  /** Beeper's own id for that account, as its API takes it. */
  beeperAccount: string;
  /** "LinkedIn via Beeper". */
  label?: string;
  /** The network as Beeper names it, when the sign-in recorded it. */
  network?: string;
  /** Beeper's bridge type for the network, when the sign-in recorded it. */
  bridgeType?: string;
}

const settings = config.object({
  historyDays: config.number({
    change: "resync",
    label: "Initial history in days",
    help: "How far back the first sync reads chats. Leave it at the default to read a year of what Beeper holds; indexed history does not expire.",
    default: DEFAULT_HISTORY_DAYS,
    min: 1,
    max: 3650,
    integer: true,
  }),
});

/**
 * One conversation document per chat per UTC day. A source is one network
 * connected in Beeper; the fields below are the same for every network.
 *
 * Deliberately undeclared: `extra.conversationId` (a copy of `extra.chatId`)
 * and `extra.date` (the document's own day).
 *
 * Unread, pinned, low-priority, snooze, reminder and draft state are a view of
 * the inbox rather than of a conversation's day, and change without the chat's
 * activity moving, so none is emitted or declared.
 */
export const beeperDocumentProfile: DocumentEventProfile = {
  // An attachment is a file's text, or a line describing a picture without any
  // (on which everybody in the chat is `mentioned`), a child of the day it was
  // sent on. The chat fields below describe the conversation.
  documentTypes: ["conversation", "attachment"],
  personRoles: ["participant", "mentioned"],
  // Every document declares one item per message. Beeper states who wrote a
  // message, whether it was edited, which message it answers and whether its
  // sender is a network bot; it does not state mentions.
  items: {
    noun: "message",
    authored: true,
    threaded: true,
    flags: ["fromSelf", "repliesToSelf", "automated", "edited"],
  },
  metadataFields: [
    {
      path: "tags",
      type: "string-array",
      description:
        "The chat network as a lower-case tag (for example linkedin, instagram, whatsapp), followed by the names of the Beeper labels on the chat. Networks depend on what the user connected and labels are created by the user, so the set is open.",
    },
    {
      path: "extra.network",
      type: "string",
      description:
        "The chat network the conversation happened on, as Beeper names it (for example LinkedIn, Instagram, WhatsApp, iMessage). Absent when Beeper does not name it.",
    },
    {
      path: "extra.bridgeType",
      type: "string",
      description:
        "Beeper's key for the bridge that carries the network (for example linkedin, whatsapp, discordgo). Stable where the display name is not.",
    },
    {
      path: "extra.accountId",
      type: "string",
      description:
        "Beeper's id for the connected chat account the conversation belongs to; two accounts on one network differ here. Opaque.",
    },
    {
      path: "extra.labels",
      type: "string-array",
      description: "Names of the Beeper labels on the chat.",
    },
    {
      path: "extra.chatName",
      type: "string",
      identifiesPeople: true,
      description:
        "The group's title for a group chat; otherwise the other person in the chat, by name.",
    },
    {
      path: "extra.participants",
      type: "string-array",
      identifiesPeople: true,
      description: "Display name of every other person in the chat that Beeper named.",
    },
    {
      path: "extra.participantIds",
      type: "string-array",
      identifiesPeople: true,
      description:
        "Beeper user ids of the other people in the chat. Opaque; a connector names one to address that person.",
    },
    {
      path: "extra.messageCount",
      type: "number",
      semantics: "message-count",
      description:
        "Messages in this document: the chat's messages that day, or this part's share of a day long enough to continue in further documents.",
    },
    {
      path: "extra.attachmentCount",
      type: "number",
      description: "Attachments (images, videos, voice notes, files) on this document's messages.",
    },
    {
      path: "extra.isGroup",
      type: "boolean",
      semantics: "group-conversation",
      description: "Whether the chat is a group chat rather than a direct conversation.",
    },
    {
      path: "extra.archived",
      type: "boolean",
      description: "Whether the chat is archived in Beeper.",
    },
    {
      path: "extra.muted",
      type: "boolean",
      description: "Whether the chat's notifications are muted in Beeper.",
    },
    {
      path: "extra.chatId",
      type: "string",
      description:
        "Beeper's id for the chat: the identifier a connector names to open or answer it, shared by every day of the same conversation. Opaque: never shown to a person and never parsed for meaning.",
    },
    {
      path: "extra.direction",
      type: "string",
      description:
        "Whether the account owner wrote anything in this day's conversation (sent) or only others did (received).",
      allowedValues: ["sent", "received"],
    },
    {
      path: "extra.selfMessageCount",
      type: "number",
      description: "How many of the day's messages the owner wrote.",
    },
    {
      path: "extra.lastMessageFromSelf",
      type: "boolean",
      description:
        "Whether the newest message of the day was written by the owner. False means the other side spoke last.",
    },
    {
      path: "extra.lastSelfMessageAt",
      type: "string",
      description:
        "ISO time of the owner's newest message of the day. Absent when they wrote none.",
    },
  ],
};

export default defineProvider<BeeperContext>({
  provider: { id: "beeper", name: "Beeper" },
  authType: "oauth",

  discover(ctx) {
    return Promise.resolve(discoverAccounts(ctx?.configDir));
  },

  authenticate,

  async cleanupCredentials(accountId, ctx) {
    await cleanupCredentials(accountId, ctx?.configDir);
  },

  async createContext({ accountId, host }) {
    const id = String(accountId);
    const configDir = host?.configDir;
    const grant = await readGrant(id, configDir).catch(() => null);
    const client = new BeeperClient(new StoredTokens(id, configDir));
    return {
      accountId: id,
      configDir,
      client,
      beeperAccount: grant?.beeper_account ?? id,
      ...(grant?.label ? { label: grant.label } : {}),
      ...(grant?.network ? { network: grant.network } : {}),
      ...(grant?.bridge_type ? { bridgeType: grant.bridge_type } : {}),
    };
  },

  credentialState(ctx) {
    return readConnectionState(() => grantState(ctx.accountId, ctx.configDir));
  },

  async disposeContext() {},

  sources: [
    {
      id: "beeper",
      name: "Chats via Beeper",
      description:
        "A chat network connected in Beeper (LinkedIn, Instagram, Messenger, WhatsApp and more), read from Beeper Desktop or Beeper Server's local API. Each network is a source of its own; each chat's day is one searchable conversation",
      unitName: "conversations",
      icon: beeperIcon,
      defaultSyncInterval: "15m",
      config: settings,
      multiDevice: { mode: "exclusive" },
      conversational: true,
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      contentRetention: "best-effort",
      documentEventProfile: beeperDocumentProfile,
      contract: {
        apiVersion: 2,
        // Revision 3 transcribes voice notes and writes a document for each file.
        outputRevision: 3,
        state: beeperStateSpec,
        requires: ["state-envelope", "typed-config"],
      },
      // Beeper documents no link that opens one chat, and a document is one day
      // of a chat, so no URL pattern is declared rather than one that resolves
      // links to the wrong document.
      async create(options, ctx) {
        const host = options.host;
        // The host's clock, where it lends one, measures the history window.
        const now = host ? () => host.now().getTime() : Date.now;
        const store = new MediaStore(host);
        const source = new BeeperSource({
          client: ctx.client,
          account: ctx.beeperAccount,
          providerId: options.providerId,
          sourceId: options.sourceId,
          historyDays: Number(options.config?.historyDays ?? DEFAULT_HISTORY_DAYS),
          dataCutoff: options.dataCutoff,
          ...(host?.ingestion?.phoneRegion ? { phoneRegion: host.ingestion.phoneRegion } : {}),
          now,
          media: {
            store,
            reader: new BeeperMedia({
              client: ctx.client,
              store,
              sourceId: options.sourceId,
              attachmentConfig: resolveAttachmentConfig(options.sourceConfig, {
                defaultEnabled: true,
                includeVideoTypes: host?.includeVideoTypes,
              }),
              ...(host?.transcribeAudio ? { transcribeAudio: host.transcribeAudio } : {}),
              ...(host?.extractAttachment ? { extractAttachment: host.extractAttachment } : {}),
              ...(host?.pictures ? { pictures: host.pictures } : {}),
              now,
              downloadTimeoutMs: DEFAULT_TUNING.downloadTimeoutMs,
            }),
          },
        });
        return {
          // The network's own mark. Beeper's account ids start with the bridge
          // type ("instagramgo.1234"), which names the network when the grant
          // carries neither the bridge type nor the network.
          icon: networkIcon(ctx.bridgeType, ctx.network, ctx.beeperAccount.split(".")[0]),
          ...(ctx.label ? { label: ctx.label } : {}),
          sync: (cursor, opts) => source.sync(decodeBeeperCursor(cursor), opts),
        };
      },
    },
  ],
});

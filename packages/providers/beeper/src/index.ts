// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { config, defineProvider, readConnectionState } from "@omnesis/source-sdk";
import { BeeperClient } from "./client.js";
import { grantState, readGrant, StoredTokens } from "./credentials.js";
import { beeperIcon } from "./icons.js";
import { authenticate, cleanupCredentials, discoverAccounts } from "./provider.js";
import { BeeperSource } from "./source.js";
import { beeperStateSpec, decodeBeeperCursor } from "./state.js";
import { DEFAULT_HISTORY_DAYS } from "./types.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";

export { BeeperClient, DEFAULT_BASE_URL, READ_PATHS } from "./client.js";
export type { TokenSource } from "./client.js";
export { BeeperSource } from "./source.js";
export { normalizeChat, networkTag } from "./normalizer.js";
export { identify } from "./provider.js";
export { beeperStateSpec } from "./state.js";
export type { BeeperCursor } from "./state.js";

/** The account context every Beeper source is created with. */
export interface BeeperContext {
  accountId: string;
  configDir?: string;
  client: BeeperClient;
}

const settings = config.object({
  historyDays: config.number({
    label: "Initial history in days",
    help: "How far back the first sync reads chats. Leave it at the default to read a year of what Beeper holds; indexed history does not expire.",
    default: DEFAULT_HISTORY_DAYS,
    min: 1,
    max: 3650,
    integer: true,
  }),
});

/**
 * One conversation document per chat per UTC day, across every network
 * connected in Beeper.
 *
 * Deliberately undeclared: `extra.conversationId` (a copy of `extra.chatId`)
 * and `extra.date` (the document's own day).
 *
 * Unread, pinned, low-priority, snooze, reminder and draft state are a view of
 * the inbox rather than of a conversation's day, and change without the chat's
 * activity moving, so none is emitted or declared.
 */
export const beeperDocumentProfile: DocumentEventProfile = {
  documentTypes: ["conversation"],
  personRoles: ["participant"],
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
      description: "Messages exchanged in the chat that day.",
    },
    {
      path: "extra.attachmentCount",
      type: "number",
      description: "Attachments (images, videos, voice notes, files) on that day's messages.",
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
  experimental: true,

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
    // The address Beeper answered at when the account signed in.
    const grant = await readGrant(id, configDir).catch(() => null);
    const client = new BeeperClient(new StoredTokens(id, configDir), {
      ...(grant?.base_url ? { baseUrl: grant.base_url } : {}),
    });
    return { accountId: id, configDir, client };
  },

  credentialState(ctx) {
    return readConnectionState(() => grantState(ctx.accountId, ctx.configDir));
  },

  async disposeContext() {},

  sources: [
    {
      id: "beeper",
      name: "Beeper (chats)",
      description:
        "Chats from every network connected in Beeper (LinkedIn, Instagram, Messenger, WhatsApp and more), read from the Beeper app's local API: each chat's day as one searchable conversation",
      unitName: "conversations",
      icon: beeperIcon,
      defaultSyncInterval: "15m",
      config: settings,
      multiDevice: { mode: "exclusive" },
      contentRetention: "best-effort",
      documentEventProfile: beeperDocumentProfile,
      contract: {
        apiVersion: 2,
        outputRevision: 1,
        state: beeperStateSpec,
        requires: ["state-envelope", "typed-config"],
      },
      // Beeper documents no link that opens one chat, and a document is one day
      // of a chat, so no URL pattern is declared rather than one that resolves
      // links to the wrong document.
      async create(options, ctx) {
        const host = options.host;
        const source = new BeeperSource({
          client: ctx.client,
          providerId: options.providerId,
          sourceId: options.sourceId,
          historyDays: Number(options.config?.historyDays ?? DEFAULT_HISTORY_DAYS),
          dataCutoff: options.dataCutoff,
          ...(host?.ingestion?.phoneRegion ? { phoneRegion: host.ingestion.phoneRegion } : {}),
          // The host's clock, where it lends one, measures the history window.
          ...(host ? { now: () => host.now().getTime() } : {}),
        });
        const label = await readGrant(ctx.accountId, ctx.configDir)
          .then((grant) => grant?.label)
          .catch(() => undefined);
        return {
          icon: beeperIcon,
          ...(label ? { label } : {}),
          sync: (cursor, opts) => source.sync(decodeBeeperCursor(cursor), opts),
        };
      },
    },
  ],
});

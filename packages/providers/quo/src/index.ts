// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Quo provider: a Quo (formerly OpenPhone) workspace read through Quo's
 * public API with one workspace API key. Two sources share the key:
 * quo-messages, one document per text message with the files sent with it, and
 * quo-calls, one document per call with its summary, transcript and voicemail.
 * Both cover every number and both directions.
 */

import { readProviderAccountCredentials, resolveAttachmentConfig } from "@omnesis/core";
import { ChatFileStore, config, defineProvider, readConnectionState } from "@omnesis/source-sdk";
import { QuoClient } from "./client.js";
import { quoCredentialsSpec } from "./credentials-spec.js";
import { quoCallsDocumentProfile } from "./calls-profile.js";
import { QuoCallsSource } from "./calls-source.js";
import { quoCallsStateSpec } from "./calls-state.js";
import { quoCallsIcon, quoIcon } from "./icons.js";
import { DOWNLOAD_TIMEOUT_MS, quoFileReader } from "./media.js";
import { QUO_MESSAGE_URL_PATTERN } from "./normalizer.js";
import { quoDocumentProfile } from "./profile.js";
import {
  authenticate,
  cleanupCredentials,
  discoverAccounts,
  hasCredentials,
  loadConnection,
  QUO_FILE_KEY,
} from "./provider.js";
import { QuoMessagesSource } from "./source.js";
import { quoMessagesStateSpec } from "./state.js";

export { QuoClient } from "./client.js";
export { quoCredentialsSpec } from "./credentials-spec.js";
export { normalizeMessage, quoLid, quoMessageUrl } from "./normalizer.js";
export { QuoMessagesSource } from "./source.js";
export { QuoCallsSource } from "./calls-source.js";
export { normalizeCall } from "./calls-normalizer.js";
export { quoCallsStateSpec } from "./calls-state.js";
export type { QuoCallsCursor } from "./calls-state.js";
export { quoMessagesStateSpec } from "./state.js";
export type { QuoCursor } from "./state.js";
export type { QuoCall, QuoMessage } from "./schemas.js";

/** The account context every Quo source is created with. */
export interface QuoContext {
  client: QuoClient;
  accountId: string;
  organizationName?: string;
  configDir?: string;
}

const callSettings = config.object({
  historyDays: config.number({
    change: "resync",
    label: "Initial history in days",
    help: "Bounds only the first sync. Indexed calls do not expire.",
    default: 180,
    min: 1,
    max: 3650,
    integer: true,
  }),
  lookbackHours: config.number({
    change: "next-sync",
    label: "Hours to wait for summaries and transcripts",
    help:
      "Quo writes a call's summary and transcript after it ends. A call indexed before they " +
      "exist is read again until they arrive or this many hours have passed. Blank keeps 24.",
    default: 24,
    min: 1,
    max: 168,
    integer: true,
    advanced: true,
  }),
});

const settings = config.object({
  historyDays: config.number({
    change: "resync",
    label: "Initial history in days",
    help: "Bounds only the first sync. Indexed messages do not expire.",
    default: 180,
    min: 1,
    max: 3650,
    integer: true,
  }),
});

export default defineProvider<QuoContext>({
  provider: { id: "quo", name: "Quo" },
  authType: "api-key",
  credentials: quoCredentialsSpec,

  // Offline, from the stored keys: the collector derives its instances from
  // discover() alone. The account is the Quo organization the key reads.
  discover(ctx) {
    return Promise.resolve(discoverAccounts(ctx?.configDir));
  },

  authenticate(session) {
    return authenticate(session);
  },

  async cleanupCredentials(accountId: string, ctx) {
    await cleanupCredentials(accountId, ctx?.configDir);
  },

  async createContext({ accountId, host }) {
    const { apiKey, organizationName } = await loadConnection(String(accountId), host?.configDir);
    return {
      client: new QuoClient(apiKey),
      accountId: String(accountId),
      organizationName,
      configDir: host?.configDir,
    };
  },

  credentialState(ctx) {
    // Offline: Quo keys do not expire, so a stored key means connected. A
    // probe here could only add false negatives — an outage or a rate limit
    // would park the source in needs-auth — and a deleted key surfaces as an
    // `auth` failure on the next sync either way.
    return readConnectionState(async () => {
      if (!hasCredentials(String(ctx.accountId), ctx.configDir)) {
        return { status: "never-connected" };
      }
      const fields = await readProviderAccountCredentials(
        QUO_FILE_KEY,
        String(ctx.accountId),
        ctx.configDir,
      );
      if (!fields?.api_key) throw new Error("Unreadable Quo credential");
      return { status: "connected" };
    });
  },

  async disposeContext() {
    // Stateless HTTP client — nothing to clean up.
  },

  sources: [
    {
      id: "quo-messages",
      name: "Quo",
      description:
        "Text messages from a Quo (formerly OpenPhone) workspace — every number, sent and received, one searchable document per message, with the pictures, files and recordings sent",
      unitName: "texts",
      conversational: true,
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      icon: quoIcon,
      config: settings,
      multiDevice: { mode: "exclusive" },
      defaultSyncInterval: "5m",
      // The account id is the organization; its LID is the self identity
      // outgoing messages carry, so the workspace's side resolves to you.
      selfIdentity: { aliasPrefix: "quo", accountPattern: "^OR[A-Za-z0-9]+$" },
      documentEventProfile: quoDocumentProfile,
      urlPatterns: [{ regex: QUO_MESSAGE_URL_PATTERN, idGroup: 1 }],
      contract: {
        apiVersion: 2,
        // Revision 3 reads the files sent with texts.
        outputRevision: 3,
        state: quoMessagesStateSpec,
        requires: ["state-envelope", "scoped-host", "typed-config"],
      },
      create(options, ctx) {
        const { host } = options;
        if (!host) {
          return Promise.reject(new Error("Quo requires a source-scoped host"));
        }
        const store = new ChatFileStore("quo-messages", host);
        const source = new QuoMessagesSource({
          client: ctx.client,
          providerId: options.providerId,
          sourceId: options.sourceId,
          organizationId: ctx.accountId,
          host,
          historyDays: Number(options.config?.historyDays ?? 180),
          dataCutoff: options.dataCutoff,
          media: {
            store,
            reader: quoFileReader({
              store,
              sourceId: options.sourceId,
              attachmentConfig: resolveAttachmentConfig(options.sourceConfig, {
                defaultEnabled: true,
                includeVideoTypes: host.includeVideoTypes,
              }),
              ...(host.transcribeAudio ? { transcribeAudio: host.transcribeAudio } : {}),
              ...(host.extractAttachment ? { extractAttachment: host.extractAttachment } : {}),
              ...(host.pictures ? { pictures: host.pictures } : {}),
              now: () => host.now().getTime(),
              downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
            }),
          },
        });
        return Promise.resolve({
          icon: quoIcon,
          ...(ctx.organizationName ? { label: ctx.organizationName } : {}),
          sync: (cursor, opts) => source.sync(quoMessagesStateSpec.decode(cursor), opts),
        });
      },
    },
    {
      id: "quo-calls",
      name: "Quo calls",
      description:
        "Calls from a Quo (formerly OpenPhone) workspace — every number, placed and received, one searchable document per call with its summary, transcript and voicemail",
      unitName: "calls",
      icon: quoCallsIcon,
      config: callSettings,
      multiDevice: { mode: "exclusive" },
      defaultSyncInterval: "5m",
      selfIdentity: { aliasPrefix: "quo", accountPattern: "^OR[A-Za-z0-9]+$" },
      documentEventProfile: quoCallsDocumentProfile,
      contract: {
        apiVersion: 2,
        outputRevision: 2,
        state: quoCallsStateSpec,
        requires: ["state-envelope", "scoped-host", "typed-config"],
      },
      create(options, ctx) {
        if (!options.host) {
          return Promise.reject(new Error("Quo requires a source-scoped host"));
        }
        const source = new QuoCallsSource({
          client: ctx.client,
          providerId: options.providerId,
          sourceId: options.sourceId,
          organizationId: ctx.accountId,
          host: options.host,
          historyDays: Number(options.config?.historyDays ?? 180),
          lookbackHours: Number(options.config?.lookbackHours ?? 24),
          dataCutoff: options.dataCutoff,
        });
        return Promise.resolve({
          icon: quoCallsIcon,
          ...(ctx.organizationName ? { label: ctx.organizationName } : {}),
          sync: (cursor, opts) => source.sync(quoCallsStateSpec.decode(cursor), opts),
        });
      },
    },
  ],
});

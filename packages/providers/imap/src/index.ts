// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  DEFAULT_BROKER_PURPOSE,
  hasBrokerBinding,
  readBrokerBinding,
  resolveAttachmentConfig,
} from "@omnesis/core";
import { defineProvider, readConnectionState } from "@omnesis/source-sdk";
import { createImapClient } from "./client.js";
import { imapCredentialsSpec } from "./credentials-spec.js";
import { imapDocumentEventProfile } from "./document-event-profile.js";
import { genericImapIcon, imapIconForHost } from "./icons.js";
import {
  authenticate as imapAuthenticate,
  authFlow,
  cleanupCredentials,
  discoverAccounts,
  FILE_KEY,
  hasCredentials,
  loadBrokeredCredentials,
  loadCredentials,
  resolveBrokeredAccount,
  verifyImapLogin,
} from "./provider.js";
import { ImapEmailSource, validateImapEmailCursor } from "./source.js";
import { imapStateSpec } from "./state.js";
import type { ImapConnectionCredentials, ImapDeferredCredentials } from "./client.js";

interface ImapContext {
  accountId: string;
  /** The stored login, or the server plus a login the broker is asked for per connection. */
  credentials: ImapConnectionCredentials | ImapDeferredCredentials;
  configDir?: string;
}

export { createImapClient, mapImapError } from "./client.js";
export { imapCredentialsSpec } from "./credentials-spec.js";
export { imapDocumentEventProfile } from "./document-event-profile.js";
export { genericImapIcon, imapIconForHost } from "./icons.js";
export {
  authenticate,
  authFlow,
  cleanupCredentials,
  discoverAccounts,
  hasCredentials,
  loadBrokeredCredentials,
  loadCredentials,
  resolveBrokeredAccount,
} from "./provider.js";
export { ImapEmailSource, validateImapEmailCursor } from "./source.js";
export type { ImapConnectionCredentials, ImapDeferredCredentials } from "./client.js";
export type {
  ImapAddress,
  ImapAttachmentPart,
  ImapClient,
  ImapClientFactory,
  ImapEmailCursor,
  ImapEmailSourceOptions,
  ImapEnvelope,
  ImapMailbox,
  ImapMailboxState,
  ImapMessage,
  ImapMessageMetadata,
} from "./source.js";

/** A login shaped like a mailbox address: one `@`, a dotted domain, no spaces. */
const ADDRESS_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default defineProvider<ImapContext>({
  provider: { id: "imap", name: "IMAP" },
  permissionRequirements: [],
  authType: "api-key",
  credentials: imapCredentialsSpec,

  // See `loadBrokeredCredentials` for what the broker connection holds and why
  // the server is a link parameter rather than part of the secret.
  broker: {
    fileKey: FILE_KEY,
    purposes: [
      {
        id: DEFAULT_BROKER_PURPOSE,
        label: "IMAP login (Basic: username = IMAP login, password = IMAP/app password)",
        brokerProviders: ["private-api-basic"],
      },
    ],
    params: [
      { name: "host", label: "IMAP hostname (TLS on port 993)", required: true },
      { name: "email", label: "Email address (defaults to an email-shaped IMAP login)" },
    ],
    resolveAccount: resolveBrokeredAccount,
    verify: (accountId, binding) => verifyImapLogin(accountId, binding.params?.username),
  },

  // Accounts are named by their mailbox address. Historical bare-login
  // account keys remain handles rather than being presented as mail addresses.
  discover(ctx) {
    return Promise.resolve(
      discoverAccounts(ctx?.configDir).map((id) => ({
        id: String(id),
        subject: {
          kind: ADDRESS_SHAPE.test(String(id)) ? ("email" as const) : ("handle" as const),
          value: String(id),
        },
      })),
    );
  },

  authenticate(session) {
    return imapAuthenticate(session);
  },

  async authFlow(params, callbacks, ctx) {
    return String(await authFlow(params, callbacks, ctx));
  },

  async cleanupCredentials(accountId, ctx) {
    await cleanupCredentials(accountId, ctx?.configDir);
  },

  async createContext({ accountId, host }) {
    return {
      accountId,
      credentials: hasBrokerBinding(FILE_KEY, accountId, host?.configDir)
        ? await loadBrokeredCredentials(accountId, host?.configDir)
        : await loadCredentials(accountId, host?.configDir),
      configDir: host?.configDir,
    };
  },

  // A stored credential is the whole answer, and its absence means this
  // account was never connected rather than that something withdrew it — a
  // distinction the remedy depends on: one asks the operator to connect, the
  // other to authenticate again.
  credentialState(ctx) {
    return readConnectionState(async () => {
      if (hasBrokerBinding(FILE_KEY, ctx.accountId, ctx.configDir)) {
        // The broker holds the password; a binding that reads is the stored
        // answer. A login the broker has lost, or the server now refuses,
        // surfaces on the next sync as an `auth` failure.
        await readBrokerBinding(FILE_KEY, ctx.accountId, ctx.configDir);
        return { status: "connected" };
      }
      if (!hasCredentials(ctx.accountId, ctx.configDir)) return { status: "never-connected" };
      await loadCredentials(ctx.accountId, ctx.configDir);
      return { status: "connected" };
    });
  },

  async disposeContext() {},

  sources: [
    {
      id: "imap",
      name: "IMAP Email",
      description: "Email from any account that offers IMAP over TLS on port 993",
      unitName: "emails",
      frontier: { vouches: true },
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      contentPasses: [{ content: "pictures" }, { content: "pdfs" }],
      icon: genericImapIcon,
      contract: {
        outputRevision: 3,
        // The host resolves the stored cursor against this before `sync`
        // runs, so a value from a build that could not read it never
        // reaches `sync`.
        state: imapStateSpec,
        apiVersion: 2,
        requires: ["snapshot-sessions"],
      },
      documentEventProfile: imapDocumentEventProfile,
      documentTemporalProjections: [
        {
          slot: "scheduled",
          start: "scheduledAt",
          kind: "event",
          modality: "asserted",
          status: "active",
        },
        {
          slot: "due",
          start: "dueAt",
          kind: "deadline",
          modality: "asserted",
          status: "active",
        },
      ],
      create({ sourceId, providerId, dataCutoff, sourceConfig, host }, ctx) {
        // `sourceConfig` is the collector's per-field merge of sources.default
        // and this source's own key — never re-derive it from the raw config.
        const attachmentConfig = resolveAttachmentConfig(sourceConfig, {
          defaultEnabled: true,
          includeAudioTypes: host?.includeAudioTypes,
          includeVideoTypes: host?.includeVideoTypes,
        });
        const source = new ImapEmailSource(
          sourceId,
          providerId,
          () => createImapClient(ctx.credentials),
          dataCutoff,
          {
            attachmentConfig,
            extractAttachment: host?.extractAttachment,
            pictures: host?.pictures,
          },
        );
        return Promise.resolve({
          icon: imapIconForHost(ctx.credentials.host),
          sync: (cursor, opts) => source.sync(validateImapEmailCursor(cursor), opts),
          syncContent: (cursor, options) => source.syncContent(cursor, options),
          suspend: () => source.suspend(),
          resume: () => source.resume(),
          dispose: () => source.dispose(),
        });
      },
    },
  ],
});

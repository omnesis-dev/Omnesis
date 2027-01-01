// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { resolveAttachmentConfig } from "@omnesis/core";
import { ChatFileStore, config, defineProvider, withFilterLists } from "@omnesis/source-sdk";
import { slackCredentialsSpec } from "./credentials-spec.js";
import { slackIcon } from "./icons.js";
import { DOWNLOAD_TIMEOUT_MS, slackFileReader } from "./media.js";
import { SLACK_OUTPUT_REVISION, SLACK_SESSION_OUTPUT_REVISION, profileFor } from "./profile.js";
import { SLACK_CONVERSATION_FIELD } from "./conversation-list.js";
import {
  authenticateOfficial,
  authenticateSession,
  cleanupOfficial,
  cleanupSession,
  discoverOfficial,
  discoverSession,
  loadOfficial,
  loadSession,
  loadSessionManifest,
  authFailure,
  officialCredentialState,
} from "./provider.js";
import { SlackSource } from "./source.js";
import { slackStateSpec } from "./state.js";
import { schemasFor } from "./schemas.js";
import { accountKey } from "./types.js";
import type { ProviderSourceEntry, SourceInstance } from "@omnesis/source-sdk";

interface Context {
  accountId: string;
  configDir: string;
}
const settings = config.object({
  historyDays: config.number({
    change: "resync",
    label: "Initial history in days",
    help: "Bounds only the first sync. Indexed history does not expire.",
    default: 180,
    min: 1,
    max: 3650,
    integer: true,
  }),
});
function entry(
  session: boolean,
): ProviderSourceEntry<Context> & { create: NonNullable<ProviderSourceEntry<Context>["create"]> } {
  return {
    id: session ? "slack-session" : "slack",
    name: session ? "Slack session (experimental)" : "Slack",
    description: session
      ? "Read signed-in Slack workspaces locally on a Mac through the reviewed helper"
      : "Slack channels, private channels, DMs and threads using an official user token",
    experimental: session,
    authType: session ? "local" : "api-key",
    credentials: session ? undefined : slackCredentialsSpec,
    authenticate: async (flow) => {
      try {
        return await (session ? authenticateSession : authenticateOfficial)(flow);
      } catch (err) {
        throw authFailure(err);
      }
    },
    cleanupCredentials: session ? cleanupSession : cleanupOfficial,
    discover: session ? discoverSession : discoverOfficial,
    supportedPlatforms: session ? ["darwin"] : undefined,
    selfIdentity: { aliasPrefix: "slack", accountPattern: "^T[A-Z0-9]{2,40}-[UW][A-Z0-9]{2,40}$" },
    unitName: "conversations",
    conversational: true,
    readsAttachments: true,
    attachmentPreviews: true,
    pictureCopies: true,
    catalogRank: 110,
    primaryCount: "documents",
    icon: slackIcon,
    defaultSyncInterval: "15m",
    config: settings,
    multiDevice: { mode: "exclusive" },
    contentRetention: "best-effort",
    contract: {
      apiVersion: 2,
      outputRevision: session ? SLACK_SESSION_OUTPUT_REVISION : SLACK_OUTPUT_REVISION,
      state: slackStateSpec,
      requires: [
        "state-envelope",
        "scoped-host",
        "multi-table-batch",
        "tuple-deletes",
        "typed-config",
      ],
    },
    documentEventProfile: profileFor(session),
    analyticsSchemas: schemasFor(session),
    // A daily document is addressed by its first message, but an inbound message URL
    // names any message, and no regex can infer its UTC day from Slack's decimal epoch
    // or which of a long day's documents holds it.
    // Deliberately no misleading urlPattern that resolves to a different externalId.
    async create(options, ctx) {
      if (!options.host) throw new Error("Slack requires a source-scoped host");
      const days = Number(options.config?.historyDays ?? 180);
      const { host } = options;
      const now = () => host.now().getTime();
      const store = new ChatFileStore(session ? "slack-session" : "slack", host);
      const source = new SlackSource({
        accountId: ctx.accountId,
        sourceId: options.sourceId,
        providerId: options.providerId,
        session,
        historyDays: days,
        dataCutoff: options.dataCutoff,
        host,
        media: {
          store,
          reader: slackFileReader(session, {
            store,
            sourceId: options.sourceId,
            attachmentConfig: resolveAttachmentConfig(options.sourceConfig, {
              defaultEnabled: true,
              includeVideoTypes: host.includeVideoTypes,
            }),
            ...(host.transcribeAudio ? { transcribeAudio: host.transcribeAudio } : {}),
            ...(host.extractAttachment ? { extractAttachment: host.extractAttachment } : {}),
            ...(host.pictures ? { pictures: host.pictures } : {}),
            now,
            downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
          }),
        },
        acquire: (signal) =>
          session
            ? loadSession(ctx.accountId, ctx.configDir, signal)
            : loadOfficial(ctx.accountId, ctx.configDir),
      });
      const stored = await storedWorkspaceName(session, ctx.accountId, ctx.configDir);
      const instance: SourceInstance = {
        icon: slackIcon,
        get label() {
          return source.workspaceName ?? stored;
        },
        analyticsSchemas: schemasFor(session),
        sync: (cursor, opts) => source.sync(slackStateSpec.decode(cursor), opts),
        syncStructured: (cursor, opts) =>
          source.syncStructured(slackStateSpec.decode(cursor), opts),
        dispose: () => Promise.resolve(source.dispose()),
        // Session mode borrows a signed-in app's session, which only a sync can check.
        credentialState: () =>
          session
            ? Promise.resolve({
                status: "unknown" as const,
                because: "Session sign-in is checked at sync, not with a network admission probe",
              })
            : officialCredentialState(ctx.accountId, ctx.configDir),
      };
      return session
        ? instance
        : withFilterLists(instance, {
            [SLACK_CONVERSATION_FIELD]: () => source.listConversations(),
          });
    },
  };
}
async function storedWorkspaceName(
  session: boolean,
  accountId: string,
  configDir: string,
): Promise<string | undefined> {
  try {
    const identity = session
      ? (await loadSessionManifest(configDir, accountId)).accounts.find(
          (a) => accountKey(a) === accountId,
        )
      : (await loadOfficial(accountId, configDir)).identity;
    return identity?.team.trim() || undefined;
  } catch {
    return undefined;
  }
}
export default defineProvider<Context>({
  provider: { id: "slack", name: "Slack" },
  authType: "api-key",
  async discover(ctx) {
    return [...new Set([...(await discoverOfficial(ctx)), ...(await discoverSession(ctx))])];
  },
  createContext({ accountId, host }) {
    if (!host) return Promise.reject(new Error("Slack requires an account-scoped host"));
    return Promise.resolve({ accountId: String(accountId), configDir: host.configDir });
  },
  sources: [entry(false), entry(true)],
});

export { messageDay, normalizeDay } from "./normalizer.js";
export { SLACK_CONVERSATION_FIELD, slackConversationItems } from "./conversation-list.js";
export { conversationSchema, messageSchema, userSchema } from "./types.js";

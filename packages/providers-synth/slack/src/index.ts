// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { z } from "zod";
import realSlack, {
  SLACK_CONVERSATION_FIELD,
  slackConversationItems,
  normalizeDay,
  conversationSchema,
  messageSchema,
  userSchema,
} from "@omnesis/provider-slack";
import { defineProvider, syncPage, withFilterLists } from "@omnesis/source-sdk";
import {
  loadActiveUniverse,
  loadSourceFixtureJson,
  preDiscoveredAccounts,
  universeAccounts,
  fakeLocalFlow,
} from "@omnesis/providers-synth-common";

const fixtureSchema = z.object({
  identity: z.object({
    team_id: z.string(),
    user_id: z.string(),
    team: z.string(),
    url: z.string(),
  }),
  conversations: z.array(conversationSchema),
  users: z.array(userSchema),
  messages: z.array(messageSchema.extend({ conversation: z.string(), day: z.string() })),
});
const { type: _type, ...rest } = realSlack;
const loadFixture = () =>
  fixtureSchema.parse(loadSourceFixtureJson(loadActiveUniverse(), "slack", "messages.json"));
export default defineProvider<Record<string, never>>({
  ...rest,
  authType: "local",
  credentials: undefined,
  authenticate: undefined,
  cleanupCredentials: undefined,
  discover: () => Promise.resolve(preDiscoveredAccounts("slack", universeAccounts("slack"))),
  authFlow: async () => fakeLocalFlow("slack", universeAccounts("slack")[0] ?? "synthetic"),
  createContext: () => Promise.resolve({}),
  disposeContext: undefined,
  credentialState: () => Promise.resolve({ status: "connected" as const }),
  sources: rest.sources.map((entry) => ({
    ...entry,
    // The double drives its own cursor; only the real source's output
    // revision is inherited, so its documents carry the real build's version.
    contract: { outputRevision: entry.contract?.outputRevision },
    config: undefined,
    params: undefined,
    supportedPlatforms: undefined,
    analyticsSchemas: undefined,
    authType: "local",
    credentials: undefined,
    authenticate: undefined,
    cleanupCredentials: undefined,
    discover: () => Promise.resolve(preDiscoveredAccounts("slack", universeAccounts(entry.id))),
    create({ sourceId, providerId }) {
      const instance = {
        sync: () =>
          Promise.resolve().then(() => {
            const data = loadFixture();
            const groups = new Map<string, typeof data.messages>();
            for (const m of data.messages) {
              const key = m.conversation + ":" + m.day;
              const group = groups.get(key) ?? [];
              group.push(m);
              groups.set(key, group);
            }
            const documents = [...groups.values()].flatMap((messages) => {
              const first = messages[0];
              const conversation = data.conversations.find((c) => c.id === first.conversation)!;
              const doc = normalizeDay(
                conversation,
                first.day,
                messages,
                data.users,
                data.identity,
                {
                  sourceId,
                  providerId,
                  session: entry.id === "slack-session",
                },
              );
              return doc ? [doc] : [];
            });
            return syncPage(documents, { offset: documents.length });
          }),
      };
      // The official source lists its conversations; the experimental session one does not.
      return Promise.resolve(
        entry.id === "slack"
          ? withFilterLists(instance, {
              [SLACK_CONVERSATION_FIELD]: () => {
                const data = loadFixture();
                return slackConversationItems(data.conversations, data.users);
              },
            })
          : instance,
      );
    },
  })),
});

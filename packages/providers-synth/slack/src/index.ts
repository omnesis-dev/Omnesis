// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { z } from "zod";
import realSlack, {
  SLACK_CONVERSATION_FIELD,
  slackConversationItems,
  messageDay,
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
  messages: z.array(messageSchema.extend({ conversation: z.string() })),
  /** Days too long to spell out: each is expanded into `count` messages of about `chars` characters. */
  generated: z
    .array(
      z.object({
        conversation: z.string(),
        day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        count: z.number().int().min(1).max(5000),
        chars: z.number().int().min(1).max(4000),
        users: z.array(z.string()).min(1),
        /** Every this-many-th message answers the day's first one. */
        replyEvery: z.number().int().min(2).optional(),
      }),
    )
    .default([]),
});
type Fixture = z.infer<typeof fixtureSchema>;
type FixtureMessage = Fixture["messages"][number];

/** Invented studio-log sentences a generated day cycles through. */
const SENTENCES = [
  "Kiln two held at temperature for the full soak.",
  "Shelf three was rotated a quarter turn before loading.",
  "The celadon test tiles came out a shade greener than the last batch.",
  "Damper half open, pilot steady, nothing unusual on the gauge.",
  "Wedged four kilograms of stoneware for the afternoon class.",
  "Cone six bent cleanly on the lower shelf and slightly late on the upper one.",
  "Swept the glaze room and relabelled the buckets on the left wall.",
  "Wheel five has a faint wobble that needs a look before the weekend.",
];

/** The messages of a generated day: the same input always expands to the same messages. */
function expand(spec: Fixture["generated"][number]): FixtureMessage[] {
  const start = Date.parse(`${spec.day}T00:00:00Z`) / 1000;
  const step = Math.max(1, Math.min(60, Math.floor(86_400 / spec.count)));
  const ts = (n: number): string => `${start + n * step}.000000`;
  return Array.from({ length: spec.count }, (_, n) => {
    let text = `Log entry ${n + 1}.`;
    for (let k = 0; text.length < spec.chars; k++) {
      text += ` ${SENTENCES[(n + k) % SENTENCES.length]}`;
    }
    return {
      conversation: spec.conversation,
      ts: ts(n),
      user: spec.users[n % spec.users.length],
      text,
      ...(spec.replyEvery && n > 0 && n % spec.replyEvery === 0 ? { thread_ts: ts(0) } : {}),
    };
  });
}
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
            const byConversation = new Map<string, FixtureMessage[]>();
            for (const m of [...data.messages, ...data.generated.flatMap(expand)]) {
              const group = byConversation.get(m.conversation);
              if (group) group.push(m);
              else byConversation.set(m.conversation, [m]);
            }
            // Every day is rendered with the conversation's whole history in
            // hand, so a reply lands on the day it was written and still
            // knows its thread.
            const documents = [...byConversation].flatMap(([id, messages]) => {
              const conversation = data.conversations.find((c) => c.id === id)!;
              const days = [...new Set(messages.map((m) => messageDay(m.ts)))].sort();
              return days.flatMap((day) =>
                normalizeDay(conversation, day, messages, data.users, data.identity, {
                  sourceId,
                  providerId,
                  session: entry.id === "slack-session",
                }),
              );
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

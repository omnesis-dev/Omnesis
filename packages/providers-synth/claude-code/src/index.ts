// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import realSource from "@omnesis/provider-claude-code";
import { defineSource } from "@omnesis/source-sdk";
import {
  fakeLocalFlow,
  loadActiveUniverse,
  loadSourceFixtureJson,
  materializeSyntheticFiles,
  preDiscoveredAccounts,
  universeAccounts,
} from "@omnesis/providers-synth-common";

const sessionSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    createdAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
    prompt: z.string().min(1),
    answer: z.string().min(1),
    project: z.string().optional(),
    /** A directory the session had moved to by the time it answered. */
    movedTo: z.string().optional(),
    /** Later exchanges of the same session, in the order they were written. */
    followUps: z
      .array(
        z
          .object({
            at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
            prompt: z.string().min(1),
            answer: z.string().min(1),
            /**
             * The exchange before this one was rewound. Its records stay in the file as an
             * abandoned branch, and this prompt continues from where that exchange began.
             */
            rewindsPrevious: z.boolean().optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
export type SessionFixture = z.infer<typeof sessionSchema>;
export function loadSessions(): SessionFixture[] {
  return z
    .array(sessionSchema)
    .parse(loadSourceFixtureJson<unknown>(loadActiveUniverse(), "claude-code", "sessions.json"));
}
export function sessionRecords(session: SessionFixture): Record<string, unknown>[] {
  const exchanges = [
    { at: session.createdAt, prompt: session.prompt, answer: session.answer },
    ...(session.followUps ?? []),
  ];
  const records: Record<string, unknown>[] = [];
  // The first exchange keeps the unnumbered ids a single-exchange session has.
  const suffix = (index: number): string => (index === 0 ? "" : `-${index}`);
  // What each exchange's prompt continues from; a rewinding prompt reuses the
  // one of the exchange it replaces.
  const promptParents: Array<string | null> = [];
  exchanges.forEach((exchange, index) => {
    const userId = `${session.id}-user${suffix(index)}`;
    const answerId = `${session.id}-answer${suffix(index)}`;
    const rewinds = "rewindsPrevious" in exchange && exchange.rewindsPrevious === true;
    const parent =
      index === 0
        ? null
        : rewinds
          ? (promptParents[index - 1] ?? null)
          : `${session.id}-answer${suffix(index - 1)}`;
    promptParents.push(parent);
    records.push(
      {
        type: "user",
        uuid: userId,
        parentUuid: parent,
        sessionId: session.id,
        timestamp: exchange.at,
        cwd:
          index === 0
            ? (session.project ?? "/fictional-project")
            : (session.movedTo ?? session.project ?? "/fictional-project"),
        isSidechain: false,
        userType: "external",
        message: { role: "user", content: exchange.prompt },
      },
      {
        type: "assistant",
        uuid: answerId,
        parentUuid: userId,
        sessionId: session.id,
        timestamp: exchange.at,
        cwd: session.movedTo ?? session.project ?? "/fictional-project",
        isSidechain: false,
        message: {
          role: "assistant",
          stop_reason: "end_turn",
          content: [{ type: "text", text: exchange.answer }],
        },
      },
    );
  });
  return records;
}

const { type: _type, ...rest } = realSource;
/** Real parsing/normalization over invented, isolated input files; no default host roots. */
export default defineSource({
  ...rest,
  // The native reader writes the same cursor shape. Declare an independent
  // synthetic boundary while retaining its validator and envelope generation.
  contract: {
    ...realSource.contract,
    state: {
      version: 1,
      decode: realSource.contract!.state!.decode,
      maxBytes: 20 * 1024 * 1024,
      onUnreadable: "rebootstrap",
    },
  },
  config: undefined,
  params: undefined,
  resolveAccountId: undefined,
  supportedPlatforms: undefined,
  credentials: undefined,
  authenticate: undefined,
  cleanupCredentials: undefined,
  discover: async () => preDiscoveredAccounts("claude-code", universeAccounts("claude-code")),
  authFlow: async () =>
    fakeLocalFlow("claude-code", universeAccounts("claude-code")[0] ?? "synthetic"),
  async create(options) {
    const root = materializeSyntheticFiles(
      options.host,
      "claude-code",
      loadSessions().map((session) => ({
        path: `${session.id}.jsonl`,
        content:
          sessionRecords(session)
            .map((record) => JSON.stringify(record))
            .join("\n") + "\n",
      })),
    );
    return realSource.create!({ ...options, config: { sessionsPath: root } });
  },
});

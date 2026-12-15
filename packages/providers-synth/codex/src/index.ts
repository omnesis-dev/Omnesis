// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import realSource from "@omnesis/provider-codex";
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
             * The exchange before this one was rolled back before this prompt was sent.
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
    .parse(loadSourceFixtureJson<unknown>(loadActiveUniverse(), "codex", "sessions.json"));
}
export function sessionRecords(session: SessionFixture): Record<string, unknown>[] {
  return [
    {
      type: "session_meta",
      timestamp: session.createdAt,
      payload: { id: session.id, source: "cli", cwd: session.project ?? "/fictional-project" },
    },
    {
      type: "event_msg",
      timestamp: session.createdAt,
      payload: { type: "user_message", message: session.prompt },
    },
    ...(session.movedTo
      ? [{ type: "turn_context", timestamp: session.createdAt, payload: { cwd: session.movedTo } }]
      : []),
    {
      type: "response_item",
      timestamp: session.createdAt,
      payload: {
        type: "message",
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", text: session.answer }],
      },
    },
    ...(session.followUps ?? []).flatMap((exchange) => [
      ...(exchange.rewindsPrevious
        ? [
            {
              type: "event_msg",
              timestamp: exchange.at,
              payload: { type: "thread_rolled_back", num_turns: 1 },
            },
          ]
        : []),
      {
        type: "event_msg",
        timestamp: exchange.at,
        payload: { type: "user_message", message: exchange.prompt },
      },
      {
        type: "response_item",
        timestamp: exchange.at,
        payload: {
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: exchange.answer }],
        },
      },
    ]),
  ];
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
  discover: async () => preDiscoveredAccounts("codex", universeAccounts("codex")),
  authFlow: async () => fakeLocalFlow("codex", universeAccounts("codex")[0] ?? "synthetic"),
  async create(options) {
    const root = materializeSyntheticFiles(
      options.host,
      "codex",
      loadSessions().map((session) => ({
        path: `sessions/${session.id}.jsonl`,
        content:
          sessionRecords(session)
            .map((record) => JSON.stringify(record))
            .join("\n") + "\n",
      })),
    );
    return realSource.create!({ ...options, config: { codexHome: root } });
  },
});

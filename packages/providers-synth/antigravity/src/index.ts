// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import realSource from "@omnesis/provider-antigravity";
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
    model: z.string().optional(),
    project: z.string().startsWith("/").optional(),
    /** Later exchanges of the same session, in the order they were written. */
    followUps: z
      .array(
        z
          .object({
            at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
            prompt: z.string().min(1),
            answer: z.string().min(1),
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
    .parse(loadSourceFixtureJson<unknown>(loadActiveUniverse(), "antigravity", "sessions.json"));
}

export function sessionRecords(session: SessionFixture): Record<string, unknown>[] {
  return [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: session.createdAt,
      content: `<USER_REQUEST>\n${session.prompt}\n</USER_REQUEST>`,
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: session.createdAt,
      model: session.model ?? "gemini-4-neon-high",
      content: session.answer,
    },
    ...(session.followUps ?? []).flatMap((exchange, index) => [
      {
        step_index: 2 * index + 2,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: exchange.at,
        content: `<USER_REQUEST>\n${exchange.prompt}\n</USER_REQUEST>`,
      },
      {
        step_index: 2 * index + 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: exchange.at,
        model: session.model ?? "gemini-4-neon-high",
        content: exchange.answer,
      },
    ]),
  ];
}

const { type: _type, ...rest } = realSource;

/** Real parsing/normalization over invented, isolated input files; no default host roots. */
export default defineSource({
  ...rest,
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
  discover: async () => preDiscoveredAccounts("antigravity", universeAccounts("antigravity")),
  authFlow: async () =>
    fakeLocalFlow("antigravity", universeAccounts("antigravity")[0] ?? "synthetic"),
  async create(options) {
    const sessions = loadSessions();
    const root = materializeSyntheticFiles(options.host, "antigravity", [
      { path: "conversation_summaries.db", content: "" },
      ...sessions.map((session) => ({
        path: `brain/${session.id}/.system_generated/logs/transcript_full.jsonl`,
        content:
          sessionRecords(session)
            .map((record) => JSON.stringify(record))
            .join("\n") + "\n",
      })),
    ]);
    // The file materializer owns and guards this path before SQLite opens it.
    const summaries = new DatabaseSync(join(root, "conversation_summaries.db"));
    try {
      summaries.exec(
        "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, parent_conversation_id TEXT, nesting_depth INTEGER)",
      );
      const insert = summaries.prepare(
        "INSERT INTO conversation_summaries VALUES (?, ?, ?, NULL, 0)",
      );
      for (const session of sessions)
        insert.run(session.id, null, JSON.stringify(session.project ? [session.project] : []));
    } finally {
      summaries.close();
    }
    return realSource.create!({ ...options, config: { antigravityHome: root } });
  },
});

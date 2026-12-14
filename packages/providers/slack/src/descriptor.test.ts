// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { describe, it, expect } from "vitest";
import { SourceId, ProviderId } from "@omnesis/types";
import { resolveSourceState, validateAnalyticsSchemaColumnTypes } from "@omnesis/source-sdk";
import { CHANNEL, IDENTITY } from "./fake-slack.js";
import { normalizeDay } from "./normalizer.js";
import { slackStateSpec } from "./state.js";
import { conversationKind } from "./types.js";
import provider from "./index.js";
describe("Slack descriptor contract", () => {
  it("loads two isolated connection modes with only session mode experimental", () => {
    expect(provider.sources.map((s) => [s.id, s.authType, s.experimental])).toEqual([
      ["slack", "api-key", false],
      ["slack-session", "local", true],
    ]);
    expect(provider.sources.map((s) => s.contract?.outputRevision)).toEqual([3, 2]);
    for (const source of provider.sources) {
      expect(source.contract).toMatchObject({ apiVersion: 2 });
      expect(source.defaultSyncInterval).toBe("15m");
      expect(source.icon).toMatchObject({
        sfSymbol: expect.any(String),
        color: expect.any(String),
        bgColor: expect.any(String),
        imageDataUri: expect.stringContaining("data:image/svg+xml;base64,"),
      });
    }
    expect(provider.sources[0].analyticsSchemas?.map((s) => s.tableName)).not.toEqual(
      provider.sources[1].analyticsSchemas?.map((s) => s.tableName),
    );
  });
  it("marks bookkeeping columns volatile and closes the conversation-kind vocabulary", () => {
    for (const source of provider.sources) {
      const schemas = source.analyticsSchemas!;
      expect(() => validateAnalyticsSchemaColumnTypes(schemas, source.id)).not.toThrow();
      const column = (table: string, name: string) =>
        schemas.find((s) => s.tableName.endsWith(table))!.columns.find((c) => c.name === name)!;
      expect(column("_days", "hash").volatile).toBe(true);
      expect(column("_days", "parts")).toMatchObject({ volatile: true, nullable: true });
      expect(column("_read_positions", "observed_at").volatile).toBe(true);
      const kinds = column("_read_positions", "kind").allowedValues;
      for (const conversation of [
        { id: "DEXAMPLE", is_im: true },
        { id: "GEXAMPLE", is_mpim: true },
        { id: "CEXAMPLE" },
        { id: "CPRIVATE", is_private: true },
      ])
        expect(kinds).toContain(conversationKind(conversation));
      expect(kinds).toHaveLength(4);
    }
  });
  it("declares the exact metadata fields, count semantics and people roles emitted", () => {
    const [doc] = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [{ ts: "1779184800.000000", user: "USELF00", text: "Hi <@UOTHER0>" }],
      [
        { id: "USELF00", name: "alex" },
        { id: "UOTHER0", name: "river" },
      ],
      IDENTITY,
      {
        sourceId: SourceId("slack:TEXAMPLE-USELF00"),
        providerId: ProviderId("slack:TEXAMPLE-USELF00"),
      },
    );
    const profile = provider.sources[0].documentEventProfile!;
    expect(profile.documentTypes).toContain(doc.metadata.documentType);
    for (const field of profile.metadataFields ?? [])
      expect(doc.metadata.extra).toHaveProperty(field.path.replace("extra.", ""));
    expect(profile.personRoles?.sort()).toEqual(
      [...new Set(doc.metadata.people!.map((p) => p.role))].sort(),
    );
  });
  it("declares items with exactly the flags a message can carry, in both modes", () => {
    const root = "1779184800.000000";
    const [doc] = normalizeDay(
      CHANNEL,
      "2026-05-19",
      [
        { ts: root, user: "USELF00", text: "Who can review?" },
        {
          ts: "1779184860.000000",
          thread_ts: root,
          user: "UBOT000",
          text: "<@USELF00> queued",
          edited: { ts: "1779184870.000000" },
        },
        {
          ts: "1779184920.000000",
          user: "USELF00",
          subtype: "channel_topic",
          text: "<@USELF00> set the channel topic: Reviews",
        },
      ],
      [
        { id: "USELF00", name: "alex" },
        { id: "UBOT000", name: "queue", is_bot: true },
      ],
      IDENTITY,
      {
        sourceId: SourceId("slack:TEXAMPLE-USELF00"),
        providerId: ProviderId("slack:TEXAMPLE-USELF00"),
      },
    );
    const emitted = new Set(doc.items!.items.flatMap((item) => item.flags ?? []));
    for (const source of provider.sources) {
      const declared = source.documentEventProfile!.items!;
      expect(declared).toMatchObject({ noun: "message", authored: true, threaded: true });
      expect(new Set(declared.flags)).toEqual(emitted);
    }
    expect(doc.items!.items.every((item) => item.author)).toBe(true);
    expect(doc.items!.items.some((item) => item.parent)).toBe(true);
    const count = provider.sources[0].documentEventProfile!.metadataFields!.find(
      (f) => f.path === "extra.messageCount",
    )!;
    expect(count.semantics).toBe("message-count");
    expect(doc.metadata.extra?.messageCount).toBe(doc.items!.items.length);
  });
  it("decodes pending and settled state without silently restarting unreadable or newer state", () => {
    const cursor = { v: 1, startedAt: 1000, channels: {} };
    expect(slackStateSpec.decode(cursor)).toEqual(cursor);
    expect(resolveSourceState(slackStateSpec, { e: 1, v: 2, state: cursor })).toMatchObject({
      kind: "refused",
    });
    expect(resolveSourceState(slackStateSpec, { e: 1, v: 1, state: cursor })).toMatchObject({
      kind: "resume",
      state: cursor,
    });
    expect(
      slackStateSpec.decode({ ...cursor, pending: { cut: 1000, deep: true, queue: [] } }),
    ).not.toBeNull();
    expect(slackStateSpec.decode({})).toBeNull();
    expect(slackStateSpec.onUnreadable).toBe("stop");
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { resolveSourceState } from "@omnesis/source-sdk";
import { fakeProviderHost, fakeSourceHost } from "@omnesis/source-sdk/testing";
import { documentItemsProblem, ProviderId, SourceId } from "@omnesis/types";
import { KondoClient } from "./client.js";
import { MemoryTokens } from "./credentials.js";
import { FakeKondo, ISSUER, JAMIE, MAYA, OWNER, OWNER_URN, msg } from "./testing/fake-kondo.js";
import { KondoSource } from "./source.js";
import { kondoStateSpec } from "./state.js";
import provider, { kondoDocumentProfile } from "./index.js";
import type { DocumentInput } from "@omnesis/types";

function get(doc: DocumentInput, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
  }, doc.metadata);
}

describe("Kondo descriptor contract", () => {
  const entry = provider.sources[0];

  test("one experimental OAuth source with a complete icon and no URL pattern", () => {
    expect(provider.provider).toEqual({ id: "kondo", name: "Kondo" });
    expect(provider.authType).toBe("oauth");
    expect(provider.experimental).toBe(true);
    expect(provider.sources.map((s) => s.id)).toEqual(["kondo"]);
    expect(entry.unitName).toBe("conversations");
    expect(entry.defaultSyncInterval).toBe("15m");
    expect(entry.icon).toMatchObject({
      sfSymbol: expect.any(String),
      color: expect.stringMatching(/^#/),
      bgColor: expect.stringMatching(/^#/),
      imageDataUri: expect.stringContaining("data:image/svg+xml;base64,"),
    });
    expect(Buffer.from(entry.icon!.imageDataUri!.split(",")[1], "base64").toString()).toContain(
      "<svg",
    );
    expect(entry.urlPatterns).toBeUndefined();
    expect(entry.selfIdentity).toEqual({ aliasPrefix: "linkedin", accountPattern: "^[0-9]+$" });
    expect(entry.contract).toMatchObject({ apiVersion: 2, outputRevision: 2 });
  });

  test("declares exactly the types, roles and fields the real sync path emits", async () => {
    const fake = new FakeKondo();
    fake.addChat({
      threadKey: "t-group",
      participants: [OWNER, MAYA, JAMIE],
      labelKeys: ["lbl-hiring"],
      messages: [
        msg(MAYA, "2026-03-08T09:00:00.000Z", "Kickoff"),
        msg("self", "2026-03-08T09:05:00.000Z", "Thanks both"),
      ],
    });
    const grant = fake.issueGrant();
    const source = new KondoSource({
      client: new KondoClient(
        new MemoryTokens(
          { accessToken: grant.accessToken },
          `${ISSUER}/oauth/token`,
          grant.clientId,
        ),
        { fetchImpl: fake.fetch, callGapMs: 0 },
      ),
      providerId: ProviderId(`kondo:${OWNER_URN}`),
      sourceId: SourceId(`kondo:${OWNER_URN}`),
      ownerUrn: OWNER_URN,
      now: () => Date.parse("2026-03-10T00:00:00.000Z"),
    });
    const docs: DocumentInput[] = [];
    let cursor = null;
    for (let i = 0; i < 20; i++) {
      const page = await source.sync(cursor);
      docs.push(...page.documents);
      cursor = page.cursor;
      if (!page.hasMore) break;
    }
    expect(docs).toHaveLength(1);
    const [doc] = docs;
    expect(entry.documentEventProfile).toBe(kondoDocumentProfile);
    expect(kondoDocumentProfile.documentTypes).toEqual([doc.metadata.documentType]);
    expect(kondoDocumentProfile.personRoles).toEqual([
      ...new Set(doc.metadata.people!.map((p) => p.role)),
    ]);
    for (const field of kondoDocumentProfile.metadataFields ?? []) {
      expect(get(doc, field.path), field.path).toBeDefined();
    }
    expect(get(doc, "extra.isGroup")).toBe(true);
    expect(get(doc, "extra.messageCount")).toBe(2);
    expect(doc.metadata.people?.[0].lids).toContain(`linkedin:${OWNER_URN}`);
  });

  test("declares the items a real sync emits: a message each, authored, unthreaded, flagged only as the owner's", async () => {
    const fake = new FakeKondo();
    fake.addChat({
      threadKey: "t-one",
      participants: [OWNER, MAYA],
      messages: [
        msg(MAYA, "2026-03-08T09:00:00.000Z", "Kickoff"),
        msg("self", "2026-03-08T09:05:00.000Z", "Thanks"),
      ],
    });
    fake.addChat({
      threadKey: "t-group",
      participants: [OWNER, MAYA, JAMIE],
      messages: [msg(JAMIE, "2026-03-08T10:00:00.000Z", "Hello all")],
    });
    const grant = fake.issueGrant();
    const source = new KondoSource({
      client: new KondoClient(
        new MemoryTokens(
          { accessToken: grant.accessToken },
          `${ISSUER}/oauth/token`,
          grant.clientId,
        ),
        { fetchImpl: fake.fetch, callGapMs: 0 },
      ),
      providerId: ProviderId(`kondo:${OWNER_URN}`),
      sourceId: SourceId(`kondo:${OWNER_URN}`),
      ownerUrn: OWNER_URN,
      now: () => Date.parse("2026-03-10T00:00:00.000Z"),
    });
    const docs: DocumentInput[] = [];
    let cursor = null;
    for (let i = 0; i < 20; i++) {
      const page = await source.sync(cursor);
      docs.push(...page.documents);
      cursor = page.cursor;
      if (!page.hasMore) break;
    }
    expect(docs.map((d) => d.externalId).sort()).toEqual([
      "t-group:2026-03-08",
      "t-one:2026-03-08",
    ]);
    const profile = kondoDocumentProfile.items!;
    expect(profile).toEqual({
      noun: "message",
      authored: true,
      threaded: false,
      flags: ["fromSelf"],
    });
    const items = docs.flatMap((doc) => {
      expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
      expect(doc.items!.items).toHaveLength(Number(get(doc, "extra.messageCount")));
      return doc.items!.items;
    });
    expect(new Set(items.flatMap((item) => item.flags ?? []))).toEqual(new Set(profile.flags));
    expect(items.every((item) => item.author !== undefined)).toBe(true);
    expect(items.some((item) => item.parent !== undefined)).toBe(false);
    // What an author is: identified in the chat with one other person, a name in the group.
    const byThread = new Map(docs.map((doc) => [String(get(doc, "extra.threadKey")), doc]));
    expect(byThread.get("t-one")!.items!.items[0]!.author).toEqual({
      name: "Maya Reeves",
      identifiers: [
        { kind: "lid", value: `linkedin:${MAYA.profileUrn}` },
        { kind: "lid", value: "linkedin-in:maya-reeves-example" },
      ],
    });
    expect(byThread.get("t-group")!.items!.items[0]!.author).toEqual({ name: "Jamie Lopez" });
  });

  test("decodes settled and in-progress state and refuses a newer envelope", () => {
    const settled = { v: 1, watermark: 1000 };
    const pending = {
      v: 1,
      watermark: 1000,
      pass: {
        floor: 1000,
        target: 2000,
        inbox: "archive",
        before: 1500,
        boundary: ["t"],
        pending: [{ profileUrn: OWNER_URN, threadKey: "t", activityAt: 1200, archived: true }],
        labels: { "lbl-hiring": "Hiring" },
      },
    };
    expect(kondoStateSpec.decode(settled)).toEqual(settled);
    expect(kondoStateSpec.decode(pending)).toEqual(pending);
    expect(kondoStateSpec.decode({ v: 2 })).toBeNull();
    expect(resolveSourceState(kondoStateSpec, { e: 1, v: 1, state: pending })).toMatchObject({
      kind: "resume",
      state: pending,
    });
    expect(resolveSourceState(kondoStateSpec, { e: 1, v: 2, state: settled })).toMatchObject({
      kind: "refused",
    });
    expect(kondoStateSpec.onUnreadable).toBe("rebootstrap");
  });

  test("two accounts get separate contexts that read separate grants", async () => {
    const host = fakeProviderHost({ configDir: join(tmpdir(), `omnesis-kondo-${randomUUID()}`) });
    const a = await provider.createContext!({
      accountId: "100000001",
      providerId: ProviderId("kondo:100000001"),
      host,
    });
    const b = await provider.createContext!({
      accountId: "100000002",
      providerId: ProviderId("kondo:100000002"),
      host,
    });
    expect(a.accountId).toBe("100000001");
    expect(b.accountId).toBe("100000002");
    expect(a.client).not.toBe(b.client);
    expect(await provider.credentialState!(a)).toEqual({ status: "never-connected" });
  });

  test("the created source measures its history window from the host's clock", async () => {
    const fake = new FakeKondo();
    // Two days before the host's clock, and far outside a 30-day window on the real one.
    fake.addChat({
      threadKey: "t-host-clock",
      participants: [OWNER, MAYA],
      messages: [msg(MAYA, "2025-03-08T09:00:00.000Z", "Following up")],
    });
    const grant = fake.issueGrant();
    const configDir = join(tmpdir(), `omnesis-kondo-${randomUUID()}`);
    const client = new KondoClient(
      new MemoryTokens({ accessToken: grant.accessToken }, `${ISSUER}/oauth/token`, grant.clientId),
      { fetchImpl: fake.fetch, callGapMs: 0 },
    );
    const instance = await entry.create!(
      {
        sourceId: SourceId(`kondo:${OWNER_URN}`),
        providerId: ProviderId(`kondo:${OWNER_URN}`),
        accountId: OWNER_URN,
        config: { historyDays: 30 },
        host: fakeSourceHost({ configDir, now: new Date("2025-03-10T00:00:00.000Z") }),
      } as never,
      { accountId: OWNER_URN, configDir, client },
    );
    const docs: DocumentInput[] = [];
    let cursor: Parameters<typeof instance.sync>[0] = null;
    for (let i = 0; i < 20; i++) {
      const page = await instance.sync(cursor);
      docs.push(...page.documents);
      cursor = page.cursor;
      if (!page.hasMore) break;
    }
    expect(docs.map((d) => d.externalId)).toEqual(["t-host-clock:2025-03-08"]);
  });

  test("the history setting defaults to a year and is the only setting", () => {
    const fields = entry.config!.fields as Record<string, unknown>;
    expect(Object.keys(fields)).toEqual(["historyDays"]);
    expect(fields.historyDays).toMatchObject({ default: 365, min: 1 });
  });
});

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { resolveSourceState } from "@omnesis/source-sdk";
import { fakeProviderHost } from "@omnesis/source-sdk/testing";
import { documentItemsProblem, ProviderId, SourceId } from "@omnesis/types";
import { BeeperClient } from "./client.js";
import { MemoryTokens, writeGrant } from "./credentials.js";
import { beeperIcon } from "./icons.js";
import { BeeperSource } from "./source.js";
import { beeperStateSpec } from "./state.js";
import { FakeBeeper, JAMIE, LINKEDIN_ACCOUNT, MAYA, msg } from "./testing/fake-beeper.js";
import provider, { beeperDocumentProfile } from "./index.js";
import type { DocumentInput } from "@omnesis/types";

function get(doc: DocumentInput, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
  }, doc.metadata);
}

describe("Beeper descriptor contract", () => {
  const entry = provider.sources[0];

  test("one OAuth source, offered without experimental mode, with a complete icon and no URL pattern", () => {
    expect(provider.provider).toEqual({ id: "beeper", name: "Beeper" });
    expect(provider.authType).toBe("oauth");
    expect(provider.experimental).toBeUndefined();
    expect(provider.sources.map((s) => s.id)).toEqual(["beeper"]);
    expect(entry.unitName).toBe("conversations");
    expect(entry.defaultSyncInterval).toBe("15m");
    expect(entry.multiDevice).toEqual({ mode: "exclusive" });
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
    expect(entry).toMatchObject({
      conversational: true,
      readsAttachments: true,
      pictureCopies: true,
    });
    expect(entry.selfIdentity).toBeUndefined();
    expect(entry.contract).toMatchObject({ apiVersion: 2, outputRevision: 3 });
  });

  test("declares exactly the types, roles and fields the real sync path emits", async () => {
    const fake = new FakeBeeper();
    fake.addChat({
      id: "!li-group:beeper.example",
      accountID: LINKEDIN_ACCOUNT.accountID,
      title: "Hiring loop",
      type: "group",
      participants: [LINKEDIN_ACCOUNT.user, MAYA, JAMIE],
      labels: ["Recruiters"],
      messages: [
        msg(MAYA, "2026-03-08T09:00:00.000Z", "Kickoff"),
        msg("self", "2026-03-08T09:05:00.000Z", "Thanks both"),
      ],
    });
    const source = new BeeperSource({
      client: new BeeperClient(new MemoryTokens({ accessToken: fake.issueToken() }), {
        fetchImpl: fake.fetch,
      }),
      providerId: ProviderId("beeper:nova-beeper.example"),
      sourceId: SourceId("beeper:nova-beeper.example"),
      now: () => Date.parse("2026-03-10T00:00:00.000Z"),
      account: LINKEDIN_ACCOUNT.accountID,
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
    expect(entry.documentEventProfile).toBe(beeperDocumentProfile);
    // `attachment`, and `mentioned` on a picture without text, come from files (`media.test.ts`).
    expect(beeperDocumentProfile.documentTypes).toEqual([doc.metadata.documentType, "attachment"]);
    expect(beeperDocumentProfile.personRoles).toEqual([
      ...new Set(doc.metadata.people!.map((p) => p.role)),
      "mentioned",
    ]);
    for (const field of beeperDocumentProfile.metadataFields ?? []) {
      expect(get(doc, field.path), field.path).toBeDefined();
    }
    // Nothing is emitted that the profile leaves out, bar the two it says it does.
    const declared = new Set(
      (beeperDocumentProfile.metadataFields ?? [])
        .map((f) => f.path)
        .filter((p) => p.startsWith("extra."))
        .map((p) => p.slice("extra.".length)),
    );
    const undeclared = Object.keys(doc.metadata.extra ?? {}).filter((key) => !declared.has(key));
    expect(undeclared.sort()).toEqual(["conversationId", "date"]);
    expect(get(doc, "extra.isGroup")).toBe(true);
    expect(get(doc, "extra.messageCount")).toBe(2);
    expect(doc.metadata.people?.[0]).toMatchObject({ isSelf: true });
  });

  test("declares the items a real sync emits: a message each, authored, threaded, with every flag it sets", async () => {
    const fake = new FakeBeeper();
    const digest = {
      id: "@linkedin_digest:beeper.example",
      fullName: "Daily Digest",
      isNetworkBot: true,
    };
    const question = msg("self", "2026-03-07T09:00:00.000Z", "Who has the keys?");
    fake.addChat({
      id: "!li-group:beeper.example",
      accountID: LINKEDIN_ACCOUNT.accountID,
      title: "Hiring loop",
      type: "group",
      participants: [LINKEDIN_ACCOUNT.user, MAYA, JAMIE, digest],
      messages: [
        question,
        msg(MAYA, "2026-03-08T09:00:00.000Z", "I do", {
          raw: { linkedMessageID: question.id },
          editedTimestamp: "2026-03-08T09:01:00.000Z",
        }),
        msg(digest, "2026-03-08T09:05:00.000Z", "3 new posts"),
        msg("self", "2026-03-08T09:06:00.000Z", "Thanks"),
      ],
    });
    const source = new BeeperSource({
      client: new BeeperClient(new MemoryTokens({ accessToken: fake.issueToken() }), {
        fetchImpl: fake.fetch,
      }),
      providerId: ProviderId("beeper:nova-beeper.example"),
      sourceId: SourceId("beeper:nova-beeper.example"),
      now: () => Date.parse("2026-03-10T00:00:00.000Z"),
      account: LINKEDIN_ACCOUNT.accountID,
    });
    const docs: DocumentInput[] = [];
    let cursor = null;
    for (let i = 0; i < 20; i++) {
      const page = await source.sync(cursor);
      docs.push(...page.documents);
      cursor = page.cursor;
      if (!page.hasMore) break;
    }
    expect(docs.map((d) => d.externalId)).toEqual([
      "!li-group:beeper.example:2026-03-07",
      "!li-group:beeper.example:2026-03-08",
    ]);
    const profile = beeperDocumentProfile.items!;
    expect(profile).toEqual({
      noun: "message",
      authored: true,
      threaded: true,
      flags: ["fromSelf", "repliesToSelf", "automated", "edited"],
    });
    const items = docs.flatMap((doc) => {
      // Every document declares its items, soundly, one per counted message.
      expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
      expect(doc.items!.items).toHaveLength(Number(get(doc, "extra.messageCount")));
      return doc.items!.items;
    });
    // Exactly the declared flags occur, and each of them does.
    expect(new Set(items.flatMap((item) => item.flags ?? []))).toEqual(new Set(profile.flags));
    expect(items.every((item) => item.author !== undefined)).toBe(true);
    expect(items.filter((item) => item.parent).map((item) => item.parent)).toEqual([
      {
        id: `!li-group:beeper.example:${question.id}`,
        externalId: "!li-group:beeper.example:2026-03-07",
      },
    ]);
  });

  test("decodes settled and in-progress state and refuses a newer envelope", () => {
    const settled = {
      v: 1,
      accounts: { linkedin: { watermark: 1000, recent: { "!c:beeper.example": 990 } } },
    };
    const pending = {
      v: 1,
      accounts: { linkedin: { watermark: 1000, recent: {} } },
      pass: {
        queue: ["instagramgo"],
        walk: {
          account: "linkedin",
          floor: 900,
          target: 2000,
          listing: true,
          listCursor: "opaque",
          pending: [{ chatId: "!c:beeper.example", activityAt: 1200 }],
          seen: { "!d:beeper.example": 1500 },
        },
        skipped: 1,
        truncated: 0,
      },
    };
    expect(beeperStateSpec.decode(settled)).toEqual(settled);
    expect(beeperStateSpec.decode(pending)).toEqual(pending);
    expect(beeperStateSpec.decode({ v: 2 })).toBeNull();
    expect(resolveSourceState(beeperStateSpec, { e: 1, v: 1, state: pending })).toMatchObject({
      kind: "resume",
      state: pending,
    });
    expect(resolveSourceState(beeperStateSpec, { e: 1, v: 2, state: settled })).toMatchObject({
      kind: "refused",
    });
    expect(beeperStateSpec.onUnreadable).toBe("rebootstrap");
  });

  test("two accounts get separate contexts that read separate grants", async () => {
    const host = fakeProviderHost({ configDir: join(tmpdir(), `omnesis-beeper-${randomUUID()}`) });
    const a = await provider.createContext!({
      accountId: "nova-beeper.example",
      providerId: ProviderId("beeper:nova-beeper.example"),
      host,
    });
    const b = await provider.createContext!({
      accountId: "juno-beeper.example",
      providerId: ProviderId("beeper:juno-beeper.example"),
      host,
    });
    expect(a.accountId).toBe("nova-beeper.example");
    expect(b.accountId).toBe("juno-beeper.example");
    expect(a.client).not.toBe(b.client);
    expect(await provider.credentialState!(a)).toEqual({ status: "never-connected" });
  });

  test("each network's source shows that network's icon", async () => {
    const configDir = join(tmpdir(), `omnesis-beeper-${randomUUID()}`);
    const host = fakeProviderHost({ configDir });
    const grant = { base_url: "http://localhost:23373", access_token: "fake-token" };
    await writeGrant(
      "instagramgo.1",
      { ...grant, network: "Instagram", bridge_type: "instagramgo" },
      configDir,
    );
    await writeGrant("matrix", { ...grant, network: "Beeper", bridge_type: "matrix" }, configDir);
    // A grant that names neither: the account id still starts with the bridge type.
    await writeGrant("twitter.48", grant, configDir);

    const iconFor = async (accountId: string) => {
      const ctx = await provider.createContext!({
        accountId,
        providerId: ProviderId(`beeper:${accountId}`),
        host,
      });
      const instance = await entry.create(
        {
          providerId: ProviderId(`beeper:${accountId}`),
          sourceId: SourceId(`beeper:${accountId}`),
          config: {},
        } as Parameters<typeof entry.create>[0],
        ctx,
      );
      return instance.icon;
    };
    expect((await iconFor("instagramgo.1"))?.url).toContain("domain=instagram.com");
    expect((await iconFor("twitter.48"))?.url).toContain("domain=x.com");
    expect(await iconFor("matrix")).toBe(beeperIcon);
  });

  test("the history setting defaults to a year and is the only setting", () => {
    const fields = entry.config!.fields as Record<string, unknown>;
    expect(Object.keys(fields)).toEqual(["historyDays"]);
    expect(fields.historyDays).toMatchObject({ default: 365, min: 1 });
  });
});

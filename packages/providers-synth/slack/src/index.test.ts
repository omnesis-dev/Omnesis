// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  ProviderId,
  SourceId,
  documentContinuationProblem,
  documentItemsProblem,
} from "@omnesis/types";
import type { DocumentInput, DocumentItem } from "@omnesis/types";

const state = vi.hoisted(() => ({ fixture: {} as unknown }));
vi.mock("@omnesis/providers-synth-common", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@omnesis/providers-synth-common")>()),
  loadSourceFixtureJson: () => state.fixture,
  loadActiveUniverse: () => ({}),
  universeAccounts: () => ["TEXAMPLE-USELF00"],
}));
import provider from "./index.js";

interface FixtureMessage {
  conversation: string;
  ts: string;
  text: string;
  thread_ts?: string;
  subtype?: string;
}
interface Fixture {
  messages: FixtureMessage[];
  generated?: Array<{ conversation: string; day: string; count: number }>;
}
const universeFixture = (universe: string): Fixture =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../evals/universes/${universe}/sources/slack/messages.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  ) as Fixture;

async function documents(sourceType = "slack"): Promise<DocumentInput[]> {
  const entry = provider.sources.find((s) => s.id === sourceType)!;
  const instance = await entry.create!(
    {
      providerId: ProviderId("slack:TEXAMPLE-USELF00"),
      sourceId: SourceId(`${sourceType}:TEXAMPLE-USELF00`),
      accountId: "TEXAMPLE-USELF00",
    } as never,
    {},
  );
  const page = await instance.sync(null);
  expect(page.hasMore).toBe(false);
  return page.documents;
}
const byId = (docs: DocumentInput[]) => new Map(docs.map((d) => [d.externalId, d]));
const items = (doc: DocumentInput): DocumentItem[] => doc.items!.items;
const words = (doc: DocumentInput, item: DocumentItem): string | undefined =>
  item.textStart === undefined ? undefined : doc.content.slice(item.textStart, item.textEnd);
const find = (docs: DocumentInput[], ts: string): { doc: DocumentInput; item: DocumentItem } => {
  for (const doc of docs)
    for (const item of items(doc)) if (item.id.endsWith(`:${ts}`)) return { doc, item };
  throw new Error(`No item for ${ts}`);
};

describe.each(["e2e-minimal", "default"])("the Slack fixture of the %s universe", (universe) => {
  beforeEach(() => {
    state.fixture = universeFixture(universe);
  });

  test("renders through the real normalizer into documents whose items are all sound", async () => {
    const docs = await documents();
    // Three days of one channel, two of another and of a DM, one of a group DM; one long day in three.
    expect(docs).toHaveLength(universe === "default" ? 11 : 8);
    const ids = new Set<string>();
    for (const doc of docs) {
      expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
      if (doc.continuation)
        expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      expect(items(doc).length).toBe(doc.metadata.extra?.messageCount);
      expect(doc.content).not.toContain("truncated");
      for (const item of items(doc)) {
        expect(ids.has(item.id)).toBe(false);
        ids.add(item.id);
        expect(item.id.startsWith(`${String(doc.metadata.extra?.channelId)}:`)).toBe(true);
        expect(item.at.slice(0, 10)).toBe(doc.metadata.extra?.date);
      }
    }
    expect(new Set(docs.map((d) => d.externalId)).size).toBe(docs.length);
    // Every hand-written message is an item of exactly one document, with its own words.
    const fixture = universeFixture(universe);
    for (const m of fixture.messages) {
      const { doc, item } = find(docs, m.ts);
      expect(item.id).toBe(`${m.conversation}:${m.ts}`);
      // A line Slack wrote itself, such as the placeholder of a deleted root, has no words.
      if (m.text === "" || m.subtype === "tombstone") expect(item).not.toHaveProperty("textStart");
      else expect(words(doc, item)).toBe(m.text.replace(/<@USELF00>/g, "@John Smith"));
    }
    const generated = (fixture.generated ?? []).reduce((sum, g) => sum + g.count, 0);
    expect(ids.size).toBe(fixture.messages.length + generated);
  });

  test("keeps the first day of the workshop channel as it has always read", async () => {
    const doc = byId(await documents()).get("CEXAMPLE:2026-05-19")!;
    expect(doc.content).toBe(
      "# Example Workshop · workshop — 2026-05-19\n\n" +
        "**2026-05-19T10:00:00.000Z** River Example: The fictional workshop checklist is ready. @John Smith",
    );
    expect(doc.title).toBe("Example Workshop · workshop — 2026-05-19");
    expect(doc.continuation).toEqual({ of: "CEXAMPLE:2026-05-19", part: 1, parts: 1 });
    expect(doc.metadata.sourceUrl).toBe(
      "https://example-workshop.slack.com/archives/CEXAMPLE/p1779184800000000",
    );
    expect(items(doc)).toEqual([
      expect.objectContaining({
        id: "CEXAMPLE:1779184800.000000",
        at: "2026-05-19T10:00:00.000Z",
        flags: ["mentionsSelf"],
        author: {
          name: "River Example",
          identifiers: [
            { kind: "email", value: "river@example.com" },
            { kind: "lid", value: "slack:TEXAMPLE-UOTHER0" },
          ],
        },
      }),
    ]);
    // The owner answered two days later, on another day's document.
    expect(doc.metadata.extra).toMatchObject({ messageCount: 1, unansweredThreadTs: [] });
  });

  test("files thread replies on the day they were written, pointing back at their root", async () => {
    const docs = await documents();
    const next = find(docs, "1779268500.000000");
    expect(next.doc.externalId).toBe("CEXAMPLE:2026-05-20");
    expect(next.item.parent).toEqual({
      id: "CEXAMPLE:1779184800.000000",
      externalId: "CEXAMPLE:2026-05-19",
    });
    expect(next.doc.content).toContain(
      "> _River Example: The fictional workshop checklist is ready. @John Smith_\n  ↳ **2026-05-20T09:15:00.000Z** River Example: Checklist updated",
    );
    const mine = find(docs, "1779352200.000000");
    expect(mine.doc.externalId).toBe("CEXAMPLE:2026-05-21");
    expect(mine.item).toMatchObject({
      flags: ["fromSelf"],
      author: { name: "John Smith", isSelf: true },
      parent: { id: "CEXAMPLE:1779184800.000000", externalId: "CEXAMPLE:2026-05-19" },
    });
    // A reply of the same day sits under its root, in the same document.
    const sameDay = find(docs, "1779207000.000000");
    expect(sameDay.item).toMatchObject({
      parent: { id: "CKILN00:1779206400.000000" },
      flags: ["mentionsSelf", "repliesToSelf"],
    });
    expect(sameDay.item.parent).not.toHaveProperty("externalId");
    expect(find(docs, "1779349500.000000").item).toMatchObject({
      parent: { id: "CKILN00:1779206400.000000", externalId: "CKILN00:2026-05-19" },
      flags: ["edited", "repliesToSelf"],
    });
  });

  test("marks bots, edits, mentions of the owner and a deleted root as the platform states them", async () => {
    const docs = await documents();
    expect(find(docs, "1779274800.000000").item).toMatchObject({
      author: { name: "Kiln Monitor", kind: "agent" },
      flags: ["automated"],
    });
    const digest = find(docs, "1779274920.000000");
    expect(digest.item).toMatchObject({
      author: { name: "Slack", kind: "agent" },
      flags: ["automated"],
    });
    expect(words(digest.doc, digest.item)).toBe("Daily studio digest: 3 firings, 0 alerts.");
    expect(find(docs, "1779206400.000000").item.flags).toEqual(["fromSelf", "edited"]);
    const rtl = find(docs, "1779350400.000000");
    expect(rtl.item.flags).toEqual(["mentionsSelf"]);
    expect(words(rtl.doc, rtl.item)).toBe("تم تنظيف الطاولة رقم ٢، شكراً @John Smith");
    const cjk = find(docs, "1779364800.000000");
    expect(cjk.item.author?.name).toBe("田中 たくみ 🍵");
    expect(words(cjk.doc, cjk.item)).toBe("釉薬のテスト結果を共有します 🍵");
    // Slack leaves a placeholder where a deleted root stood; its reply still answers it.
    expect(find(docs, "1779354000.000000").item).toMatchObject({
      author: { name: "Slackbot", kind: "agent" },
      flags: ["automated", "system"],
    });
    expect(find(docs, "1779354000.000000").item).not.toHaveProperty("textStart");
    expect(find(docs, "1779354300.000000").item.parent).toEqual({
      id: "CEXAMPLE:1779354000.000000",
    });
    const dm = byId(docs).get("DRIVER0:2026-05-21")!;
    expect(dm.title).toBe("Example Workshop · River Example — 2026-05-21");
    expect(dm.metadata.extra).toMatchObject({ conversationKind: "dm", isGroup: false });
    expect(byId(docs).get("GGLAZE0:2026-05-21")!.metadata.extra).toMatchObject({
      conversationKind: "group-dm",
    });
    expect(byId(docs).get("CKILN00:2026-05-19")!.metadata.extra).toMatchObject({
      conversationKind: "private-channel",
    });
  });

  test("the session source renders the same items", async () => {
    const official = await documents("slack");
    const session = await documents("slack-session");
    expect(session.map((d) => d.items)).toEqual(official.map((d) => d.items));
    expect(session.map((d) => d.content)).toEqual(official.map((d) => d.content));
  });
});

describe("a generated day of the default universe", () => {
  beforeEach(() => {
    state.fixture = universeFixture("default");
  });

  test("is long enough to continue across three documents, deterministically", async () => {
    const docs = (await documents()).filter((d) => d.metadata.extra?.channelId === "CFIRING");
    expect(docs.map((d) => [d.externalId, d.continuation])).toEqual([
      ["CFIRING:2026-05-20", { of: "CFIRING:2026-05-20", part: 1, parts: 3 }],
      ["CFIRING:2026-05-20#part-2", { of: "CFIRING:2026-05-20", part: 2, parts: 3 }],
      ["CFIRING:2026-05-20#part-3", { of: "CFIRING:2026-05-20", part: 3, parts: 3 }],
    ]);
    expect(docs.map((d) => d.title)).toEqual([
      "Example Workshop · firing-log — 2026-05-20",
      "Example Workshop · firing-log — 2026-05-20 (part 2 of 3)",
      "Example Workshop · firing-log — 2026-05-20 (part 3 of 3)",
    ]);
    expect(docs.reduce((sum, d) => sum + items(d).length, 0)).toBe(420);
    for (const doc of docs) expect(doc.content.length).toBeLessThanOrEqual(200_000);
    // The thread under the first entry spans documents: later ones name the first.
    const replies = docs.map((d) => items(d).filter((item) => item.parent));
    expect(replies[0].length).toBeGreaterThan(0);
    for (const item of replies[0]) expect(item.parent).not.toHaveProperty("externalId");
    for (const item of [...replies[1], ...replies[2]])
      expect(item.parent).toEqual({
        id: "CFIRING:1779235200.000000",
        externalId: "CFIRING:2026-05-20",
      });
    const again = (await documents()).filter((d) => d.metadata.extra?.channelId === "CFIRING");
    expect(again).toEqual(docs);
  });

  test("the e2e-minimal universe generates nothing", () => {
    expect(universeFixture("e2e-minimal").generated).toBeUndefined();
  });
});

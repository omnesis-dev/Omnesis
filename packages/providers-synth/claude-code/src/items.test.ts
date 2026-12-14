// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ProviderId,
  SourceId,
  documentItemsProblem,
  itemFingerprint,
  type DocumentInput,
  type DocumentItem,
} from "@omnesis/types";

const state = vi.hoisted(() => ({ fixture: [] as unknown }));
vi.mock("@omnesis/providers-synth-common", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@omnesis/providers-synth-common")>()),
  loadSourceFixtureJson: () => state.fixture,
  loadActiveUniverse: () => ({}),
  universeAccounts: () => ["synthetic"],
}));

import source from "./index.js";
import type { SessionFixture } from "./index.js";
import type { SourceInstance } from "@omnesis/source-sdk";

/** The universe written for conversation items: the fixture this twin is asserted on. */
const sessions = JSON.parse(
  readFileSync(
    new URL(
      "../../../../evals/universes/agent-turns/sources/claude-code/sessions.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as SessionFixture[];

const SESSION = "turns-claude-code-greenhouse";
/** The exchanges of the session that are still part of the conversation, in order. */
const ACTIVE = [0, 1, 3, 4];

let root: string;
const instances: SourceInstance[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "synthetic-items-test-"));
});
afterEach(async () => {
  for (const instance of instances.splice(0)) await instance.dispose?.();
  rmSync(root, { recursive: true, force: true });
});

/** The day a turn is filed under: the local calendar day of its instant. */
function dayOf(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function documentsOf(fixture: SessionFixture[]): Promise<DocumentInput[]> {
  state.fixture = fixture;
  const instance = await source.create!({
    sourceId: SourceId("claude-code:synthetic"),
    providerId: ProviderId("claude-code:synthetic"),
    accountId: "synthetic",
    host: { stateDir: mkdtempSync(join(root, "state-")) },
    sourceConfig: {},
  } as never);
  instances.push(instance);
  const documents: DocumentInput[] = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const result = await instance.sync(cursor);
    documents.push(...result.documents);
    cursor = result.cursor;
    if (!result.hasMore) break;
  }
  return documents.sort((a, b) => a.externalId.localeCompare(b.externalId));
}

function itemsOf(document: DocumentInput): DocumentItem[] {
  expect(documentItemsProblem(document.content, document.items)).toBeNull();
  return document.items!.items;
}

function exchanges(session: SessionFixture): Array<{ at: string; prompt: string; answer: string }> {
  return [
    { at: session.createdAt, prompt: session.prompt, answer: session.answer },
    ...(session.followUps ?? []),
  ];
}

describe("claude-code synthetic twin: items of the agent-turns universe", () => {
  const greenhouse = sessions.find((session) => session.id === SESSION)!;
  const all = exchanges(greenhouse);
  const active = ACTIVE.map((index) => all[index]!);

  test("every document declares items that hold exactly the turns still in the conversation", async () => {
    const documents = await documentsOf(sessions);
    for (const document of documents) itemsOf(document);
    const session = documents.filter((document) => document.metadata.extra?.chatId === SESSION);
    expect(session.map((document) => document.externalId)).toEqual(
      [...new Set(active.map((exchange) => dayOf(exchange.at)))].map(
        (day) => `cli:${SESSION}:${day}`,
      ),
    );
    const words = session.flatMap((document) =>
      itemsOf(document).map((item) => document.content.slice(item.textStart, item.textEnd)),
    );
    expect(words).toEqual(active.flatMap((exchange) => [exchange.prompt, exchange.answer]));
    const items = session.flatMap(itemsOf);
    expect(items.map((item) => item.fingerprint)).toEqual(words.map(itemFingerprint));
    expect(items.map((item) => item.at)).toEqual(
      active.flatMap((exchange) => {
        const at = new Date(exchange.at).toISOString();
        return [at, at];
      }),
    );
    expect(new Set(documents.flatMap(itemsOf).map((item) => item.id)).size).toBe(
      documents.flatMap(itemsOf).length,
    );
    // The fixture is only worth asserting on while it spans days.
    expect(session.length).toBeGreaterThan(2);
  });

  test("the owner's prompts and the agent's answers are told apart on the items alone", async () => {
    const documents = await documentsOf(sessions);
    for (const document of documents) {
      const items = itemsOf(document);
      items.forEach((item, index) => {
        if (index % 2 === 0) {
          expect(item.author).toEqual({ isSelf: true });
          expect(item.flags).toEqual(["fromSelf"]);
        } else {
          expect(item.author).toEqual({ kind: "agent", name: "Claude Code" });
          // Every answer continues from the owner's prompt before it.
          expect(item.flags).toEqual(["automated", "repliesToSelf"]);
        }
      });
      expect(document.content).toContain("· Unknown participant**");
      expect(document.content).not.toContain("· You**");
      expect(document.metadata.people).toEqual([]);
    }
  });

  test("a turn names the turn it continues from, in whichever day's document that is", async () => {
    const documents = await documentsOf(sessions);
    const items = documents
      .filter((document) => document.metadata.extra?.chatId === SESSION)
      .flatMap(itemsOf);
    const id = (turn: string): string => `${SESSION}:${SESSION}-${turn}`;
    const documentOf = (index: number): string => `cli:${SESSION}:${dayOf(all[index]!.at)}`;
    expect(items.map((item) => [item.id, item.parent])).toEqual([
      [id("user"), undefined],
      [id("answer"), { id: id("user") }],
      [id("user-1"), { id: id("answer") }],
      [id("answer-1"), { id: id("user-1") }],
      // Written the day after the answer it continues from, in place of a rewound exchange.
      [id("user-3"), { id: id("answer-1"), externalId: documentOf(1) }],
      [id("answer-3"), { id: id("user-3") }],
      [id("user-4"), { id: id("answer-3"), externalId: documentOf(3) }],
      [id("answer-4"), { id: id("user-4") }],
    ]);
    const produced = new Set(documents.map((document) => document.externalId));
    for (const item of items) {
      if (item.parent?.externalId) expect(produced.has(item.parent.externalId)).toBe(true);
    }
  });

  test("a rewound exchange is in no document and in no item", async () => {
    const rewound = all[2]!;
    expect(greenhouse.followUps![2]!.rewindsPrevious).toBe(true);
    const documents = await documentsOf(sessions);
    for (const document of documents) {
      expect(document.content).not.toContain(rewound.prompt);
      expect(document.content).not.toContain(rewound.answer);
      for (const item of itemsOf(document)) expect(item.id).not.toContain("-2");
    }
    // Before the rewind the exchange was a turn like any other, under the id it then lost.
    const unrewound = { ...greenhouse, followUps: greenhouse.followUps!.slice(0, 2) };
    const ids = (await documentsOf([unrewound])).flatMap((document) =>
      itemsOf(document).map((item) => item.id),
    );
    expect(ids).toContain(`${SESSION}:${SESSION}-user-2`);
    expect(ids).toContain(`${SESSION}:${SESSION}-answer-2`);
  });

  test("a session that grows keeps the ids and fingerprints of the turns it already had", async () => {
    const shorter = { ...greenhouse, followUps: greenhouse.followUps!.slice(0, 1) };
    const before = (await documentsOf([shorter])).flatMap(itemsOf);
    const after = (await documentsOf([greenhouse])).flatMap(itemsOf);
    expect(before).toHaveLength(4);
    expect(after.slice(0, 4).map((item) => [item.id, item.fingerprint, item.at])).toEqual(
      before.map((item) => [item.id, item.fingerprint, item.at]),
    );
  });
});

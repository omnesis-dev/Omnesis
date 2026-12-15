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
    new URL("../../../../evals/universes/agent-turns/sources/codex/sessions.json", import.meta.url),
    "utf8",
  ),
) as SessionFixture[];

const SESSION = "turns-codex-greenhouse";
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
    sourceId: SourceId("codex:synthetic"),
    providerId: ProviderId("codex:synthetic"),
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

describe("codex synthetic twin: items of the agent-turns universe", () => {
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
          expect(item.author).toEqual({ kind: "agent", name: "Codex" });
          expect(item.flags).toEqual(["automated"]);
        }
      });
      expect(document.content).toContain("· Unknown participant**");
      expect(document.content).not.toContain("· You**");
      expect(document.metadata.people).toEqual([]);
    }
  });

  test("turns take derived ids and name no parent, since the tool records neither", async () => {
    const documents = await documentsOf(sessions);
    for (const item of documents.flatMap(itemsOf)) {
      expect(item.id).toMatch(/^turn:[0-9a-f]{32}$/);
      expect(item.parent).toBeUndefined();
    }
  });

  test("a rolled-back exchange is in no document, and the turns around it keep their ids", async () => {
    const rolledBack = all[2]!;
    expect(greenhouse.followUps![2]!.rewindsPrevious).toBe(true);
    const documents = await documentsOf(sessions);
    for (const document of documents) {
      expect(document.content).not.toContain(rolledBack.prompt);
      expect(document.content).not.toContain(rolledBack.answer);
    }
    const unrolled = { ...greenhouse, followUps: greenhouse.followUps!.slice(0, 2) };
    const before = (await documentsOf([unrolled])).flatMap(itemsOf);
    const after = (await documentsOf([greenhouse])).flatMap(itemsOf);
    expect(before).toHaveLength(6);
    expect(after.slice(0, 4).map((item) => item.id)).toEqual(
      before.slice(0, 4).map((item) => item.id),
    );
    const gone = new Set(before.slice(4).map((item) => item.id));
    for (const item of after) expect(gone.has(item.id)).toBe(false);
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

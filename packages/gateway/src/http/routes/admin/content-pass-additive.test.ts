// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A resync limited to pictures or PDFs only adds: random corpora, random
 * readings of random strength, pages repeated, cut in two, late or out of
 * date, items the owner deleted and items the service no longer has. After
 * every request the store is compared with what it held before.
 *
 * The numbers come from a seed, so a failure names the run that shows it.
 */

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  AccountId,
  SCOPE_ADMIN,
  SCOPE_READ,
  SCOPE_WRITE_ALL,
  SourceType,
  continuationExternalIds,
  type PendingContentPass,
} from "@omnesis/types";
import { setLabFlag } from "../../../lab/store.js";
import { createServer } from "../../../server.js";
import { createDevice } from "../../../data/repositories/DeviceRepository.js";
import { requestContentPass } from "../../../data/repositories/SourceContentPassRepository.js";
import { createSource } from "../../../data/repositories/SourceRepository.js";
import { createToken } from "../../../data/repositories/TokenRepository.js";
import { createFreshTestDatabase } from "../../../testing/fresh-database.js";

type Json = Record<string, unknown>;
type Reading = "description" | "partial" | "full";
const STRENGTH: Record<Reading, number> = { description: 1, partial: 2, full: 3 };
const DATE = "2026-03-02T08:00:00.000Z";
const LATER = "2026-03-05T08:00:00.000Z";

let db: ReturnType<typeof createFreshTestDatabase>;
let dbPath: string;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  setLabFlag(db, "imageUnderstanding", true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
});

function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const below = (n: number) => Math.floor(next() * n);
  return {
    below,
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]): T => list[below(list.length)]!,
  };
}

interface Row {
  id: string;
  external_id: string;
  title: string;
  content: string;
  metadata: string;
  base: string | null;
  part: number | null;
  parts: number | null;
}

function corpus(): Map<string, Row> {
  const rows = db
    .prepare<[], Row>(
      `SELECT d.id, d.external_id, d.title, d.content, d.metadata,
              c.base_external_id AS base, c.part, c.parts
         FROM documents d LEFT JOIN document_continuations c ON c.document_id = d.id`,
    )
    .all();
  const byId = new Map(rows.map((row) => [row.external_id, row]));
  expect(byId.size, "one document for each external id").toBe(rows.length);
  return byId;
}

const readingOf = (row: Row): Reading =>
  ((JSON.parse(row.metadata) as { contentState?: Reading }).contentState ?? "full") as Reading;
const wholeOf = (row: Row) => row.base ?? row.external_id;

/** The text of a whole: its parts in order. */
function textOf(rows: Map<string, Row>, whole: string): string {
  return [...rows.values()]
    .filter((row) => wholeOf(row) === whole)
    .sort((a, b) => (a.part ?? 1) - (b.part ?? 1))
    .map((row) => row.content)
    .join("|");
}

function gateway() {
  const collector = createDevice(db, {
    name: "collector",
    kind: "collector",
    capabilities: { hostableSourceTypes: [SourceType("mail-synth")] },
  });
  const operator = createDevice(db, { name: "operator", kind: "cli" });
  const source = createSource(db, {
    type: SourceType("mail-synth"),
    accountId: AccountId("local"),
    deviceId: collector.id,
  });
  const id = String(source.id);
  const server = createServer(db, undefined, {});
  const call = async (token: string, method: string, path: string, body?: Json) => {
    const response = await server.request(path, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: (await response.json()) as Json };
  };
  const push = createToken(db, collector.id, [SCOPE_WRITE_ALL, SCOPE_READ]).token;
  const admin = createToken(db, operator.id, [SCOPE_ADMIN]).token;
  const state = `/sync-state/${encodeURIComponent(id)}`;
  return {
    id,
    epoch: async () => (await call(push, "POST", `${state}/begin`, {})).body.wipeEpoch as number,
    cursor: async () => (await call(push, "GET", state)).body.cursor,
    pass: async () =>
      (
        (await call(push, "GET", state)).body.contentPasses as PendingContentPass[] | undefined
      )?.[0],
    page: (body: Json) =>
      call(push, "POST", "/documents/with-cursor", {
        providerId: "synth",
        sourceId: id,
        hasMore: true,
        ...body,
      }),
    ownerDeletes: (documentId: string) => call(admin, "DELETE", `/documents/${documentId}`),
  };
}

const MESSAGES = Array.from({ length: 6 }, (_, n) => `message-${n}`);
const FILES = ["photo.jpg", "plan.pdf"];

function message(sourceId: string, externalId: string, words: string, at = DATE): Json {
  return {
    providerId: "synth",
    sourceId,
    externalId,
    title: externalId,
    content: words,
    contentHash: words,
    metadata: { documentType: "email" },
    sourceCreatedAt: DATE,
    sourceUpdatedAt: at,
  };
}

/** One reading of a file: a line about it, some of its text, or all of it, in one document or several. */
function file(
  sourceId: string,
  parent: string,
  name: string,
  read: Reading,
  words: string,
  parts = 1,
) {
  const whole = `${parent}/att/${name}`;
  return continuationExternalIds(whole, parts).map((externalId, index): Json => ({
    providerId: "synth",
    sourceId,
    externalId,
    title: index === 0 ? name : `${name} (part ${index + 1} of ${parts})`,
    content: `${words} ${index + 1}/${parts}`,
    contentHash: `${words} ${index + 1}/${parts}`,
    ...(read !== "description" && index === 0 ? { extractedContentHash: `${words}/${parts}` } : {}),
    ...(read !== "description" ? { continuation: { of: whole, part: index + 1, parts } } : {}),
    metadata: {
      documentType: "attachment",
      ...(read === "full" ? {} : { contentState: read }),
      ...(read === "description" ? { lowSignal: true } : {}),
      extra: { parentExternalId: parent, originalFilename: name, mimeType: "application/pdf" },
    },
    sourceCreatedAt: DATE,
    sourceUpdatedAt: DATE,
  }));
}

test.each(Array.from({ length: 12 }, (_, n) => 1000 + n))(
  "whatever a pass brings, nothing stored is lost or worsened (seed %i)",
  async (seed) => {
    const random = randomFrom(seed);
    const g = gateway();
    const epoch = await g.epoch();
    let word = 0;
    const reading = (): Reading => random.pick(["description", "partial", "full"]);
    const readFile = (parent: string, name: string, read = reading()) =>
      file(
        g.id,
        parent,
        name,
        read,
        `${read} ${++word}`,
        read !== "description" && random.chance(0.5) ? 2 + random.below(2) : 1,
      );

    // What ordinary syncs left behind.
    const first = MESSAGES.flatMap((id) => [
      message(g.id, id, `Words of ${id}`),
      ...FILES.flatMap((name) => (random.chance(0.6) ? readFile(id, name) : [])),
    ]);
    const cursor = { page: 1 };
    const stored = await g.page({ documents: first, cursor, hasMore: false, wipeEpoch: epoch });
    expect(stored.status).toBe(200);

    const deleted = new Set<string>();
    requestContentPass(db, g.id, [""], "pdfs");
    const pass = (await g.pass())!;
    const live = { content: pass.content, requestedAt: pass.requestedAt };
    const sent: Json[][] = [];

    for (let step = 0; step < 14; step++) {
      if (random.chance(0.15)) {
        const row = random.pick([...corpus().values()].filter((r) => (r.part ?? 1) === 1));
        expect((await g.ownerDeletes(row.id)).status).toBe(200);
        deleted.add(row.external_id);
        for (const id of corpus().keys()) expect(id.startsWith(`${row.external_id}#`)).toBe(false);
      }
      const page =
        sent.length > 0 && random.chance(0.25)
          ? random.pick(sent)
          : MESSAGES.concat("message-gone")
              .filter(() => random.chance(0.4))
              .flatMap((id) => [
                // A pass of a careless source brings the item itself, reworded.
                ...(random.chance(0.2) ? [message(g.id, id, `Other words ${++word}`, LATER)] : []),
                ...FILES.flatMap((name) => (random.chance(0.5) ? readFile(id, name) : [])),
              ]);
      sent.push(page);
      const stale = random.chance(0.15);
      // A page may take two requests, often cut inside one long text, and the
      // second may never arrive.
      const inside = page.flatMap((d, at) => (String(d.externalId).includes("#part-") ? [at] : []));
      const cut = random.chance(0.4)
        ? page.length
        : inside.length > 0
          ? random.pick(inside)
          : random.below(page.length + 1);
      const requests = random.chance(0.8)
        ? [page.slice(0, cut), page.slice(cut)]
        : [page.slice(0, cut)];
      for (const documents of requests) {
        const before = corpus();
        const answer = await g.page({
          documents,
          wipeEpoch: epoch,
          contentPass: stale ? { ...live, requestedAt: "2026-01-01T00:00:00.000Z" } : live,
        });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        const after = corpus();
        if (stale) {
          expect(answer.body.rejected).toBe(true);
          expect(after).toEqual(before);
          continue;
        }
        for (const [externalId, was] of before) {
          const now = after.get(externalId);
          const whole = after.get(wholeOf(was));
          const wasRead = readingOf(before.get(wholeOf(was)) ?? was);
          expect(whole, `${wholeOf(was)} is still stored`).toBeDefined();
          if (STRENGTH[readingOf(whole!)] > STRENGTH[wasRead]) continue;
          expect(readingOf(whole!), `${externalId} reads no worse`).toBe(wasRead);
          // The rest of a better reading whose first part came in an earlier request.
          if (now && STRENGTH[readingOf(now)] > STRENGTH[readingOf(was)]) continue;
          expect(now, `${externalId} is untouched`).toEqual(was);
        }
        for (const [externalId, now] of after) {
          expect(deleted.has(wholeOf(now)), `${externalId} was deleted by the owner`).toBe(false);
          const parent = (JSON.parse(now.metadata) as { extra?: Json }).extra?.parentExternalId;
          if (!before.has(externalId) && parent) expect(after.has(String(parent))).toBe(true);
          if (now.part !== null) expect(now.part).toBeLessThanOrEqual(now.parts!);
        }
      }
      expect(await g.cursor(), "the ordinary position never moves").toEqual(cursor);
    }

    // Every text cut between two requests is whole once its page is sent again.
    for (const page of sent) {
      await g.page({ documents: page, wipeEpoch: epoch, contentPass: live });
    }
    const settled = corpus();
    for (const row of settled.values()) {
      if (row.part !== 1) continue;
      const pieces = [...settled.values()].filter((other) => other.base === row.base);
      expect(pieces.length, `${row.base} has all its parts`).toBe(row.parts);
      const readings = new Set(pieces.map(readingOf));
      expect([...readings], `${row.base} is read to one depth`).toEqual([readingOf(row)]);
    }
  },
);

test.each(Array.from({ length: 6 }, (_, n) => 2000 + n))(
  "an ordinary resync that reads less keeps the text of every unchanged item (seed %i)",
  async (seed) => {
    const random = randomFrom(seed);
    const g = gateway();
    const epoch = await g.epoch();
    let word = 0;
    const read = () =>
      MESSAGES.flatMap((id) => [
        message(g.id, id, `Words of ${id}`),
        ...FILES.flatMap((name) => {
          if (random.chance(0.3)) return [];
          const strength = random.pick(["description", "partial", "full"] as const);
          const parts = strength === "description" ? 1 : 1 + random.below(3);
          return file(g.id, id, name, strength, `${strength} ${++word}`, parts);
        }),
      ]);
    await g.page({ documents: read(), cursor: { page: 0 }, hasMore: false, wipeEpoch: epoch });
    for (let round = 0; round < 6; round++) {
      const before = corpus();
      const documents = read();
      const answer = await g.page({
        documents,
        cursor: { page: round + 1 },
        hasMore: false,
        wipeEpoch: epoch,
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      const after = corpus();
      for (const [externalId, was] of before) {
        const whole = after.get(wholeOf(was));
        expect(whole, `${externalId} is still stored`).toBeDefined();
        const wasRead = readingOf(before.get(wholeOf(was))!);
        const nowRead = readingOf(whole!);
        expect(STRENGTH[nowRead]).toBeGreaterThanOrEqual(STRENGTH[wasRead]);
        const incoming = documents.find((d) => d.externalId === wholeOf(was));
        const incomingRead = (incoming?.metadata as { contentState?: Reading } | undefined)
          ?.contentState;
        if (incomingRead && STRENGTH[incomingRead] < STRENGTH[wasRead]) {
          expect(textOf(after, wholeOf(was))).toBe(textOf(before, wholeOf(was)));
        }
      }
    }
  },
);

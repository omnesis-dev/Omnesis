// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { AccountId, SourceType, type DocumentInput, type MultiDeviceMode } from "@omnesis/types";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { addContentPassReason, addSourceContentPasses } from "./migration-source-content-passes.js";
import { createDevice } from "./repositories/DeviceRepository.js";
import { upsertDocuments } from "./repositories/DocumentRepository.js";
import {
  listContentPasses,
  requestContentPass,
} from "./repositories/SourceContentPassRepository.js";
import { addSourceMember, createSource } from "./repositories/SourceRepository.js";
import type { Db } from "./types.js";

let db: Db;
let dbPath: string;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
});

function fill(sourceId: string, streamId = ""): void {
  upsertDocuments(
    db,
    [
      {
        providerId: "synth",
        sourceId,
        externalId: "message-1",
        title: "Trip notes",
        content: "Bring the map.",
        contentHash: "message-1",
        metadata: {},
        sourceCreatedAt: "2026-03-02T08:00:00.000Z",
        sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
      } as unknown as DocumentInput,
    ],
    { streams: { [sourceId]: streamId } },
  );
}

test("offers pictures on every source that holds documents, per member where each has its own", () => {
  const host = (name: string) => createDevice(db, { name, kind: "collector" });
  const [alpha, beta, idle] = [host("alpha"), host("beta"), host("idle")];
  const add = (type: string, multiDeviceMode: MultiDeviceMode) =>
    String(
      createSource(db, {
        type: SourceType(type),
        accountId: AccountId("local"),
        deviceId: alpha.id,
        multiDeviceMode,
      }).id,
    );
  const mail = add("mail-synth", "exclusive");
  add("empty-synth", "exclusive");
  const visits = add("visits-synth", "partitioned");
  addSourceMember(db, visits as never, beta.id);
  addSourceMember(db, visits as never, idle.id);
  fill(mail);
  fill(visits, alpha.id);
  fill(visits, beta.id);

  db.exec("DROP TABLE source_content_passes");
  addSourceContentPasses(db);
  addContentPassReason(db);
  const offers = () =>
    listContentPasses(db).map((pass) => [pass.sourceId, pass.streamId, pass.content, pass.state]);
  const expected = [
    [mail, "", "pictures", "offered"],
    ...[alpha.id, beta.id].sort().map((id) => [visits, id, "pictures", "offered"]),
  ];
  expect(offers()).toEqual(expected);

  // Run again, it leaves a pass the owner has started alone.
  requestContentPass(db, mail, [""], "pictures");
  addSourceContentPasses(db);
  addContentPassReason(db);
  expect(offers()).toEqual([[mail, "", "pictures", "waiting"], ...expected.slice(1)]);
});

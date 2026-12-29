// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { createServer } from "../../server.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import type { ShareService } from "../../shares/service.js";
import type { OmnesisNotesRuntime } from "../../sources/omnesis-notes/index.js";

let root: string;
let db: ReturnType<typeof createFreshTestDatabase>;
let app: ReturnType<typeof createServer>;
let token: string;
let reader: string;
let shares: ShareService;
let notes: OmnesisNotesRuntime;
const capturedAt = "2026-04-01T23:30:00Z";
const url = { kind: "url", url: "https://127.0.0.1/private", enrich: "off" };
const file = { kind: "file", name: "study.txt", mimeType: "text/plain" };
function form(id: string, items: unknown[], text?: string) {
  const body = new FormData();
  body.set(
    "note",
    JSON.stringify({
      id,
      capturedAt,
      capturedTimeZoneId: "Europe/London",
      capturedUtcOffsetSeconds: 3600,
      surface: "android-share",
      text,
      items,
    }),
  );
  return body;
}
function request(path: string, method = "GET", body?: FormData | string, bearer = token) {
  return app.request("/notes/share" + path, {
    method,
    headers: { authorization: "Bearer " + bearer },
    body,
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "omnesis-test-"));
  const path = join(root, "test.db");
  db = createFreshTestDatabase(path);
  const dev = createDevice(db, { name: "Example phone", kind: "android" });
  token = createToken(db, dev.id, [SCOPE_ADMIN, SCOPE_READ]).token;
  reader = createToken(db, dev.id, [SCOPE_READ]).token;
  app = createServer(db, path, {
    configDir: root,
    onShareService: (s) => {
      shares = s;
    },
    onOmnesisNotesRuntime: (n) => {
      notes = n;
    },
  });
});
/**
 * Files this process still holds open under `dir`, read from the descriptor
 * table where the platform exposes one. Windows refuses to delete an open
 * file, so anything listed here would make the directory removal fail there.
 */
function openFilesUnder(dir: string): string[] {
  const table = "/proc/self/fd";
  if (!existsSync(table)) return [];
  const prefix = realpathSync(dir) + "/";
  return readdirSync(table).flatMap((fd) => {
    try {
      const target = readlinkSync(join(table, fd));
      return target.startsWith(prefix) ? [target] : [];
    } catch {
      return [];
    }
  });
}

afterEach(async () => {
  await shares.dispose();
  await notes.flushAll();
  notes.dispose();
  // The server owns route services that hold files under the config dir (the
  // Brain transcript index among them); close it before the database it reads.
  await app.close();
  db.close();
  expect(openFilesUnder(root)).toEqual([]);
  await rm(root, { recursive: true, force: true });
});

test("separate annotation, quote, inert link, transient file and explicitly kept original", async () => {
  const id = randomUUID();
  const submit = () => {
    const data = form(
      id,
      [{ kind: "text", text: "Quoted reminder" }, url, file, { ...file, keepOriginal: true }],
      "My studio notes",
    );
    data.set("item2", new Blob(["Starch and pigment"]), "study.txt");
    data.set("item3", new Blob(["Brush type 37"]), "study.txt");
    return request("", "POST", data);
  };
  const results = await Promise.all([submit(), submit()]);
  expect(results.map((r) => r.status)).toEqual([202, 202]);
  await shares.idle();
  const receipt = await request("/" + id);
  expect(await receipt.json()).toMatchObject({
    id,
    status: "ready",
    items: [
      { kind: "text", text: "Quoted reminder" },
      { kind: "url", text: url.url },
      { text: "Starch and pigment", hasOriginal: false },
      { text: "Brush type 37", hasOriginal: true },
    ],
  });
  expect(notes.listDay("2026-04-02")).toMatchObject([{ id, text: "My studio notes" }]);
  expect(await readdir(join(root, "share-cache", "incoming"))).toEqual([]);
  expect((await request("/" + id + "/original/2")).status).toBe(404);
  const original = await request("/" + id + "/original/3");
  expect(original.headers.get("Cache-Control")).toContain("no-store");
  expect(await original.text()).toBe("Brush type 37");
  expect((await request("", "POST", form(id, [url]))).status).toBe(409);
  await notes.flushAll();
  const parent = db
    .prepare<[], { metadata: string }>(
      "SELECT metadata FROM documents WHERE external_id='2026-04-02' AND source_id='omnesis-notes'",
    )
    .get();
  expect(JSON.parse(parent!.metadata).extra.attachments).toHaveLength(4);
  const count = () =>
    db
      .prepare(
        "SELECT COUNT(*) AS total FROM documents WHERE source_id='omnesis-notes' AND external_id LIKE '%/att/%'",
      )
      .get();
  expect(count()).toEqual({ total: 4 });
  await notes.remove(id);
  await shares.idle();
  await notes.flushAll();
  expect(count()).toEqual({ total: 0 });
  expect((await request("/" + id + "/original/3")).status).toBe(404);
});

test("manual enrichment refuses private targets, keeps URL and never grants imported text owner authority", async () => {
  const id = randomUUID();
  expect((await request("", "POST", form(id, [url]))).status).toBe(202);
  await shares.idle();
  expect(db.prepare("SELECT from_owner FROM note_entries WHERE id=?").get(id)).toEqual({
    from_owner: 0,
  });
  expect(
    db.prepare("SELECT input_text,state FROM note_agent_runs WHERE entry_id=?").get(id),
  ).toEqual({
    input_text: "Shared item",
    state: "pending",
  });
  expect(
    (await request("/" + id + "/enrich", "POST", JSON.stringify({ index: 0, enrich: "metadata" })))
      .status,
  ).toBe(202);
  await shares.idle();
  expect(shares.receipt(id)).toMatchObject({
    status: "partial",
    items: [{ url: url.url, status: "blocked" }],
  });
});
test("reject malformed or unexpected data before committing", async () => {
  const id = randomUUID();
  const duplicate = form(id, [url]);
  duplicate.append("note", "{}");
  for (const body of [
    "oops",
    duplicate,
    form(id, []),
    form(id, [file]),
    form(id, [{ ...file, name: "../bad" }]),
    form(id, [{ ...url, url: "javascript:alert(0)" }]),
    form(id, [{ ...url, url: "https://example.org/\nmore" }]),
    form(id, [{ ...url, url: "https://person:pass@example.org" }]),
    form(id, Array(17).fill(url)),
    form(id, [url], "x".repeat(8193)),
    form(id, [{ kind: "text", text: " " }]),
  ]) {
    expect((await request("", "POST", body)).status).toBe(400);
  }
  expect(notes.listDay("2026-04-02")).toHaveLength(0);
});
test("read-only callers cannot upload, refresh, or read original files and receipts", async () => {
  const path = "/" + randomUUID();
  for (const [route, method] of [
    ["", "POST"],
    [path, "GET"],
    [path + "/enrich", "POST"],
    [path + "/original/0", "GET"],
  ] as const) {
    expect((await request(route, method, undefined, reader)).status).toBe(403);
  }
});

test("selection indentation and the original link survive lookup opt-out", async () => {
  const id = randomUUID();
  const text = "    if (ready) {\n      run()\n    }";
  const original = "https://example.org/guide#section";
  expect(
    (
      await request(
        "",
        "POST",
        form(id, [
          { kind: "text", text },
          { kind: "url", url: original },
        ]),
      )
    ).status,
  ).toBe(202);
  await shares.idle();
  expect(shares.receipt(id).items.map((item) => item.text)).toEqual([text, original]);
});

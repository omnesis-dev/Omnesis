// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { ChatFileStore } from "./store.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("dueDays takes the newest days of any chat until they hold enough files", async () => {
  const store = new ChatFileStore("test");
  const wait = async (chatId: string, day: string, files: number, nextAttempt = 0) => {
    const record = await store.read(chatId, day);
    for (let i = 0; i < files; i++) {
      record.items[String(i)] = {
        lane: "file",
        state: "pending",
        attempts: 0,
        messageId: chatId,
        nextAttempt,
      };
    }
    await store.write(record);
  };
  await wait("a", "2026-03-01", 1);
  await wait("b", "2026-03-03", 2);
  await wait("c", "2026-03-02", 1);
  await wait("later", "2026-03-04", 1, 5_000);
  const chats = (now: number, limit: number) =>
    store.dueDays(now, limit).map(({ chatId }) => chatId);

  expect(chats(1_000, 10)).toEqual(["b", "c", "a"]);
  expect(chats(1_000, 3)).toEqual(["b", "c"]);
  expect(chats(1_000, 1)).toEqual(["b"]);
  expect(chats(5_000, 1)).toEqual(["later"]);
  expect(new ChatFileStore("test").dueDays(1_000, 10)).toEqual([]);
});

test("only a day with a record is read from disk, across a restart", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "omnesis-chat-files-"));
  dirs.push(stateDir);
  const disk = { stateDir, configDir: stateDir };
  const first = new ChatFileStore("test", disk);
  const record = await first.read("chat", "2026-03-01");
  record.items.a = { lane: "voice", state: "pending", attempts: 0, messageId: "m1" };
  await first.write(record);

  const restarted = new ChatFileStore("test", disk);
  await restarted.open();
  // Anything that looked a day up on disk now fails on it: a directory stands
  // where its record would be.
  const name = createHash("sha256").update("chat\n2026-03-02").digest("hex").slice(0, 40);
  mkdirSync(join(stateDir, "media", `${name}.json`));
  expect((await restarted.read("chat", "2026-03-02")).items).toEqual({});
  expect((await restarted.read("chat", "2026-03-01")).items).toEqual(record.items);

  const emptied = await restarted.read("chat", "2026-03-01");
  emptied.items = {};
  await restarted.write(emptied);
  expect(restarted.counts().voicePending).toBe(0);
  expect((await restarted.read("chat", "2026-03-01")).items).toEqual({});
});

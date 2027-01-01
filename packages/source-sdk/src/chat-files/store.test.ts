// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { ChatFileStore } from "./store.js";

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

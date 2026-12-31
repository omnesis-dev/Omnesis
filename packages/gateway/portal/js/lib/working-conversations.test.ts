// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises a plain-JS portal helper.
import { afterEach, expect, it, vi } from "vitest";
import {
  checkWorkingConversations,
  setConversationWorking,
  workingConversations,
} from "./working-conversations.js";

const answer = (status: number, body: unknown = {}) =>
  ({ ok: status < 400, status, json: async () => body }) as Response;

afterEach(() => {
  for (const id of workingConversations()) setConversationWorking(id as string, false);
});

it("keeps a conversation marked after it is left, until its answer ended", async () => {
  setConversationWorking("a/1", true);
  const read = vi
    .fn()
    .mockResolvedValueOnce(answer(200, { busy: true }))
    .mockResolvedValueOnce(answer(200, { busy: false }));

  expect(await checkWorkingConversations(read, () => null)).toBe(false);
  expect(workingConversations().has("a/1")).toBe(true);
  expect(await checkWorkingConversations(read, () => null)).toBe(true);
  expect(workingConversations().has("a/1")).toBe(false);
  expect(read).toHaveBeenCalledWith("/agent/sessions/a%2F1/controls");
});

it("leaves the conversation on screen to its own page", async () => {
  setConversationWorking("open", true);
  const read = vi.fn();
  expect(await checkWorkingConversations(read, () => "open")).toBe(false);
  expect(read).not.toHaveBeenCalled();
});

it("does not take off the mark of a conversation opened while it was asked about", async () => {
  setConversationWorking("back", true);
  let open: string | null = null;
  const read = async () => {
    open = "back";
    return answer(200, { busy: false });
  };
  expect(await checkWorkingConversations(read, () => open)).toBe(false);
  expect(workingConversations().has("back")).toBe(true);
});

it("takes the mark off a conversation the gateway does not know, or cannot say anything about", async () => {
  setConversationWorking("gone", true);
  expect(await checkWorkingConversations(async () => answer(404), () => null)).toBe(true);
  expect(workingConversations().size).toBe(0);
});

it("keeps the mark while the gateway cannot be reached", async () => {
  setConversationWorking("a", true);
  const read = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(answer(503));
  await checkWorkingConversations(read, () => null);
  await checkWorkingConversations(read, () => null);
  expect(workingConversations().has("a")).toBe(true);
});

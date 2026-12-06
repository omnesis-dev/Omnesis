// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { accountsFromSignIn } from "./add.js";
import type { AdminSourceEntry } from "./members.js";

function prompts(choice?: string[]) {
  return {
    autocompleteMultiselect: vi.fn(
      async ({ initialValues }: { initialValues?: string[] }) => choice ?? initialValues ?? [],
    ),
    isCancel: (value: unknown) => typeof value === "symbol",
    cancel: vi.fn(),
  } as unknown as typeof import("@clack/prompts");
}

const existing = (accountId: string): AdminSourceEntry => ({
  id: `chat-synth:${accountId}`,
  type: "chat-synth",
  deviceId: "dev-1",
  enabled: true,
  members: ["dev-1"],
  leaseHolder: null,
  pushBased: false,
});

describe("accountsFromSignIn", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("one account goes on as it always did, listed or not", async () => {
    const deps = { prompts: prompts(), interactive: true, accounts: undefined };
    expect(await accountsFromSignIn("chat-synth", ["north"], [], deps)).toEqual(["north"]);
    expect(await accountsFromSignIn("chat-synth", ["north"], [existing("north")], deps)).toEqual([
      "north",
    ]);
    expect(deps.prompts.autocompleteMultiselect).not.toHaveBeenCalled();
  });

  test("on a terminal, the new accounts are offered with every one ticked", async () => {
    const deps = { prompts: prompts(["east"]), interactive: true, accounts: undefined };
    const picked = await accountsFromSignIn(
      "chat-synth",
      ["north", "south", "east"],
      [existing("south")],
      deps,
    );
    expect(picked).toEqual(["east"]);
    expect(deps.prompts.autocompleteMultiselect).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("covers 2 chat-synth accounts not added yet"),
        initialValues: ["north", "east"],
      }),
    );
  });

  test("without a terminal, every new account is added", async () => {
    const deps = { prompts: prompts(), interactive: false, accounts: undefined };
    expect(await accountsFromSignIn("chat-synth", ["north", "south", "east"], [], deps)).toEqual([
      "north",
      "south",
      "east",
    ]);
    expect(deps.prompts.autocompleteMultiselect).not.toHaveBeenCalled();
  });

  test("a single new account among existing ones is added without a question", async () => {
    const deps = { prompts: prompts(), interactive: true, accounts: undefined };
    expect(
      await accountsFromSignIn("chat-synth", ["north", "south"], [existing("north")], deps),
    ).toEqual(["south"]);
    expect(deps.prompts.autocompleteMultiselect).not.toHaveBeenCalled();
  });

  test("nothing new goes on with the first account, which the add then settles", async () => {
    const deps = { prompts: prompts(), interactive: true, accounts: undefined };
    expect(
      await accountsFromSignIn(
        "chat-synth",
        ["north", "south"],
        [existing("north"), existing("south")],
        deps,
      ),
    ).toEqual(["north"]);
  });

  test("--account takes exactly the accounts it names, without a question", async () => {
    const deps = { prompts: prompts(), interactive: true, accounts: ["east", "north"] };
    expect(
      await accountsFromSignIn(
        "chat-synth",
        ["north", "south", "east", "west"],
        [existing("north")],
        deps,
      ),
    ).toEqual(["north", "east"]);
    expect(deps.prompts.autocompleteMultiselect).not.toHaveBeenCalled();
  });

  test("--account naming an account the sign-in did not resolve is refused", async () => {
    const deps = { prompts: prompts(), interactive: false, accounts: ["central"] };
    await expect(accountsFromSignIn("chat-synth", ["north", "south"], [], deps)).rejects.toThrow(
      "found no chat-synth account central",
    );
  });
});

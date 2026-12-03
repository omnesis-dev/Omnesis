// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// What a watch's own hook says on its watch page. All fixture data is invented.

import { describe, expect, test } from "vitest";

import {
  askConnectionName,
  watchHookFacts,
  watchHookName,
  watchHookTestMessage,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./watch-hook.js";

const SIGNED = {
  id: "whook_1",
  watchId: "watch-1",
  format: "signed",
  url: "https://hooks.example.com/omnesis",
  host: "hooks.example.com",
  triggerId: null,
  suppliedBy: "owner",
  awaitingOwner: false,
  askGrantId: null,
  createdAt: 1,
  secretRotatedAt: null,
  previousSecretSigning: false,
  suspended: false,
  lastDeliveryAt: null,
  lastError: null,
};

const TASK = {
  ...SIGNED,
  id: "whook_2",
  format: "claude_task",
  url: "https://api.anthropic.com/v1/claude_code/routines/trig_example01/fire",
  host: "api.anthropic.com",
  triggerId: "trig_example01",
  askGrantId: "grant-research",
};

describe("a watch's hook", () => {
  test("names a task by its trigger id and a webhook by its host", () => {
    expect(watchHookName(TASK)).toBe("the Claude task trig_example01");
    expect(watchHookName(SIGNED)).toBe("the webhook at hooks.example.com");
  });

  test("says a supplied task waits for the owner and receives nothing", () => {
    const facts = watchHookFacts({ ...TASK, suppliedBy: "agent", awaitingOwner: true });
    expect(facts[0]).toContain("until you confirm it");
    expect(facts.join(" ")).not.toContain("Nothing delivered");
  });

  test("says a suspended hook resumes when saved again, and when the old secret still signs", () => {
    const facts = watchHookFacts({ ...SIGNED, suspended: true, previousSecretSigning: true });
    expect(facts.join(" ")).toContain("Save it again to resume");
    expect(facts.join(" ")).toContain("previous secret also signs");
  });

  test("tells a test's result in words", () => {
    expect(watchHookTestMessage(TASK, { delivered: true, host: "api.anthropic.com" })).toBe(
      "The Claude task trig_example01 accepted the test.",
    );
    expect(watchHookTestMessage(SIGNED, { delivered: false, status: 500, host: "hooks.example.com" })).toBe(
      "The webhook at hooks.example.com did not accept the test: it answered HTTP 500.",
    );
  });

  test("names the connection allowed to ask", () => {
    const choices = [{ grantId: "grant-research", name: "Research assistant" }];
    expect(askConnectionName(TASK, choices)).toBe("Research assistant");
    expect(askConnectionName({ ...TASK, askGrantId: null }, choices)).toBe("this watch's connection");
    expect(askConnectionName({ ...TASK, askGrantId: "grant-gone" }, choices)).toContain("no longer connected");
  });
});

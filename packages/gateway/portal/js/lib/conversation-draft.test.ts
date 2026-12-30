// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  carryConversationDraft,
  clearConversationDraft,
  migrateClarificationDraft,
  migrateLandingDraft,
  clearPendingSubmission,
  readConversationDraft,
  readPendingSubmission,
  submissionForRetry,
  writeConversationDraft,
  // @ts-expect-error — portal modules are plain JS without sibling declarations.
} from "./conversation-draft.js";

afterEach(() => {
  for (const session of ["first", "second", "unavailable"]) {
    const pending = readPendingSubmission(session);
    if (pending) clearPendingSubmission(session, pending.clientMessageId);
  }
  vi.unstubAllGlobals();
});
function storage() {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
}
describe("conversation draft durability", () => {
  it("restores text and command independently for each conversation", () => {
    storage();
    writeConversationDraft("first", "Find the project notes", "deep-research");
    writeConversationDraft("second", "Summarize the plan");
    expect(readConversationDraft("first")).toEqual({
      text: "Find the project notes",
      command: "deep-research",
    });
    writeConversationDraft("second", "");
    expect(readConversationDraft("first").text).toBe("Find the project notes");
    expect(readConversationDraft("second").text).toBe("");
  });
  it("reuses an unconfirmed submission ID after reload but not after acknowledgment", () => {
    storage();
    const initial = submissionForRetry("first", "Also include milestones", { mode: "queue" });
    expect(submissionForRetry("first", "Also include milestones", { mode: "queue" })).toEqual(
      initial,
    );
    clearPendingSubmission("first", "unrelated");
    expect(submissionForRetry("first", "Also include milestones", { mode: "queue" })).toEqual(
      initial,
    );
    clearPendingSubmission("first", initial.clientMessageId);
    expect(
      submissionForRetry("first", "Also include milestones", { mode: "queue" }).clientMessageId,
    ).not.toBe(initial.clientMessageId);
  });
  it("retries original clarification metadata even when refreshed controls no longer include it", () => {
    storage();
    const original = submissionForRetry("first", "This month", {
      mode: "interrupt",
      clarificationId: "question-one",
      deepResearch: true,
    });
    expect(submissionForRetry("first", "This month", { mode: "queue" })).toEqual(original);
    expect(() => submissionForRetry("first", "Another prompt", { mode: "queue" })).toThrow(
      "unacknowledged",
    );
  });
  it("does not clear a newer draft when an earlier send is acknowledged", () => {
    storage();
    writeConversationDraft("first", "New draft");
    expect(clearConversationDraft("first", "Earlier draft")).toBe(false);
    expect(readConversationDraft("first").text).toBe("New draft");
    expect(clearConversationDraft("first", "New draft")).toBe(true);
    expect(readConversationDraft("first").text).toBe("");
  });
  it("retains the original retry ID and metadata when browser storage fails", () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
      removeItem() {
        throw new Error("blocked");
      },
    });
    const original = submissionForRetry("unavailable", "This month", {
      mode: "interrupt",
      clarificationId: "question-one",
    });
    expect(submissionForRetry("unavailable", "This month", { mode: "queue" })).toEqual(original);
    clearPendingSubmission("unavailable", original.clientMessageId);
    expect(
      submissionForRetry("unavailable", "This month", { mode: "queue" }).clientMessageId,
    ).not.toBe(original.clientMessageId);
  });
  it("reports unavailable storage without losing the editing surface", () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("unavailable");
      },
      setItem() {
        throw new Error("full");
      },
    });
    expect(readConversationDraft("first").text).toBe("");
    expect(writeConversationDraft("first", "Draft")).toBe(false);
  });
});

it("moves a legacy clarification draft only when the normal composer is empty", () => {
  storage();
  writeConversationDraft("clarification:q", "Use this month");
  writeConversationDraft("first", "My existing draft");
  expect(migrateClarificationDraft("first", "q")).toBe(false);
  expect(readConversationDraft("clarification:q").text).toBe("Use this month");
  clearConversationDraft("first", "My existing draft");
  expect(migrateClarificationDraft("first", "q")).toBe(true);
  expect(readConversationDraft("first").text).toBe("Use this month");
  expect(readConversationDraft("clarification:q").text).toBe("");
});
it("retains the legacy answer when migration cannot persist the composer", () => {
  storage();
  writeConversationDraft("clarification:q", "Use this month");
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  expect(migrateClarificationDraft("first", "q")).toBe(false);
  expect(readConversationDraft("clarification:q").text).toBe("Use this month");
});


describe("first-message draft ownership", () => {
  it("keeps a failed first send in its session without resurfacing it in a new chat after retry", () => {
    storage();
    writeConversationDraft("new", "  Ask which activity to summarize  ", "deep-research");
    const sent = migrateLandingDraft("first");
    // A failed send retains the session draft across reload and navigation.
    expect(readConversationDraft("first")).toEqual(sent);
    expect(readConversationDraft("new")).toEqual({ text: "", command: null });
    // Retrying from the session acknowledges only that session's draft.
    expect(clearConversationDraft("first", sent.text, sent.command)).toBe(true);
    expect(readConversationDraft("first").text).toBe("");
    expect(readConversationDraft("new").text).toBe("");
  });

  it("preserves a same-text edit made by a listener while the draft is transferred", () => {
    storage();
    writeConversationDraft("new", "Choose a topic");
    vi.stubGlobal("window", {
      CustomEvent: class {
        detail: { key: string };
        constructor(_type: string, init: { detail: { key: string } }) { this.detail = init.detail; }
      },
      dispatchEvent(event: { detail: { key: string } }) {
        if (event.detail.key === "first") writeConversationDraft("new", "Choose a topic");
      },
    });
    migrateLandingDraft("first");
    expect(readConversationDraft("first").text).toBe("Choose a topic");
    expect(readConversationDraft("new").text).toBe("Choose a topic");
  });

  it("retains the landing draft when the session draft cannot be persisted", () => {
    storage();
    writeConversationDraft("new", "Choose a topic");
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
    migrateLandingDraft("first");
    expect(readConversationDraft("new").text).toBe("Choose a topic");
    expect(readConversationDraft("first").text).toBe("");
  });

  it("leaves a later new-chat draft intact when the first session acknowledges", () => {
    storage();
    writeConversationDraft("new", "Choose a topic");
    const sent = migrateLandingDraft("first");
    writeConversationDraft("new", "Another question");
    clearConversationDraft("first", sent.text, sent.command);
    clearConversationDraft("new", sent.text, sent.command);
    expect(readConversationDraft("new").text).toBe("Another question");
  });

  it("moves everything unsent after the words waiting in the other conversation", () => {
    storage();
    writeConversationDraft("new", "Waiting words");
    writeConversationDraft("gone", "Typed words", "deep-research");
    writeConversationDraft("gone:edit", "Edited words");
    const pending = submissionForRetry("gone", "Unconfirmed words", { mode: "queue" });
    carryConversationDraft("gone", "new");
    expect(readConversationDraft("new")).toEqual({
      text: "Waiting words\n\nUnconfirmed words\n\nTyped words\n\nEdited words",
      command: "deep-research",
    });
    expect(readConversationDraft("gone").text).toBe("");
    expect(readConversationDraft("gone:edit").text).toBe("");
    expect(readPendingSubmission("gone")).toBeNull();
    clearPendingSubmission("gone", pending.clientMessageId);
  });

  it("moves a message that is both typed and unconfirmed once, and nothing when all was sent", () => {
    storage();
    writeConversationDraft("gone-again", "Choose a topic");
    submissionForRetry("gone-again", "Choose a topic", { mode: "queue" });
    carryConversationDraft("gone-again", "new");
    carryConversationDraft("gone-again", "new");
    expect(readConversationDraft("new").text).toBe("Choose a topic");
  });
});

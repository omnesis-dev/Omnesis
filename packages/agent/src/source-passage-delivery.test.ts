// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { dispatchContext } from "./backend.js";
import { SourcePassageDelivery } from "./source-passage-delivery.js";

function fixture(block = "short highlights", owner = true) {
  const confirm = vi.fn();
  const delivery = new SourcePassageDelivery({
    sessionId: "test",
    messageId: "ask",
    history: [],
    tools: [],
    systemPrompt: "",
    userMessage: "question",
    ...(owner ? { caller: { kind: "operator" as const } } : {}),
    [dispatchContext]: {
      read: () => ({ userMessage: "question", systemPrompt: "" }),
      sourcePassages: () => ({
        replaces: block,
        section: "verified $& trailer",
        confirm,
        inspection: () => ({ reason: "current_highlights", refs: ["source:record"] }),
      }),
    },
  });
  return { delivery, confirm };
}
it("reports the bound replacement's size, reason and references without delivering a receipt", () => {
  const { delivery, confirm } = fixture();
  const onDispatch = vi.fn();
  delivery.bind("head short highlights tail", "generate");
  const report = delivery.observer(Object.assign(() => true, { onDispatch }));
  delivery.bind("no longer admitted", "generate");
  report?.();
  expect(onDispatch).toHaveBeenCalledWith({
    mode: "replaced",
    characters: "verified $& trailer".length,
    reason: "current_highlights",
    refs: ["source:record"],
  });
  expect(confirm).not.toHaveBeenCalled();
});
it("replaces a unique block literally on the counted and generated prompt with one receipt", () => {
  const { delivery, confirm } = fixture();
  for (const purpose of ["count", "compare", "generate"] as const)
    expect(delivery.bind("head short highlights tail", purpose)).toBe(
      "head verified $& trailer tail",
    );
  expect(confirm).not.toHaveBeenCalled();
  delivery.confirm(true);
  expect(confirm).toHaveBeenCalledOnce();
  expect(delivery.bind("head short highlights tail", "generate")).toBe(
    "head verified $& trailer tail",
  );
  delivery.confirm(true);
  expect(confirm).toHaveBeenCalledOnce();
});
it.each(["no match", "short highlights short highlights", "short modified highlights"])(
  "never delivers after a stale or ambiguous match [%s]",
  (prompt) => {
    const { delivery, confirm } = fixture();
    delivery.bind("short highlights", "count");
    expect(delivery.bind(prompt, "generate")).toBe(prompt);
    delivery.confirm(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(delivery.bind("short highlights", "generate")).toBe("short highlights");
  },
);
it("grants no receipt on failed generation, missing owner, or absent counted material", () => {
  for (const { delivery, confirm } of [
    fixture("", true),
    fixture("lead", false),
    fixture("lead"),
  ]) {
    expect(delivery.bind("overview", "count")).toBe("overview");
    expect(delivery.bind("lead", "generate")).toBe("lead");
    delivery.confirm(true);
    expect(confirm).not.toHaveBeenCalled();
  }
  const { delivery, confirm } = fixture();
  delivery.bind("short highlights", "generate");
  delivery.confirm(false);
  expect(confirm).not.toHaveBeenCalled();
});

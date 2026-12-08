// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The account choice follows the managed-installation declaration as `/status` reports it: a
// declaration that arrives after the view first rendered still greys out starting over.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// @ts-expect-error — portal modules are plain JS.
import { AccountConnect } from "./account-step.js";
// @ts-expect-error — portal modules are plain JS.
import { setManagedInstallation } from "../../lib/managed-installation.js";

let host: HTMLElement;

beforeEach(() => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  setManagedInstallation(null);
});

afterEach(() => {
  render(null, host);
  setManagedInstallation(null);
  vi.unstubAllGlobals();
});

const relay = {
  status: {
    serviceConfigured: true,
    unfinished: { error: "registration-incomplete" },
    can: { startOver: true },
  },
  busy: null,
  run: vi.fn(),
};

function startOver(): HTMLButtonElement {
  const button = [...host.querySelectorAll("button")].find((b) =>
    (b.getAttribute("title") ?? "").length > 0 && /start over/i.test(b.textContent ?? ""),
  );
  if (!button) throw new Error("no start-over button");
  return button as HTMLButtonElement;
}

test("a declaration that arrives after the first render disables starting over", async () => {
  await act(async () => render(h(AccountConnect, { relay }), host));
  expect(startOver().hasAttribute("disabled")).toBe(false);
  await act(async () =>
    setManagedInstallation({ by: "the example app", owns: [{ kind: "account-link" }] }),
  );
  expect(startOver().hasAttribute("disabled")).toBe(true);
  expect(startOver().getAttribute("title")).toContain("the example app");
});
